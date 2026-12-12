/**
 * QuadTube UI制御モジュール（全フェーズ統合・3層シアター型UI）
 * - 第1層：極細トップバー（プロジェクト切替・検索・一時全消音＆復元・右ドロワー）＋上端プルタブ
 * - 第2層：各枠のオーバーレイ操作バー（通常非表示、⋯タップで展開・4秒無操作で自動消去）
 * - 第3層：右スライド・コントロールドロワー（操作 / 自動化・保護 / 管理・設定の3タブ）
 * - 音声ダッキング（メイン聴き）、お気に入りチャンネル帳、直近履歴（最大25件）、Wi-Fi復帰状態表示
 * - 厳守: プレーヤー枠のDOM移動および display: none は一切行わない
 */

import { parseYouTubeInput, extractYouTubeFromSharedParams } from './parser.js';
import {
  saveState,
  scheduleSaveState,
  VALID_PLAYBACK_RATES,
  VALID_MINI_CLOCK_POSITIONS,
  sanitizeFavoriteItem,
  recordHistoryEntry
} from './storage.js';
import {
  AUDIO_MODE_LABELS,
  LAYOUT_MODE_LABELS,
  sanitizeAudioMode,
  sanitizeLayoutMode,
  sanitizeAccentColor,
  sanitizeProjectIcon,
  createPresetFromState,
  overwritePresetFromState,
  exportPresetsToJson,
  parseImportedBundleJson,
  mergePresets
} from './presets.js';
import {
  loadYouTubeApiKey,
  saveYouTubeApiKey,
  clearYouTubeApiKey,
  hasYouTubeApiKey,
  searchYouTube
} from './search.js';

const SLOT_OVERLAY_AUTO_CLOSE_MS = 4000;

export class QuadUI {
  /**
   * @param {object} params
   * @param {object} params.state アプリ状態オブジェクト
   * @param {import('./player.js').QuadPlayerManager} params.playerManager プレーヤー管理インスタンス
   * @param {import('./monitor.js').QuadMonitor} [params.monitor] ライブ最新化・ヘルスチェック・回線監視インスタンス
   * @param {import('./tablet.js').QuadTabletManager} [params.tablet] タブレット快適機能管理インスタンス
   */
  constructor({ state, playerManager, monitor = null, tablet = null }) {
    this.state = state;
    this.playerManager = playerManager;
    this.monitor = monitor;
    this.tablet = tablet;

    // 枠入れ替え用の選択中スロットID（null または 0〜3）
    this.swapSourceSlotId = null;

    // 枠メモ編集モーダルの対象スロットID
    this.editingMemoSlotId = null;

    // プロジェクト詳細編集中のID
    this.editingPresetId = null;

    // 第3層コントロールドロワーのアクティブタブ ('ops' | 'auto' | 'manage')
    this.activeControlTab = 'ops';

    // 検索・お気に入り・履歴ドロワーの状態
    this.activeSearchPanel = 'search'; // 'search' | 'favorites' | 'history'
    this.searchMode = 'channel'; // 'channel' | 'live'
    this.isSearching = false;
    this._lastSearchItems = [];
    this._lastSearchSource = 'local';

    // 第2層：各枠オーバーレイ操作バーの自動消去タイマー（4秒）
    this._slotOverlayTimers = [null, null, null, null];

    // 一時全消音＆復元スナップショット（null または [{ muted, volume } x4]）
    this._quickMuteSnapshot = null;

    // 音声ダッキング（メイン聴き）ランタイム状態
    this.duckingMainSlotId = null;
    this._duckingOriginalVolumes = null; // Map<number, number> | null

    // 1画面フォーカス拡大ランタイム状態
    this.focusedSlotId = null;
    this._hasPushedFocusHistory = false;
    this._focusSavedAudioSnapshot = null;
    this._focusPausedSlotIds = null;

    // 最終仕上げ（フェーズ8）ランタイム状態
    this.pendingShareItem = null;
    this.chatPanelSlotId = null;
    this._chatForceVodLoad = false;
    this._miniClockTimerId = null;

    this.dom = {
      appShell: document.getElementById('app'),
      topBar: document.getElementById('top-bar'),
      presetChipsList: document.getElementById('preset-chips-list'),
      btnOpenSearch: document.getElementById('btn-open-search'),
      btnQuickMuteToggle: document.getElementById('btn-quick-mute-toggle'),
      iconQuickMute: document.getElementById('icon-quick-mute'),
      btnOpenControlDrawer: document.getElementById('btn-open-control-drawer'),
      btnTopbarPulltab: document.getElementById('btn-topbar-pulltab'),
      iconPulltab: document.getElementById('icon-pulltab'),

      // バナー・グリッド・ミニバッジ・減光・時計
      autoplayBanner: document.getElementById('autoplay-restore-banner'),
      btnRestoreAudio: document.getElementById('btn-restore-audio'),
      sleepExpiredBanner: document.getElementById('sleep-expired-banner'),
      btnDismissSleepBanner: document.getElementById('btn-dismiss-sleep-banner'),
      playerGrid: document.getElementById('player-grid'),
      nightDimmerOverlay: document.getElementById('night-dimmer-overlay'),
      miniClockOverlay: document.getElementById('mini-clock-overlay'),
      networkOfflineBadge: document.getElementById('network-offline-badge'),
      sleepFloatingBadge: document.getElementById('sleep-floating-badge'),

      // 1画面拡大オーバーレイバー
      focusOverlayBar: document.getElementById('focus-overlay-bar'),
      focusSlotLabel: document.getElementById('focus-slot-label'),
      btnFocusMute: document.getElementById('btn-focus-mute'),
      focusMuteIcon: document.getElementById('focus-mute-icon'),
      focusMuteText: document.getElementById('focus-mute-text'),
      sliderFocusVolume: document.getElementById('slider-focus-volume'),
      valueFocusVolume: document.getElementById('value-focus-volume'),
      btnExitFocus: document.getElementById('btn-exit-focus'),

      // 第3層：右スライド・コントロールドロワー
      controlDrawer: document.getElementById('control-drawer'),
      btnCloseControlDrawer: document.getElementById('btn-close-control-drawer'),
      controlDrawerTabs: Array.from(document.querySelectorAll('.drawer-tab[data-drawer-tab]')),
      controlDrawerPanes: Array.from(document.querySelectorAll('.drawer-pane[data-drawer-pane]')),

      // 操作タブ
      btnAudioAllOn: document.getElementById('btn-audio-all-on'),
      btnAudioAllMute: document.getElementById('btn-audio-all-mute'),
      sliderDuckingLevel: document.getElementById('slider-ducking-level'),
      valueDuckingLevel: document.getElementById('value-ducking-level'),
      btnPlayAll: document.getElementById('btn-play-all'),
      btnPauseAll: document.getElementById('btn-pause-all'),
      globalRateButtons: Array.from(document.querySelectorAll('#global-rate-buttons .btn-rate')),
      sliderNightDimmer: document.getElementById('slider-night-dimmer'),
      valueNightDimmer: document.getElementById('value-night-dimmer'),
      btnResetNightDimmer: document.getElementById('btn-reset-night-dimmer'),
      layoutButtons: Array.from(document.querySelectorAll('#layout-mode-buttons .btn-layout')),
      btnCollapseTopbar: document.getElementById('btn-collapse-topbar'),

      // 自動化・保護タブ
      btnToggleLiveSync: document.getElementById('btn-toggle-live-sync'),
      stateLiveSync: document.getElementById('state-live-sync'),
      selectLiveInterval: document.getElementById('select-live-interval'),
      btnLiveSyncAll: document.getElementById('btn-live-sync-all'),
      btnToggleAdGuard: document.getElementById('btn-toggle-ad-guard'),
      stateAdGuard: document.getElementById('state-ad-guard'),
      selectAdGuardMode: document.getElementById('select-ad-guard-mode'),
      btnToggleFocusSolo: document.getElementById('btn-toggle-focus-solo'),
      stateFocusSolo: document.getElementById('state-focus-solo'),
      btnToggleFocusPause: document.getElementById('btn-toggle-focus-pause'),
      stateFocusPause: document.getElementById('state-focus-pause'),
      btnToggleWakeLock: document.getElementById('btn-toggle-wakelock'),
      stateWakeLock: document.getElementById('state-wakelock'),
      btnToggleAutoHide: document.getElementById('btn-toggle-autohide'),
      stateAutoHide: document.getElementById('state-autohide'),
      selectSleepTimer: document.getElementById('select-sleep-timer'),
      sleepTimerCountdown: document.getElementById('sleep-timer-countdown'),
      btnLockTouch: document.getElementById('btn-lock-touch'),
      networkStatusText: document.getElementById('network-status-text'),

      // 管理・設定タブ（プロジェクト管理・APIキー・JSON移行）
      formCreatePreset: document.getElementById('form-create-preset'),
      selectNewPresetIcon: document.getElementById('select-new-preset-icon'),
      selectNewPresetColor: document.getElementById('select-new-preset-color'),
      inputNewPresetName: document.getElementById('input-new-preset-name'),
      selectNewPresetAudioMode: document.getElementById('select-new-preset-audiomode'),
      selectNewPresetLayoutMode: document.getElementById('select-new-preset-layoutmode'),
      presetEditSection: document.getElementById('preset-edit-section'),
      presetEditHeading: document.getElementById('preset-edit-heading'),
      btnCancelEditPreset: document.getElementById('btn-cancel-edit-preset'),
      formEditPreset: document.getElementById('form-edit-preset'),
      editPresetIcon: document.getElementById('edit-preset-icon'),
      editPresetColor: document.getElementById('edit-preset-color'),
      editPresetName: document.getElementById('edit-preset-name'),
      editPresetAudioMode: document.getElementById('edit-preset-audiomode'),
      editPresetLayoutMode: document.getElementById('edit-preset-layoutmode'),
      editSlotUrls: [0, 1, 2, 3].map((i) => document.getElementById(`edit-slot-url-${i}`)),
      editSlotMemos: [0, 1, 2, 3].map((i) => document.getElementById(`edit-slot-memo-${i}`)),
      presetModalList: document.getElementById('preset-modal-list'),
      btnToggleMiniClock: document.getElementById('btn-toggle-miniclock'),
      stateMiniClock: document.getElementById('state-miniclock'),
      btnToggleMiniClockSeconds: document.getElementById('btn-toggle-miniclock-seconds'),
      stateMiniClockSeconds: document.getElementById('state-miniclock-seconds'),
      selectMiniClockPosition: document.getElementById('select-miniclock-position'),
      sectionApiKey: document.getElementById('section-api-key'),
      apikeyStatusBadge: document.getElementById('apikey-status-badge'),
      formApiKey: document.getElementById('form-api-key'),
      inputYtApiKey: document.getElementById('input-yt-api-key'),
      btnToggleApiKeyVisible: document.getElementById('btn-toggle-apikey-visible'),
      btnClearApiKey: document.getElementById('btn-clear-apikey'),
      btnExportPresetsJson: document.getElementById('btn-export-presets-json'),
      btnImportPresetsMerge: document.getElementById('btn-import-presets-merge'),
      btnImportPresetsReplace: document.getElementById('btn-import-presets-replace'),
      textareaPresetsJson: document.getElementById('textarea-presets-json'),

      // 検索・お気に入り・履歴ドロワー
      searchDrawer: document.getElementById('search-drawer'),
      searchSourceBadge: document.getElementById('search-source-badge'),
      btnSearchOpenApiKey: document.getElementById('btn-search-open-apikey'),
      btnCloseSearch: document.getElementById('btn-close-search'),
      searchPanelTabs: Array.from(document.querySelectorAll('.drawer-tab[data-search-panel]')),
      searchPanelPanes: Array.from(document.querySelectorAll('.search-panel-pane[data-search-pane]')),
      badgeFavCount: document.getElementById('badge-fav-count'),
      badgeHistCount: document.getElementById('badge-hist-count'),
      searchTabs: Array.from(document.querySelectorAll('.search-tab')),
      searchLiveInsertBar: document.getElementById('search-live-insert-bar'),
      formChannelSearch: document.getElementById('form-channel-search'),
      inputSearchQuery: document.getElementById('input-search-query'),
      btnRunSearch: document.getElementById('btn-run-search'),
      searchLocalNotice: document.getElementById('search-local-notice'),
      searchStatusBar: document.getElementById('search-status-bar'),
      searchErrorBox: document.getElementById('search-error-box'),
      searchResultsList: document.getElementById('search-results-list'),
      favoritesList: document.getElementById('favorites-list'),
      historyList: document.getElementById('history-list'),
      btnClearHistory: document.getElementById('btn-clear-history'),

      // ライブチャット・スライドパネル
      chatSlidePanel: document.getElementById('chat-slide-panel'),
      chatPanelTitle: document.getElementById('chat-panel-title'),
      btnReloadChat: document.getElementById('btn-reload-chat'),
      btnOpenChatExternal: document.getElementById('btn-open-chat-external'),
      btnCloseChatPanel: document.getElementById('btn-close-chat-panel'),
      chatSlotButtons: Array.from(document.querySelectorAll('#chat-slot-switcher .btn-chat-slot')),
      chatIframeHost: document.getElementById('chat-iframe-host'),
      chatNoticeBox: document.getElementById('chat-notice-box'),
      chatNoticeText: document.getElementById('chat-notice-text'),
      btnChatForceLoad: document.getElementById('btn-chat-force-load'),
      btnChatRetryDetect: document.getElementById('btn-chat-retry-detect'),
      btnChatNoticeExternal: document.getElementById('btn-chat-notice-external'),

      // Android「共有」受信モーダル（Web Share Target API）
      shareReceiveModal: document.getElementById('share-receive-modal'),
      shareModalTitle: document.getElementById('share-modal-title'),
      btnCloseShareModal: document.getElementById('btn-close-share-modal'),
      btnCancelShareModal: document.getElementById('btn-cancel-share-modal'),
      shareSourceBadge: document.getElementById('share-source-badge'),
      shareReceivedTitle: document.getElementById('share-received-title'),
      shareReceivedUrl: document.getElementById('share-received-url'),
      shareSlotButtons: Array.from(
        document.querySelectorAll('#share-slot-buttons [data-share-pos]')
      ),

      // 枠メモ編集モーダル
      memoModal: document.getElementById('memo-modal'),
      btnCloseMemoModal: document.getElementById('btn-close-memo-modal'),
      formSlotMemo: document.getElementById('form-slot-memo'),
      memoTargetDesc: document.getElementById('memo-target-desc'),
      inputSlotMemo: document.getElementById('input-slot-memo'),
      btnClearSlotMemo: document.getElementById('btn-clear-slot-memo'),

      // 誤タップ防止ロック
      touchLockOverlay: document.getElementById('touch-lock-overlay'),
      btnUnlockTouch: document.getElementById('btn-unlock-touch'),
      unlockProgressFill: document.getElementById('unlock-progress-fill'),
      unlockBtnLabel: document.getElementById('unlock-btn-label'),

      toastContainer: document.getElementById('toast-container'),
      slots: [0, 1, 2, 3].map((idx) => this._cacheSlotDom(idx))
    };
  }

  /**
   * 各スロット内のDOM参照をキャッシュする
   */
  _cacheSlotDom(slotId) {
    const root = document.getElementById(`slot-${slotId}`);
    const q = (role) => root.querySelector(`[data-role="${role}"]`);
    return {
      root,
      playerMount: q('player-mount'),
      duckingBadge: q('ducking-badge'),
      adStatusBadge: q('ad-status-badge'),
      recoveryBadge: q('recovery-badge'),
      overlayHandle: q('overlay-handle'),
      overlayPanel: q('overlay-panel'),
      overlayCloseBtn: q('overlay-close-btn'),
      sourceBadge: q('source-badge'),
      inputForm: q('input-form'),
      urlInput: q('url-input'),
      clearBtn: q('clear-btn'),
      memoBtn: q('memo-btn'),
      favBtn: q('fav-btn'),
      focusBtn: q('focus-btn'),
      soloBtn: q('solo-btn'),
      duckBtn: q('duck-btn'),
      muteBtn: q('mute-btn'),
      muteIcon: q('mute-icon'),
      muteText: q('mute-text'),
      volumeSlider: q('volume-slider'),
      volumeValue: q('volume-value'),
      delayBadge: q('delay-badge'),
      liveTargetBtn: q('live-target-btn'),
      liveSyncBtn: q('live-sync-btn'),
      chatBtn: q('chat-btn'),
      swapBtn: q('swap-btn'),
      swapIcon: q('swap-icon'),
      swapLabel: q('swap-label'),
      playToggleBtn: q('play-toggle-btn'),
      playIcon: q('play-icon'),
      rateSelect: q('rate-select'),
      placeholder: q('placeholder'),
      pasteBtn: q('paste-btn'),
      openSearchQuick: q('open-search-quick'),
      errorOverlay: q('error-overlay'),
      errorText: q('error-text'),
      retryBtn: q('retry-btn')
    };
  }

  /**
   * 監視モジュールを後から紐付ける
   */
  setMonitor(monitor) {
    this.monitor = monitor;
    this.renderLiveSyncGlobalUI();
    for (let i = 0; i < 4; i += 1) {
      this.renderSlotMonitor(i);
    }
  }

  /**
   * 4枠のプレーヤーマウント要素配列を返す
   */
  getMountElements() {
    return this.dom.slots.map((s) => s.playerMount);
  }

  /**
   * UIイベントのバインドと初期描画を行う
   */
  init() {
    this._bindGlobalEvents();
    this._bindFocusEvents();
    this._bindControlDrawerEvents();
    this._bindSearchEvents();
    this._bindTabletEvents();
    this._bindChatPanelEvents();
    this._bindShareTargetEvents();
    this._bindMiniClockAndDimmerEvents();
    for (let i = 0; i < 4; i += 1) {
      this._bindSlotEvents(i);
    }
    this.renderAll();
    this._checkIncomingShareParams();
  }

  /**
   * ドロワーまたはモーダルが開いているかどうか（自動非表示の一時停止判定用）
   */
  isModalOpen() {
    return (
      this.dom.controlDrawer.classList.contains('is-open') ||
      this.dom.searchDrawer.classList.contains('is-open') ||
      this.dom.memoModal.classList.contains('is-open') ||
      this.dom.shareReceiveModal.classList.contains('is-open')
    );
  }

  /* ==========================================================================
     第1層トップバー・全体操作・自動化オプションのイベント登録
     ========================================================================== */

  _bindGlobalEvents() {
    // 上端中央の極小プルタブ（自動非表示からの再表示 ＆ 手動折りたたみトグル）
    this.dom.btnTopbarPulltab.addEventListener('click', () => {
      if (this.tablet?.isTouchLocked) return;
      if (this.tablet?.controlsAutoHidden) {
        if (this.state.ui.topBarCollapsed) {
          this.state.ui.topBarCollapsed = false;
          saveState(this.state);
        }
        this.tablet.showControlsFromAutoHide();
        this.renderTopBarState();
        return;
      }

      this.state.ui.topBarCollapsed = !this.state.ui.topBarCollapsed;
      saveState(this.state);
      this.renderTopBarState();
    });

    // ドロワー内「極細トップバーを折りたたむ／再表示」ボタン
    this.dom.btnCollapseTopbar.addEventListener('click', () => {
      const nextCollapsed = !this.state.ui.topBarCollapsed;
      this.state.ui.topBarCollapsed = nextCollapsed;
      saveState(this.state);
      this.renderTopBarState();
      if (nextCollapsed) {
        this.closeControlDrawer();
        this.showToast('トップバーを折りたたみました（上端中央のタブで再表示できます）');
      }
    });

    // 第1層：一時全消音＆元の音声バランス復元トグル
    this.dom.btnQuickMuteToggle.addEventListener('click', () => {
      if (this.tablet?.isTouchLocked) return;
      this.toggleQuickMute();
    });

    // 第1層：右スライド・コントロールドロワーを開く
    this.dom.btnOpenControlDrawer.addEventListener('click', () => {
      this.openControlDrawer(this.activeControlTab);
    });

    // 自動再生一時ミュートからのワンタップ音声復元
    this.dom.btnRestoreAudio.addEventListener('click', () => {
      this.playerManager.restoreAutoplayBlockedAudio();
      this.renderAllAudioUI();
      this.showToast('前回の音声設定を復元しました');
    });

    // 全体音声: 4画面 同時出力（全ON）
    this.dom.btnAudioAllOn.addEventListener('click', () => {
      this._quickMuteSnapshot = null;
      this.clearAudioDucking({ restore: true, notify: false });
      this.state.slots.forEach((slot) => {
        slot.muted = false;
        if (slot.volume === 0) {
          slot.volume = slot.lastNonZeroVolume || 100;
        }
      });
      saveState(this.state);
      this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
      this.renderAllAudioUI();
      this.showToast('4画面すべて音声ONにしました');
    });

    // 全体音声: 全ミュート
    this.dom.btnAudioAllMute.addEventListener('click', () => {
      this._quickMuteSnapshot = null;
      this.clearAudioDucking({ restore: true, notify: false });
      this.state.slots.forEach((slot) => {
        slot.muted = true;
      });
      saveState(this.state);
      this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
      this.renderAllAudioUI();
      this.showToast('全画面をミュートにしました');
    });

    // メイン聴き（ダッキング）他枠減衰音量スライダー（15%〜40%）
    this.dom.sliderDuckingLevel.addEventListener('input', () => {
      const val = Math.min(40, Math.max(15, Math.round(Number(this.dom.sliderDuckingLevel.value))));
      this.state.ui.duckingLevel = val;
      this.dom.valueDuckingLevel.textContent = `${val}%`;
      scheduleSaveState(this.state, 150);

      // 現在ダッキング作動中なら、減衰中の他枠音量へ即座に反映
      if (this.duckingMainSlotId !== null && this._duckingOriginalVolumes) {
        this._duckingOriginalVolumes.forEach((origVol, idx) => {
          this.state.slots[idx].volume = Math.min(origVol, val);
          this.playerManager.syncSlotAudio(idx, { fromUserAction: true });
        });
        this.renderAllAudioUI();
      }
    });

    // 全体再生 / 一時停止
    this.dom.btnPlayAll.addEventListener('click', () => {
      this.playerManager.playAll();
      this.showToast('読み込み済みの全画面を再生しました');
    });

    this.dom.btnPauseAll.addEventListener('click', () => {
      this.playerManager.pauseAll();
      this.showToast('全画面を一時停止しました');
    });

    // 一括再生速度切替
    this.dom.globalRateButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const rate = Number(btn.dataset.rate);
        if (!VALID_PLAYBACK_RATES.includes(rate)) return;

        this.state.ui.playbackRateGlobal = rate;
        this.state.slots.forEach((slot, idx) => {
          slot.playbackRate = rate;
          this.playerManager.syncSlotPlaybackRate(idx);
        });
        saveState(this.state);
        this.renderPlaybackRatesUI();
        this.showToast(`全画面の再生速度を ${rate.toFixed(rate % 1 === 0 ? 1 : 2)}x に変更しました`);
      });
    });

    // レイアウト切替（2×2均等 ⇔ 1大＋3小）
    this.dom.layoutButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.layout === 'main-sub' ? 'main-sub' : 'grid-2x2';
        if (this.state.ui.layoutMode === nextMode) return;

        this.state.ui.layoutMode = nextMode;
        saveState(this.state);
        this.renderLayoutMode();
        this.showToast(
          nextMode === 'main-sub'
            ? 'レイアウトを「1大＋3小」に切り替えました'
            : 'レイアウトを「2×2均等」に切り替えました'
        );
      });
    });

    // ライブ定期最新化 ON/OFF トグル
    this.dom.btnToggleLiveSync.addEventListener('click', () => {
      this.state.liveSync.enabled = !this.state.liveSync.enabled;
      saveState(this.state);
      this.monitor?.rescheduleAutoSyncTimer();
      this.renderLiveSyncGlobalUI();
      this.showToast(
        this.state.liveSync.enabled
          ? `ライブ定期最新化を ON（${this.state.liveSync.intervalMinutes}分間隔）にしました`
          : 'ライブ定期最新化を OFF にしました'
      );
    });

    // ライブ定期最新化 間隔選択 (5/10/15/30分)
    this.dom.selectLiveInterval.addEventListener('change', () => {
      const minutes = Number(this.dom.selectLiveInterval.value);
      if (![5, 10, 15, 30].includes(minutes)) return;
      this.state.liveSync.intervalMinutes = minutes;
      saveState(this.state);
      this.monitor?.rescheduleAutoSyncTimer();
      this.renderLiveSyncGlobalUI();
      this.showToast(`ライブ定期最新化の間隔を ${minutes}分 に変更しました`);
    });

    // 全体「今すぐ最新へ」ボタン
    this.dom.btnLiveSyncAll.addEventListener('click', () => {
      this.monitor?.syncAllLiveSlotsNow();
    });

    // CM自動対策 ON/OFF トグル
    this.dom.btnToggleAdGuard.addEventListener('click', () => {
      this.state.adGuard.enabled = !this.state.adGuard.enabled;
      saveState(this.state);
      this.monitor?.notifyAdGuardConfigChanged();
      this.renderAdGuardGlobalUI();
      const modeLabel =
        this.state.adGuard.mode === 'force-reload'
          ? 'モードA: チャンネル自動復帰'
          : 'モードB: CM自動ミュート（推奨）';
      this.showToast(
        this.state.adGuard.enabled
          ? `CM自動対策を ON（${modeLabel}）にしました`
          : 'CM自動対策を OFF にしました'
      );
    });

    // CM自動対策 動作モード切替
    this.dom.selectAdGuardMode.addEventListener('change', () => {
      const nextMode =
        this.dom.selectAdGuardMode.value === 'force-reload' ? 'force-reload' : 'mute-first';
      this.state.adGuard.mode = nextMode;
      saveState(this.state);
      this.monitor?.notifyAdGuardConfigChanged();
      this.renderAdGuardGlobalUI();
      this.showToast(
        nextMode === 'force-reload'
          ? 'CM対策を「モードA: チャンネル自動復帰」に変更しました'
          : 'CM対策を「モードB: CM自動ミュート（推奨）」に変更しました'
      );
    });

    // 1画面拡大連動オプション①：自動ソロ ON/OFF トグル
    this.dom.btnToggleFocusSolo.addEventListener('click', () => {
      this.state.ui.focusAutoSolo = !this.state.ui.focusAutoSolo;
      saveState(this.state);
      this.renderFocusOptionToggles();
      this.showToast(
        `拡大時の音声自動ソロを ${this.state.ui.focusAutoSolo ? 'ON' : 'OFF'} にしました`
      );
    });

    // 1画面拡大連動オプション②：裏3画面自動一時停止 ON/OFF トグル
    this.dom.btnToggleFocusPause.addEventListener('click', () => {
      this.state.ui.focusAutoPauseOthers = !this.state.ui.focusAutoPauseOthers;
      saveState(this.state);
      this.renderFocusOptionToggles();
      this.showToast(
        `拡大時の裏3画面自動一時停止を ${this.state.ui.focusAutoPauseOthers ? 'ON' : 'OFF'} にしました`
      );
    });
  }

  /* ==========================================================================
     一時全消音＆復元 / 音声ダッキング（メイン聴き）
     ========================================================================== */

  /**
   * トップバーの 🔇/🔊 ボタン：全4枠のミュート＆音量を記憶して一括消音／再タップで完全復元
   */
  toggleQuickMute() {
    if (this._quickMuteSnapshot) {
      const snapshot = this._quickMuteSnapshot;
      this._quickMuteSnapshot = null;

      snapshot.forEach((snap, idx) => {
        const slot = this.state.slots[idx];
        slot.muted = Boolean(snap.muted);
        slot.volume = snap.volume;
        if (snap.volume > 0) {
          slot.lastNonZeroVolume = snap.volume;
        }
      });

      saveState(this.state);
      this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
      this.renderAllAudioUI();
      this.showToast('元の音声バランスに復元しました');
      return;
    }

    this._quickMuteSnapshot = this.state.slots.map((s) => ({
      muted: Boolean(s.muted),
      volume: Number(s.volume)
    }));

    this.state.slots.forEach((slot) => {
      slot.muted = true;
    });

    saveState(this.state);
    this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
    this.renderAllAudioUI();
    this.showToast('一時全消音にしました（再タップで元の音声へ復元）');
  }

  /**
   * 音声ダッキング（メイン聴き）切替：
   * 指定枠を基準音量で音声ONにし、現在音声ONの他枠だけを duckingLevel% へ減衰する
   */
  toggleSlotDucking(slotId) {
    this._quickMuteSnapshot = null;

    // 既に同じ枠がメイン聴き中なら解除して元の音量へ戻す
    if (this.duckingMainSlotId === slotId) {
      this.clearAudioDucking({ restore: true, notify: true });
      return;
    }

    // 別の枠がメイン聴き中だった場合は、先に元の音量へ戻してから切り替え
    if (this.duckingMainSlotId !== null) {
      this.clearAudioDucking({ restore: true, notify: false });
    }

    const targetSlot = this.state.slots[slotId];
    targetSlot.muted = false;
    if (targetSlot.volume === 0) {
      targetSlot.volume = targetSlot.lastNonZeroVolume || 100;
    }

    const duckLevel = Math.min(40, Math.max(15, Number(this.state.ui.duckingLevel) || 25));
    const originals = new Map();

    for (let idx = 0; idx < 4; idx += 1) {
      if (idx === slotId) continue;
      const other = this.state.slots[idx];
      if (!other.muted && other.volume > 0) {
        originals.set(idx, other.volume);
        other.volume = Math.min(other.volume, duckLevel);
      }
    }

    this.duckingMainSlotId = slotId;
    this._duckingOriginalVolumes = originals;

    saveState(this.state);
    this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
    this.renderAllAudioUI();

    if (originals.size > 0) {
      this.showToast(
        `枠 ${slotId + 1} をメイン聴きにしました（他の音声ON ${originals.size}枠を ${duckLevel}% に減衰）`
      );
    } else {
      this.showToast(`枠 ${slotId + 1} をメイン聴きにしました（他に音声ON枠なし）`);
    }
  }

  /**
   * 音声ダッキングを解除し、必要に応じて他枠の元の音量を復元する
   */
  clearAudioDucking({ restore = true, notify = false } = {}) {
    if (this.duckingMainSlotId === null) return;

    if (restore && this._duckingOriginalVolumes) {
      this._duckingOriginalVolumes.forEach((origVol, idx) => {
        const slot = this.state.slots[idx];
        if (!slot) return;
        slot.volume = origVol;
        if (origVol > 0) {
          slot.lastNonZeroVolume = origVol;
        }
      });
    }

    this.duckingMainSlotId = null;
    this._duckingOriginalVolumes = null;

    saveState(this.state);
    this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
    this.renderAllAudioUI();

    if (notify) {
      this.showToast('メイン聴きを解除し、元の音量バランスに戻しました');
    }
  }

  /* ==========================================================================
     1画面フォーカス拡大・復帰および Android 戻る操作 (popstate)
     ========================================================================== */

  _bindFocusEvents() {
    this.dom.btnExitFocus.addEventListener('click', () => {
      this.exitFocusMode();
    });

    this.dom.btnFocusMute.addEventListener('click', () => {
      if (this.focusedSlotId === null) return;
      this._quickMuteSnapshot = null;
      const slotId = this.focusedSlotId;
      const slot = this.state.slots[slotId];
      const status = this.playerManager.getEntryStatus(slotId);

      if (status.autoplayAudioBlocked) {
        slot.muted = false;
        if (slot.volume === 0) {
          slot.volume = slot.lastNonZeroVolume || 100;
        }
      } else {
        slot.muted = !slot.muted;
        if (!slot.muted && slot.volume === 0) {
          slot.volume = slot.lastNonZeroVolume || 100;
        }
      }

      if (!this._focusSavedAudioSnapshot) {
        saveState(this.state);
      }
      this.playerManager.syncSlotAudio(slotId, { fromUserAction: true });
      this.renderAllAudioUI();
    });

    this.dom.sliderFocusVolume.addEventListener('input', () => {
      if (this.focusedSlotId === null) return;
      this._quickMuteSnapshot = null;
      const slotId = this.focusedSlotId;
      const slot = this.state.slots[slotId];
      const vol = Math.min(100, Math.max(0, Math.round(Number(this.dom.sliderFocusVolume.value))));
      slot.volume = vol;

      if (vol > 0) {
        slot.lastNonZeroVolume = vol;
        slot.muted = false;
      } else {
        slot.muted = true;
      }

      scheduleSaveState(this.state, 150);
      this.playerManager.syncSlotAudio(slotId, { fromUserAction: true });
      this.renderAllAudioUI();
    });

    // Android 戻るジェスチャー／ブラウザ戻るボタン対応 (popstate)
    window.addEventListener('popstate', () => {
      if (this.focusedSlotId !== null) {
        this.exitFocusMode({ fromPopState: true });
      }
    });

    // Escape キーでのドロワー・モーダル終了および拡大復帰
    window.addEventListener('keydown', (ev) => {
      if (this.tablet?.isTouchLocked) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (ev.key !== 'Escape') return;
      if (this.dom.shareReceiveModal.classList.contains('is-open')) {
        this.closeShareModal();
      } else if (this.dom.memoModal.classList.contains('is-open')) {
        this.closeMemoModal();
      } else if (this.dom.controlDrawer.classList.contains('is-open')) {
        this.closeControlDrawer();
      } else if (this.dom.searchDrawer.classList.contains('is-open')) {
        this.closeSearchDrawer();
      } else if (this.chatPanelSlotId !== null) {
        this.closeChatPanel();
      } else if (this.focusedSlotId !== null) {
        this.exitFocusMode();
      } else if (this.swapSourceSlotId !== null) {
        this.swapSourceSlotId = null;
        this.renderSwapButtons();
      } else {
        this.closeAllSlotOverlays();
      }
    });
  }

  /* ==========================================================================
     タブレット快適機能（Wake Lock・自動非表示・誤タップロック・スリープタイマー）
     ========================================================================== */

  _bindTabletEvents() {
    // ローカル検証時 (?qa=1) のみ検証用ショートタイマーとQA模擬バーを付与
    const isLocalHost =
      window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
    const isQaQuery = new URLSearchParams(window.location.search).get('qa') === '1';
    if (isLocalHost && isQaQuery) {
      const qaOpt = document.createElement('option');
      qaOpt.value = '0.05';
      qaOpt.textContent = '3秒(検証)';
      this.dom.selectSleepTimer.appendChild(qaOpt);
      this._mountLocalQaAdBar();
    }

    // 1. 画面スリープ防止（Wake Lock API）
    this.dom.btnToggleWakeLock.addEventListener('click', () => {
      this.tablet?.toggleWakeLock();
    });

    // 2. コントロールバー自動非表示トグル
    this.dom.btnToggleAutoHide.addEventListener('click', () => {
      this.tablet?.toggleAutoHideControls();
    });

    // 3. スリープタイマー選択 ＆ 満了バナー閉じる
    this.dom.selectSleepTimer.addEventListener('change', () => {
      this.dom.sleepExpiredBanner.classList.remove('is-visible');
      const mins = Number(this.dom.selectSleepTimer.value);
      this.tablet?.setSleepTimerMinutes(mins);
    });

    this.dom.btnDismissSleepBanner.addEventListener('click', () => {
      this.dom.sleepExpiredBanner.classList.remove('is-visible');
    });

    // 4. 誤タップ防止ロックON ＆ 2秒長押し解除
    this.dom.btnLockTouch.addEventListener('click', () => {
      this.closeShareModal();
      this.closeMemoModal();
      this.closeControlDrawer();
      this.closeSearchDrawer();
      this.closeAllSlotOverlays();
      this.tablet?.lockTouch();
    });

    this.dom.touchLockOverlay.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
    });

    const unlockBtn = this.dom.btnUnlockTouch;
    unlockBtn.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
    });

    unlockBtn.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      try {
        unlockBtn.setPointerCapture(ev.pointerId);
      } catch {
        // PointerCapture 非対応時でも安全に継続
      }

      this.tablet?.startUnlockHold((progress, remainingSec) => {
        this.dom.unlockProgressFill.style.transform = `scaleX(${progress})`;
        if (progress > 0 && progress < 1) {
          this.dom.unlockBtnLabel.textContent = `解除中... ${remainingSec.toFixed(1)}秒`;
        } else {
          this.dom.unlockBtnLabel.textContent = '2秒長押しで解除';
        }
      });
    });

    const handleUnlockRelease = (ev) => {
      ev.stopPropagation();
      const cancelledEarly = this.tablet?.cancelUnlockHold();
      this.dom.unlockProgressFill.style.transform = 'scaleX(0)';
      this.dom.unlockBtnLabel.textContent = '2秒長押しで解除';
      if (cancelledEarly && this.tablet?.isTouchLocked) {
        this.showToast('ロックを解除するには2秒間長押ししてください');
      }
    };

    unlockBtn.addEventListener('pointerup', handleUnlockRelease);
    unlockBtn.addEventListener('pointercancel', handleUnlockRelease);
  }

  /* ==========================================================================
     第3層：右スライド・コントロールドロワー ＆ 枠メモモーダル
     ========================================================================== */

  _bindControlDrawerEvents() {
    // --- 枠メモ編集ミニモーダル ---
    this.dom.btnCloseMemoModal.addEventListener('click', () => this.closeMemoModal());
    this.dom.memoModal.addEventListener('click', (ev) => {
      if (ev.target === this.dom.memoModal) this.closeMemoModal();
    });

    this.dom.formSlotMemo.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (this.editingMemoSlotId === null) return;
      const slotId = this.editingMemoSlotId;
      const memoText = this.dom.inputSlotMemo.value.trim();

      this.state.slots[slotId].memo = memoText;
      this._syncSlotToActiveProject(slotId);
      saveState(this.state);
      this.renderSlot(slotId);
      this.renderFocusState();
      this.closeMemoModal();
      this.showToast(
        memoText
          ? `枠 ${slotId + 1} のラベルを「${memoText}」に更新しました`
          : `枠 ${slotId + 1} のラベルを消去しました`
      );
    });

    this.dom.btnClearSlotMemo.addEventListener('click', () => {
      if (this.editingMemoSlotId === null) return;
      const slotId = this.editingMemoSlotId;
      this.state.slots[slotId].memo = '';
      this._syncSlotToActiveProject(slotId);
      saveState(this.state);
      this.renderSlot(slotId);
      this.renderFocusState();
      this.closeMemoModal();
      this.showToast(`枠 ${slotId + 1} のラベルを消去しました`);
    });

    // --- 右スライド・コントロールドロワー開閉＆3タブ切替 ---
    this.dom.btnCloseControlDrawer.addEventListener('click', () => this.closeControlDrawer());
    this.dom.controlDrawer.addEventListener('click', (ev) => {
      if (ev.target === this.dom.controlDrawer) this.closeControlDrawer();
    });

    this.dom.controlDrawerTabs.forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        this.setControlDrawerTab(tabBtn.dataset.drawerTab || 'ops');
      });
    });

    // プロジェクト新規作成
    this.dom.formCreatePreset.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const name = this.dom.inputNewPresetName.value;
      const icon = this.dom.selectNewPresetIcon.value;
      const accentColor = this.dom.selectNewPresetColor.value;
      const audioMode = this.dom.selectNewPresetAudioMode.value;
      const layoutMode = this.dom.selectNewPresetLayoutMode.value;

      const newProject = createPresetFromState(this.state, {
        name,
        icon,
        accentColor,
        audioMode,
        layoutMode
      });
      this.state.presets.push(newProject);
      this.state.activePresetId = newProject.id;
      saveState(this.state);

      this.dom.inputNewPresetName.value = '';
      this.renderPresetChips();
      this.renderPresetModalList();
      this.showToast(`プロジェクト「${newProject.icon} ${newProject.name}」を新規保存しました`);
    });

    // プロジェクト詳細編集キャンセル
    this.dom.btnCancelEditPreset.addEventListener('click', () => {
      this.closePresetEditPanel();
    });

    // プロジェクト詳細編集の保存
    this.dom.formEditPreset.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!this.editingPresetId) return;

      const target = this.state.presets.find((p) => p.id === this.editingPresetId);
      if (!target) {
        this.closePresetEditPanel();
        return;
      }

      const nextName = this.dom.editPresetName.value.trim();
      if (!nextName) {
        this.showToast('プロジェクト名を入力してください', { isError: true });
        this.dom.editPresetName.focus();
        return;
      }

      const nextSlots = [];
      for (let i = 0; i < 4; i += 1) {
        const rawUrl = this.dom.editSlotUrls[i].value.trim();
        const memo = this.dom.editSlotMemos[i].value.trim();
        if (rawUrl) {
          const parsed = parseYouTubeInput(rawUrl);
          if (parsed.type === 'error') {
            this.showToast(`枠 ${i + 1}: ${parsed.message}`, { isError: true });
            this.dom.editSlotUrls[i].focus();
            return;
          }
        }
        nextSlots.push({ rawInput: rawUrl, memo });
      }

      target.name = nextName;
      target.icon = sanitizeProjectIcon(this.dom.editPresetIcon.value, '📺');
      target.accentColor = sanitizeAccentColor(this.dom.editPresetColor.value, '#38bdf8');
      target.audioMode = sanitizeAudioMode(this.dom.editPresetAudioMode.value);
      target.layoutMode = sanitizeLayoutMode(this.dom.editPresetLayoutMode.value);
      target.slots = nextSlots;
      saveState(this.state);

      this.closePresetEditPanel();
      this.renderPresetChips();
      this.renderPresetModalList();
      this.showToast(`プロジェクト「${target.icon} ${target.name}」を更新しました`);
    });

    // YouTube Data API v3 キー設定
    this.dom.btnToggleApiKeyVisible.addEventListener('click', () => {
      const isPassword = this.dom.inputYtApiKey.type === 'password';
      this.dom.inputYtApiKey.type = isPassword ? 'text' : 'password';
      this.dom.btnToggleApiKeyVisible.textContent = isPassword ? '🙈' : '👁';
    });

    this.dom.formApiKey.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const saved = saveYouTubeApiKey(this.dom.inputYtApiKey.value);
      this.dom.inputYtApiKey.type = 'password';
      this.dom.btnToggleApiKeyVisible.textContent = '👁';
      this.renderApiKeySettingsUI();
      this.renderSearchHeaderUI();
      this.showToast(
        saved
          ? 'YouTube Data APIキーをこの端末に保存しました'
          : 'APIキーをクリアしました（ローカル辞書検索モードへ切替）'
      );
    });

    this.dom.btnClearApiKey.addEventListener('click', () => {
      clearYouTubeApiKey();
      this.dom.inputYtApiKey.value = '';
      this.dom.inputYtApiKey.type = 'password';
      this.dom.btnToggleApiKeyVisible.textContent = '👁';
      this.renderApiKeySettingsUI();
      this.renderSearchHeaderUI();
      this.showToast('YouTube Data APIキーを削除しました（ローカル辞書検索に戻ります）');
    });

    // JSONエクスポート（v3：プロジェクト＋お気に入り、APIキー除外）
    this.dom.btnExportPresetsJson.addEventListener('click', async () => {
      const jsonText = exportPresetsToJson(this.state.presets, this.state.favorites);
      this.dom.textareaPresetsJson.value = jsonText;
      this.dom.textareaPresetsJson.focus();
      this.dom.textareaPresetsJson.select();

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(jsonText);
          this.showToast('プロジェクトとお気に入りのJSONを出力し、クリップボードにコピーしました');
          return;
        } catch {
          // クリップボード書き込み不可時はテキスト選択フォールバック
        }
      }
      this.showToast('下のテキスト欄にJSONを出力しました（コピーしてご利用ください）');
    });

    // JSONインポート（追加マージ / 全置換）
    this.dom.btnImportPresetsMerge.addEventListener('click', () => {
      this._handleImportPresetsJson('merge');
    });

    this.dom.btnImportPresetsReplace.addEventListener('click', () => {
      this._handleImportPresetsJson('replace');
    });
  }

  openControlDrawer(tabName = 'ops', options = {}) {
    if (this.tablet?.isTouchLocked) return;
    this.closeSearchDrawer();
    this.closePresetEditPanel();
    this.setControlDrawerTab(tabName);
    this.renderDuckingSettingUI();
    this.renderPresetModalList();
    this.renderApiKeySettingsUI();
    this.renderTopBarState();
    this.dom.controlDrawer.classList.add('is-open');

    if (options.focusApiKey) {
      window.setTimeout(() => {
        this.dom.sectionApiKey.scrollIntoView({ behavior: 'smooth', block: 'center' });
        this.dom.inputYtApiKey.focus();
      }, 60);
    } else if (options.focusNewName) {
      window.setTimeout(() => {
        this.dom.inputNewPresetName.focus();
      }, 60);
    }
  }

  closeControlDrawer() {
    this.closePresetEditPanel();
    this.dom.controlDrawer.classList.remove('is-open');
  }

  setControlDrawerTab(tabName) {
    const valid = ['ops', 'auto', 'manage'].includes(tabName) ? tabName : 'ops';
    this.activeControlTab = valid;

    this.dom.controlDrawerTabs.forEach((btn) => {
      const active = btn.dataset.drawerTab === valid;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    this.dom.controlDrawerPanes.forEach((pane) => {
      pane.classList.toggle('is-active', pane.dataset.drawerPane === valid);
    });
  }

  /* ==========================================================================
     検索・お気に入り・履歴ドロワー（3タブ構成）
     ========================================================================== */

  _bindSearchEvents() {
    this.dom.btnOpenSearch.addEventListener('click', () => this.openSearchDrawer('search'));
    this.dom.btnCloseSearch.addEventListener('click', () => this.closeSearchDrawer());
    this.dom.searchDrawer.addEventListener('click', (ev) => {
      if (ev.target === this.dom.searchDrawer) this.closeSearchDrawer();
    });

    this.dom.btnSearchOpenApiKey.addEventListener('click', () => {
      this.closeSearchDrawer();
      this.openControlDrawer('manage', { focusApiKey: true });
    });

    // 上部3タブ切替（検索 / お気に入り / 履歴）
    this.dom.searchPanelTabs.forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        this.setSearchPanelTab(tabBtn.dataset.searchPanel || 'search');
      });
    });

    // 検索種別タブ切替（チャンネル検索 / ライブ中を検索）
    this.dom.searchTabs.forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const nextMode = tabBtn.dataset.searchMode === 'live' ? 'live' : 'channel';
        if (this.searchMode === nextMode) return;
        this.searchMode = nextMode;
        this.renderSearchHeaderUI();

        if (!hasYouTubeApiKey()) {
          this.executeChannelSearch();
        } else {
          this.dom.searchStatusBar.textContent =
            '検索モードを切り替えました。「検索」ボタンを押して実行してください。';
        }
      });
    });

    // 検索実行（Enterキーまたは検索ボタン押下時のみ：入力中の自動検索は禁止）
    this.dom.formChannelSearch.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.executeChannelSearch();
    });

    // 履歴クリアボタン
    this.dom.btnClearHistory.addEventListener('click', () => {
      if (!this.state.history.length) return;
      this.state.history = [];
      saveState(this.state);
      this.renderHistoryList();
      this.showToast('直近履歴をクリアしました');
    });
  }

  openSearchDrawer(panelName = null) {
    if (this.tablet?.isTouchLocked) return;
    this.closeControlDrawer();
    this.setSearchPanelTab(panelName || this.activeSearchPanel || 'search');
    this.renderSearchHeaderUI();
    this.renderFavoritesList();
    this.renderHistoryList();
    this.dom.searchDrawer.classList.add('is-open');

    if (this.activeSearchPanel === 'search') {
      if (!hasYouTubeApiKey() && this.dom.searchResultsList.childElementCount === 0) {
        this.executeChannelSearch();
      } else if (hasYouTubeApiKey() && this.dom.searchResultsList.childElementCount === 0) {
        this.dom.searchStatusBar.textContent =
          'キーワードを入力して「検索」ボタンを押してください（クォータ節約のため自動検索は行いません）。';
      }
      window.setTimeout(() => this.dom.inputSearchQuery.focus(), 40);
    }
  }

  closeSearchDrawer() {
    this.dom.searchDrawer.classList.remove('is-open');
  }

  setSearchPanelTab(panelName) {
    const valid = ['search', 'favorites', 'history'].includes(panelName) ? panelName : 'search';
    this.activeSearchPanel = valid;

    this.dom.searchPanelTabs.forEach((btn) => {
      const active = btn.dataset.searchPanel === valid;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    this.dom.searchPanelPanes.forEach((pane) => {
      pane.classList.toggle('is-active', pane.dataset.searchPane === valid);
    });

    if (valid === 'favorites') {
      this.renderFavoritesList();
    } else if (valid === 'history') {
      this.renderHistoryList();
    }
  }

  renderSearchHeaderUI() {
    const apiConfigured = hasYouTubeApiKey();

    this.dom.searchSourceBadge.textContent = apiConfigured
      ? 'YouTube Data API v3'
      : 'ローカル辞書';
    this.dom.searchSourceBadge.classList.toggle('is-api', apiConfigured);
    this.dom.searchLocalNotice.classList.toggle('is-visible', !apiConfigured);

    this.dom.searchTabs.forEach((tab) => {
      const active = tab.dataset.searchMode === this.searchMode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });

    this.dom.searchLiveInsertBar.classList.toggle('is-visible', this.searchMode === 'live');
  }

  async executeChannelSearch() {
    if (this.isSearching) return;
    this.isSearching = true;
    this.dom.btnRunSearch.disabled = true;
    this.dom.searchErrorBox.classList.remove('is-visible');
    this.dom.searchErrorBox.textContent = '';
    this.dom.searchStatusBar.textContent = '検索しています...';

    const query = this.dom.inputSearchQuery.value.trim();

    try {
      const result = await searchYouTube({ query, mode: this.searchMode });
      this.renderSearchHeaderUI();

      if (result.error) {
        this.dom.searchStatusBar.textContent = '';
        this.dom.searchErrorBox.textContent = result.error;
        this.dom.searchErrorBox.classList.add('is-visible');
        this._lastSearchItems = [];
        this._lastSearchSource = result.source;
        this.renderSearchResults([], result.source);
        return;
      }

      const modeLabel = this.searchMode === 'live' ? 'ライブ配信検索' : 'チャンネル検索';
      const sourceLabel =
        result.source === 'api'
          ? result.fromCache
            ? 'YouTube API（キャッシュ利用・クォータ消費なし）'
            : 'YouTube Data API v3'
          : 'ローカル内蔵辞書';

      this.dom.searchStatusBar.textContent = `${modeLabel}：${result.items.length} 件表示（${sourceLabel}）`;
      this._lastSearchItems = result.items;
      this._lastSearchSource = result.source;
      this.renderSearchResults(result.items, result.source);
    } finally {
      this.isSearching = false;
      this.dom.btnRunSearch.disabled = false;
    }
  }

  _isFavorited(sourceType, sourceId) {
    if (!sourceType || !sourceId) return false;
    return this.state.favorites.some(
      (f) => f.sourceType === sourceType && f.sourceId === sourceId
    );
  }

  /**
   * お気に入りチャンネル帳へ登録または解除する
   */
  toggleFavorite({ sourceType, sourceId, title, description = '', thumbnailUrl = '' }) {
    if (!sourceType || !sourceId) return false;

    const existingIdx = this.state.favorites.findIndex(
      (f) => f.sourceType === sourceType && f.sourceId === sourceId
    );

    let added = false;
    if (existingIdx !== -1) {
      const removed = this.state.favorites[existingIdx];
      this.state.favorites.splice(existingIdx, 1);
      saveState(this.state);
      this.showToast(`「${removed.title}」をお気に入りから解除しました`);
    } else {
      const item = sanitizeFavoriteItem({
        sourceType,
        sourceId,
        title,
        description,
        thumbnailUrl,
        addedAt: Date.now()
      });
      if (!item) return false;
      this.state.favorites.unshift(item);
      saveState(this.state);
      added = true;
      this.showToast(`「${item.title}」をお気に入りチャンネル帳に登録しました`);
    }

    this.renderFavoritesList();
    this.renderHistoryList();
    if (this._lastSearchItems.length > 0) {
      this.renderSearchResults(this._lastSearchItems, this._lastSearchSource);
    }
    for (let i = 0; i < 4; i += 1) {
      this._renderSlotFavoriteButton(i);
    }
    return added;
  }

  /**
   * 検索結果カードを描画（★お気に入りトグルボタン＋4枠ワンタップボタン44x44px以上）
   */
  renderSearchResults(items, source) {
    const listEl = this.dom.searchResultsList;
    listEl.innerHTML = '';

    if (!items || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'search-empty-state';
      empty.textContent =
        source === 'local'
          ? '一致するチャンネルがローカル辞書に見つかりませんでした。別のキーワード（例：ニュース、災害、天気、カメラ）を試すか、APIキーを登録してください。'
          : '検索結果が0件でした。別のキーワードをお試しください。';
      listEl.appendChild(empty);
      return;
    }

    const posLabels = [
      { pos: 0, text: '左上 1' },
      { pos: 1, text: '右上 2' },
      { pos: 2, text: '左下 3' },
      { pos: 3, text: '右下 4' }
    ];

    items.forEach((item) => {
      const favSourceType = item.channelId ? 'channel' : 'video';
      const favSourceId = item.channelId || item.videoId || '';
      const favorited = this._isFavorited(favSourceType, favSourceId);

      const card = document.createElement('article');
      card.className = 'search-card';

      const top = document.createElement('div');
      top.className = 'search-card-top';

      const thumb = document.createElement('img');
      thumb.className = 'search-card-thumb';
      thumb.src = item.thumbnailUrl;
      thumb.alt = item.channelTitle || item.title;
      thumb.loading = 'lazy';

      const meta = document.createElement('div');
      meta.className = 'search-card-meta';

      const headRow = document.createElement('div');
      headRow.className = 'search-card-head-row';

      const titleEl = document.createElement('div');
      titleEl.className = 'search-card-title';
      titleEl.textContent = item.title || item.channelTitle;
      titleEl.title = item.title || item.channelTitle;

      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = `btn-card-fav${favorited ? ' is-favorited' : ''}`;
      favBtn.textContent = favorited ? '★' : '☆';
      favBtn.title = favorited ? 'お気に入りから解除' : 'お気に入りチャンネル帳に登録';
      favBtn.setAttribute('aria-label', favBtn.title);
      favBtn.addEventListener('click', () => {
        this.toggleFavorite({
          sourceType: favSourceType,
          sourceId: favSourceId,
          title: item.channelTitle || item.title,
          description: item.description || '',
          thumbnailUrl: item.thumbnailUrl || ''
        });
      });

      headRow.appendChild(titleEl);
      headRow.appendChild(favBtn);
      meta.appendChild(headRow);

      if (item.isLiveResult && item.channelTitle && item.title !== item.channelTitle) {
        const chEl = document.createElement('div');
        chEl.className = 'search-card-channel';
        chEl.textContent = item.channelTitle;
        meta.appendChild(chEl);
      }

      const descEl = document.createElement('div');
      descEl.className = 'search-card-desc';
      descEl.textContent = item.description || '（説明なし）';
      descEl.title = item.description || '';
      meta.appendChild(descEl);

      const idEl = document.createElement('div');
      idEl.className = 'search-card-id';
      idEl.textContent = item.videoId
        ? `CH: ${item.channelId || '-'} / 動画: ${item.videoId}`
        : `チャンネルID: ${item.channelId}`;
      meta.appendChild(idEl);

      top.appendChild(thumb);
      top.appendChild(meta);

      const btnRow = document.createElement('div');
      btnRow.className = 'search-slot-buttons';

      posLabels.forEach(({ pos, text }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-assign-slot';
        btn.dataset.assignPos = String(pos);
        btn.textContent = text;
        btn.title = `${text} の枠に「${item.channelTitle}」をセット`;
        btn.addEventListener('click', () => {
          this.assignSearchResultToPosition(item, pos, text);
        });
        btnRow.appendChild(btn);
      });

      card.appendChild(top);
      card.appendChild(btnRow);
      listEl.appendChild(card);
    });
  }

  /**
   * お気に入りチャンネル帳一覧を描画（API通信ゼロで任意の枠へワンタップセット）
   */
  renderFavoritesList() {
    const favs = Array.isArray(this.state.favorites) ? this.state.favorites : [];
    this.dom.badgeFavCount.textContent = String(favs.length);

    const listEl = this.dom.favoritesList;
    listEl.innerHTML = '';

    if (favs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'search-empty-state';
      empty.textContent =
        'お気に入りはまだ登録されていません。「🔍 検索」タブのカードや、各枠のメニュー（⋯ → ☆）からワンタップで登録できます。';
      listEl.appendChild(empty);
      return;
    }

    const posLabels = [
      { pos: 0, text: '左上 1' },
      { pos: 1, text: '右上 2' },
      { pos: 2, text: '左下 3' },
      { pos: 3, text: '右下 4' }
    ];

    favs.forEach((fav) => {
      const card = document.createElement('article');
      card.className = 'search-card';

      const top = document.createElement('div');
      top.className = 'search-card-top';

      if (fav.thumbnailUrl) {
        const thumb = document.createElement('img');
        thumb.className = 'search-card-thumb';
        thumb.src = fav.thumbnailUrl;
        thumb.alt = fav.title;
        thumb.loading = 'lazy';
        top.appendChild(thumb);
      }

      const meta = document.createElement('div');
      meta.className = 'search-card-meta';

      const headRow = document.createElement('div');
      headRow.className = 'search-card-head-row';

      const titleEl = document.createElement('div');
      titleEl.className = 'search-card-title';
      titleEl.textContent = fav.title;
      titleEl.title = fav.title;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-card-fav is-favorited';
      removeBtn.textContent = '★';
      removeBtn.title = 'お気に入りから削除';
      removeBtn.addEventListener('click', () => {
        this.toggleFavorite(fav);
      });

      headRow.appendChild(titleEl);
      headRow.appendChild(removeBtn);
      meta.appendChild(headRow);

      if (fav.description) {
        const descEl = document.createElement('div');
        descEl.className = 'search-card-desc';
        descEl.textContent = fav.description;
        meta.appendChild(descEl);
      }

      const idEl = document.createElement('div');
      idEl.className = 'search-card-id';
      idEl.textContent =
        fav.sourceType === 'channel'
          ? `📡 CH ID: ${fav.sourceId}`
          : `🎬 動画ID: ${fav.sourceId}`;
      meta.appendChild(idEl);

      top.appendChild(meta);

      const btnRow = document.createElement('div');
      btnRow.className = 'search-slot-buttons';

      posLabels.forEach(({ pos, text }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-assign-slot';
        btn.dataset.assignPos = String(pos);
        btn.textContent = text;
        btn.title = `${text} の枠に「${fav.title}」をセット（API通信なし）`;
        btn.addEventListener('click', () => {
          this.assignDirectSourceToPosition(
            { sourceType: fav.sourceType, sourceId: fav.sourceId, title: fav.title },
            pos,
            text
          );
        });
        btnRow.appendChild(btn);
      });

      card.appendChild(top);
      card.appendChild(btnRow);
      listEl.appendChild(card);
    });
  }

  /**
   * 直近履歴一覧（最大25件）を描画する
   */
  renderHistoryList() {
    const items = Array.isArray(this.state.history) ? this.state.history : [];
    this.dom.badgeHistCount.textContent = String(items.length);

    const listEl = this.dom.historyList;
    listEl.innerHTML = '';

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'search-empty-state';
      empty.textContent =
        '再生履歴はまだありません。チャンネルや動画を枠にセットすると自動で最大25件まで記録されます。';
      listEl.appendChild(empty);
      return;
    }

    const posLabels = [
      { pos: 0, text: '左上 1' },
      { pos: 1, text: '右上 2' },
      { pos: 2, text: '左下 3' },
      { pos: 3, text: '右下 4' }
    ];

    items.forEach((entry) => {
      const favorited = this._isFavorited(entry.sourceType, entry.sourceId);

      const card = document.createElement('article');
      card.className = 'search-card';

      const meta = document.createElement('div');
      meta.className = 'search-card-meta';

      const headRow = document.createElement('div');
      headRow.className = 'search-card-head-row';

      const titleEl = document.createElement('div');
      titleEl.className = 'search-card-title';
      titleEl.textContent = entry.title;
      titleEl.title = entry.title;

      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = `btn-card-fav${favorited ? ' is-favorited' : ''}`;
      favBtn.textContent = favorited ? '★' : '☆';
      favBtn.title = favorited ? 'お気に入りから解除' : 'お気に入りチャンネル帳に登録';
      favBtn.addEventListener('click', () => {
        this.toggleFavorite({
          sourceType: entry.sourceType,
          sourceId: entry.sourceId,
          title: entry.title
        });
      });

      headRow.appendChild(titleEl);
      headRow.appendChild(favBtn);
      meta.appendChild(headRow);

      const usedTime = new Date(entry.usedAt);
      const timeStr = Number.isNaN(usedTime.getTime())
        ? ''
        : `${String(usedTime.getMonth() + 1).padStart(2, '0')}/${String(usedTime.getDate()).padStart(2, '0')} ${String(usedTime.getHours()).padStart(2, '0')}:${String(usedTime.getMinutes()).padStart(2, '0')}`;

      const idEl = document.createElement('div');
      idEl.className = 'search-card-id';
      idEl.textContent =
        entry.sourceType === 'channel'
          ? `📡 CH: ${entry.sourceId}${timeStr ? ` ・ ${timeStr}` : ''}`
          : `🎬 動画: ${entry.sourceId}${timeStr ? ` ・ ${timeStr}` : ''}`;
      meta.appendChild(idEl);

      const btnRow = document.createElement('div');
      btnRow.className = 'search-slot-buttons';

      posLabels.forEach(({ pos, text }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-assign-slot';
        btn.dataset.assignPos = String(pos);
        btn.textContent = text;
        btn.title = `${text} の枠に「${entry.title}」を復元セット`;
        btn.addEventListener('click', () => {
          this.assignDirectSourceToPosition(entry, pos, text);
        });
        btnRow.appendChild(btn);
      });

      card.appendChild(meta);
      card.appendChild(btnRow);
      listEl.appendChild(card);
    });
  }

  /**
   * 検索候補を画面上の指定ポジション（左上1〜右下4）の枠へセット
   */
  assignSearchResultToPosition(item, targetPos, posLabelText) {
    if (this.tablet?.isTouchLocked) return;

    let rawSourceValue = item.channelId;
    if (this.searchMode === 'live') {
      const checkedRadio = document.querySelector('input[name="live-insert-mode"]:checked');
      const preferVideo = checkedRadio && checkedRadio.value === 'video';
      if (preferVideo && item.videoId) {
        rawSourceValue = item.videoId;
      } else {
        rawSourceValue = item.channelId || item.videoId || '';
      }
    }

    if (!rawSourceValue) {
      this.showToast('有効なチャンネルIDまたは動画IDが取得できませんでした', { isError: true });
      return;
    }

    const sourceType = rawSourceValue.startsWith('UC') ? 'channel' : 'video';
    this.assignDirectSourceToPosition(
      {
        sourceType,
        sourceId: rawSourceValue,
        title: item.channelTitle || item.title || rawSourceValue
      },
      targetPos,
      posLabelText
    );
  }

  /**
   * お気に入り・履歴・検索から直接指定ポジションの枠へセットし、履歴＆現在プロジェクトへ自動反映する
   */
  assignDirectSourceToPosition({ sourceType, sourceId, title }, targetPos, posLabelText) {
    if (this.tablet?.isTouchLocked) return;

    const mappedSlotId = this.state.ui.slotPositions.indexOf(targetPos);
    const slotId = mappedSlotId !== -1 ? mappedSlotId : targetPos;

    const slot = this.state.slots[slotId];
    const cleanMemo = String(title || sourceId || '').trim().slice(0, 32);
    slot.memo = cleanMemo;
    this.dom.slots[slotId].urlInput.value = sourceId;

    this.applySlotInput(slotId, sourceId, { silentToast: true, historyTitle: cleanMemo });
    this._syncSlotToActiveProject(slotId);
    saveState(this.state);
    this.renderPresetModalList();

    const kindLabel = sourceType === 'channel' ? 'チャンネル最新ライブ' : '動画ID指定';
    this.showToast(`${posLabelText}（枠 ${slotId + 1}）に「${cleanMemo}」をセットしました（${kindLabel}）`);
  }

  /* ==========================================================================
     第2層：各枠オーバーレイ操作バー（4秒自動消去）＆各枠イベント登録
     ========================================================================== */

  openSlotOverlay(slotId) {
    if (this.tablet?.isTouchLocked || this.focusedSlotId !== null) return;
    const sDom = this.dom.slots[slotId];
    if (!sDom) return;
    sDom.root.classList.add('is-overlay-open');
    this._resetSlotOverlayTimer(slotId);
  }

  closeSlotOverlay(slotId) {
    if (this._slotOverlayTimers[slotId] !== null) {
      clearTimeout(this._slotOverlayTimers[slotId]);
      this._slotOverlayTimers[slotId] = null;
    }
    const sDom = this.dom.slots[slotId];
    if (sDom) {
      sDom.root.classList.remove('is-overlay-open');
    }
  }

  closeAllSlotOverlays() {
    for (let i = 0; i < 4; i += 1) {
      this.closeSlotOverlay(i);
    }
  }

  _resetSlotOverlayTimer(slotId) {
    if (this._slotOverlayTimers[slotId] !== null) {
      clearTimeout(this._slotOverlayTimers[slotId]);
      this._slotOverlayTimers[slotId] = null;
    }

    const sDom = this.dom.slots[slotId];
    if (!sDom || !sDom.root.classList.contains('is-overlay-open')) return;

    this._slotOverlayTimers[slotId] = window.setTimeout(() => {
      this._slotOverlayTimers[slotId] = null;
      const active = document.activeElement;
      const isTypingControl =
        active &&
        sDom.overlayPanel.contains(active) &&
        ((active.tagName === 'INPUT' && active.type !== 'range' && active.type !== 'button') ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT');

      if (isTypingControl) {
        this._resetSlotOverlayTimer(slotId);
        return;
      }
      this.closeSlotOverlay(slotId);
    }, SLOT_OVERLAY_AUTO_CLOSE_MS);
  }

  _bindSlotEvents(slotId) {
    const sDom = this.dom.slots[slotId];

    // 右上隅の半透明ハンドル（⋯）：タップで第2層オーバーレイ操作バーを展開
    sDom.overlayHandle.addEventListener('click', () => {
      if (sDom.root.classList.contains('is-overlay-open')) {
        this.closeSlotOverlay(slotId);
      } else {
        this.openSlotOverlay(slotId);
      }
    });

    // オーバーレイ操作バーの閉じるボタン
    sDom.overlayCloseBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.closeSlotOverlay(slotId);
    });

    // オーバーレイ内での操作ごとに4秒自動消去タイマーをリセット
    ['pointerdown', 'click', 'input', 'change', 'keydown'].forEach((evtName) => {
      sDom.overlayPanel.addEventListener(evtName, (ev) => {
        if (ev.target === sDom.overlayCloseBtn) return;
        if (sDom.root.classList.contains('is-overlay-open')) {
          this._resetSlotOverlayTimer(slotId);
        }
      });
    });

    // URL / 動画ID / チャンネルID 読み込みフォーム送信
    sDom.inputForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.applySlotInput(slotId, sDom.urlInput.value);
      sDom.urlInput.blur();
      this._resetSlotOverlayTimer(slotId);
    });

    // クリアボタン
    sDom.clearBtn.addEventListener('click', () => {
      this.clearSlot(slotId);
    });

    // 枠メモ編集ボタン
    sDom.memoBtn.addEventListener('click', () => {
      this.openMemoModal(slotId);
    });

    // お気に入り登録／解除ボタン（★）
    sDom.favBtn.addEventListener('click', () => {
      const slot = this.state.slots[slotId];
      if (!slot.sourceType || !slot.sourceId) {
        this.showToast(`枠 ${slotId + 1} に動画またはチャンネルを読み込んでからお気に入り登録してください`);
        return;
      }
      const defaultTitle =
        slot.memo ||
        (slot.sourceType === 'channel'
          ? `チャンネル (${slot.sourceId})`
          : `動画 (${slot.sourceId})`);
      this.toggleFavorite({
        sourceType: slot.sourceType,
        sourceId: slot.sourceId,
        title: defaultTitle
      });
    });

    // メイン枠との入れ替えボタン（DOM移動なし・CSS data-pos スワップのみ）
    sDom.swapBtn.addEventListener('click', () => {
      this.handleSlotSwapClick(slotId);
    });

    // 1画面フォーカス拡大ボタン
    sDom.focusBtn.addEventListener('click', () => {
      this.closeSlotOverlay(slotId);
      this.enterFocusMode(slotId);
    });

    // 選択枠のライブチャットを右端スライドパネルで表示（幅約320px）
    sDom.chatBtn.addEventListener('click', () => {
      this.closeSlotOverlay(slotId);
      this.openChatPanel(slotId);
    });

    // プレースホルダー内の「貼り付けて再生」
    sDom.pasteBtn.addEventListener('click', async () => {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        this.openSlotOverlay(slotId);
        sDom.urlInput.focus();
        this.showToast('入力欄にURLまたはIDを貼り付けてください');
        return;
      }
      try {
        const clipText = await navigator.clipboard.readText();
        if (!clipText || !clipText.trim()) {
          this.openSlotOverlay(slotId);
          sDom.urlInput.focus();
          this.showToast('クリップボードにテキストがありません');
          return;
        }
        sDom.urlInput.value = clipText.trim();
        this.applySlotInput(slotId, clipText.trim());
      } catch {
        this.openSlotOverlay(slotId);
        sDom.urlInput.focus();
        this.showToast('オーバーレイの入力欄に直接URLまたはIDを貼り付けてください');
      }
    });

    // プレースホルダー内の「検索・お気に入り」クイック導線
    sDom.openSearchQuick.addEventListener('click', () => {
      this.openSearchDrawer('search');
    });

    // 「この画面だけ（ソロ）」ボタン
    sDom.soloBtn.addEventListener('click', () => {
      this._quickMuteSnapshot = null;
      this.clearAudioDucking({ restore: true, notify: false });
      this.state.slots.forEach((slot, idx) => {
        if (idx === slotId) {
          slot.muted = false;
          if (slot.volume === 0) {
            slot.volume = slot.lastNonZeroVolume || 100;
          }
        } else {
          slot.muted = true;
        }
      });
      saveState(this.state);
      this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
      this.renderAllAudioUI();
    });

    // 「メイン聴き（音声ダッキング）」ボタン
    sDom.duckBtn.addEventListener('click', () => {
      this.toggleSlotDucking(slotId);
    });

    // 個別ON/OFFトグルボタン
    sDom.muteBtn.addEventListener('click', () => {
      this._quickMuteSnapshot = null;
      const slot = this.state.slots[slotId];
      const status = this.playerManager.getEntryStatus(slotId);

      if (status.autoplayAudioBlocked) {
        slot.muted = false;
        if (slot.volume === 0) {
          slot.volume = slot.lastNonZeroVolume || 100;
        }
      } else {
        slot.muted = !slot.muted;
        if (!slot.muted && slot.volume === 0) {
          slot.volume = slot.lastNonZeroVolume || 100;
        }
      }

      saveState(this.state);
      this.playerManager.syncSlotAudio(slotId, { fromUserAction: true });
      this.renderAllAudioUI();
    });

    // 音量スライダー (0〜100)
    sDom.volumeSlider.addEventListener('input', () => {
      this._quickMuteSnapshot = null;
      // ダッキング減衰対象枠を手動調整した場合は復元対象から外してユーザー操作を優先
      if (this._duckingOriginalVolumes?.has(slotId)) {
        this._duckingOriginalVolumes.delete(slotId);
      }

      const slot = this.state.slots[slotId];
      const vol = Math.min(100, Math.max(0, Math.round(Number(sDom.volumeSlider.value))));
      slot.volume = vol;

      if (vol > 0) {
        slot.lastNonZeroVolume = vol;
        slot.muted = false;
      } else {
        slot.muted = true;
      }

      scheduleSaveState(this.state, 150);
      this.playerManager.syncSlotAudio(slotId, { fromUserAction: true });
      this.renderAllAudioUI();
    });

    // エラーオーバーレイ内の手動「再読み込み」ボタン
    sDom.retryBtn.addEventListener('click', () => {
      this.monitor?.manualRecoverSlot(slotId);
    });

    // CM自動対策バッジ（復帰一時停止時はタップで手動復帰＆カウントリセット）
    sDom.adStatusBadge.addEventListener('click', () => {
      const info = this.monitor?.getSlotMonitorInfo(slotId);
      if (info && info.adStatus === 'paused') {
        this.monitor?.manualRecoverSlot(slotId);
      }
    });

    // 各枠のライブ定期最新化 対象ON/OFFトグル
    sDom.liveTargetBtn.addEventListener('click', () => {
      const slot = this.state.slots[slotId];
      slot.liveSyncTarget = !slot.liveSyncTarget;
      saveState(this.state);
      this.renderSlotMonitor(slotId);
      this.showToast(
        `枠 ${slotId + 1} のライブ自動最新化対象を ${slot.liveSyncTarget ? 'ON' : 'OFF'} にしました`
      );
    });

    // 各枠の個別「LIVE最新」ボタン
    sDom.liveSyncBtn.addEventListener('click', () => {
      this.monitor?.syncSingleSlotNow(slotId);
    });

    // 個別再生 / 一時停止トグル
    sDom.playToggleBtn.addEventListener('click', () => {
      const slot = this.state.slots[slotId];
      if (!slot.sourceType || !slot.sourceId) {
        sDom.urlInput.focus();
        this.showToast(`枠 ${slotId + 1} にURLまたはIDを入力してください`);
        return;
      }
      this.playerManager.togglePlaySlot(slotId);
    });

    // 個別再生速度セレクト
    sDom.rateSelect.addEventListener('change', () => {
      const rate = Number(sDom.rateSelect.value);
      if (!VALID_PLAYBACK_RATES.includes(rate)) return;

      this.state.slots[slotId].playbackRate = rate;

      const allSame = this.state.slots.every((s) => s.playbackRate === rate);
      if (allSame) {
        this.state.ui.playbackRateGlobal = rate;
      }

      saveState(this.state);
      this.playerManager.syncSlotPlaybackRate(slotId);
      this.renderPlaybackRatesUI();
    });
  }

  /* ==========================================================================
     枠入れ替え（CSS Grid data-pos 制御）
     ========================================================================== */

  handleSlotSwapClick(slotId) {
    const positions = this.state.ui.slotPositions;
    const currentPos = positions[slotId];

    if (this.swapSourceSlotId !== null) {
      const srcSlotId = this.swapSourceSlotId;
      this.swapSourceSlotId = null;

      if (srcSlotId === slotId) {
        this.renderSwapButtons();
        return;
      }

      this.swapSlotPositions(srcSlotId, slotId);
      this.showToast(`枠 ${srcSlotId + 1} と 枠 ${slotId + 1} の表示位置を入れ替えました`);
      return;
    }

    if (currentPos !== 0) {
      const mainSlotId = positions.indexOf(0);
      if (mainSlotId !== -1 && mainSlotId !== slotId) {
        this.swapSlotPositions(slotId, mainSlotId);
        this.showToast(`枠 ${slotId + 1} をメイン位置（左上）に入れ替えました`);
        return;
      }
    }

    this.swapSourceSlotId = slotId;
    this.renderSwapButtons();
    this.showToast('入れ替えたい枠のメニュー（⋯）から「ここへ入替」を押してください');
  }

  swapSlotPositions(slotA, slotB) {
    const positions = this.state.ui.slotPositions;
    const temp = positions[slotA];
    positions[slotA] = positions[slotB];
    positions[slotB] = temp;

    saveState(this.state);
    this.renderLayoutPositions();
  }

  /* ==========================================================================
     1画面フォーカス拡大＆復帰（自動ソロ復元・裏3画面自動一時停止）
     ========================================================================== */

  enterFocusMode(slotId) {
    if (this.focusedSlotId === slotId) return;

    this.swapSourceSlotId = null;
    this.closeAllSlotOverlays();

    if (this.focusedSlotId === null) {
      if (this.state.ui.focusAutoSolo) {
        this._focusSavedAudioSnapshot = this.state.slots.map((s) => ({
          muted: s.muted,
          volume: s.volume
        }));

        this.state.slots.forEach((s, idx) => {
          if (idx === slotId) {
            s.muted = false;
            if (s.volume === 0) {
              s.volume = s.lastNonZeroVolume || 100;
            }
          } else {
            s.muted = true;
          }
        });
        this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
      } else {
        this._focusSavedAudioSnapshot = null;
      }

      if (this.state.ui.focusAutoPauseOthers) {
        const pausedTargets = [];
        for (let idx = 0; idx < 4; idx += 1) {
          if (idx === slotId) continue;
          const st = this.playerManager.getEntryStatus(idx);
          if (st.activeId && st.isReady && (st.playerState === 1 || st.playerState === 3)) {
            pausedTargets.push(idx);
            this.playerManager.pauseSlot(idx);
          }
        }
        this._focusPausedSlotIds = pausedTargets;
      } else {
        this._focusPausedSlotIds = null;
      }

      window.history.pushState({ quadtubeFocus: true, slotId }, '');
      this._hasPushedFocusHistory = true;
    }

    this.focusedSlotId = slotId;
    this.renderFocusState();
    this.renderAllAudioUI();
  }

  exitFocusMode(options = {}) {
    if (this.focusedSlotId === null) return;

    this.focusedSlotId = null;

    if (this._focusSavedAudioSnapshot) {
      this._focusSavedAudioSnapshot.forEach((snap, idx) => {
        const slot = this.state.slots[idx];
        slot.muted = snap.muted;
        if (!slot.muted && slot.volume === 0) {
          slot.volume = snap.volume > 0 ? snap.volume : slot.lastNonZeroVolume || 100;
        }
      });
      this._focusSavedAudioSnapshot = null;
      saveState(this.state);
      this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
    }

    if (Array.isArray(this._focusPausedSlotIds)) {
      this._focusPausedSlotIds.forEach((idx) => {
        this.playerManager.playSlot(idx);
      });
      this._focusPausedSlotIds = null;
    }

    this.renderFocusState();
    this.renderAllAudioUI();

    if (options.fromPopState) {
      this._hasPushedFocusHistory = false;
    } else if (this._hasPushedFocusHistory) {
      this._hasPushedFocusHistory = false;
      window.history.back();
    }
  }

  /* ==========================================================================
     プロジェクト適用・編集・JSON移行
     ========================================================================== */

  applyPreset(presetId) {
    if (this.tablet?.isTouchLocked) return;

    const preset = this.state.presets.find((p) => p.id === presetId);
    if (!preset) return;

    if (this.focusedSlotId !== null) {
      this.exitFocusMode();
    }

    this._quickMuteSnapshot = null;
    this.clearAudioDucking({ restore: true, notify: false });
    this.monitor?.notifyPresetSwitched();

    this.state.activePresetId = preset.id;

    if (preset.layoutMode === 'grid-2x2' || preset.layoutMode === 'main-sub') {
      this.state.ui.layoutMode = preset.layoutMode;
    }

    if (preset.audioMode === 'all-mute') {
      this.state.slots.forEach((s) => {
        s.muted = true;
      });
    } else if (preset.audioMode === 'all-on') {
      this.state.slots.forEach((s) => {
        s.muted = false;
        if (s.volume === 0) {
          s.volume = s.lastNonZeroVolume || 100;
        }
      });
    } else if (preset.audioMode === 'top-left-solo') {
      const mainPosIdx = this.state.ui.slotPositions.indexOf(0);
      const targetSoloSlot = mainPosIdx !== -1 ? mainPosIdx : 0;

      this.state.slots.forEach((s, idx) => {
        if (idx === targetSoloSlot) {
          s.muted = false;
          if (s.volume === 0) {
            s.volume = s.lastNonZeroVolume || 100;
          }
        } else {
          s.muted = true;
        }
      });
    }

    for (let i = 0; i < 4; i += 1) {
      const pSlot = preset.slots[i] || { rawInput: '', memo: '' };
      const slot = this.state.slots[i];
      slot.memo = pSlot.memo || '';

      const parsed = parseYouTubeInput(pSlot.rawInput);
      const sourceChanged =
        parsed.type === 'video' || parsed.type === 'channel'
          ? slot.sourceType !== parsed.type || slot.sourceId !== parsed.id
          : Boolean(slot.sourceId);

      if (sourceChanged) {
        this.monitor?.resetSlotMonitor(i);
      }

      if (parsed.type === 'video' || parsed.type === 'channel') {
        slot.rawInput = parsed.raw;
        slot.sourceType = parsed.type;
        slot.sourceId = parsed.id;
        this.dom.slots[i].urlInput.value = parsed.raw;
        this.playerManager.loadSlotSource(i, parsed.type, parsed.id, {
          fromUserAction: true
        });
      } else {
        slot.rawInput = '';
        slot.sourceType = null;
        slot.sourceId = null;
        this.dom.slots[i].urlInput.value = '';
        this.playerManager.destroySlot(i);
      }
    }

    this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
    saveState(this.state);
    this.renderAll();
    if (this.chatPanelSlotId !== null) {
      this._chatForceVodLoad = false;
      this._renderChatPanelContent();
    }
    this.showToast(`プロジェクト「${preset.icon || '📺'} ${preset.name}」に切り替えました`);
  }

  _syncSlotToActiveProject(slotId) {
    if (!this.state.activePresetId) return;
    const activeProject = this.state.presets.find((p) => p.id === this.state.activePresetId);
    if (!activeProject || !Array.isArray(activeProject.slots)) return;

    const slot = this.state.slots[slotId];
    if (!slot) return;
    activeProject.slots[slotId] = {
      rawInput: slot.rawInput || '',
      memo: slot.memo || ''
    };
  }

  openMemoModal(slotId) {
    this.editingMemoSlotId = slotId;
    this.dom.memoTargetDesc.textContent = `枠 ${slotId + 1} に表示するラベル（配信者名・視点名など）を入力してください。`;
    this.dom.inputSlotMemo.value = this.state.slots[slotId].memo || '';
    this.dom.memoModal.classList.add('is-open');
    window.setTimeout(() => this.dom.inputSlotMemo.focus(), 30);
  }

  closeMemoModal() {
    this.editingMemoSlotId = null;
    this.dom.memoModal.classList.remove('is-open');
  }

  renderApiKeySettingsUI() {
    const key = loadYouTubeApiKey();
    this.dom.inputYtApiKey.value = key;
    const configured = Boolean(key);
    this.dom.apikeyStatusBadge.textContent = configured
      ? '設定済み（API検索有効）'
      : '未設定（ローカル辞書）';
    this.dom.apikeyStatusBadge.classList.toggle('is-configured', configured);
  }

  openPresetEditPanel(presetId) {
    const preset = this.state.presets.find((p) => p.id === presetId);
    if (!preset) return;

    this.editingPresetId = preset.id;
    this.dom.presetEditHeading.textContent = `✎ 「${preset.icon || '📺'} ${preset.name}」の編集`;
    this.dom.editPresetIcon.value = sanitizeProjectIcon(preset.icon, '📺');
    this.dom.editPresetColor.value = sanitizeAccentColor(preset.accentColor, '#38bdf8');
    this.dom.editPresetName.value = preset.name;
    this.dom.editPresetAudioMode.value = preset.audioMode;
    this.dom.editPresetLayoutMode.value = sanitizeLayoutMode(preset.layoutMode);

    for (let i = 0; i < 4; i += 1) {
      const s = preset.slots[i] || { rawInput: '', memo: '' };
      this.dom.editSlotUrls[i].value = s.rawInput || '';
      this.dom.editSlotMemos[i].value = s.memo || '';
    }

    this.dom.presetEditSection.classList.add('is-open');
    this.dom.editPresetName.focus();
  }

  closePresetEditPanel() {
    this.editingPresetId = null;
    this.dom.presetEditSection.classList.remove('is-open');
  }

  movePresetOrder(index, delta) {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= this.state.presets.length) return;

    const list = this.state.presets;
    const temp = list[index];
    list[index] = list[nextIndex];
    list[nextIndex] = temp;

    saveState(this.state);
    this.renderPresetChips();
    this.renderPresetModalList();
  }

  deletePreset(presetId) {
    const idx = this.state.presets.findIndex((p) => p.id === presetId);
    if (idx === -1) return;

    const removed = this.state.presets[idx];
    this.state.presets.splice(idx, 1);

    if (this.state.activePresetId === presetId) {
      this.state.activePresetId = null;
    }
    if (this.editingPresetId === presetId) {
      this.closePresetEditPanel();
    }

    saveState(this.state);
    this.renderPresetChips();
    this.renderPresetModalList();
    this.showToast(`プロジェクト「${removed.name}」を削除しました`);
  }

  _handleImportPresetsJson(mode) {
    try {
      const bundle = parseImportedBundleJson(this.dom.textareaPresetsJson.value);

      if (mode === 'replace') {
        if (bundle.projects.length > 0) {
          this.state.presets = bundle.projects;
          this.state.activePresetId = null;
        }
        this.state.favorites = bundle.favorites
          .map((f) => sanitizeFavoriteItem(f))
          .filter(Boolean);
      } else {
        if (bundle.projects.length > 0) {
          this.state.presets = mergePresets(this.state.presets, bundle.projects);
        }
        const existingFavKeys = new Set(
          this.state.favorites.map((f) => `${f.sourceType}:${f.sourceId}`)
        );
        bundle.favorites.forEach((rawFav) => {
          const item = sanitizeFavoriteItem(rawFav);
          if (!item) return;
          const key = `${item.sourceType}:${item.sourceId}`;
          if (!existingFavKeys.has(key)) {
            existingFavKeys.add(key);
            this.state.favorites.push(item);
          }
        });
      }

      this.closePresetEditPanel();
      saveState(this.state);
      this.renderPresetChips();
      this.renderPresetModalList();
      this.renderFavoritesList();
      for (let i = 0; i < 4; i += 1) {
        this._renderSlotFavoriteButton(i);
      }

      const actionLabel = mode === 'replace' ? '全置換でインポート' : '追加（マージ）';
      this.showToast(
        `プロジェクト ${bundle.projects.length} 件・お気に入り ${bundle.favorites.length} 件を${actionLabel}しました`
      );
    } catch (err) {
      this.showToast(err.message || 'JSONのインポートに失敗しました', { isError: true });
    }
  }

  /* ==========================================================================
     スロット単体のURL読込・クリア
     ========================================================================== */

  applySlotInput(slotId, rawValue, options = {}) {
    const parsed = parseYouTubeInput(rawValue);
    const slot = this.state.slots[slotId];

    if (parsed.type === 'empty') {
      this.clearSlot(slotId);
      return;
    }

    if (parsed.type === 'error') {
      this.showToast(`枠 ${slotId + 1}: ${parsed.message}`, { isError: true });
      this.dom.slots[slotId].urlInput.focus();
      return;
    }

    const sourceChanged = slot.sourceType !== parsed.type || slot.sourceId !== parsed.id;
    slot.rawInput = parsed.raw;
    slot.sourceType = parsed.type;
    slot.sourceId = parsed.id;
    this._syncSlotToActiveProject(slotId);

    // 直近履歴へ自動記録（同一IDは先頭へ移動、最大25件）
    const historyTitle =
      options.historyTitle ||
      slot.memo ||
      (parsed.type === 'channel' ? `CH: ${parsed.id}` : `動画: ${parsed.id}`);
    recordHistoryEntry(this.state, {
      sourceType: parsed.type,
      sourceId: parsed.id,
      title: historyTitle
    });

    saveState(this.state);

    if (sourceChanged) {
      this.monitor?.resetSlotMonitor(slotId);
    }

    this.playerManager.loadSlotSource(slotId, parsed.type, parsed.id, {
      fromUserAction: true
    });
    this.renderSlot(slotId);
    this.renderAllAudioUI();
    this.renderHistoryList();
    if (this.chatPanelSlotId === slotId) {
      this._chatForceVodLoad = false;
      this._renderChatPanelContent();
    }

    if (!options.silentToast) {
      const label =
        parsed.type === 'channel'
          ? `枠 ${slotId + 1} にチャンネル最新ライブ（${parsed.id}）を設定しました`
          : `枠 ${slotId + 1} に動画（${parsed.id}）を読み込みました`;
      this.showToast(label);
    }
  }

  clearSlot(slotId) {
    const slot = this.state.slots[slotId];
    const hadSource = Boolean(slot.sourceId || slot.rawInput);

    slot.rawInput = '';
    slot.sourceType = null;
    slot.sourceId = null;
    this._syncSlotToActiveProject(slotId);
    saveState(this.state);

    this.dom.slots[slotId].urlInput.value = '';
    this.monitor?.resetSlotMonitor(slotId);
    this.playerManager.destroySlot(slotId);
    this.renderSlot(slotId);
    this.renderAllAudioUI();
    if (this.chatPanelSlotId === slotId) {
      this._chatForceVodLoad = false;
      this._renderChatPanelContent();
    }

    if (hadSource) {
      this.showToast(`枠 ${slotId + 1} をクリアしました`);
    }
  }

  /* ==========================================================================
     描画メソッド群
     ========================================================================== */

  renderAll() {
    this.renderTopBarState();
    this.renderLayoutMode();
    this.renderLayoutPositions();
    this.renderFocusOptionToggles();
    this.renderLiveSyncGlobalUI();
    this.renderAdGuardGlobalUI();
    this.renderDuckingSettingUI();
    this.renderNightDimmerUI();
    this.renderMiniClockUI();
    this.renderPresetChips();
    this.renderFavoritesList();
    this.renderHistoryList();
    this.renderFocusState();
    this.renderTabletUI();
    this.renderNetworkStatus({
      online: this.monitor ? this.monitor.isOnline : navigator.onLine !== false,
      recovering: this.monitor ? this.monitor.networkRecovering : false
    });

    for (let i = 0; i < 4; i += 1) {
      this.dom.slots[i].urlInput.value = this.state.slots[i].rawInput || '';
      this.renderSlot(i);
      this.renderSlotMonitor(i);
    }
    this.renderAllAudioUI();
    this.renderPlaybackRatesUI();
  }

  renderTopBarState() {
    const collapsed = Boolean(this.state.ui.topBarCollapsed);
    const autoHidden = Boolean(this.tablet?.controlsAutoHidden && !this.tablet?.isTouchLocked);
    const isHidden = collapsed || autoHidden;

    this.dom.topBar.classList.toggle('is-collapsed', collapsed);
    this.dom.appShell.classList.toggle('is-topbar-hidden', isHidden);
    this.dom.btnTopbarPulltab.setAttribute('aria-expanded', String(!isHidden));
    this.dom.iconPulltab.textContent = isHidden ? '▼' : '▲';
    this.dom.btnTopbarPulltab.title = isHidden
      ? 'タップしてトップバーを再表示'
      : 'タップしてトップバーを折りたたむ（映像最大化）';

    this.dom.btnCollapseTopbar.textContent = collapsed
      ? '▼ 極細トップバーを再表示する'
      : '▲ 極細トップバーを折りたたむ（映像最大化）';
  }

  renderDuckingSettingUI() {
    const level = Math.min(40, Math.max(15, Number(this.state.ui.duckingLevel) || 25));
    if (document.activeElement !== this.dom.sliderDuckingLevel) {
      this.dom.sliderDuckingLevel.value = String(level);
    }
    this.dom.valueDuckingLevel.textContent = `${level}%`;
  }

  renderNetworkStatus({ online, recovering }) {
    const badge = this.dom.networkOfflineBadge;
    const statusText = this.dom.networkStatusText;

    if (!online) {
      badge.classList.add('is-visible');
      badge.classList.remove('is-recovering');
      badge.textContent = '📡 オフライン';
      if (statusText) {
        statusText.textContent =
          '🌐 回線状態: オフライン（復帰検知から3秒待機後に異常枠を自動リカバリします）';
      }
    } else if (recovering) {
      badge.classList.add('is-visible', 'is-recovering');
      badge.textContent = '🔄 回線復帰：再同期中...';
      if (statusText) {
        statusText.textContent = '🌐 回線状態: オンライン復帰検知 — 異常枠を順次再同期中...';
      }
    } else {
      badge.classList.remove('is-visible', 'is-recovering');
      if (statusText) {
        statusText.textContent = '🌐 回線状態: オンライン（Wi-Fi復帰時は3秒待機後に自動リカバリ）';
      }
    }
  }

  renderLayoutMode() {
    const isMainSub = this.state.ui.layoutMode === 'main-sub';
    this.dom.playerGrid.classList.toggle('layout-2x2', !isMainSub);
    this.dom.playerGrid.classList.toggle('layout-main-sub', isMainSub);

    this.dom.layoutButtons.forEach((btn) => {
      const active = btn.dataset.layout === (isMainSub ? 'main-sub' : 'grid-2x2');
      btn.classList.toggle('is-active', active);
    });
  }

  renderLayoutPositions() {
    const positions = this.state.ui.slotPositions;
    for (let i = 0; i < 4; i += 1) {
      const pos = typeof positions[i] === 'number' ? positions[i] : i;
      this.dom.slots[i].root.dataset.pos = String(pos);
    }
    this.renderSwapButtons();
  }

  renderSwapButtons() {
    const positions = this.state.ui.slotPositions;
    for (let i = 0; i < 4; i += 1) {
      const sDom = this.dom.slots[i];
      const pos = positions[i];
      const isMain = pos === 0;
      const isSource = this.swapSourceSlotId === i;
      const isTarget = this.swapSourceSlotId !== null && this.swapSourceSlotId !== i;

      sDom.swapBtn.classList.toggle('is-main-pos', isMain && this.swapSourceSlotId === null);
      sDom.swapBtn.classList.toggle('is-swap-source', isSource);
      sDom.swapBtn.classList.toggle('is-swap-target', isTarget);

      if (isSource) {
        sDom.swapIcon.textContent = '✕';
        sDom.swapLabel.textContent = '選択中';
        sDom.swapBtn.title = '入れ替えをキャンセル';
      } else if (isTarget) {
        sDom.swapIcon.textContent = '⇄';
        sDom.swapLabel.textContent = 'ここへ入替';
        sDom.swapBtn.title = `枠 ${this.swapSourceSlotId + 1} と位置を入れ替える`;
      } else if (isMain) {
        sDom.swapIcon.textContent = '★';
        sDom.swapLabel.textContent = 'メイン';
        sDom.swapBtn.title = '現在メイン位置（左上）です。タップで他の枠と入れ替えできます';
      } else {
        sDom.swapIcon.textContent = '⇄';
        sDom.swapLabel.textContent = 'メインへ';
        sDom.swapBtn.title = 'メイン枠（左上）と位置を入れ替える';
      }
    }
  }

  renderFocusOptionToggles() {
    const soloOn = Boolean(this.state.ui.focusAutoSolo);
    const pauseOn = Boolean(this.state.ui.focusAutoPauseOthers);

    this.dom.btnToggleFocusSolo.classList.toggle('is-on', soloOn);
    this.dom.btnToggleFocusSolo.setAttribute('aria-pressed', String(soloOn));
    this.dom.stateFocusSolo.textContent = soloOn ? 'ON' : 'OFF';

    this.dom.btnToggleFocusPause.classList.toggle('is-on', pauseOn);
    this.dom.btnToggleFocusPause.setAttribute('aria-pressed', String(pauseOn));
    this.dom.stateFocusPause.textContent = pauseOn ? 'ON' : 'OFF';
  }

  renderLiveSyncGlobalUI() {
    const enabled = Boolean(this.state.liveSync?.enabled);
    const interval = Number(this.state.liveSync?.intervalMinutes) || 10;

    this.dom.btnToggleLiveSync.classList.toggle('is-on', enabled);
    this.dom.btnToggleLiveSync.setAttribute('aria-pressed', String(enabled));
    this.dom.stateLiveSync.textContent = enabled ? 'ON' : 'OFF';
    this.dom.selectLiveInterval.value = String(interval);
  }

  renderAdGuardGlobalUI() {
    const enabled = Boolean(this.state.adGuard?.enabled);
    const mode = this.state.adGuard?.mode === 'force-reload' ? 'force-reload' : 'mute-first';

    this.dom.btnToggleAdGuard.classList.toggle('is-on', enabled);
    this.dom.btnToggleAdGuard.setAttribute('aria-pressed', String(enabled));
    this.dom.stateAdGuard.textContent = enabled ? 'ON' : 'OFF';
    if (this.dom.selectAdGuardMode.value !== mode) {
      this.dom.selectAdGuardMode.value = mode;
    }
  }

  renderTabletUI(providedStatus = null) {
    const status =
      providedStatus ||
      (this.tablet
        ? this.tablet.getStatus()
        : {
            wakeLockSupported: false,
            wakeLockEnabled: Boolean(this.state.ui.wakeLockEnabled),
            wakeLockStatus: 'off',
            autoHideControls: Boolean(this.state.ui.autoHideControls),
            autoHideDelaySec: Number(this.state.ui.autoHideDelaySec) || 5,
            controlsAutoHidden: false,
            isTouchLocked: false,
            sleepTimerActive: false,
            sleepTimerSelectedMinutes: 0,
            sleepTimerRemainingText: ''
          });

    // 1. Screen Wake Lock
    const wlBtn = this.dom.btnToggleWakeLock;
    wlBtn.classList.toggle('is-unsupported', !status.wakeLockSupported);
    if (!status.wakeLockSupported) {
      wlBtn.classList.remove('is-on');
      wlBtn.setAttribute('aria-pressed', 'false');
      this.dom.stateWakeLock.textContent = '未対応';
    } else if (status.wakeLockEnabled) {
      wlBtn.classList.add('is-on');
      wlBtn.setAttribute('aria-pressed', 'true');
      this.dom.stateWakeLock.textContent = status.wakeLockStatus === 'active' ? 'ON' : 'ON(待機)';
    } else {
      wlBtn.classList.remove('is-on');
      wlBtn.setAttribute('aria-pressed', 'false');
      this.dom.stateWakeLock.textContent = 'OFF';
    }

    // 2. コントロールバー自動非表示
    this.dom.btnToggleAutoHide.classList.toggle('is-on', status.autoHideControls);
    this.dom.btnToggleAutoHide.setAttribute('aria-pressed', String(status.autoHideControls));
    this.dom.stateAutoHide.textContent = status.autoHideControls ? 'ON' : 'OFF';

    const showAutoHidden = Boolean(status.controlsAutoHidden && !status.isTouchLocked);
    this.dom.appShell.classList.toggle('is-controls-hidden', showAutoHidden);
    this.renderTopBarState();

    // 3. 誤タップ防止ロック
    this.dom.touchLockOverlay.classList.toggle('is-active', status.isTouchLocked);
    if (!status.isTouchLocked) {
      this.dom.unlockProgressFill.style.transform = 'scaleX(0)';
      this.dom.unlockBtnLabel.textContent = '2秒長押しで解除';
    }

    // 4. スリープタイマー残り時間
    const expectedValue = status.sleepTimerActive
      ? String(status.sleepTimerSelectedMinutes)
      : '0';
    if (this.dom.selectSleepTimer.value !== expectedValue) {
      this.dom.selectSleepTimer.value = expectedValue;
    }

    const remaining = status.sleepTimerRemainingText;
    this.dom.sleepTimerCountdown.classList.toggle('is-visible', status.sleepTimerActive);
    this.dom.sleepTimerCountdown.textContent = status.sleepTimerActive ? `残り ${remaining}` : '';

    this.dom.sleepFloatingBadge.classList.toggle('is-visible', status.sleepTimerActive);
    this.dom.sleepFloatingBadge.textContent = status.sleepTimerActive ? `🌙 ${remaining}` : '';
  }

  handleSleepTimerExpiredUI() {
    this._quickMuteSnapshot = null;
    this.clearAudioDucking({ restore: true, notify: false });
    this.dom.selectSleepTimer.value = '0';
    this.dom.sleepExpiredBanner.classList.add('is-visible');
    this.renderAll();
    this.showToast('スリープタイマーにより全4画面を停止・全ミュートしました');
  }

  renderSlotMonitor(slotId) {
    const slot = this.state.slots[slotId];
    const sDom = this.dom.slots[slotId];
    if (!slot || !sDom) return;

    const hasSource = Boolean(slot.sourceType && slot.sourceId);
    const info = this.monitor
      ? this.monitor.getSlotMonitorInfo(slotId)
      : {
          kind: hasSource ? (slot.sourceType === 'channel' ? 'live' : 'vod') : 'none',
          delaySec: null,
          lastSyncAt: 0,
          isRecovering: false,
          recoveryStatusText: ''
        };

    sDom.root.dataset.liveKind = info.kind;
    sDom.root.dataset.adStatus = info.adStatus || 'none';
    sDom.root.dataset.adRecoveryTotal = String(info.adRecoveryCountTotal || 0);
    if (info.lastSyncAt > 0) {
      sDom.root.dataset.lastLiveSyncAt = String(info.lastSyncAt);
    } else {
      delete sDom.root.dataset.lastLiveSyncAt;
    }

    const badge = sDom.delayBadge;
    badge.classList.remove('is-hidden', 'is-vod', 'is-live-fresh', 'is-live', 'is-delayed');

    if (!hasSource || info.kind === 'none') {
      badge.classList.add('is-hidden');
      badge.textContent = '--';
    } else if (info.kind === 'vod') {
      badge.classList.add('is-vod');
      badge.textContent = 'VOD';
      badge.title = '通常動画（アーカイブ）と判定：誤シーク防止のため自動最新化の対象外です';
    } else if (typeof info.delaySec === 'number' && info.delaySec >= 15) {
      badge.classList.add('is-delayed');
      badge.textContent = `-${info.delaySec}s`;
      badge.title = `ライブ配信：最新位置から約 ${info.delaySec} 秒遅延しています`;
    } else if (typeof info.delaySec === 'number' && info.delaySec > 3) {
      badge.classList.add('is-live');
      badge.textContent = `-${info.delaySec}s`;
      badge.title = `ライブ配信：最新位置から約 ${info.delaySec} 秒遅延しています`;
    } else {
      badge.classList.add('is-live-fresh');
      badge.textContent = 'LIVE';
      badge.title = 'ライブ配信（最新位置付近で再生中）';
    }

    const targetOn = Boolean(slot.liveSyncTarget);
    sDom.liveTargetBtn.classList.toggle('is-on', targetOn);
    sDom.liveTargetBtn.setAttribute('aria-pressed', String(targetOn));
    sDom.liveTargetBtn.textContent = targetOn ? '自動ON' : '自動OFF';
    sDom.liveTargetBtn.disabled = !hasSource;

    sDom.liveSyncBtn.disabled = !hasSource;
    sDom.liveSyncBtn.classList.toggle('is-vod-muted', hasSource && info.kind === 'vod');

    if (info.isRecovering && info.recoveryStatusText) {
      sDom.recoveryBadge.textContent = `🔄 ${info.recoveryStatusText}`;
      sDom.recoveryBadge.classList.add('is-visible');
    } else {
      sDom.recoveryBadge.textContent = '';
      sDom.recoveryBadge.classList.remove('is-visible');
    }

    const adBadge = sDom.adStatusBadge;
    adBadge.classList.remove(
      'is-visible',
      'is-cm-muted',
      'is-recovering',
      'is-cooldown',
      'is-paused'
    );
    const adStatus = info.adStatus || 'none';
    if (hasSource && adStatus !== 'none' && info.adStatusLabel) {
      adBadge.classList.add('is-visible');
      if (adStatus === 'cm-muted') {
        adBadge.classList.add('is-cm-muted');
        adBadge.textContent = `🔇 ${info.adStatusLabel}`;
        adBadge.title = `CM検知中（${info.adReason || '広告推測'}）：一時ミュートしています`;
      } else if (adStatus === 'recovering') {
        adBadge.classList.add('is-recovering');
        adBadge.textContent = `🔄 ${info.adStatusLabel}`;
        adBadge.title = 'CM検知により元のチャンネル／動画へ自動復帰しています';
      } else if (adStatus === 'cooldown') {
        adBadge.classList.add('is-cooldown');
        adBadge.textContent = `⏳ ${info.adStatusLabel}`;
        adBadge.title = '60秒クールダウン中のため自動復帰を抑止し、一時ミュートのみ継続しています';
      } else if (adStatus === 'paused') {
        adBadge.classList.add('is-paused');
        adBadge.textContent = `⚠ ${info.adStatusLabel}`;
        adBadge.title =
          '5分以内に2回の自動復帰が発動したため一時停止しています。タップで手動復帰＆カウントリセット';
      }
    } else {
      adBadge.textContent = '';
      adBadge.title = '';
    }
  }

  renderFocusState() {
    const hasFocus = this.focusedSlotId !== null;
    this.dom.appShell.classList.toggle('has-focused-slot', hasFocus);
    this.dom.playerGrid.classList.toggle('has-focused-slot', hasFocus);

    for (let i = 0; i < 4; i += 1) {
      this.dom.slots[i].root.classList.toggle('is-focused', this.focusedSlotId === i);
    }

    this.dom.focusOverlayBar.classList.toggle('is-visible', hasFocus);

    if (hasFocus) {
      const slot = this.state.slots[this.focusedSlotId];
      const memoPart = slot.memo ? `（${slot.memo}）` : '';
      this.dom.focusSlotLabel.textContent = `枠 ${this.focusedSlotId + 1}${memoPart} を拡大中`;
      this._renderFocusOverlayAudio();
    }
  }

  _renderFocusOverlayAudio() {
    if (this.focusedSlotId === null) return;
    const slot = this.state.slots[this.focusedSlotId];
    const status = this.playerManager.getEntryStatus(this.focusedSlotId);
    const isUnmuted =
      !slot.muted && slot.volume > 0 && !status.autoplayAudioBlocked && !status.cmTempMuted;

    this.dom.btnFocusMute.classList.toggle('is-unmuted', isUnmuted);
    this.dom.focusMuteIcon.textContent = isUnmuted ? '🔊' : '🔇';
    this.dom.focusMuteText.textContent = status.cmTempMuted
      ? 'CMミュート'
      : isUnmuted
        ? '音声ON'
        : 'ミュート';

    if (document.activeElement !== this.dom.sliderFocusVolume) {
      this.dom.sliderFocusVolume.value = String(slot.volume);
    }
    this.dom.valueFocusVolume.textContent = String(slot.volume);
  }

  renderPresetChips() {
    const container = this.dom.presetChipsList;
    container.innerHTML = '';

    if (!this.state.presets.length) {
      const hint = document.createElement('span');
      hint.className = 'preset-empty-hint';
      hint.textContent = 'プロジェクト未登録（☰ → 管理・設定から作成できます）';
      container.appendChild(hint);
      return;
    }

    this.state.presets.forEach((preset) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isActive = this.state.activePresetId === preset.id;
      chip.className = `preset-chip${isActive ? ' is-active' : ''}`;
      chip.dataset.presetId = preset.id;
      chip.style.setProperty(
        '--project-accent',
        sanitizeAccentColor(preset.accentColor, '#38bdf8')
      );
      chip.setAttribute('aria-pressed', String(isActive));

      const audioLabel = AUDIO_MODE_LABELS[preset.audioMode] || '音声維持';
      const layoutLabel = LAYOUT_MODE_LABELS[preset.layoutMode] || 'レイアウト維持';
      chip.title = `プロジェクト「${preset.name}」に切り替え（${audioLabel} / ${layoutLabel}）`;

      const iconSpan = document.createElement('span');
      iconSpan.className = 'project-chip-icon';
      iconSpan.setAttribute('aria-hidden', 'true');
      iconSpan.textContent = sanitizeProjectIcon(preset.icon, '📺');

      const nameSpan = document.createElement('span');
      nameSpan.textContent = preset.name;

      chip.appendChild(iconSpan);
      chip.appendChild(nameSpan);

      chip.addEventListener('click', () => {
        this.applyPreset(preset.id);
      });

      container.appendChild(chip);
    });
  }

  renderPresetModalList() {
    const listEl = this.dom.presetModalList;
    listEl.innerHTML = '';

    if (!this.state.presets.length) {
      const empty = document.createElement('div');
      empty.className = 'search-empty-state';
      empty.textContent =
        '登録されているプロジェクトはありません。上のフォームから新規作成するか、JSONを貼り付けてインポートしてください。';
      listEl.appendChild(empty);
      return;
    }

    const total = this.state.presets.length;
    this.state.presets.forEach((preset, idx) => {
      const card = document.createElement('div');
      card.className = `preset-item-card${this.state.activePresetId === preset.id ? ' is-active' : ''}`;

      const left = document.createElement('div');
      left.className = 'preset-item-left';

      const orderBtns = document.createElement('div');
      orderBtns.className = 'preset-order-btns';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn-order';
      upBtn.textContent = '▲';
      upBtn.title = '上へ移動';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => this.movePresetOrder(idx, -1));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn-order';
      downBtn.textContent = '▼';
      downBtn.title = '下へ移動';
      downBtn.disabled = idx === total - 1;
      downBtn.addEventListener('click', () => this.movePresetOrder(idx, 1));

      orderBtns.appendChild(upBtn);
      orderBtns.appendChild(downBtn);

      const info = document.createElement('div');
      info.className = 'preset-item-info';

      const titleRow = document.createElement('div');
      titleRow.className = 'preset-item-title-row';

      const colorDot = document.createElement('span');
      colorDot.className = 'project-color-dot';
      colorDot.style.backgroundColor = sanitizeAccentColor(preset.accentColor, '#38bdf8');

      const nameEl = document.createElement('span');
      nameEl.className = 'preset-item-name';
      nameEl.textContent = `${sanitizeProjectIcon(preset.icon, '📺')} ${preset.name}`;

      const audioBadgeEl = document.createElement('span');
      audioBadgeEl.className = 'preset-item-badge';
      audioBadgeEl.textContent = AUDIO_MODE_LABELS[preset.audioMode] || '音声維持';

      const layoutBadgeEl = document.createElement('span');
      layoutBadgeEl.className = 'preset-item-badge';
      layoutBadgeEl.textContent = LAYOUT_MODE_LABELS[preset.layoutMode] || 'レイアウト維持';

      titleRow.appendChild(colorDot);
      titleRow.appendChild(nameEl);
      titleRow.appendChild(audioBadgeEl);
      titleRow.appendChild(layoutBadgeEl);

      const filledParts = preset.slots
        .map((s, sIdx) => {
          if (!s.rawInput && !s.memo) return null;
          const label = s.memo || s.rawInput;
          return `枠${sIdx + 1}: ${label}`;
        })
        .filter(Boolean);

      const summaryEl = document.createElement('div');
      summaryEl.className = 'preset-item-summary';
      summaryEl.textContent = filledParts.length
        ? filledParts.join(' ／ ')
        : '（4枠すべて空欄）';

      info.appendChild(titleRow);
      info.appendChild(summaryEl);

      left.appendChild(orderBtns);
      left.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'preset-item-actions';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'btn btn-sm btn-primary';
      applyBtn.textContent = '▶ 読込';
      applyBtn.addEventListener('click', () => {
        this.applyPreset(preset.id);
        this.closeControlDrawer();
      });

      const overwriteBtn = document.createElement('button');
      overwriteBtn.type = 'button';
      overwriteBtn.className = 'btn btn-sm';
      overwriteBtn.textContent = '🔄 上書き';
      overwriteBtn.title = '現在の4画面のURL・メモでこのプロジェクトを上書き保存します';
      overwriteBtn.addEventListener('click', () => {
        overwritePresetFromState(preset, this.state);
        this.state.activePresetId = preset.id;
        saveState(this.state);
        this.renderPresetChips();
        this.renderPresetModalList();
        this.showToast(`プロジェクト「${preset.name}」を現在の4画面で上書きしました`);
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-sm';
      editBtn.textContent = '✎ 編集';
      editBtn.addEventListener('click', () => {
        this.openPresetEditPanel(preset.id);
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-sm btn-danger-outline';
      deleteBtn.textContent = '🗑 削除';
      deleteBtn.addEventListener('click', () => {
        this.deletePreset(preset.id);
      });

      actions.appendChild(applyBtn);
      actions.appendChild(overwriteBtn);
      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);

      card.appendChild(left);
      card.appendChild(actions);
      listEl.appendChild(card);
    });
  }

  setAutoplayBannerVisible(visible) {
    this.dom.autoplayBanner.classList.toggle('is-visible', Boolean(visible));
  }

  _renderSlotFavoriteButton(slotId) {
    const slot = this.state.slots[slotId];
    const sDom = this.dom.slots[slotId];
    const hasSource = Boolean(slot.sourceType && slot.sourceId);
    const fav = hasSource && this._isFavorited(slot.sourceType, slot.sourceId);

    sDom.favBtn.classList.toggle('is-favorited', fav);
    sDom.favBtn.textContent = fav ? '★' : '☆';
    sDom.favBtn.disabled = !hasSource;
    sDom.favBtn.title = fav ? 'お気に入りから解除' : 'お気に入りチャンネル帳に登録';
  }

  renderSlot(slotId) {
    const slot = this.state.slots[slotId];
    const status = this.playerManager.getEntryStatus(slotId);
    const sDom = this.dom.slots[slotId];

    const hasSource = Boolean(slot.sourceType && slot.sourceId);

    sDom.placeholder.classList.toggle('is-visible', !hasSource);

    sDom.sourceBadge.classList.remove('is-video', 'is-channel');
    if (slot.sourceType === 'video' && slot.sourceId) {
      sDom.sourceBadge.textContent = '🎬 動画';
      sDom.sourceBadge.classList.add('is-video');
      sDom.sourceBadge.title = `動画ID: ${slot.sourceId}`;
    } else if (slot.sourceType === 'channel' && slot.sourceId) {
      sDom.sourceBadge.textContent = '📡 CHライブ';
      sDom.sourceBadge.classList.add('is-channel');
      sDom.sourceBadge.title = `チャンネルID: ${slot.sourceId}`;
    } else {
      sDom.sourceBadge.textContent = '未読込';
      sDom.sourceBadge.title = '';
    }

    if (slot.memo) {
      sDom.memoBtn.textContent = `📝 ${slot.memo}`;
      sDom.memoBtn.classList.add('has-memo');
      sDom.memoBtn.title = `枠ラベル: ${slot.memo}（タップして編集）`;
    } else {
      sDom.memoBtn.textContent = '📝';
      sDom.memoBtn.classList.remove('has-memo');
      sDom.memoBtn.title = 'この枠のラベルを設定・編集';
    }

    this._renderSlotFavoriteButton(slotId);
    sDom.chatBtn.disabled = false;

    if (hasSource && status.errorMessage) {
      sDom.errorText.textContent = status.errorMessage;
      sDom.errorOverlay.classList.add('is-visible');
    } else {
      sDom.errorText.textContent = '';
      sDom.errorOverlay.classList.remove('is-visible');
    }

    const isPlaying = status.playerState === 1 || status.playerState === 3;
    sDom.playIcon.textContent = isPlaying ? '⏸' : '▶';

    this._renderSlotAudioState(slotId);
  }

  renderAllAudioUI() {
    for (let i = 0; i < 4; i += 1) {
      this._renderSlotAudioState(i);
    }

    const unmutedFlags = [0, 1, 2, 3].map((i) => {
      const slot = this.state.slots[i];
      const st = this.playerManager.getEntryStatus(i);
      return !slot.muted && slot.volume > 0 && !st.autoplayAudioBlocked;
    });

    const allUnmuted = unmutedFlags.every(Boolean);
    const allMuted = unmutedFlags.every((flag) => !flag);

    this.dom.btnAudioAllOn.classList.toggle('is-active', allUnmuted);
    this.dom.btnAudioAllMute.classList.toggle('is-active', allMuted);

    // 第1層：一時全消音・復元トグルボタンの状態更新
    const isQuickMuted = Boolean(this._quickMuteSnapshot);
    this.dom.btnQuickMuteToggle.classList.toggle('is-quick-muted', isQuickMuted);
    this.dom.btnQuickMuteToggle.setAttribute('aria-pressed', String(isQuickMuted));
    this.dom.iconQuickMute.textContent = isQuickMuted ? '🔊' : '🔇';
    this.dom.btnQuickMuteToggle.title = isQuickMuted
      ? 'タップして元の音声バランスへ復元'
      : '一時全消音（再タップで元の音声へ復元）';

    if (this.focusedSlotId !== null) {
      this._renderFocusOverlayAudio();
    }
  }

  _renderSlotAudioState(slotId) {
    const slot = this.state.slots[slotId];
    const status = this.playerManager.getEntryStatus(slotId);
    const sDom = this.dom.slots[slotId];

    const isUnmutedSetting =
      !slot.muted && slot.volume > 0 && !status.autoplayAudioBlocked && !status.cmTempMuted;
    const isEffectivelyAudible = status.effectivelyAudible;

    const isDuckMain = this.duckingMainSlotId === slotId;
    const isDucked =
      this.duckingMainSlotId !== null && Boolean(this._duckingOriginalVolumes?.has(slotId));

    sDom.root.classList.toggle('is-audio-active', isEffectivelyAudible);
    sDom.root.classList.toggle('is-ducking-main', isDuckMain);
    sDom.root.classList.toggle('is-cm-muted', Boolean(status.cmTempMuted));

    // メイン聴きボタン・極小バッジ表示
    sDom.duckBtn.classList.toggle('is-active', isDuckMain);
    sDom.duckBtn.setAttribute('aria-pressed', String(isDuckMain));

    sDom.duckingBadge.classList.remove('is-visible', 'is-main', 'is-ducked');
    if (isDuckMain) {
      sDom.duckingBadge.classList.add('is-visible', 'is-main');
      sDom.duckingBadge.textContent = '🎯 メイン';
    } else if (isDucked) {
      sDom.duckingBadge.classList.add('is-visible', 'is-ducked');
      sDom.duckingBadge.textContent = `🔉 ${slot.volume}%`;
    } else {
      sDom.duckingBadge.textContent = '';
    }

    sDom.muteBtn.classList.toggle('is-unmuted', isUnmutedSetting);
    sDom.muteBtn.classList.toggle('is-muted', !isUnmutedSetting);
    if (status.cmTempMuted) {
      sDom.muteIcon.textContent = '🔇';
      sDom.muteText.textContent = 'CMミュート';
    } else if (status.autoplayAudioBlocked && !slot.muted && slot.volume > 0) {
      sDom.muteIcon.textContent = '🔇';
      sDom.muteText.textContent = '一時ミュート';
    } else if (isUnmutedSetting) {
      sDom.muteIcon.textContent = '🔊';
      sDom.muteText.textContent = '音声ON';
    } else {
      sDom.muteIcon.textContent = '🔇';
      sDom.muteText.textContent = 'ミュート';
    }

    const unmutedCount = [0, 1, 2, 3].filter((idx) => {
      const s = this.state.slots[idx];
      const st = this.playerManager.getEntryStatus(idx);
      return !s.muted && s.volume > 0 && !st.autoplayAudioBlocked;
    }).length;
    const isSoloActive = isUnmutedSetting && unmutedCount === 1;
    sDom.soloBtn.classList.toggle('is-active', isSoloActive);

    if (document.activeElement !== sDom.volumeSlider) {
      sDom.volumeSlider.value = String(slot.volume);
    }
    sDom.volumeValue.textContent = String(slot.volume);
  }

  renderPlaybackRatesUI() {
    this.state.slots.forEach((slot, idx) => {
      const select = this.dom.slots[idx].rateSelect;
      select.value = String(slot.playbackRate);
    });

    const firstRate = this.state.slots[0].playbackRate;
    const allSame = this.state.slots.every((s) => s.playbackRate === firstRate);

    this.dom.globalRateButtons.forEach((btn) => {
      const btnRate = Number(btn.dataset.rate);
      btn.classList.toggle('is-active', allSame && btnRate === firstRate);
    });
  }

  /* ==========================================================================
     最終仕上げ（フェーズ8）：Web Share Target / ライブチャットスライド / ミニ時計 / 夜間減光
     ========================================================================== */

  /**
   * 1. Android「共有」受信モーダル（Web Share Target API）のイベント登録
   */
  _bindShareTargetEvents() {
    this.dom.btnCloseShareModal.addEventListener('click', () => this.closeShareModal());
    this.dom.btnCancelShareModal.addEventListener('click', () => this.closeShareModal());
    this.dom.shareReceiveModal.addEventListener('click', (ev) => {
      if (ev.target === this.dom.shareReceiveModal) this.closeShareModal();
    });

    const posNames = ['左上 1', '右上 2', '左下 3', '右下 4'];
    this.dom.shareSlotButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.pendingShareItem) {
          this.closeShareModal();
          return;
        }
        const pos = Number(btn.dataset.sharePos);
        const safePos = Number.isInteger(pos) && pos >= 0 && pos <= 3 ? pos : 0;
        const item = this.pendingShareItem;
        const label = posNames[safePos] || `枠 ${safePos + 1}`;

        this.assignDirectSourceToPosition(
          {
            sourceType: item.type,
            sourceId: item.id,
            title: item.sharedTitle || item.id
          },
          safePos,
          label
        );
        this.closeShareModal();
      });
    });
  }

  /**
   * 起動時の URLSearchParams (url / text / title) を検査し、共有YouTubeリンクがあれば受信モーダルを開く
   */
  _checkIncomingShareParams() {
    const params = new URLSearchParams(window.location.search);
    const hasShareParam = params.has('url') || params.has('text') || params.has('title');
    if (!hasShareParam) return;

    const extracted = extractYouTubeFromSharedParams({
      url: params.get('url'),
      text: params.get('text'),
      title: params.get('title')
    });

    if (!extracted) {
      this._clearShareQueryParams();
      this.showToast('共有データから有効なYouTubeリンクを検出できませんでした', {
        isError: true
      });
      return;
    }

    this.pendingShareItem = extracted;
    this.dom.shareModalTitle.textContent =
      extracted.type === 'channel'
        ? '📲 共有されたチャンネルを受け取りました'
        : '📲 共有された動画を受け取りました';

    this.dom.shareSourceBadge.classList.remove('is-video', 'is-channel');
    if (extracted.type === 'channel') {
      this.dom.shareSourceBadge.textContent = '📡 CH最新ライブ';
      this.dom.shareSourceBadge.classList.add('is-channel');
    } else {
      this.dom.shareSourceBadge.textContent = '🎬 動画';
      this.dom.shareSourceBadge.classList.add('is-video');
    }

    this.dom.shareReceivedTitle.textContent = extracted.sharedTitle || '';
    this.dom.shareReceivedUrl.textContent = extracted.raw;
    this.dom.shareReceiveModal.classList.add('is-open');
  }

  /**
   * 共有受信モーダルを閉じ、history.replaceState で共有クエリを消去する（リロード時の再表示防止）
   */
  closeShareModal() {
    const wasOpen =
      this.dom.shareReceiveModal.classList.contains('is-open') || Boolean(this.pendingShareItem);
    this.pendingShareItem = null;
    this.dom.shareReceiveModal.classList.remove('is-open');
    if (wasOpen) {
      this._clearShareQueryParams();
    }
  }

  /**
   * URL のクエリパラメータから Web Share Target 用の url / text / title を消去する
   */
  _clearShareQueryParams() {
    try {
      const current = new URL(window.location.href);
      let changed = false;
      ['url', 'text', 'title'].forEach((key) => {
        if (current.searchParams.has(key)) {
          current.searchParams.delete(key);
          changed = true;
        }
      });
      if (!changed) return;

      const remainingSearch = current.searchParams.toString();
      const cleanPath = `${current.pathname}${remainingSearch ? `?${remainingSearch}` : ''}${current.hash}`;
      window.history.replaceState(window.history.state, '', cleanPath);
    } catch {
      // history API が利用不可の環境でもエラーを出さない
    }
  }

  /**
   * 2. 選択枠のライブチャット・スライドパネル（右端約320px）のイベント登録
   */
  _bindChatPanelEvents() {
    this.dom.btnCloseChatPanel.addEventListener('click', () => {
      this.closeChatPanel();
    });

    this.dom.btnReloadChat.addEventListener('click', () => {
      if (this.chatPanelSlotId === null) return;
      this._renderChatPanelContent({ forceRefreshIframe: true });
      this.showToast(`枠 ${this.chatPanelSlotId + 1} のライブチャットを再読込しました`);
    });

    this.dom.btnOpenChatExternal.addEventListener('click', () => {
      if (this.chatPanelSlotId !== null) {
        this._openChatExternal(this.chatPanelSlotId);
      }
    });

    this.dom.btnChatNoticeExternal.addEventListener('click', () => {
      if (this.chatPanelSlotId !== null) {
        this._openChatExternal(this.chatPanelSlotId);
      }
    });

    this.dom.btnChatForceLoad.addEventListener('click', () => {
      if (this.chatPanelSlotId === null) return;
      this._chatForceVodLoad = true;
      this._renderChatPanelContent({ forceRefreshIframe: true });
    });

    this.dom.btnChatRetryDetect.addEventListener('click', () => {
      if (this.chatPanelSlotId === null) return;
      this._renderChatPanelContent({ forceRefreshIframe: true });
    });

    this.dom.chatSlotButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSlotId = Number(btn.dataset.chatSlot);
        if (!Number.isInteger(nextSlotId) || nextSlotId < 0 || nextSlotId > 3) return;
        this.openChatPanel(nextSlotId);
      });
    });
  }

  /**
   * 指定枠のライブチャット・スライドパネルを開く
   * @param {number} slotId 0〜3
   */
  openChatPanel(slotId) {
    if (this.tablet?.isTouchLocked) return;
    const safeSlotId = Number.isInteger(slotId) && slotId >= 0 && slotId <= 3 ? slotId : 0;
    this.closeControlDrawer();
    this.closeSearchDrawer();

    const changedSlot = this.chatPanelSlotId !== safeSlotId;
    this.chatPanelSlotId = safeSlotId;
    if (changedSlot) {
      this._chatForceVodLoad = false;
    }

    this.dom.chatSlidePanel.classList.add('is-open');
    this._renderChatPanelContent();
  }

  /**
   * ライブチャット・スライドパネルを閉じ、チャット用 iframe を解放する（4枠プレーヤー DOM は不変）
   */
  closeChatPanel() {
    this.chatPanelSlotId = null;
    this._chatForceVodLoad = false;
    this.dom.chatSlidePanel.classList.remove('is-open');
    this.dom.chatIframeHost.innerHTML = '';
    this.dom.chatNoticeBox.classList.remove('is-visible');
  }

  /**
   * 選択枠の video_id を解決し、ライブチャット iframe または案内メッセージを描画する
   */
  _renderChatPanelContent({ forceRefreshIframe = false } = {}) {
    const slotId = this.chatPanelSlotId;
    if (slotId === null) return;

    const slot = this.state.slots[slotId];
    const metrics = this.playerManager.getSlotPlaybackMetrics(slotId);
    const mInfo = this.monitor?.getSlotMonitorInfo(slotId);

    // 対象枠切替タブのハイライト更新
    this.dom.chatSlotButtons.forEach((btn) => {
      const idx = Number(btn.dataset.chatSlot);
      const active = idx === slotId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const memoPart = slot.memo ? `（${slot.memo}）` : '';
    this.dom.chatPanelTitle.textContent = `💬 枠${slotId + 1}${memoPart}`;

    const hasSource = Boolean(slot.sourceType && slot.sourceId);
    const rawCandidateId =
      slot.sourceType === 'video'
        ? slot.sourceId
        : metrics?.videoId || mInfo?.expectedVideoId || '';
    const resolvedVideoId =
      rawCandidateId && rawCandidateId.toLowerCase() !== 'live_stream' ? rawCandidateId : '';

    this.dom.btnOpenChatExternal.disabled = !hasSource;
    this.dom.btnReloadChat.disabled = !hasSource;

    const showNotice = (message, { showForce = false, showRetry = false, showExternal = false } = {}) => {
      this.dom.chatIframeHost.innerHTML = '';
      this.dom.chatNoticeText.textContent = message;
      this.dom.btnChatForceLoad.classList.toggle('is-hidden', !showForce);
      this.dom.btnChatRetryDetect.classList.toggle('is-hidden', !showRetry);
      this.dom.btnChatNoticeExternal.classList.toggle('is-hidden', !showExternal);
      this.dom.chatNoticeBox.classList.add('is-visible');
    };

    // 1. 未設定枠
    if (!hasSource) {
      showNotice(
        `枠 ${slotId + 1} は未設定です。上のタブから再生中の枠を選ぶか、枠へライブ配信を読み込んでください。`
      );
      return;
    }

    // 2. チャンネルID枠で再生中動画ID (video_id) がまだ取得できない場合
    if (!resolvedVideoId) {
      showNotice(
        `枠 ${slotId + 1}（チャンネルID: ${slot.sourceId}）の現在配信中の動画IDを取得できませんでした。ライブ再生が開始された後に「動画IDを再取得」を押すか、動画URLを直接指定してください。`,
        { showRetry: true, showExternal: true }
      );
      return;
    }

    // 3. 通常動画（VOD）判定時はチャット非対応の案内を表示（希望時は強制読込可）
    const isVod = slot.sourceType === 'video' && mInfo?.kind === 'vod';
    if (isVod && !this._chatForceVodLoad) {
      showNotice(
        `枠 ${slotId + 1} は通常動画（アーカイブ）のためライブチャット非対応の可能性があります。ライブ配信またはチャットリプレイの場合は下のボタンから読込をお試しください。`,
        { showForce: true, showExternal: true }
      );
      return;
    }

    // 4. 公式ドメイン（https://www.youtube.com）でライブチャット iframe を埋め込み
    const embedDomain = window.location.hostname || 'localhost';
    const chatEmbedUrl = `https://www.youtube.com/live_chat?v=${encodeURIComponent(resolvedVideoId)}&embed_domain=${encodeURIComponent(embedDomain)}`;

    this.dom.chatNoticeBox.classList.remove('is-visible');
    const existingIframe = this.dom.chatIframeHost.querySelector('iframe');
    if (existingIframe && !forceRefreshIframe && existingIframe.dataset.chatUrl === chatEmbedUrl) {
      return;
    }

    this.dom.chatIframeHost.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.className = 'chat-embed-iframe';
    iframe.src = chatEmbedUrl;
    iframe.dataset.chatUrl = chatEmbedUrl;
    iframe.title = `枠 ${slotId + 1} のYouTubeライブチャット`;
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    this.dom.chatIframeHost.appendChild(iframe);
  }

  /**
   * 選択枠の公式ライブチャット（またはチャンネルライブページ）を別タブで開く補助導線
   */
  _openChatExternal(slotId) {
    const slot = this.state.slots[slotId];
    if (!slot || !slot.sourceType || !slot.sourceId) {
      this.showToast(`枠 ${slotId + 1} に動画またはチャンネルを読み込んでください`);
      return;
    }
    const metrics = this.playerManager.getSlotPlaybackMetrics(slotId);
    const mInfo = this.monitor?.getSlotMonitorInfo(slotId);
    const rawCandidateId =
      slot.sourceType === 'video'
        ? slot.sourceId
        : metrics?.videoId || mInfo?.expectedVideoId || '';
    const videoId =
      rawCandidateId && rawCandidateId.toLowerCase() !== 'live_stream' ? rawCandidateId : '';

    if (videoId) {
      const chatUrl = `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(videoId)}`;
      window.open(chatUrl, '_blank', 'noopener,noreferrer');
      this.showToast(`枠 ${slotId + 1} のライブチャットを別タブで開きました`);
    } else if (slot.sourceType === 'channel') {
      const liveUrl = `https://www.youtube.com/channel/${encodeURIComponent(slot.sourceId)}/live`;
      window.open(liveUrl, '_blank', 'noopener,noreferrer');
      this.showToast(`枠 ${slotId + 1} のチャンネルライブページを別タブで開きました`);
    }
  }

  /**
   * 3 & 4. 常時ミニ時計 ＆ 夜間減光フィルター（擬似ディマー）のイベント登録
   */
  _bindMiniClockAndDimmerEvents() {
    // 夜間減光スライダー（0%〜75%）
    this.dom.sliderNightDimmer.addEventListener('input', () => {
      const level = Math.min(75, Math.max(0, Math.round(Number(this.dom.sliderNightDimmer.value))));
      this.state.ui.nightDimmerLevel = level;
      this.renderNightDimmerUI();
      scheduleSaveState(this.state, 150);
    });

    // 夜間減光 ワンタップリセット（0%）
    this.dom.btnResetNightDimmer.addEventListener('click', () => {
      this.state.ui.nightDimmerLevel = 0;
      saveState(this.state);
      this.renderNightDimmerUI();
      this.showToast('夜間減光フィルターを解除（0%）しました');
    });

    // 常時ミニ時計 ON/OFF トグル
    this.dom.btnToggleMiniClock.addEventListener('click', () => {
      this.state.ui.miniClockEnabled = !this.state.ui.miniClockEnabled;
      saveState(this.state);
      this.renderMiniClockUI();
      this.showToast(
        this.state.ui.miniClockEnabled
          ? '常時ミニ時計を ON にしました'
          : '常時ミニ時計を OFF にしました'
      );
    });

    // 常時ミニ時計 秒表示 ON/OFF トグル
    this.dom.btnToggleMiniClockSeconds.addEventListener('click', () => {
      this.state.ui.miniClockShowSeconds = !this.state.ui.miniClockShowSeconds;
      saveState(this.state);
      this.renderMiniClockUI();
      this.showToast(
        this.state.ui.miniClockShowSeconds
          ? 'ミニ時計の秒表示を ON にしました'
          : 'ミニ時計の秒表示を OFF にしました'
      );
    });

    // 常時ミニ時計 表示位置（左上／右上／左下／右下）
    this.dom.selectMiniClockPosition.addEventListener('change', () => {
      const nextPos = this.dom.selectMiniClockPosition.value;
      if (!VALID_MINI_CLOCK_POSITIONS.includes(nextPos)) return;
      this.state.ui.miniClockPosition = nextPos;
      saveState(this.state);
      this.renderMiniClockUI();
      const posLabelMap = {
        'top-left': '左上',
        'top-right': '右上',
        'bottom-left': '左下',
        'bottom-right': '右下'
      };
      this.showToast(`ミニ時計の表示位置を「${posLabelMap[nextPos]}」に変更しました`);
    });
  }

  /**
   * 夜間減光フィルター（擬似ディマー）の描画と設定UI同期
   */
  renderNightDimmerUI() {
    const level = Math.min(75, Math.max(0, Math.round(Number(this.state.ui.nightDimmerLevel) || 0)));
    const alpha = (level / 100).toFixed(2);

    this.dom.nightDimmerOverlay.style.setProperty('--dimmer-alpha', alpha);
    this.dom.nightDimmerOverlay.dataset.dimmerLevel = String(level);

    if (document.activeElement !== this.dom.sliderNightDimmer) {
      this.dom.sliderNightDimmer.value = String(level);
    }
    this.dom.valueNightDimmer.textContent = `${level}%`;
    this.dom.btnResetNightDimmer.disabled = level === 0;
  }

  /**
   * 常時ミニ時計の描画・設定UI同期・更新タイマー制御
   */
  renderMiniClockUI() {
    const enabled = Boolean(this.state.ui.miniClockEnabled);
    const showSeconds = Boolean(this.state.ui.miniClockShowSeconds);
    const pos = VALID_MINI_CLOCK_POSITIONS.includes(this.state.ui.miniClockPosition)
      ? this.state.ui.miniClockPosition
      : 'bottom-right';

    this.dom.btnToggleMiniClock.classList.toggle('is-on', enabled);
    this.dom.btnToggleMiniClock.setAttribute('aria-pressed', String(enabled));
    this.dom.stateMiniClock.textContent = enabled ? 'ON' : 'OFF';

    this.dom.btnToggleMiniClockSeconds.classList.toggle('is-on', showSeconds);
    this.dom.btnToggleMiniClockSeconds.setAttribute('aria-pressed', String(showSeconds));
    this.dom.stateMiniClockSeconds.textContent = showSeconds ? 'ON' : 'OFF';

    if (this.dom.selectMiniClockPosition.value !== pos) {
      this.dom.selectMiniClockPosition.value = pos;
    }

    const clockEl = this.dom.miniClockOverlay;
    clockEl.classList.remove('pos-top-left', 'pos-top-right', 'pos-bottom-left', 'pos-bottom-right');
    clockEl.classList.add(`pos-${pos}`);
    clockEl.classList.toggle('is-visible', enabled);

    if (enabled) {
      this._updateMiniClockText();
      this._startMiniClockTimer();
    } else {
      this._stopMiniClockTimer();
    }
  }

  _updateMiniClockText() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    if (this.state.ui.miniClockShowSeconds) {
      const ss = String(now.getSeconds()).padStart(2, '0');
      this.dom.miniClockOverlay.textContent = `${hh}:${mm}:${ss}`;
    } else {
      this.dom.miniClockOverlay.textContent = `${hh}:${mm}`;
    }
  }

  _startMiniClockTimer() {
    if (this._miniClockTimerId !== null) return;
    this._miniClockTimerId = window.setInterval(() => {
      if (!this.state.ui.miniClockEnabled) {
        this._stopMiniClockTimer();
        return;
      }
      this._updateMiniClockText();
    }, 1000);
  }

  _stopMiniClockTimer() {
    if (this._miniClockTimerId !== null) {
      clearInterval(this._miniClockTimerId);
      this._miniClockTimerId = null;
    }
  }

  /**
   * ローカルQA検証時 (?qa=1) 専用：CM検知・Wi-Fiオフライン/復帰をGUIから模擬操作するミニバー
   */
  _mountLocalQaAdBar() {
    if (document.getElementById('qa-ad-bar')) return;

    const bar = document.createElement('div');
    bar.id = 'qa-ad-bar';
    bar.className = 'qa-ad-bar';

    const label = document.createElement('span');
    label.textContent = 'QA検証:';

    const slotSelect = document.createElement('select');
    slotSelect.id = 'qa-ad-slot-select';
    [0, 1, 2, 3].forEach((idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `枠${idx + 1}`;
      slotSelect.appendChild(opt);
    });

    const makeBtn = (id, text, handler) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = id;
      btn.textContent = text;
      btn.addEventListener('click', () => handler(Number(slotSelect.value)));
      return btn;
    };

    bar.appendChild(label);
    bar.appendChild(slotSelect);
    bar.appendChild(
      makeBtn('qa-btn-sim-ad-id', 'CM模擬', (id) => {
        this.monitor?.simulateAdForTest(id, {
          videoId: 'AD_MOCK_ID1',
          duration: 30,
          adState: null
        });
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-sim-ad-clear', '本編復帰', (id) => {
        this.monitor?.clearAdSimulationForTest(id);
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-net-err', '枠エラー模擬', (id) => {
        this.playerManager.setSlotErrorMessage(id, '回線切断による再生中断（QA模擬）');
        this.renderSlot(id);
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-net-offline', 'オフライン模擬', () => {
        this.monitor?.simulateNetworkOfflineForTest();
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-net-online', '回線復帰模擬(3s)', () => {
        this.monitor?.simulateNetworkOnlineForTest();
      })
    );

    document.body.appendChild(bar);
  }

  showToast(message, options = {}) {
    const toast = document.createElement('div');
    toast.className = `toast${options.isError ? ' is-error' : ''}`;
    toast.textContent = message;
    this.dom.toastContainer.appendChild(toast);

    window.requestAnimationFrame(() => {
      toast.classList.add('is-visible');
    });

    const duration = options.durationMs || 2600;
    window.setTimeout(() => {
      toast.classList.remove('is-visible');
      window.setTimeout(() => {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
        }
      }, 220);
    }, duration);
  }
}
