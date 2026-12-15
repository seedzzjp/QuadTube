/**
 * QuadTube UI制御モジュール（全フェーズ統合・右側240pxサイドバーUI刷新＋4大拡張機能）
 * - 上部バー廃止・タブレット横画面専用 右側240px固定サイドバー（時計・オンライン・バッテリー・プロジェクト・一括操作・自動/設定）
 * - 追加機能①：右サイドバーのワンタップ格納（▶ / ◀、CSS Grid幅100%化・iframe非再読込・localStorage保存）
 * - 追加機能②：各枠の映像ズーム＆位置調整（100〜160%・プリセット・上下左右パン・100%リセット・プロジェクト連携）
 * - 追加機能③：待機チャンネルのライブ開始自動検知＆お知らせ（APIクォータ0・🔴 LIVE開始点滅バッジ・Web Audio電子チャイム）
 * - 追加機能④：今の4画面を1本のURL（?q=...）＆ローカルCanvas QRコードで瞬間同期（一時的に開く／新規プロジェクト保存）
 * - 厳守: プレーヤー枠のDOM移動および display: none は一切行わない
 */

import { parseYouTubeInput, extractYouTubeFromSharedParams } from './parser.js';
import {
  saveState,
  scheduleSaveState,
  VALID_PLAYBACK_RATES,
  VALID_MINI_CLOCK_POSITIONS,
  VALID_STANDBY_INTERVALS,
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
  searchYouTube,
  RECOMMENDED_LIVE_CHANNELS,
  resolveChannelFromVideoId,
  resolveChannelFromHandle,
  findLatestLiveVideoByApi,
  getApiLiveCacheInfo
} from './search.js';
import { renderQrCodeToCanvas } from './qr.js';
import { buildQuadShareUrl, decodeQuadShareParam } from './share_qr.js';

const SLOT_OVERLAY_AUTO_CLOSE_MS = 4000;

export class QuadUI {
  constructor({ state, playerManager, monitor = null, tablet = null }) {
    this.state = state;
    this.playerManager = playerManager;
    this.monitor = monitor;
    this.tablet = tablet;

    this.swapSourceSlotId = null;
    this.editingMemoSlotId = null;
    this.editingPresetId = null;
    this.activeControlTab = 'ops';

    this.activeSearchPanel = 'search';
    this.searchMode = 'channel';
    this.isSearching = false;
    this._lastSearchItems = [];
    this._lastSearchSource = 'local';

    this._slotOverlayTimers = [null, null, null, null];
    this._quickMuteSnapshot = null;

    this.duckingMainSlotId = null;
    this._duckingOriginalVolumes = null;

    this.focusedSlotId = null;
    this._hasPushedFocusHistory = false;
    this._focusSavedAudioSnapshot = null;
    this._focusPausedSlotIds = null;

    // 共有受信・ライブチャット・時計・電子チャイム ランタイム状態
    this.pendingShareItem = null;
    this.pendingQuadSync = null;
    this.chatPanelSlotId = null;
    this._chatForceVodLoad = false;
    this._clockTimerId = null;
    this._audioCtx = null;

    this.dom = {
      appShell: document.getElementById('app'),
      playerGrid: document.getElementById('player-grid'),

      // 右側固定サイドバー＆格納タブ
      rightSidebar: document.getElementById('right-sidebar'),
      btnSidebarToggle: document.getElementById('btn-sidebar-toggle'),
      iconSidebarToggle: document.getElementById('icon-sidebar-toggle'),
      sidebarClock: document.getElementById('sidebar-clock'),
      sidebarOnlineBadge: document.getElementById('sidebar-online-badge'),
      sidebarBatteryBadge: document.getElementById('sidebar-battery-badge'),
      btnSidebarAddProject: document.getElementById('btn-sidebar-add-project'),
      presetChipsList: document.getElementById('preset-chips-list'),
      btnQuickMuteToggle: document.getElementById('btn-quick-mute-toggle'),
      iconQuickMute: document.getElementById('icon-quick-mute'),
      labelQuickMute: document.getElementById('label-quick-mute'),
      btnSidebarDuckingToggle: document.getElementById('btn-sidebar-ducking-toggle'),
      labelSidebarDucking: document.getElementById('label-sidebar-ducking'),
      btnSidebarPlayAll: document.getElementById('btn-sidebar-play-all'),
      btnSidebarPauseAll: document.getElementById('btn-sidebar-pause-all'),
      btnOpenSearch: document.getElementById('btn-open-search'),
      btnOpenFavorites: document.getElementById('btn-open-favorites'),
      sidebarFavCount: document.getElementById('sidebar-fav-count'),
      btnOpenQrShare: document.getElementById('btn-open-qr-share'),
      btnSidebarLiveSync: document.getElementById('btn-sidebar-live-sync'),
      stateSidebarLiveSync: document.getElementById('state-sidebar-live-sync'),
      btnSidebarAdGuard: document.getElementById('btn-sidebar-ad-guard'),
      stateSidebarAdGuard: document.getElementById('state-sidebar-ad-guard'),
      btnOpenControlDrawer: document.getElementById('btn-open-control-drawer'),
      btnLockTouch: document.getElementById('btn-lock-touch'),
      btnDrawerLockTouch: document.getElementById('btn-drawer-lock-touch'),

      // バナー・夜間減光・ミニ時計・ステータス
      autoplayBanner: document.getElementById('autoplay-restore-banner'),
      btnRestoreAudio: document.getElementById('btn-restore-audio'),
      sleepExpiredBanner: document.getElementById('sleep-expired-banner'),
      btnDismissSleepBanner: document.getElementById('btn-dismiss-sleep-banner'),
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

      // 詳細設定・右スライドドロワー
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
      btnCollapseSidebar: document.getElementById('btn-collapse-sidebar'),

      // 自動化・保護タブ
      btnToggleLiveSync: document.getElementById('btn-toggle-live-sync'),
      stateLiveSync: document.getElementById('state-live-sync'),
      selectLiveInterval: document.getElementById('select-live-interval'),
      btnLiveSyncAll: document.getElementById('btn-live-sync-all'),
      selectStandbyInterval: document.getElementById('select-standby-interval'),
      btnToggleStandbySound: document.getElementById('btn-toggle-standby-sound'),
      stateStandbySound: document.getElementById('state-standby-sound'),
      btnTestStandbySound: document.getElementById('btn-test-standby-sound'),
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
      networkStatusText: document.getElementById('network-status-text'),

      // 管理・設定タブ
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

      // 4画面URL/QR共有モーダル＆受信確認モーダル
      qrShareModal: document.getElementById('qr-share-modal'),
      btnCloseQrShareModal: document.getElementById('btn-close-qr-share-modal'),
      qrShareSummary: document.getElementById('qr-share-summary'),
      qrShareCanvas: document.getElementById('qr-share-canvas'),
      inputQrShareUrl: document.getElementById('input-qr-share-url'),
      btnCopyQrShareUrl: document.getElementById('btn-copy-qr-share-url'),

      quadSyncReceiveModal: document.getElementById('quad-sync-receive-modal'),
      btnCloseSyncModal: document.getElementById('btn-close-sync-modal'),
      syncReceiveMeta: document.getElementById('sync-receive-meta'),
      syncReceiveSlotsList: document.getElementById('sync-receive-slots-list'),
      btnSyncOpenTemp: document.getElementById('btn-sync-open-temp'),
      btnSyncSaveOpen: document.getElementById('btn-sync-save-open'),
      btnCancelSyncModal: document.getElementById('btn-cancel-sync-modal'),

      // Web Share Target 受信モーダル
      shareReceiveModal: document.getElementById('share-receive-modal'),
      shareModalTitle: document.getElementById('share-modal-title'),
      btnCloseShareModal: document.getElementById('btn-close-share-modal'),
      btnCancelShareModal: document.getElementById('btn-cancel-share-modal'),
      shareSourceBadge: document.getElementById('share-source-badge'),
      shareReceivedTitle: document.getElementById('share-received-title'),
      shareReceivedUrl: document.getElementById('share-received-url'),
      shareSlotButtons: Array.from(document.querySelectorAll('#share-slot-buttons [data-share-pos]')),

      // 枠メモ編集モーダル
      memoModal: document.getElementById('memo-modal'),
      btnCloseMemoModal: document.getElementById('btn-close-memo-modal'),
      formSlotMemo: document.getElementById('form-slot-memo'),
      memoTargetDesc: document.getElementById('memo-target-desc'),
      inputSlotMemo: document.getElementById('input-slot-memo'),
      btnClearSlotMemo: document.getElementById('btn-clear-slot-memo'),

      // ポートレート案内＆誤操作ロック
      portraitGuideOverlay: document.getElementById('portrait-guide-overlay'),
      btnDismissPortraitGuide: document.getElementById('btn-dismiss-portrait-guide'),
      touchLockOverlay: document.getElementById('touch-lock-overlay'),
      btnUnlockTouch: document.getElementById('btn-unlock-touch'),
      unlockProgressFill: document.getElementById('unlock-progress-fill'),
      unlockBtnLabel: document.getElementById('unlock-btn-label'),

      toastContainer: document.getElementById('toast-container'),
      slots: [0, 1, 2, 3].map((idx) => this._cacheSlotDom(idx))
    };
  }

  _cacheSlotDom(slotId) {
    const root = document.getElementById(`slot-${slotId}`);
    const q = (role) => root.querySelector(`[data-role="${role}"]`);
    return {
      root,
      playerMount: q('player-mount'),
      cornerLabel: q('corner-label'),
      modeBadge: q('mode-badge'),
      liveStartedBadge: q('live-started-badge'),
      standbyBadge: q('standby-badge'),
      duckingBadge: q('ducking-badge'),
      adStatusBadge: q('ad-status-badge'),
      recoveryBadge: q('recovery-badge'),
      miniAudioIndicator: q('mini-audio-indicator'),
      overlayHandle: q('overlay-handle'),
      overlayPanel: q('overlay-panel'),
      overlayCloseBtn: q('overlay-close-btn'),
      sourceBadge: q('source-badge'),
      inputForm: q('input-form'),
      urlInput: q('url-input'),
      clearBtn: q('clear-btn'),
      memoBtn: q('memo-btn'),
      favBtn: q('fav-btn'),
      autofollowToggleBtn: q('autofollow-toggle-btn'),
      autofollowPanelBtn: q('autofollow-panel-btn'),
      autofollowPanel: q('autofollow-panel'),
      autofollowChannelInfo: q('autofollow-channel-info'),
      followModeBtns: Array.from(root.querySelectorAll('.btn-follow-mode[data-follow-mode]')),
      apiSearchControls: q('api-search-controls'),
      apiKeywordInput: q('api-keyword-input'),
      apiRescanBtn: q('api-rescan-btn'),
      apiCacheStatus: q('api-cache-status'),
      quickNewsChips: q('quick-news-chips'),
      placeholderNewsChips: q('placeholder-news-chips'),
      zoomToggleBtn: q('zoom-toggle-btn'),
      zoomPanel: q('zoom-panel'),
      zoomReadout: q('zoom-readout'),
      zoomResetBtn: q('zoom-reset-btn'),
      zoomSlider: q('zoom-slider'),
      zoomPresetBtns: Array.from(root.querySelectorAll('.btn-zoom-preset[data-zoom-preset]')),
      panBtns: Array.from(root.querySelectorAll('.btn-pan[data-pan-dir]')),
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
      standbyWatchBtn: q('standby-watch-btn'),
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
      errorBox: root.querySelector('.error-box'),
      errorText: q('error-text'),
      retryBtn: q('retry-btn'),
      errorStandbyBtn: q('error-standby-btn')
    };
  }

  setMonitor(monitor) {
    this.monitor = monitor;
    this.renderLiveSyncGlobalUI();
    for (let i = 0; i < 4; i += 1) {
      this.renderSlotMonitor(i);
    }
  }

  getMountElements() {
    return this.dom.slots.map((s) => s.playerMount);
  }

  init() {
    this._bindGlobalEvents();
    this._bindFocusEvents();
    this._bindControlDrawerEvents();
    this._bindSearchEvents();
    this._bindTabletEvents();
    this._bindChatPanelEvents();
    this._bindShareAndQrEvents();
    this._bindMiniClockAndDimmerEvents();
    for (let i = 0; i < 4; i += 1) {
      this._bindSlotEvents(i);
    }
    this._initSidebarClockAndBattery();
    this.renderAll();
    this._checkIncomingUrlParams();
  }

  isModalOpen() {
    return (
      this.dom.controlDrawer.classList.contains('is-open') ||
      this.dom.searchDrawer.classList.contains('is-open') ||
      this.dom.memoModal.classList.contains('is-open') ||
      this.dom.shareReceiveModal.classList.contains('is-open') ||
      this.dom.qrShareModal.classList.contains('is-open') ||
      this.dom.quadSyncReceiveModal.classList.contains('is-open')
    );
  }

  /* ==========================================================================
     サイドバーヘッダー（時計・バッテリー残量）初期化
     ========================================================================== */

  _initSidebarClockAndBattery() {
    this._updateAllClocks();
    if (this._clockTimerId === null) {
      this._clockTimerId = window.setInterval(() => {
        this._updateAllClocks();
      }, 1000);
    }

    // バッテリー残量（取得できる環境のみ安全に表示）
    try {
      if (navigator && typeof navigator.getBattery === 'function') {
        navigator
          .getBattery()
          .then((battery) => {
            if (!battery) return;
            const updateBattery = () => {
              const pct = Math.round((Number(battery.level) || 0) * 100);
              const icon = battery.charging ? '⚡' : '🔋';
              this.dom.sidebarBatteryBadge.textContent = `${icon} ${pct}%`;
            };
            updateBattery();
            battery.addEventListener('levelchange', updateBattery);
            battery.addEventListener('chargingchange', updateBattery);
          })
          .catch(() => {
            this.dom.sidebarBatteryBadge.textContent = '';
          });
      }
    } catch {
      this.dom.sidebarBatteryBadge.textContent = '';
    }
  }

  _updateAllClocks() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');

    if (this.dom.sidebarClock) {
      this.dom.sidebarClock.textContent = `${hh}:${mm}`;
    }

    if (this.state.ui.miniClockEnabled && this.dom.miniClockOverlay) {
      this.dom.miniClockOverlay.textContent = this.state.ui.miniClockShowSeconds
        ? `${hh}:${mm}:${ss}`
        : `${hh}:${mm}`;
    }
  }

  /* ==========================================================================
     右側サイドバー・全体操作・自動化トグルのイベント登録
     ========================================================================== */

  _bindGlobalEvents() {
    // 縦向き（ポートレート）案内オーバーレイの閉じるボタン
    this.dom.btnDismissPortraitGuide.addEventListener('click', () => {
      this.dom.appShell.classList.add('is-portrait-dismissed');
    });

    // 右サイドバー折りたたみ／再展開タブ（▶ / ◀、CSS Grid列幅のみ切替）
    this.dom.btnSidebarToggle.addEventListener('click', () => {
      if (this.tablet?.isTouchLocked) return;
      if (this.tablet?.controlsAutoHidden) {
        if (this.state.ui.sidebarCollapsed) {
          this.state.ui.sidebarCollapsed = false;
          saveState(this.state);
        }
        this.tablet.showControlsFromAutoHide();
        this.renderSidebarState();
        return;
      }

      this.state.ui.sidebarCollapsed = !this.state.ui.sidebarCollapsed;
      saveState(this.state);
      this.renderSidebarState();
    });

    // 詳細設定ドロワー内「右サイドバーを格納する／再表示する」
    this.dom.btnCollapseSidebar.addEventListener('click', () => {
      const nextCollapsed = !this.state.ui.sidebarCollapsed;
      this.state.ui.sidebarCollapsed = nextCollapsed;
      saveState(this.state);
      this.renderSidebarState();
      if (nextCollapsed) {
        this.closeControlDrawer();
        this.showToast('右サイドバーを格納し100%全画面表示にしました（右端の ◀ で再表示）');
      }
    });

    // サイドバー「＋ 追加」ボタン（設定ドロワー管理タブの新規プロジェクト欄へ）
    this.dom.btnSidebarAddProject.addEventListener('click', () => {
      this.openControlDrawer('manage', { focusNewName: true });
    });

    // サイドバー「🔇 一時消音 / 復元」
    this.dom.btnQuickMuteToggle.addEventListener('click', () => {
      if (this.tablet?.isTouchLocked) return;
      this.toggleQuickMute();
    });

    // サイドバー「🔊 メイン聴き」ワンタップ切替
    this.dom.btnSidebarDuckingToggle.addEventListener('click', () => {
      if (this.tablet?.isTouchLocked) return;
      if (this.duckingMainSlotId !== null) {
        this.clearAudioDucking({ restore: true, notify: true });
      } else {
        const mainIdx = this.state.ui.slotPositions.indexOf(0);
        this.toggleSlotDucking(mainIdx !== -1 ? mainIdx : 0);
      }
    });

    // サイドバー「▶ 一括再生 / ⏸ 一括停止」＆ 設定ドロワー内全再生/全停止
    const handlePlayAll = () => {
      this.playerManager.playAll();
      this.showToast('読み込み済みの全画面を再生しました');
    };
    const handlePauseAll = () => {
      this.playerManager.pauseAll();
      this.showToast('全画面を一時停止しました');
    };
    this.dom.btnSidebarPlayAll.addEventListener('click', handlePlayAll);
    this.dom.btnSidebarPauseAll.addEventListener('click', handlePauseAll);
    this.dom.btnPlayAll.addEventListener('click', handlePlayAll);
    this.dom.btnPauseAll.addEventListener('click', handlePauseAll);

    // サイドバー「★ お気に入り」
    this.dom.btnOpenFavorites.addEventListener('click', () => {
      this.openSearchDrawer('favorites');
    });

    // サイドバー「⚙️ 設定」
    this.dom.btnOpenControlDrawer.addEventListener('click', () => {
      this.openControlDrawer(this.activeControlTab);
    });

    // 自動再生一時ミュート復元バナー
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

    // ダッキング減衰音量スライダー（15%〜40%）
    this.dom.sliderDuckingLevel.addEventListener('input', () => {
      const val = Math.min(40, Math.max(15, Math.round(Number(this.dom.sliderDuckingLevel.value))));
      this.state.ui.duckingLevel = val;
      this.dom.valueDuckingLevel.textContent = `${val}%`;
      scheduleSaveState(this.state, 150);

      if (this.duckingMainSlotId !== null && this._duckingOriginalVolumes) {
        this._duckingOriginalVolumes.forEach((origVol, idx) => {
          this.state.slots[idx].volume = Math.min(origVol, val);
          this.playerManager.syncSlotAudio(idx, { fromUserAction: true });
        });
        this.renderAllAudioUI();
      }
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

    // ライブ定期最新化 ON/OFF（サイドバー ＆ 設定ドロワー共通）
    const toggleLiveSync = () => {
      this.state.liveSync.enabled = !this.state.liveSync.enabled;
      saveState(this.state);
      this.monitor?.rescheduleAutoSyncTimer();
      this.renderLiveSyncGlobalUI();
      this.showToast(
        this.state.liveSync.enabled
          ? `ライブ定期最新化を ON（${this.state.liveSync.intervalMinutes}分間隔）にしました`
          : 'ライブ定期最新化を OFF にしました'
      );
    };
    this.dom.btnToggleLiveSync.addEventListener('click', toggleLiveSync);
    this.dom.btnSidebarLiveSync.addEventListener('click', toggleLiveSync);

    this.dom.selectLiveInterval.addEventListener('change', () => {
      const minutes = Number(this.dom.selectLiveInterval.value);
      if (![5, 10, 15, 30].includes(minutes)) return;
      this.state.liveSync.intervalMinutes = minutes;
      saveState(this.state);
      this.monitor?.rescheduleAutoSyncTimer();
      this.renderLiveSyncGlobalUI();
      this.showToast(`ライブ定期最新化の間隔を ${minutes}分 に変更しました`);
    });

    this.dom.btnLiveSyncAll.addEventListener('click', () => {
      this.monitor?.syncAllLiveSlotsNow();
    });

    // 待機チャンネル監視設定（3/5/10分・開始チャイム音ON/OFF・試聴）
    this.dom.selectStandbyInterval.addEventListener('change', () => {
      const mins = Number(this.dom.selectStandbyInterval.value);
      if (!VALID_STANDBY_INTERVALS.includes(mins)) return;
      this.state.standbyWatch.intervalMinutes = mins;
      saveState(this.state);
      this.monitor?.rescheduleStandbyWatches();
      this.renderStandbyWatchGlobalUI();
      this.showToast(`待機チャンネルの再チェック間隔を ${mins}分 に変更しました`);
    });

    this.dom.btnToggleStandbySound.addEventListener('click', () => {
      this.state.standbyWatch.soundEnabled = !this.state.standbyWatch.soundEnabled;
      saveState(this.state);
      this.renderStandbyWatchGlobalUI();
      this.showToast(
        this.state.standbyWatch.soundEnabled
          ? 'ライブ開始時の通知チャイム音を ON にしました'
          : 'ライブ開始時の通知チャイム音を OFF にしました'
      );
    });

    this.dom.btnTestStandbySound.addEventListener('click', () => {
      this.playStandbyChime();
      this.showToast('開始通知チャイムをテスト再生しました');
    });

    // CM自動対策 ON/OFF（サイドバー ＆ 設定ドロワー共通）
    const toggleAdGuard = () => {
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
    };
    this.dom.btnToggleAdGuard.addEventListener('click', toggleAdGuard);
    this.dom.btnSidebarAdGuard.addEventListener('click', toggleAdGuard);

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

    // 1画面拡大連動オプション
    this.dom.btnToggleFocusSolo.addEventListener('click', () => {
      this.state.ui.focusAutoSolo = !this.state.ui.focusAutoSolo;
      saveState(this.state);
      this.renderFocusOptionToggles();
      this.showToast(
        `拡大時の音声自動ソロを ${this.state.ui.focusAutoSolo ? 'ON' : 'OFF'} にしました`
      );
    });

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

  toggleSlotDucking(slotId) {
    this._quickMuteSnapshot = null;

    if (this.duckingMainSlotId === slotId) {
      this.clearAudioDucking({ restore: true, notify: true });
      return;
    }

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

    window.addEventListener('popstate', () => {
      if (this.focusedSlotId !== null) {
        this.exitFocusMode({ fromPopState: true });
      }
    });

    window.addEventListener('keydown', (ev) => {
      if (this.tablet?.isTouchLocked) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (ev.key !== 'Escape') return;
      if (this.dom.quadSyncReceiveModal.classList.contains('is-open')) {
        this.closeQuadSyncReceiveModal();
      } else if (this.dom.qrShareModal.classList.contains('is-open')) {
        this.closeQrShareModal();
      } else if (this.dom.shareReceiveModal.classList.contains('is-open')) {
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
     タブレット快適機能（Wake Lock・自動隠し・誤操作ロック・スリープタイマー）
     ========================================================================== */

  _bindTabletEvents() {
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

    this.dom.btnToggleWakeLock.addEventListener('click', () => {
      this.tablet?.toggleWakeLock();
    });

    this.dom.btnToggleAutoHide.addEventListener('click', () => {
      this.tablet?.toggleAutoHideControls();
    });

    this.dom.selectSleepTimer.addEventListener('change', () => {
      this.dom.sleepExpiredBanner.classList.remove('is-visible');
      const mins = Number(this.dom.selectSleepTimer.value);
      this.tablet?.setSleepTimerMinutes(mins);
    });

    this.dom.btnDismissSleepBanner.addEventListener('click', () => {
      this.dom.sleepExpiredBanner.classList.remove('is-visible');
    });

    const activateTouchLock = () => {
      this.closeQuadSyncReceiveModal();
      this.closeQrShareModal();
      this.closeShareModal();
      this.closeMemoModal();
      this.closeControlDrawer();
      this.closeSearchDrawer();
      this.closeAllSlotOverlays();
      this.tablet?.lockTouch();
    };
    this.dom.btnLockTouch.addEventListener('click', activateTouchLock);
    this.dom.btnDrawerLockTouch.addEventListener('click', activateTouchLock);

    this.dom.touchLockOverlay.addEventListener('contextmenu', (ev) => ev.preventDefault());
    const unlockBtn = this.dom.btnUnlockTouch;
    unlockBtn.addEventListener('contextmenu', (ev) => ev.preventDefault());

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
     詳細設定ドロワー ＆ 枠メモモーダル
     ========================================================================== */

  _bindControlDrawerEvents() {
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

    this.dom.btnCloseControlDrawer.addEventListener('click', () => this.closeControlDrawer());
    this.dom.controlDrawer.addEventListener('click', (ev) => {
      if (ev.target === this.dom.controlDrawer) this.closeControlDrawer();
    });

    this.dom.controlDrawerTabs.forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        this.setControlDrawerTab(tabBtn.dataset.drawerTab || 'ops');
      });
    });

    this.dom.formCreatePreset.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const newProject = createPresetFromState(this.state, {
        name: this.dom.inputNewPresetName.value,
        icon: this.dom.selectNewPresetIcon.value,
        accentColor: this.dom.selectNewPresetColor.value,
        audioMode: this.dom.selectNewPresetAudioMode.value,
        layoutMode: this.dom.selectNewPresetLayoutMode.value
      });
      this.state.presets.push(newProject);
      this.state.activePresetId = newProject.id;
      saveState(this.state);

      this.dom.inputNewPresetName.value = '';
      this.renderPresetChips();
      this.renderPresetModalList();
      this.showToast(`プロジェクト「${newProject.icon} ${newProject.name}」を新規保存しました`);
    });

    this.dom.btnCancelEditPreset.addEventListener('click', () => this.closePresetEditPanel());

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
        let parsed = { type: 'empty', id: null };
        if (rawUrl) {
          parsed = parseYouTubeInput(rawUrl);
          if (parsed.type === 'error') {
            this.showToast(`枠 ${i + 1}: ${parsed.message}`, { isError: true });
            this.dom.editSlotUrls[i].focus();
            return;
          }
        }
        const prevSlot = target.slots[i] || {};
        const sameRaw = (prevSlot.rawInput || '').trim() === rawUrl;
        const nextChannelId =
          parsed.type === 'channel'
            ? parsed.id
            : sameRaw
              ? prevSlot.channelId || null
              : null;
        const nextMode =
          sameRaw && prevSlot.mode
            ? prevSlot.mode
            : parsed.type === 'channel' || parsed.type === 'handle'
              ? 'channel_live'
              : 'video';
        nextSlots.push({
          rawInput: rawUrl,
          memo,
          mode: nextMode,
          channelId: nextChannelId,
          searchKeyword: sameRaw ? prevSlot.searchKeyword || '' : '',
          zoomScale: Number(prevSlot.zoomScale) || 100,
          zoomX: Number(prevSlot.zoomX) || 0,
          zoomY: Number(prevSlot.zoomY) || 0
        });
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
      for (let i = 0; i < 4; i += 1) {
        this.renderSlotAutoFollowUI(i);
      }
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
      for (let i = 0; i < 4; i += 1) {
        this.renderSlotAutoFollowUI(i);
      }
      this.showToast('YouTube Data APIキーを削除しました（ローカル辞書検索に戻ります）');
    });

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
          // テキスト選択フォールバック
        }
      }
      this.showToast('下のテキスト欄にJSONを出力しました（コピーしてご利用ください）');
    });

    this.dom.btnImportPresetsMerge.addEventListener('click', () =>
      this._handleImportPresetsJson('merge')
    );
    this.dom.btnImportPresetsReplace.addEventListener('click', () =>
      this._handleImportPresetsJson('replace')
    );
  }

  openControlDrawer(tabName = 'ops', options = {}) {
    if (this.tablet?.isTouchLocked) return;
    this.closeSearchDrawer();
    this.closePresetEditPanel();
    this.setControlDrawerTab(tabName);
    this.renderDuckingSettingUI();
    this.renderStandbyWatchGlobalUI();
    this.renderPresetModalList();
    this.renderApiKeySettingsUI();
    this.renderSidebarState();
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
     検索・お気に入り・履歴ドロワー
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

    this.dom.searchPanelTabs.forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        this.setSearchPanelTab(tabBtn.dataset.searchPanel || 'search');
      });
    });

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

    this.dom.formChannelSearch.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.executeChannelSearch();
    });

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
    this.dom.searchSourceBadge.textContent = apiConfigured ? 'YouTube Data API v3' : 'ローカル辞書';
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
    return this.state.favorites.some((f) => f.sourceType === sourceType && f.sourceId === sourceId);
  }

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

  renderFavoritesList() {
    const favs = Array.isArray(this.state.favorites) ? this.state.favorites : [];
    this.dom.badgeFavCount.textContent = String(favs.length);
    if (this.dom.sidebarFavCount) {
      this.dom.sidebarFavCount.textContent = String(favs.length);
    }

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
      removeBtn.addEventListener('click', () => this.toggleFavorite(fav));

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
        channelId: item.channelId || (sourceType === 'channel' ? rawSourceValue : null),
        title: item.channelTitle || item.title || rawSourceValue
      },
      targetPos,
      posLabelText
    );
  }

  async assignDirectSourceToPosition(
    { sourceType, sourceId, title, channelId = null, mode = null },
    targetPos,
    posLabelText
  ) {
    if (this.tablet?.isTouchLocked) return;

    const mappedSlotId = this.state.ui.slotPositions.indexOf(targetPos);
    const slotId = mappedSlotId !== -1 ? mappedSlotId : targetPos;

    const slot = this.state.slots[slotId];
    const cleanMemo = String(title || sourceId || '').trim().slice(0, 32);
    slot.memo = cleanMemo;
    this.dom.slots[slotId].urlInput.value = sourceId;

    const applied = await this.applySlotInput(slotId, sourceId, {
      silentToast: true,
      historyTitle: cleanMemo,
      channelId,
      mode
    });
    if (!applied) return;

    this._syncSlotToActiveProject(slotId);
    saveState(this.state);
    this.renderPresetModalList();

    const finalSlot = this.state.slots[slotId];
    const kindLabel =
      finalSlot.mode === 'channel_live' || sourceType === 'channel' || sourceType === 'handle'
        ? 'チャンネル最新ライブ自動追従'
        : '動画ID指定';
    this.showToast(`${posLabelText}（枠 ${slotId + 1}）に「${finalSlot.memo || cleanMemo}」をセットしました（${kindLabel}）`);
  }

  /* ==========================================================================
     各枠一時オーバーレイ操作バー（4秒自動消去）・映像ズーム・待機監視・各枠イベント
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
      sDom.zoomPanel.classList.remove('is-open');
      sDom.zoomToggleBtn.setAttribute('aria-pressed', 'false');
      sDom.autofollowPanel.classList.remove('is-open');
      sDom.autofollowPanelBtn.setAttribute('aria-pressed', 'false');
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

  /**
   * 各枠の映像ズーム倍率・位置を更新しCSS transformのみで即座に反映（iframe非再読込）
   */
  setSlotZoom(slotId, { scale, x, y, persist = true }) {
    const slot = this.state.slots[slotId];
    if (!slot) return;

    if (scale !== undefined) {
      slot.zoomScale = Math.min(160, Math.max(100, Math.round(Number(scale) || 100)));
    }
    if (x !== undefined) {
      slot.zoomX = Math.min(30, Math.max(-30, Math.round(Number(x) || 0)));
    }
    if (y !== undefined) {
      slot.zoomY = Math.min(30, Math.max(-30, Math.round(Number(y) || 0)));
    }

    this._syncSlotToActiveProject(slotId);
    if (persist === 'schedule') {
      scheduleSaveState(this.state, 150);
    } else if (persist) {
      saveState(this.state);
    }
    this.renderSlotZoom(slotId);
  }

  renderSlotZoom(slotId) {
    const slot = this.state.slots[slotId];
    const sDom = this.dom.slots[slotId];
    if (!slot || !sDom) return;

    const scale = Math.min(160, Math.max(100, Number(slot.zoomScale) || 100));
    const panX = Math.min(30, Math.max(-30, Number(slot.zoomX) || 0));
    const panY = Math.min(30, Math.max(-30, Number(slot.zoomY) || 0));

    sDom.playerMount.style.setProperty('--slot-zoom', (scale / 100).toFixed(2));
    sDom.playerMount.style.setProperty('--slot-pan-x', `${panX}%`);
    sDom.playerMount.style.setProperty('--slot-pan-y', `${panY}%`);

    sDom.root.dataset.zoomScale = String(scale);
    sDom.root.dataset.zoomX = String(panX);
    sDom.root.dataset.zoomY = String(panY);

    const isCustom = scale !== 100 || panX !== 0 || panY !== 0;
    sDom.zoomToggleBtn.classList.toggle('is-active', isCustom || sDom.zoomPanel.classList.contains('is-open'));
    sDom.zoomToggleBtn.textContent = isCustom ? `🔍 ${scale}%` : '🔍 ズーム';

    if (document.activeElement !== sDom.zoomSlider) {
      sDom.zoomSlider.value = String(scale);
    }

    const fmtPan = (v) => (v > 0 ? `+${v}%` : `${v}%`);
    sDom.zoomReadout.textContent = `${scale}% (X:${fmtPan(panX)}, Y:${fmtPan(panY)})`;

    sDom.zoomPresetBtns.forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.zoomPreset) === scale);
    });
  }

  /**
   * 待機チャンネル監視のON/OFF切替（チャンネルID枠専用・APIクォータ消費ゼロ）
   */
  toggleSlotStandbyWatch(slotId) {
    const slot = this.state.slots[slotId];
    if (!slot || slot.sourceType !== 'channel' || !slot.sourceId) {
      this.showToast(`枠 ${slotId + 1}: 待機監視はチャンネルID（UC...）枠のみ設定できます`, {
        isError: true
      });
      return;
    }

    slot.standbyWatch = !slot.standbyWatch;
    saveState(this.state);
    this.monitor?.notifyStandbyWatchChanged(slotId);
    this.renderSlot(slotId);
    this.renderSlotMonitor(slotId);

    const mins = Number(this.state.standbyWatch?.intervalMinutes) || 5;
    this.showToast(
      slot.standbyWatch
        ? `枠 ${slotId + 1} の配信開始待機監視を ON（${mins}分間隔・API消費なし）にしました`
        : `枠 ${slotId + 1} の配信開始待機監視を OFF にしました`
    );
  }

  /**
   * 待機監視中のチャンネルでライブ開始（PLAYING遷移）を検知した際の通知処理
   */
  handleStandbyLiveStarted(slotId) {
    saveState(this.state);
    this.playerManager.setSlotErrorMessage(slotId, null);
    this.renderSlot(slotId);
    this.renderSlotMonitor(slotId);

    const memo = this.state.slots[slotId]?.memo;
    const label = memo ? `枠 ${slotId + 1}（${memo}）` : `枠 ${slotId + 1}`;
    this.showToast(`🔴 ${label} のライブ配信が開始されました！`, { durationMs: 5000 });

    if (this.state.standbyWatch?.soundEnabled !== false) {
      this.playStandbyChime();
    }
  }

  /**
   * Web Audio API による控えめな電子チャイム音（外部音声ファイル不要・エラー耐性）
   */
  playStandbyChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      if (!this._audioCtx || this._audioCtx.state === 'closed') {
        this._audioCtx = new AudioCtx();
      }
      const ctx = this._audioCtx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const notes = [
        { freq: 880, start: 0, dur: 0.16 }, // A5
        { freq: 1174.66, start: 0.14, dur: 0.28 } // D6
      ];

      notes.forEach(({ freq, start, dur }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + start);

        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(0.12, now + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur + 0.02);
      });
    } catch {
      // 自動再生制限などで Web Audio がブロックされた場合でもエラーを出さない
    }
  }

  _bindSlotEvents(slotId) {
    const sDom = this.dom.slots[slotId];

    // 右上隅の極小ハンドル（⋯）
    sDom.overlayHandle.addEventListener('click', () => {
      if (sDom.root.classList.contains('is-overlay-open')) {
        this.closeSlotOverlay(slotId);
      } else {
        this.openSlotOverlay(slotId);
      }
    });

    sDom.overlayCloseBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.closeSlotOverlay(slotId);
    });

    ['pointerdown', 'click', 'input', 'change', 'keydown'].forEach((evtName) => {
      sDom.overlayPanel.addEventListener(evtName, (ev) => {
        if (ev.target === sDom.overlayCloseBtn) return;
        if (sDom.root.classList.contains('is-overlay-open')) {
          this._resetSlotOverlayTimer(slotId);
        }
      });
    });

    // 「🔴 LIVE開始」点滅バッジをタップで消去
    sDom.liveStartedBadge.addEventListener('click', () => {
      this.monitor?.dismissLiveStartedNotice(slotId);
    });

    // 映像ズーム調整パネルの開閉＆操作
    sDom.zoomToggleBtn.addEventListener('click', () => {
      const nextOpen = !sDom.zoomPanel.classList.contains('is-open');
      if (nextOpen) {
        sDom.autofollowPanel.classList.remove('is-open');
        sDom.autofollowPanelBtn.setAttribute('aria-pressed', 'false');
      }
      sDom.zoomPanel.classList.toggle('is-open', nextOpen);
      sDom.zoomToggleBtn.setAttribute('aria-pressed', String(nextOpen));
      this.renderSlotZoom(slotId);
      this.renderSlotAutoFollowUI(slotId);
      this._resetSlotOverlayTimer(slotId);
    });

    // 最新ライブ自動追っかけトグル（🔁 CH追従 ON/OFF）＆ 設定パネル開閉
    this._populateQuickNewsChips(slotId);

    sDom.autofollowToggleBtn.addEventListener('click', () => {
      this.toggleSlotChannelFollow(slotId);
      this._resetSlotOverlayTimer(slotId);
    });

    sDom.autofollowPanelBtn.addEventListener('click', () => {
      const nextOpen = !sDom.autofollowPanel.classList.contains('is-open');
      if (nextOpen) {
        sDom.zoomPanel.classList.remove('is-open');
        sDom.zoomToggleBtn.setAttribute('aria-pressed', 'false');
      }
      sDom.autofollowPanel.classList.toggle('is-open', nextOpen);
      sDom.autofollowPanelBtn.setAttribute('aria-pressed', String(nextOpen));
      this.renderSlotAutoFollowUI(slotId);
      this.renderSlotZoom(slotId);
      this._resetSlotOverlayTimer(slotId);
    });

    sDom.followModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.followMode;
        this.setSlotFollowMode(slotId, nextMode);
        this._resetSlotOverlayTimer(slotId);
      });
    });

    const syncKeywordValue = () => {
      const slot = this.state.slots[slotId];
      const nextKw = sDom.apiKeywordInput.value.trim().slice(0, 60);
      if (slot.searchKeyword !== nextKw) {
        slot.searchKeyword = nextKw;
        this._syncSlotToActiveProject(slotId);
        saveState(this.state);
        this.renderSlotAutoFollowUI(slotId);
      }
    };

    sDom.apiKeywordInput.addEventListener('change', syncKeywordValue);
    sDom.apiKeywordInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        syncKeywordValue();
        this.runApiLiveSearchForSlot(slotId, { reason: 'manual', bypassCache: true });
      }
    });

    sDom.apiRescanBtn.addEventListener('click', () => {
      syncKeywordValue();
      const slot = this.state.slots[slotId];
      if (!slot.channelId) {
        this.showToast(`枠 ${slotId + 1}: まずチャンネルIDまたは動画URLを読み込んでください`, {
          isError: true
        });
        return;
      }
      if (!hasYouTubeApiKey()) {
        this.showToast(
          'API最新ライブ探索を使うには「⚙️ 設定 → 管理・設定」からYouTube Data APIキーを登録してください',
          { isError: true }
        );
        return;
      }
      slot.mode = 'api_search';
      this._syncSlotToActiveProject(slotId);
      saveState(this.state);
      this.renderSlot(slotId);
      this.runApiLiveSearchForSlot(slotId, { reason: 'manual', bypassCache: true });
      this._resetSlotOverlayTimer(slotId);
    });

    sDom.zoomPresetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetScale = Number(btn.dataset.zoomPreset);
        if (presetScale === 100) {
          this.setSlotZoom(slotId, { scale: 100, x: 0, y: 0, persist: true });
        } else {
          this.setSlotZoom(slotId, { scale: presetScale, persist: true });
        }
      });
    });

    sDom.zoomSlider.addEventListener('input', () => {
      this.setSlotZoom(slotId, { scale: Number(sDom.zoomSlider.value), persist: 'schedule' });
    });

    sDom.panBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = this.state.slots[slotId];
        const dir = btn.dataset.panDir;
        let nextX = Number(slot.zoomX) || 0;
        let nextY = Number(slot.zoomY) || 0;
        if (dir === 'up') nextY -= 5;
        else if (dir === 'down') nextY += 5;
        else if (dir === 'left') nextX -= 5;
        else if (dir === 'right') nextX += 5;
        this.setSlotZoom(slotId, { x: nextX, y: nextY, persist: true });
      });
    });

    sDom.zoomResetBtn.addEventListener('click', () => {
      this.setSlotZoom(slotId, { scale: 100, x: 0, y: 0, persist: true });
      this.showToast(`枠 ${slotId + 1} の映像ズームを 100%（標準）に戻しました`);
    });

    // 待機監視トグル（オーバーレイ内 ＆ エラー画面案内ボタン）
    sDom.standbyWatchBtn.addEventListener('click', () => {
      this.toggleSlotStandbyWatch(slotId);
    });
    sDom.errorStandbyBtn.addEventListener('click', () => {
      this.toggleSlotStandbyWatch(slotId);
    });

    // URL / 動画ID / チャンネルID 読込
    sDom.inputForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.applySlotInput(slotId, sDom.urlInput.value);
      sDom.urlInput.blur();
      this._resetSlotOverlayTimer(slotId);
    });

    sDom.clearBtn.addEventListener('click', () => this.clearSlot(slotId));
    sDom.memoBtn.addEventListener('click', () => this.openMemoModal(slotId));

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

    sDom.swapBtn.addEventListener('click', () => this.handleSlotSwapClick(slotId));

    sDom.focusBtn.addEventListener('click', () => {
      this.closeSlotOverlay(slotId);
      this.enterFocusMode(slotId);
    });

    sDom.chatBtn.addEventListener('click', () => {
      this.closeSlotOverlay(slotId);
      this.openChatPanel(slotId);
    });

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

    sDom.openSearchQuick.addEventListener('click', () => this.openSearchDrawer('search'));

    sDom.soloBtn.addEventListener('click', () => {
      this._quickMuteSnapshot = null;
      this.clearAudioDucking({ restore: true, notify: false });
      this.state.slots.forEach((slot, idx) => {
        if (idx === slotId) {
          slot.muted = false;
          if (slot.volume === 0) slot.volume = slot.lastNonZeroVolume || 100;
        } else {
          slot.muted = true;
        }
      });
      saveState(this.state);
      this.playerManager.syncAllSlotsAudio({ fromUserAction: true });
      this.renderAllAudioUI();
    });

    sDom.duckBtn.addEventListener('click', () => this.toggleSlotDucking(slotId));

    sDom.muteBtn.addEventListener('click', () => {
      this._quickMuteSnapshot = null;
      const slot = this.state.slots[slotId];
      const status = this.playerManager.getEntryStatus(slotId);

      if (status.autoplayAudioBlocked) {
        slot.muted = false;
        if (slot.volume === 0) slot.volume = slot.lastNonZeroVolume || 100;
      } else {
        slot.muted = !slot.muted;
        if (!slot.muted && slot.volume === 0) slot.volume = slot.lastNonZeroVolume || 100;
      }

      saveState(this.state);
      this.playerManager.syncSlotAudio(slotId, { fromUserAction: true });
      this.renderAllAudioUI();
    });

    sDom.volumeSlider.addEventListener('input', () => {
      this._quickMuteSnapshot = null;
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

    sDom.retryBtn.addEventListener('click', () => this.monitor?.manualRecoverSlot(slotId));

    sDom.adStatusBadge.addEventListener('click', () => {
      const info = this.monitor?.getSlotMonitorInfo(slotId);
      if (info && info.adStatus === 'paused') {
        this.monitor?.manualRecoverSlot(slotId);
      }
    });

    sDom.liveTargetBtn.addEventListener('click', () => {
      const slot = this.state.slots[slotId];
      slot.liveSyncTarget = !slot.liveSyncTarget;
      saveState(this.state);
      this.renderSlotMonitor(slotId);
      this.showToast(
        `枠 ${slotId + 1} のライブ自動最新化対象を ${slot.liveSyncTarget ? 'ON' : 'OFF'} にしました`
      );
    });

    sDom.liveSyncBtn.addEventListener('click', () => this.monitor?.syncSingleSlotNow(slotId));

    sDom.playToggleBtn.addEventListener('click', () => {
      const slot = this.state.slots[slotId];
      if (!slot.sourceType || !slot.sourceId) {
        sDom.urlInput.focus();
        this.showToast(`枠 ${slotId + 1} にURLまたはIDを入力してください`);
        return;
      }
      this.playerManager.togglePlaySlot(slotId);
    });

    sDom.rateSelect.addEventListener('change', () => {
      const rate = Number(sDom.rateSelect.value);
      if (!VALID_PLAYBACK_RATES.includes(rate)) return;

      this.state.slots[slotId].playbackRate = rate;
      if (this.state.slots.every((s) => s.playbackRate === rate)) {
        this.state.ui.playbackRateGlobal = rate;
      }

      saveState(this.state);
      this.playerManager.syncSlotPlaybackRate(slotId);
      this.renderPlaybackRatesUI();
    });
  }

  /* ==========================================================================
     枠入れ替え・1画面フォーカス拡大＆復帰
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
            if (s.volume === 0) s.volume = s.lastNonZeroVolume || 100;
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
      this._focusPausedSlotIds.forEach((idx) => this.playerManager.playSlot(idx));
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
     プロジェクト適用・編集・JSON移行（各枠のズーム設定も連動）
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
        if (s.volume === 0) s.volume = s.lastNonZeroVolume || 100;
      });
    } else if (preset.audioMode === 'top-left-solo') {
      const mainPosIdx = this.state.ui.slotPositions.indexOf(0);
      const targetSoloSlot = mainPosIdx !== -1 ? mainPosIdx : 0;

      this.state.slots.forEach((s, idx) => {
        if (idx === targetSoloSlot) {
          s.muted = false;
          if (s.volume === 0) s.volume = s.lastNonZeroVolume || 100;
        } else {
          s.muted = true;
        }
      });
    }

    for (let i = 0; i < 4; i += 1) {
      const pSlot = preset.slots[i] || {
        rawInput: '',
        memo: '',
        mode: 'video',
        channelId: null,
        searchKeyword: '',
        zoomScale: 100,
        zoomX: 0,
        zoomY: 0
      };
      const slot = this.state.slots[i];
      slot.memo = pSlot.memo || '';
      slot.zoomScale = Math.min(160, Math.max(100, Number(pSlot.zoomScale) || 100));
      slot.zoomX = Math.min(30, Math.max(-30, Number(pSlot.zoomX) || 0));
      slot.zoomY = Math.min(30, Math.max(-30, Number(pSlot.zoomY) || 0));
      slot.searchKeyword = typeof pSlot.searchKeyword === 'string' ? pSlot.searchKeyword.trim() : '';

      const parsed = parseYouTubeInput(pSlot.rawInput);
      const targetChannelId =
        pSlot.channelId || (parsed.type === 'channel' ? parsed.id : null);
      const targetMode =
        pSlot.mode === 'api_search' && targetChannelId
          ? 'api_search'
          : pSlot.mode === 'channel_live' && targetChannelId
            ? 'channel_live'
            : parsed.type === 'channel'
              ? 'channel_live'
              : 'video';

      // 1. API最新ライブ自動探索モード（30分キャッシュ優先でクォータ保護）
      if (targetMode === 'api_search' && targetChannelId) {
        slot.mode = 'api_search';
        slot.channelId = targetChannelId;
        slot.rawInput = pSlot.rawInput || targetChannelId;
        slot.standbyWatch = false;
        this.dom.slots[i].urlInput.value = slot.rawInput;
        this.monitor?.resetSlotMonitor(i);
        this.runApiLiveSearchForSlot(i, { reason: 'project', bypassCache: false });
        continue;
      }

      // 2. @ハンドル指定の場合は非同期でチャンネルID解決して channel_live 登録
      if (parsed.type === 'handle') {
        slot.standbyWatch = false;
        this.monitor?.resetSlotMonitor(i);
        this.dom.slots[i].urlInput.value = parsed.raw;
        this.applySlotInput(i, parsed.raw, {
          silentToast: true,
          historyTitle: slot.memo || parsed.id
        });
        continue;
      }

      // 3. 標準 channel_live モード（プロジェクト切替時は日替わり最新枠へ再接続）
      if (targetMode === 'channel_live' && targetChannelId) {
        const sourceChanged =
          slot.sourceType !== 'channel' || slot.sourceId !== targetChannelId || slot.mode !== 'channel_live';
        if (sourceChanged) {
          slot.standbyWatch = false;
          this.monitor?.resetSlotMonitor(i);
        }
        slot.mode = 'channel_live';
        slot.channelId = targetChannelId;
        slot.rawInput = pSlot.rawInput || targetChannelId;
        slot.sourceType = 'channel';
        slot.sourceId = targetChannelId;
        this.dom.slots[i].urlInput.value = slot.rawInput;
        this.playerManager.loadSlotSource(i, 'channel', targetChannelId, {
          forceReload: true,
          fromUserAction: true
        });
        continue;
      }

      // 4. 通常動画ID（既存プレーヤー再利用）
      if (parsed.type === 'video') {
        const sourceChanged = slot.sourceType !== 'video' || slot.sourceId !== parsed.id;
        if (sourceChanged) {
          slot.standbyWatch = false;
          this.monitor?.resetSlotMonitor(i);
        }
        slot.mode = 'video';
        slot.channelId = targetChannelId;
        slot.rawInput = parsed.raw;
        slot.sourceType = 'video';
        slot.sourceId = parsed.id;
        this.dom.slots[i].urlInput.value = parsed.raw;
        this.playerManager.loadSlotSource(i, 'video', parsed.id, {
          fromUserAction: true
        });
        continue;
      }

      // 5. 空欄枠は停止＆プレースホルダー表示
      slot.mode = 'video';
      slot.channelId = null;
      slot.searchKeyword = '';
      slot.rawInput = '';
      slot.sourceType = null;
      slot.sourceId = null;
      slot.standbyWatch = false;
      this.dom.slots[i].urlInput.value = '';
      this.monitor?.resetSlotMonitor(i);
      this.playerManager.destroySlot(i);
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
      memo: slot.memo || '',
      mode: slot.mode || 'video',
      channelId: slot.channelId || null,
      searchKeyword: slot.searchKeyword || '',
      zoomScale: Number(slot.zoomScale) || 100,
      zoomX: Number(slot.zoomX) || 0,
      zoomY: Number(slot.zoomY) || 0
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

    if (this.state.activePresetId === presetId) this.state.activePresetId = null;
    if (this.editingPresetId === presetId) this.closePresetEditPanel();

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
     最新ライブ自動追っかけ機能（フェーズ10）
     - チャンネル追従モード切替（video / channel_live / api_search）
     - 動画URL・@ハンドルからのチャンネルID自動抽出
     - 複数同時ライブ局向け API最新ライブ自動探索（30分キャッシュ保護）
     - 主要ニュース・気象ライブのワンタップ登録候補
     ========================================================================== */

  _populateQuickNewsChips(slotId) {
    const sDom = this.dom.slots[slotId];
    const containers = [sDom.quickNewsChips, sDom.placeholderNewsChips].filter(Boolean);
    containers.forEach((container) => {
      container.innerHTML = '';
      RECOMMENDED_LIVE_CHANNELS.forEach((ch) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-quick-news';
        btn.dataset.quickChannelId = ch.channelId;
        btn.textContent = ch.shortLabel;
        btn.title = `「${ch.channelTitle}」の最新ライブを自動追っかけ登録（API不要）`;
        btn.addEventListener('click', () => {
          this.applyRecommendedNewsChannel(slotId, ch);
        });
        container.appendChild(btn);
      });
    });
  }

  applyRecommendedNewsChannel(slotId, ch) {
    if (this.tablet?.isTouchLocked) return;
    const slot = this.state.slots[slotId];
    if (!slot || !ch?.channelId) return;

    slot.memo = ch.channelTitle;
    this.dom.slots[slotId].urlInput.value = ch.channelId;
    this.applySlotInput(slotId, ch.channelId, {
      mode: 'channel_live',
      channelId: ch.channelId,
      historyTitle: ch.channelTitle,
      silentToast: true
    });
    this.showToast(
      `枠 ${slotId + 1} に「${ch.channelTitle}」を登録しました（🔁 最新ライブ自動追従ON）`
    );
  }

  /**
   * 各枠メニューの「🔁 チャンネル最新ライブを追従（ON/OFF）」ワンタップ切替
   */
  async toggleSlotChannelFollow(slotId) {
    const slot = this.state.slots[slotId];
    if (!slot) return;

    if (slot.mode === 'channel_live' || slot.mode === 'api_search') {
      await this.setSlotFollowMode(slotId, 'video');
    } else {
      await this.setSlotFollowMode(slotId, 'channel_live');
    }
  }

  /**
   * 枠の追従モード（video / channel_live / api_search）を切り替える
   */
  async setSlotFollowMode(slotId, nextMode) {
    const slot = this.state.slots[slotId];
    const sDom = this.dom.slots[slotId];
    if (!slot || !sDom) return;

    if (nextMode !== 'video' && nextMode !== 'channel_live' && nextMode !== 'api_search') {
      return;
    }

    // 1. 動画固定モード（追従OFF）
    if (nextMode === 'video') {
      const metrics = this.playerManager.getSlotPlaybackMetrics(slotId);
      const currentVideoId =
        slot.sourceType === 'video' && slot.sourceId
          ? slot.sourceId
          : metrics?.videoId || '';

      slot.mode = 'video';
      slot.standbyWatch = false;
      if (currentVideoId) {
        slot.sourceType = 'video';
        slot.sourceId = currentVideoId;
        slot.rawInput = currentVideoId;
        sDom.urlInput.value = currentVideoId;
        this.playerManager.loadSlotSource(slotId, 'video', currentVideoId, {
          fromUserAction: true
        });
      }
      this._syncSlotToActiveProject(slotId);
      saveState(this.state);
      this.renderSlot(slotId);
      this.renderSlotMonitor(slotId);
      this.showToast(
        currentVideoId
          ? `枠 ${slotId + 1} のチャンネル自動追従を OFF（動画固定: ${currentVideoId}）にしました`
          : `枠 ${slotId + 1} の追従モードを「動画固定」にしました`
      );
      return;
    }

    // 2. チャンネルIDが未解決なら動画IDから自動抽出を試行（API 1ユニット / ローカル辞書0ユニット）
    let targetChannelId = slot.channelId;
    if (!targetChannelId && slot.sourceType === 'video' && slot.sourceId) {
      this.showToast(`枠 ${slotId + 1}: 動画URLからチャンネルIDを自動抽出しています...`, {
        durationMs: 1800
      });
      const resolved = await resolveChannelFromVideoId(slot.sourceId);
      if (resolved.channelId) {
        targetChannelId = resolved.channelId;
        slot.channelId = resolved.channelId;
        if (!slot.memo && resolved.channelTitle) {
          slot.memo = resolved.channelTitle.slice(0, 32);
        }
      } else {
        sDom.autofollowPanel.classList.add('is-open');
        sDom.autofollowPanelBtn.setAttribute('aria-pressed', 'true');
        this.renderSlotAutoFollowUI(slotId);
        this.showToast(`枠 ${slotId + 1}: ${resolved.error}`, {
          isError: true,
          durationMs: 4200
        });
        return;
      }
    }

    if (!targetChannelId) {
      sDom.autofollowPanel.classList.add('is-open');
      sDom.autofollowPanelBtn.setAttribute('aria-pressed', 'true');
      this.renderSlotAutoFollowUI(slotId);
      this.showToast(
        `枠 ${slotId + 1}: チャンネルIDが未設定です。主要ニュース候補を選ぶか、チャンネルID（UC...）または@ハンドルを入力してください`,
        { isError: true, durationMs: 3800 }
      );
      return;
    }

    // 3. API最新ライブ自動探索モード（複数同時ライブ局向け・APIキー必須）
    if (nextMode === 'api_search') {
      if (!hasYouTubeApiKey()) {
        this.showToast(
          'API最新ライブ自動探索はYouTube Data APIキー設定時のみ有効です。「⚙️ 設定 → 管理・設定」からキーを登録してください',
          { isError: true, durationMs: 4200 }
        );
        return;
      }
      slot.mode = 'api_search';
      slot.channelId = targetChannelId;
      slot.standbyWatch = false;
      slot.searchKeyword = sDom.apiKeywordInput.value.trim().slice(0, 60);
      this._syncSlotToActiveProject(slotId);
      saveState(this.state);
      this.renderSlot(slotId);
      this.renderSlotMonitor(slotId);
      await this.runApiLiveSearchForSlot(slotId, { reason: 'manual', bypassCache: false });
      return;
    }

    // 4. 標準 channel_live モード（API不要・embed/live_stream?channel=UC...）
    slot.mode = 'channel_live';
    slot.channelId = targetChannelId;
    slot.sourceType = 'channel';
    slot.sourceId = targetChannelId;
    slot.rawInput = targetChannelId;
    sDom.urlInput.value = targetChannelId;
    this._syncSlotToActiveProject(slotId);
    saveState(this.state);

    this.monitor?.resetSlotMonitor(slotId);
    this.playerManager.loadSlotSource(slotId, 'channel', targetChannelId, {
      forceReload: true,
      fromUserAction: true
    });
    this.renderSlot(slotId);
    this.renderSlotMonitor(slotId);
    this.renderAllAudioUI();
    this.showToast(
      `枠 ${slotId + 1}: チャンネル最新ライブ自動追っかけを ON にしました（${targetChannelId}）`
    );
  }

  /**
   * API最新ライブ自動探索（search.list）を実行し、最新ライブ動画IDへ自動切替する
   * - 起動時・プロジェクト切替時は30分 localStorage キャッシュを再利用してAPI無料枠（10,000ユニット/日）を保護
   * - 配信終了（ENDED）検知時・手動「最新ライブ再探索」時のみ bypassCache: true で最新取得
   * @param {number} slotId
   * @param {{ reason?: 'startup' | 'project' | 'ended' | 'error' | 'manual', bypassCache?: boolean }} [options]
   */
  async runApiLiveSearchForSlot(slotId, { reason = 'manual', bypassCache = false } = {}) {
    const slot = this.state.slots[slotId];
    if (!slot || !slot.channelId) {
      this.monitor?.releaseSlotRecoveringLock(slotId, 'autofollow');
      return false;
    }

    // APIキー未設定時：起動/プロジェクト切替では暗転を避けて標準 channel_live へ安全フォールバック
    if (!hasYouTubeApiKey()) {
      this.monitor?.releaseSlotRecoveringLock(slotId, 'autofollow');
      if (reason === 'startup' || reason === 'project') {
        slot.sourceType = 'channel';
        slot.sourceId = slot.channelId;
        this.playerManager.loadSlotSource(slotId, 'channel', slot.channelId, {
          fromUserAction: reason === 'project'
        });
        this.renderSlot(slotId);
      } else {
        this.showToast(
          `枠 ${slotId + 1}: API最新ライブ探索にはYouTube Data APIキーが必要です`,
          { isError: true }
        );
      }
      return false;
    }

    const sDom = this.dom.slots[slotId];
    if (sDom?.apiRescanBtn) {
      sDom.apiRescanBtn.disabled = true;
      sDom.apiRescanBtn.textContent = '探索中...';
    }

    try {
      const result = await findLatestLiveVideoByApi({
        channelId: slot.channelId,
        keyword: slot.searchKeyword || '',
        bypassCache
      });

      if (result.error || !result.videoId) {
        if (reason === 'manual' || reason === 'ended' || reason === 'error') {
          this.showToast(`枠 ${slotId + 1}: ${result.error || '最新ライブが見つかりませんでした'}`, {
            isError: true,
            durationMs: 4000
          });
        }
        // 起動時に未解決かつソース空なら channel_live 埋め込みでフォールバック表示
        if ((reason === 'startup' || reason === 'project') && !slot.sourceId) {
          slot.sourceType = 'channel';
          slot.sourceId = slot.channelId;
          this.playerManager.loadSlotSource(slotId, 'channel', slot.channelId);
        }
        this.renderSlot(slotId);
        return false;
      }

      slot.mode = 'api_search';
      slot.sourceType = 'video';
      slot.sourceId = result.videoId;
      if (!slot.memo && result.channelTitle) {
        slot.memo = result.channelTitle.slice(0, 32);
      }
      this._syncSlotToActiveProject(slotId);
      saveState(this.state);

      this.playerManager.loadSlotSource(slotId, 'video', result.videoId, {
        fromUserAction: reason === 'manual' || this.playerManager.hasUserInteracted
      });
      this.renderSlot(slotId);
      this.renderAllAudioUI();

      if (reason === 'manual' || reason === 'ended' || reason === 'error') {
        const cacheTag = result.fromCache
          ? `（30分キャッシュ利用・残り約${result.remainingMinutes}分）`
          : '（API最新取得）';
        this.showToast(
          `枠 ${slotId + 1}: 最新ライブ「${(result.title || result.videoId).slice(0, 28)}」へ切替しました ${cacheTag}`
        );
      }
      return true;
    } finally {
      this.monitor?.releaseSlotRecoveringLock(slotId, 'autofollow');
      if (sDom?.apiRescanBtn) {
        sDom.apiRescanBtn.disabled = false;
        sDom.apiRescanBtn.textContent = '🔎 最新ライブ再探索';
      }
      this.renderSlotAutoFollowUI(slotId);
    }
  }

  /**
   * 動画URL入力後にバックグラウンドでチャンネルID（1ユニット）を自動抽出し、ワンタップ追従可能にする
   */
  async _backgroundResolveChannelForVideo(slotId, videoId) {
    if (!videoId) return;
    // APIキー設定時、またはローカルサンプル動画IDのみ自動抽出（API未設定時の不要なエラー通知は出さない）
    const resolved = await resolveChannelFromVideoId(videoId);
    if (!resolved.channelId) return;

    const currentSlot = this.state.slots[slotId];
    if (!currentSlot || currentSlot.sourceType !== 'video' || currentSlot.sourceId !== videoId) {
      return;
    }

    currentSlot.channelId = resolved.channelId;
    if (!currentSlot.memo && resolved.channelTitle) {
      currentSlot.memo = resolved.channelTitle.slice(0, 32);
    }
    this._syncSlotToActiveProject(slotId);
    saveState(this.state);
    this.renderSlot(slotId);
    this.showToast(
      `枠 ${slotId + 1}: チャンネル「${resolved.channelTitle || resolved.channelId}」を自動検出（「🔁 CH追従」で最新ライブ追っかけ可）`,
      { durationMs: 3200 }
    );
  }

  /**
   * 各枠の追従モードバッジ・トグルボタン・追従設定サブパネルの表示を最新化する
   */
  renderSlotAutoFollowUI(slotId) {
    const slot = this.state.slots[slotId];
    const sDom = this.dom.slots[slotId];
    if (!slot || !sDom) return;

    const mode = slot.mode || (slot.sourceType === 'channel' ? 'channel_live' : 'video');
    const hasSource = Boolean(slot.sourceId || slot.channelId);
    const isChannelLive = hasSource && mode === 'channel_live';
    const isApiSearch = hasSource && mode === 'api_search';
    const isFollowActive = isChannelLive || isApiSearch;

    sDom.root.dataset.followMode = mode;
    if (slot.channelId) {
      sDom.root.dataset.channelId = slot.channelId;
    } else {
      delete sDom.root.dataset.channelId;
    }

    // 左上隅の極小モードバッジ
    if (sDom.modeBadge) {
      sDom.modeBadge.classList.remove('is-visible', 'is-channel-live', 'is-api-search');
      if (isChannelLive) {
        sDom.modeBadge.classList.add('is-visible', 'is-channel-live');
        sDom.modeBadge.textContent = '🔁 CH追従';
        sDom.modeBadge.title = `チャンネル最新ライブ自動追っかけ中 (${slot.channelId})`;
      } else if (isApiSearch) {
        sDom.modeBadge.classList.add('is-visible', 'is-api-search');
        sDom.modeBadge.textContent = slot.searchKeyword
          ? `🔎 API:${slot.searchKeyword.slice(0, 8)}`
          : '🔎 API追従';
        sDom.modeBadge.title = `API最新ライブ自動探索中 (${slot.channelId})`;
      } else {
        sDom.modeBadge.textContent = '';
      }
    }

    // オーバーレイ内「🔁 CH追従」ワンタップボタン
    if (sDom.autofollowToggleBtn) {
      sDom.autofollowToggleBtn.classList.toggle('is-on', isChannelLive);
      sDom.autofollowToggleBtn.classList.toggle('is-api-mode', isApiSearch);
      sDom.autofollowToggleBtn.setAttribute('aria-pressed', String(isFollowActive));
      sDom.autofollowToggleBtn.textContent = isApiSearch
        ? '🔎 API追従ON'
        : isChannelLive
          ? '🔁 CH追従ON'
          : '🔁 CH追従';
    }

    // 「🔎 追従設定」ボタン
    if (sDom.autofollowPanelBtn) {
      const panelOpen = sDom.autofollowPanel.classList.contains('is-open');
      sDom.autofollowPanelBtn.classList.toggle('is-active', panelOpen || isApiSearch);
      sDom.autofollowPanelBtn.setAttribute('aria-pressed', String(panelOpen));
    }

    // サブパネル内の表示更新
    if (sDom.autofollowChannelInfo) {
      sDom.autofollowChannelInfo.textContent = slot.channelId
        ? `CH: ${slot.channelId}`
        : 'CH未紐付';
      sDom.autofollowChannelInfo.title = slot.channelId || 'チャンネルID未紐付';
    }

    const apiConfigured = hasYouTubeApiKey();
    sDom.followModeBtns.forEach((btn) => {
      const btnMode = btn.dataset.followMode;
      btn.classList.toggle('is-active', mode === btnMode);
      if (btnMode === 'api_search') {
        btn.title = apiConfigured
          ? '複数同時ライブ局向け：YouTube Data APIで最新ライブを自動探索（30分キャッシュ保護）'
          : 'YouTube Data APIキーを設定すると利用できます';
      }
    });

    if (sDom.apiKeywordInput && document.activeElement !== sDom.apiKeywordInput) {
      sDom.apiKeywordInput.value = slot.searchKeyword || '';
    }

    if (sDom.apiCacheStatus) {
      if (!apiConfigured) {
        sDom.apiCacheStatus.textContent =
          '💡 標準の「🔁 CH最新ライブ追従」はAPI不要です。複数同時ライブ局向けの「🔎 API自動探索」は設定でAPIキー登録後に利用できます。';
      } else if (!slot.channelId) {
        sDom.apiCacheStatus.textContent =
          'チャンネルID（UC...）、@ハンドル、または動画URLを読み込むと自動追従が有効になります。';
      } else {
        const cacheInfo = getApiLiveCacheInfo(slot.channelId, slot.searchKeyword || '');
        if (cacheInfo && cacheInfo.isValid) {
          sDom.apiCacheStatus.textContent = `📦 APIキャッシュ有効（残り約${cacheInfo.remainingMinutes}分 / 動画: ${cacheInfo.videoId}）— 配信終了時または「最新ライブ再探索」で即更新`;
        } else {
          sDom.apiCacheStatus.textContent =
            '✅ APIキー設定済み（100ユニット消費保護のため、起動・切替時は30分キャッシュを使用します）';
        }
      }
    }
  }

  /* ==========================================================================
     スロット単体のURL読込・クリア（@ハンドル・動画URL自動抽出対応）
     ========================================================================== */

  async applySlotInput(slotId, rawValue, options = {}) {
    const parsed = parseYouTubeInput(rawValue);
    const slot = this.state.slots[slotId];

    if (parsed.type === 'empty') {
      this.clearSlot(slotId);
      return true;
    }

    if (parsed.type === 'error') {
      this.showToast(`枠 ${slotId + 1}: ${parsed.message}`, { isError: true });
      this.dom.slots[slotId].urlInput.focus();
      return false;
    }

    // @ハンドルURL / @ハンドル単体入力 → チャンネルID自動抽出して channel_live 登録
    if (parsed.type === 'handle') {
      const resolved = await resolveChannelFromHandle(parsed.handle);
      if (!resolved.channelId) {
        this.showToast(`枠 ${slotId + 1}: ${resolved.error}`, {
          isError: true,
          durationMs: 4200
        });
        return false;
      }

      const sourceChanged =
        slot.sourceType !== 'channel' || slot.sourceId !== resolved.channelId;
      slot.rawInput = parsed.raw;
      slot.mode = 'channel_live';
      slot.channelId = resolved.channelId;
      slot.sourceType = 'channel';
      slot.sourceId = resolved.channelId;
      if (!slot.memo && resolved.channelTitle) {
        slot.memo = resolved.channelTitle.slice(0, 32);
      }
      if (sourceChanged) {
        slot.standbyWatch = false;
      }
      this._syncSlotToActiveProject(slotId);

      const historyTitle =
        options.historyTitle || slot.memo || resolved.channelTitle || parsed.id;
      recordHistoryEntry(this.state, {
        sourceType: 'channel',
        sourceId: resolved.channelId,
        title: historyTitle
      });
      saveState(this.state);

      if (sourceChanged) {
        this.monitor?.resetSlotMonitor(slotId);
      }

      this.playerManager.loadSlotSource(slotId, 'channel', resolved.channelId, {
        fromUserAction: true
      });
      this.renderSlot(slotId);
      this.renderSlotMonitor(slotId);
      this.renderAllAudioUI();
      this.renderHistoryList();
      if (this.chatPanelSlotId === slotId) {
        this._chatForceVodLoad = false;
        this._renderChatPanelContent();
      }

      if (!options.silentToast) {
        const viaLabel = resolved.fromLocalMap ? '内蔵辞書' : 'API取得';
        this.showToast(
          `枠 ${slotId + 1}: ${parsed.id}（${resolved.channelTitle || resolved.channelId}）を最新ライブ自動追従に設定しました（${viaLabel}）`
        );
      }
      return true;
    }

    // チャンネルID（UC...）または動画ID（11文字）
    const sourceChanged = slot.sourceType !== parsed.type || slot.sourceId !== parsed.id;
    slot.rawInput = parsed.raw;
    slot.sourceType = parsed.type;
    slot.sourceId = parsed.id;

    if (parsed.type === 'channel') {
      slot.channelId = parsed.id;
      slot.mode = options.mode === 'api_search' ? 'api_search' : 'channel_live';
    } else {
      slot.channelId = options.channelId || (sourceChanged ? null : slot.channelId);
      slot.mode = options.mode === 'api_search' && slot.channelId ? 'api_search' : 'video';
    }

    if (sourceChanged) {
      slot.standbyWatch = false;
    }
    this._syncSlotToActiveProject(slotId);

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
    this.renderSlotMonitor(slotId);
    this.renderAllAudioUI();
    this.renderHistoryList();
    if (this.chatPanelSlotId === slotId) {
      this._chatForceVodLoad = false;
      this._renderChatPanelContent();
    }

    if (!options.silentToast) {
      const label =
        parsed.type === 'channel'
          ? `枠 ${slotId + 1} にチャンネル最新ライブ自動追従（${parsed.id}）を設定しました`
          : `枠 ${slotId + 1} に動画（${parsed.id}）を読み込みました`;
      this.showToast(label);
    }

    // 動画URLが指定されチャンネルID未解決の場合、バックグラウンドで自動抽出（API設定時は1ユニット消費）
    if (parsed.type === 'video' && !slot.channelId) {
      this._backgroundResolveChannelForVideo(slotId, parsed.id);
    }

    return true;
  }

  clearSlot(slotId) {
    const slot = this.state.slots[slotId];
    const hadSource = Boolean(slot.sourceId || slot.rawInput || slot.channelId);

    slot.rawInput = '';
    slot.sourceType = null;
    slot.sourceId = null;
    slot.mode = 'video';
    slot.channelId = null;
    slot.searchKeyword = '';
    slot.standbyWatch = false;
    this._syncSlotToActiveProject(slotId);
    saveState(this.state);

    this.dom.slots[slotId].urlInput.value = '';
    this.monitor?.resetSlotMonitor(slotId);
    this.playerManager.destroySlot(slotId);
    this.renderSlot(slotId);
    this.renderSlotMonitor(slotId);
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
    this.renderSidebarState();
    this.renderLayoutMode();
    this.renderLayoutPositions();
    this.renderFocusOptionToggles();
    this.renderLiveSyncGlobalUI();
    this.renderStandbyWatchGlobalUI();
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
      this.renderSlotZoom(i);
      this.renderSlotMonitor(i);
    }
    this.renderAllAudioUI();
    this.renderPlaybackRatesUI();
  }

  renderSidebarState() {
    const collapsed = Boolean(this.state.ui.sidebarCollapsed);
    const autoHidden = Boolean(this.tablet?.controlsAutoHidden && !this.tablet?.isTouchLocked);
    const isHidden = collapsed || autoHidden;

    this.dom.appShell.classList.toggle('is-sidebar-collapsed', collapsed);
    this.dom.btnSidebarToggle.setAttribute('aria-expanded', String(!isHidden));
    this.dom.iconSidebarToggle.textContent = isHidden ? '◀' : '▶';
    this.dom.btnSidebarToggle.title = isHidden
      ? 'タップして右サイドバーを開く'
      : 'タップして右サイドバーを隠す（100%全画面表示）';

    this.dom.btnCollapseSidebar.textContent = collapsed
      ? '◀ 右サイドバーを再表示する'
      : '▶ 右サイドバーを格納する（100%全画面化）';
  }

  renderDuckingSettingUI() {
    const level = Math.min(40, Math.max(15, Number(this.state.ui.duckingLevel) || 25));
    if (document.activeElement !== this.dom.sliderDuckingLevel) {
      this.dom.sliderDuckingLevel.value = String(level);
    }
    this.dom.valueDuckingLevel.textContent = `${level}%`;
  }

  renderStandbyWatchGlobalUI() {
    const mins = Number(this.state.standbyWatch?.intervalMinutes) || 5;
    const soundOn = this.state.standbyWatch?.soundEnabled !== false;

    if (this.dom.selectStandbyInterval.value !== String(mins)) {
      this.dom.selectStandbyInterval.value = String(mins);
    }
    this.dom.btnToggleStandbySound.classList.toggle('is-on', soundOn);
    this.dom.btnToggleStandbySound.setAttribute('aria-pressed', String(soundOn));
    this.dom.stateStandbySound.textContent = soundOn ? 'ON' : 'OFF';
  }

  renderNetworkStatus({ online, recovering }) {
    const badge = this.dom.networkOfflineBadge;
    const statusText = this.dom.networkStatusText;
    const sideBadge = this.dom.sidebarOnlineBadge;

    if (!online) {
      badge.classList.add('is-visible');
      badge.classList.remove('is-recovering');
      badge.textContent = '📡 オフライン';
      if (sideBadge) {
        sideBadge.className = 'sidebar-status-pill is-offline';
        sideBadge.textContent = '● オフライン';
      }
      if (statusText) {
        statusText.textContent =
          '🌐 回線状態: オフライン（復帰検知から3秒待機後に異常枠を自動リカバリします）';
      }
    } else if (recovering) {
      badge.classList.add('is-visible', 'is-recovering');
      badge.textContent = '🔄 回線復帰：再同期中...';
      if (sideBadge) {
        sideBadge.className = 'sidebar-status-pill is-recovering';
        sideBadge.textContent = '🔄 再同期中';
      }
      if (statusText) {
        statusText.textContent = '🌐 回線状態: オンライン復帰検知 — 異常枠を順次再同期中...';
      }
    } else {
      badge.classList.remove('is-visible', 'is-recovering');
      if (sideBadge) {
        sideBadge.className = 'sidebar-status-pill is-online';
        sideBadge.textContent = '● オンライン';
      }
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

    this.dom.btnSidebarLiveSync.classList.toggle('is-on', enabled);
    this.dom.btnSidebarLiveSync.setAttribute('aria-pressed', String(enabled));
    this.dom.stateSidebarLiveSync.textContent = enabled ? 'ON' : 'OFF';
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

    this.dom.btnSidebarAdGuard.classList.toggle('is-on', enabled);
    this.dom.btnSidebarAdGuard.setAttribute('aria-pressed', String(enabled));
    this.dom.stateSidebarAdGuard.textContent = enabled ? 'ON' : 'OFF';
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

    this.dom.btnToggleAutoHide.classList.toggle('is-on', status.autoHideControls);
    this.dom.btnToggleAutoHide.setAttribute('aria-pressed', String(status.autoHideControls));
    this.dom.stateAutoHide.textContent = status.autoHideControls ? 'ON' : 'OFF';

    const showAutoHidden = Boolean(status.controlsAutoHidden && !status.isTouchLocked);
    this.dom.appShell.classList.toggle('is-controls-hidden', showAutoHidden);
    this.renderSidebarState();

    this.dom.touchLockOverlay.classList.toggle('is-active', status.isTouchLocked);
    if (!status.isTouchLocked) {
      this.dom.unlockProgressFill.style.transform = 'scaleX(0)';
      this.dom.unlockBtnLabel.textContent = '2秒長押しで解除';
    }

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
    const isChannel = slot.sourceType === 'channel' && Boolean(slot.sourceId);
    const info = this.monitor
      ? this.monitor.getSlotMonitorInfo(slotId)
      : {
          kind: hasSource ? (isChannel ? 'live' : 'vod') : 'none',
          delaySec: null,
          lastSyncAt: 0,
          isRecovering: false,
          recoveryStatusText: '',
          liveStartedNoticeActive: false
        };

    sDom.root.dataset.liveKind = info.kind;
    sDom.root.dataset.adStatus = info.adStatus || 'none';
    sDom.root.dataset.standbyWatch = String(Boolean(slot.standbyWatch && isChannel));
    sDom.root.dataset.liveStarted = String(Boolean(info.liveStartedNoticeActive));
    sDom.root.dataset.adRecoveryTotal = String(info.adRecoveryCountTotal || 0);
    if (info.lastSyncAt > 0) {
      sDom.root.dataset.lastLiveSyncAt = String(info.lastSyncAt);
    } else {
      delete sDom.root.dataset.lastLiveSyncAt;
    }

    // 待機監視バッジ ＆ 「🔴 LIVE開始」点滅バッジ
    const standbyOn = Boolean(isChannel && slot.standbyWatch);
    sDom.standbyBadge.classList.toggle('is-visible', standbyOn);
    sDom.liveStartedBadge.classList.toggle('is-visible', Boolean(info.liveStartedNoticeActive));

    sDom.standbyWatchBtn.disabled = !isChannel;
    sDom.standbyWatchBtn.classList.toggle('is-on', standbyOn);
    sDom.standbyWatchBtn.setAttribute('aria-pressed', String(standbyOn));
    sDom.standbyWatchBtn.textContent = standbyOn ? '📡 待機中' : '📡 待機監視';

    // エラーオーバーレイ内の「待機監視をONにする」案内ボタン
    sDom.errorStandbyBtn.classList.toggle('is-hidden', !isChannel);
    sDom.errorStandbyBtn.classList.toggle('is-on', standbyOn);
    sDom.errorStandbyBtn.textContent = standbyOn
      ? '📡 待機監視を停止'
      : '📡 待機監視をONにする';
    if (sDom.errorBox) {
      sDom.errorBox.classList.toggle('is-standby', standbyOn);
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
      } else if (adStatus === 'recovering') {
        adBadge.classList.add('is-recovering');
        adBadge.textContent = `🔄 ${info.adStatusLabel}`;
      } else if (adStatus === 'cooldown') {
        adBadge.classList.add('is-cooldown');
        adBadge.textContent = `⏳ ${info.adStatusLabel}`;
      } else if (adStatus === 'paused') {
        adBadge.classList.add('is-paused');
        adBadge.textContent = `⚠ ${info.adStatusLabel}`;
      }
    } else {
      adBadge.textContent = '';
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
      hint.textContent = '「＋ 追加」からプロジェクトを作成できます';
      container.appendChild(hint);
      return;
    }

    this.state.presets.forEach((preset) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isActive = this.state.activePresetId === preset.id;
      chip.className = `preset-chip${isActive ? ' is-active' : ''}`;
      chip.dataset.presetId = preset.id;
      chip.style.setProperty('--project-accent', sanitizeAccentColor(preset.accentColor, '#38bdf8'));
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

      chip.addEventListener('click', () => this.applyPreset(preset.id));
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
      summaryEl.textContent = filledParts.length ? filledParts.join(' ／ ') : '（4枠すべて空欄）';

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
      editBtn.addEventListener('click', () => this.openPresetEditPanel(preset.id));

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-sm btn-danger-outline';
      deleteBtn.textContent = '🗑 削除';
      deleteBtn.addEventListener('click', () => this.deletePreset(preset.id));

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

    // 左上隅の極小ラベル（#1〜#4・配信名）
    sDom.cornerLabel.textContent = slot.memo ? `#${slotId + 1} ${slot.memo}` : `#${slotId + 1}`;
    sDom.cornerLabel.title = sDom.cornerLabel.textContent;

    sDom.sourceBadge.classList.remove('is-video', 'is-channel', 'is-api-search');
    if (slot.mode === 'api_search' && slot.channelId) {
      sDom.sourceBadge.textContent = '🔎 API追従';
      sDom.sourceBadge.classList.add('is-api-search');
    } else if (slot.sourceType === 'channel' && slot.sourceId) {
      sDom.sourceBadge.textContent = '🔁 CH追従';
      sDom.sourceBadge.classList.add('is-channel');
    } else if (slot.sourceType === 'video' && slot.sourceId) {
      sDom.sourceBadge.textContent = '🎬 動画';
      sDom.sourceBadge.classList.add('is-video');
    } else {
      sDom.sourceBadge.textContent = '未読込';
    }

    this.renderSlotAutoFollowUI(slotId);

    if (slot.memo) {
      sDom.memoBtn.textContent = `📝 ${slot.memo}`;
      sDom.memoBtn.classList.add('has-memo');
    } else {
      sDom.memoBtn.textContent = '📝';
      sDom.memoBtn.classList.remove('has-memo');
    }

    this._renderSlotFavoriteButton(slotId);
    sDom.chatBtn.disabled = false;

    if (hasSource && status.errorMessage) {
      if (slot.sourceType === 'channel' && slot.standbyWatch) {
        const mins = Number(this.state.standbyWatch?.intervalMinutes) || 5;
        sDom.errorText.textContent = `📡 ライブ開始を待機監視中（${mins}分間隔で自動チェック・API消費ゼロ）`;
      } else {
        sDom.errorText.textContent = status.errorMessage;
      }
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

    // サイドバー「一時消音 / 復元」ボタン更新
    const isQuickMuted = Boolean(this._quickMuteSnapshot);
    this.dom.btnQuickMuteToggle.classList.toggle('is-quick-muted', isQuickMuted);
    this.dom.btnQuickMuteToggle.setAttribute('aria-pressed', String(isQuickMuted));
    this.dom.iconQuickMute.textContent = isQuickMuted ? '🔊' : '🔇';
    this.dom.labelQuickMute.textContent = isQuickMuted ? '音声バランスを復元' : '一時消音 / 復元';

    // サイドバー「メイン聴き」ボタン更新
    const isDuckActive = this.duckingMainSlotId !== null;
    this.dom.btnSidebarDuckingToggle.classList.toggle('is-active', isDuckActive);
    this.dom.btnSidebarDuckingToggle.setAttribute('aria-pressed', String(isDuckActive));
    this.dom.labelSidebarDucking.textContent = isDuckActive
      ? `メイン聴き中 (枠${this.duckingMainSlotId + 1})`
      : 'メイン聴き';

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

    // 右下隅の極小音声インジケータ
    sDom.miniAudioIndicator.textContent = isEffectivelyAudible ? '🔊' : '🔇';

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
    sDom.soloBtn.classList.toggle('is-active', isUnmutedSetting && unmutedCount === 1);

    if (document.activeElement !== sDom.volumeSlider) {
      sDom.volumeSlider.value = String(slot.volume);
    }
    sDom.volumeValue.textContent = String(slot.volume);
  }

  renderPlaybackRatesUI() {
    this.state.slots.forEach((slot, idx) => {
      this.dom.slots[idx].rateSelect.value = String(slot.playbackRate);
    });

    const firstRate = this.state.slots[0].playbackRate;
    const allSame = this.state.slots.every((s) => s.playbackRate === firstRate);

    this.dom.globalRateButtons.forEach((btn) => {
      const btnRate = Number(btn.dataset.rate);
      btn.classList.toggle('is-active', allSame && btnRate === firstRate);
    });
  }

  /* ==========================================================================
     4画面 URL / QRコード瞬間同期 ＆ Android Web Share Target（非競合分岐）
     ========================================================================== */

  _bindShareAndQrEvents() {
    // 4画面をURL/QR共有モーダル
    this.dom.btnOpenQrShare.addEventListener('click', () => this.openQrShareModal());
    this.dom.btnCloseQrShareModal.addEventListener('click', () => this.closeQrShareModal());
    this.dom.qrShareModal.addEventListener('click', (ev) => {
      if (ev.target === this.dom.qrShareModal) this.closeQrShareModal();
    });

    this.dom.btnCopyQrShareUrl.addEventListener('click', async () => {
      const urlText = this.dom.inputQrShareUrl.value;
      if (!urlText) return;
      this.dom.inputQrShareUrl.focus();
      this.dom.inputQrShareUrl.select();

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(urlText);
          this.showToast('4画面の共有URLをクリップボードにコピーしました');
          return;
        } catch {
          // テキスト選択フォールバック
        }
      }
      this.showToast('共有URLを選択しました（コピーしてご利用ください）');
    });

    // 4画面同期受信確認モーダル（?q=...）
    this.dom.btnCloseSyncModal.addEventListener('click', () => this.closeQuadSyncReceiveModal());
    this.dom.btnCancelSyncModal.addEventListener('click', () => this.closeQuadSyncReceiveModal());
    this.dom.quadSyncReceiveModal.addEventListener('click', (ev) => {
      if (ev.target === this.dom.quadSyncReceiveModal) this.closeQuadSyncReceiveModal();
    });

    this.dom.btnSyncOpenTemp.addEventListener('click', () => {
      this._applyReceivedQuadSync({ saveAsProject: false });
    });

    this.dom.btnSyncSaveOpen.addEventListener('click', () => {
      this._applyReceivedQuadSync({ saveAsProject: true });
    });

    // Web Share Target 受信モーダル（?url= / ?text= / ?title=）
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

        this.assignDirectSourceToPosition(
          {
            sourceType: item.type,
            sourceId: item.type === 'handle' ? item.raw : item.id,
            title: item.sharedTitle || item.id
          },
          safePos,
          posNames[safePos] || `枠 ${safePos + 1}`
        );
        this.closeShareModal();
      });
    });
  }

  openQrShareModal() {
    if (this.tablet?.isTouchLocked) return;
    this.closeControlDrawer();
    this.closeSearchDrawer();

    try {
      const { url, summary } = buildQuadShareUrl(this.state);
      if (summary.activeSlotCount === 0) {
        this.showToast('共有するには1枠以上に動画またはチャンネルを設定してください', {
          isError: true
        });
        return;
      }

      const layoutLabel = summary.layoutMode === 'main-sub' ? '1大＋3小' : '2×2均等';
      const zoomPart = summary.hasCustomZoom ? '・ズーム設定含む' : '';
      this.dom.qrShareSummary.textContent = `「${summary.projectName}」（${summary.activeSlotCount}枠・${layoutLabel}${zoomPart}）をカメラで読み取るだけで別端末へ瞬間同期できます。`;
      this.dom.inputQrShareUrl.value = url;

      renderQrCodeToCanvas(this.dom.qrShareCanvas, url, { size: 240, margin: 4 });
      this.dom.qrShareModal.classList.add('is-open');
    } catch (err) {
      this.showToast(err.message || 'QRコードの生成に失敗しました', { isError: true });
    }
  }

  closeQrShareModal() {
    this.dom.qrShareModal.classList.remove('is-open');
  }

  /**
   * 起動時クエリを検査し、?q=（4画面同期）と Web Share Target（?url/?text/?title）を非競合で分岐する
   */
  _checkIncomingUrlParams() {
    const params = new URLSearchParams(window.location.search);

    // 1. 4画面瞬間同期 (?q=...) を最優先で判定
    if (params.has('q')) {
      try {
        const decoded = decodeQuadShareParam(params.get('q'));
        this.pendingQuadSync = decoded;
        const layoutLabel = decoded.layoutMode === 'main-sub' ? '1大＋3小' : '2×2均等';
        this.dom.syncReceiveMeta.textContent = `構成名: 「${decoded.projectName}」 / レイアウト: ${layoutLabel}`;

        const listEl = this.dom.syncReceiveSlotsList;
        listEl.innerHTML = '';
        decoded.slots.forEach((s, idx) => {
          const li = document.createElement('li');
          li.className = 'sync-preview-item';

          const left = document.createElement('span');
          if (s.sourceId) {
            const kind = s.sourceType === 'channel' ? '📡' : '🎬';
            left.textContent = `枠${idx + 1}: ${kind} ${s.memo || s.sourceId}`;
          } else {
            left.textContent = `枠${idx + 1}: （空欄）`;
          }
          li.appendChild(left);

          if (s.zoomScale !== 100 || s.zoomX !== 0 || s.zoomY !== 0) {
            const zBadge = document.createElement('span');
            zBadge.className = 'sync-preview-zoom';
            zBadge.textContent = `🔍 ${s.zoomScale}%`;
            li.appendChild(zBadge);
          }

          listEl.appendChild(li);
        });

        this.dom.quadSyncReceiveModal.classList.add('is-open');
      } catch (err) {
        this._clearUrlParams(['q']);
        this.showToast(err.message || '共有URLの読み込みに失敗しました', { isError: true });
      }
      return;
    }

    // 2. Android「共有」メニュー（Web Share Target API）
    const hasShareParam = params.has('url') || params.has('text') || params.has('title');
    if (!hasShareParam) return;

    const extracted = extractYouTubeFromSharedParams({
      url: params.get('url'),
      text: params.get('text'),
      title: params.get('title')
    });

    if (!extracted) {
      this._clearUrlParams(['url', 'text', 'title']);
      this.showToast('共有データから有効なYouTubeリンクを検出できませんでした', {
        isError: true
      });
      return;
    }

    this.pendingShareItem = extracted;
    this.dom.shareModalTitle.textContent =
      extracted.type === 'channel' || extracted.type === 'handle'
        ? '📲 共有されたチャンネルを受け取りました'
        : '📲 共有された動画を受け取りました';

    this.dom.shareSourceBadge.classList.remove('is-video', 'is-channel');
    if (extracted.type === 'channel') {
      this.dom.shareSourceBadge.textContent = '🔁 CH最新ライブ追従';
      this.dom.shareSourceBadge.classList.add('is-channel');
    } else if (extracted.type === 'handle') {
      this.dom.shareSourceBadge.textContent = '🔁 @ハンドル（CH自動追従）';
      this.dom.shareSourceBadge.classList.add('is-channel');
    } else {
      this.dom.shareSourceBadge.textContent = '🎬 動画';
      this.dom.shareSourceBadge.classList.add('is-video');
    }

    this.dom.shareReceivedTitle.textContent = extracted.sharedTitle || '';
    this.dom.shareReceivedUrl.textContent = extracted.raw;
    this.dom.shareReceiveModal.classList.add('is-open');
  }

  _applyReceivedQuadSync({ saveAsProject }) {
    const syncData = this.pendingQuadSync;
    if (!syncData) {
      this.closeQuadSyncReceiveModal();
      return;
    }

    if (this.focusedSlotId !== null) {
      this.exitFocusMode();
    }

    this._quickMuteSnapshot = null;
    this.clearAudioDucking({ restore: true, notify: false });
    this.monitor?.notifyPresetSwitched();

    this.state.ui.layoutMode = syncData.layoutMode;
    this.state.ui.slotPositions = [0, 1, 2, 3];

    for (let i = 0; i < 4; i += 1) {
      const src = syncData.slots[i];
      const slot = this.state.slots[i];
      slot.memo = src.memo || '';
      slot.zoomScale = src.zoomScale;
      slot.zoomX = src.zoomX;
      slot.zoomY = src.zoomY;
      slot.standbyWatch = false;
      this.monitor?.resetSlotMonitor(i);

      if (src.sourceType && src.sourceId) {
        slot.rawInput = src.rawInput;
        slot.sourceType = src.sourceType;
        slot.sourceId = src.sourceId;
        slot.mode = src.mode || (src.sourceType === 'channel' ? 'channel_live' : 'video');
        slot.channelId = src.channelId || (src.sourceType === 'channel' ? src.sourceId : null);
        slot.searchKeyword = src.searchKeyword || '';
        this.dom.slots[i].urlInput.value = src.rawInput;
        this.playerManager.loadSlotSource(i, src.sourceType, src.sourceId, {
          fromUserAction: true
        });
        recordHistoryEntry(this.state, {
          sourceType: src.sourceType,
          sourceId: src.sourceId,
          title: src.memo || src.sourceId
        });
      } else {
        slot.rawInput = '';
        slot.sourceType = null;
        slot.sourceId = null;
        slot.mode = 'video';
        slot.channelId = null;
        slot.searchKeyword = '';
        this.dom.slots[i].urlInput.value = '';
        this.playerManager.destroySlot(i);
      }
    }

    if (saveAsProject) {
      const savedProject = createPresetFromState(this.state, {
        name: syncData.projectName,
        icon: '📱',
        accentColor: '#a855f7',
        audioMode: 'keep',
        layoutMode: syncData.layoutMode
      });
      this.state.presets.push(savedProject);
      this.state.activePresetId = savedProject.id;
    } else {
      this.state.activePresetId = null;
    }

    saveState(this.state);
    this.renderAll();
    this.closeQuadSyncReceiveModal();

    this.showToast(
      saveAsProject
        ? `共有構成「📱 ${syncData.projectName}」を新規プロジェクトとして保存し読み込みました`
        : `共有構成「${syncData.projectName}」を一時的に読み込みました`
    );
  }

  closeQuadSyncReceiveModal() {
    const wasOpen =
      this.dom.quadSyncReceiveModal.classList.contains('is-open') || Boolean(this.pendingQuadSync);
    this.pendingQuadSync = null;
    this.dom.quadSyncReceiveModal.classList.remove('is-open');
    if (wasOpen) {
      this._clearUrlParams(['q']);
    }
  }

  closeShareModal() {
    const wasOpen =
      this.dom.shareReceiveModal.classList.contains('is-open') || Boolean(this.pendingShareItem);
    this.pendingShareItem = null;
    this.dom.shareReceiveModal.classList.remove('is-open');
    if (wasOpen) {
      this._clearUrlParams(['url', 'text', 'title']);
    }
  }

  _clearUrlParams(keysToRemove) {
    try {
      const current = new URL(window.location.href);
      let changed = false;
      keysToRemove.forEach((key) => {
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
      // history API が利用不可でも安全に継続
    }
  }

  /* ==========================================================================
     選択枠ライブチャット・右端320pxスライドパネル
     ========================================================================== */

  _bindChatPanelEvents() {
    this.dom.btnCloseChatPanel.addEventListener('click', () => this.closeChatPanel());

    this.dom.btnReloadChat.addEventListener('click', () => {
      if (this.chatPanelSlotId === null) return;
      this._renderChatPanelContent({ forceRefreshIframe: true });
      this.showToast(`枠 ${this.chatPanelSlotId + 1} のライブチャットを再読込しました`);
    });

    this.dom.btnOpenChatExternal.addEventListener('click', () => {
      if (this.chatPanelSlotId !== null) this._openChatExternal(this.chatPanelSlotId);
    });

    this.dom.btnChatNoticeExternal.addEventListener('click', () => {
      if (this.chatPanelSlotId !== null) this._openChatExternal(this.chatPanelSlotId);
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

  closeChatPanel() {
    this.chatPanelSlotId = null;
    this._chatForceVodLoad = false;
    this.dom.chatSlidePanel.classList.remove('is-open');
    this.dom.chatIframeHost.innerHTML = '';
    this.dom.chatNoticeBox.classList.remove('is-visible');
  }

  _renderChatPanelContent({ forceRefreshIframe = false } = {}) {
    const slotId = this.chatPanelSlotId;
    if (slotId === null) return;

    const slot = this.state.slots[slotId];
    const metrics = this.playerManager.getSlotPlaybackMetrics(slotId);
    const mInfo = this.monitor?.getSlotMonitorInfo(slotId);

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

    if (!hasSource) {
      showNotice(
        `枠 ${slotId + 1} は未設定です。上のタブから再生中の枠を選ぶか、枠へライブ配信を読み込んでください。`
      );
      return;
    }

    if (!resolvedVideoId) {
      showNotice(
        `枠 ${slotId + 1}（チャンネルID: ${slot.sourceId}）の現在配信中の動画IDを取得できませんでした。ライブ再生が開始された後に「動画IDを再取得」を押すか、動画URLを直接指定してください。`,
        { showRetry: true, showExternal: true }
      );
      return;
    }

    const isVod = slot.sourceType === 'video' && mInfo?.kind === 'vod';
    if (isVod && !this._chatForceVodLoad) {
      showNotice(
        `枠 ${slotId + 1} は通常動画（アーカイブ）のためライブチャット非対応の可能性があります。ライブ配信またはチャットリプレイの場合は下のボタンから読込をお試しください。`,
        { showForce: true, showExternal: true }
      );
      return;
    }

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
      window.open(
        `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(videoId)}`,
        '_blank',
        'noopener,noreferrer'
      );
      this.showToast(`枠 ${slotId + 1} のライブチャットを別タブで開きました`);
    } else if (slot.sourceType === 'channel') {
      window.open(
        `https://www.youtube.com/channel/${encodeURIComponent(slot.sourceId)}/live`,
        '_blank',
        'noopener,noreferrer'
      );
      this.showToast(`枠 ${slotId + 1} のチャンネルライブページを別タブで開きました`);
    }
  }

  /* ==========================================================================
     常時ミニ時計 ＆ 夜間減光フィルター
     ========================================================================== */

  _bindMiniClockAndDimmerEvents() {
    this.dom.sliderNightDimmer.addEventListener('input', () => {
      const level = Math.min(75, Math.max(0, Math.round(Number(this.dom.sliderNightDimmer.value))));
      this.state.ui.nightDimmerLevel = level;
      this.renderNightDimmerUI();
      scheduleSaveState(this.state, 150);
    });

    this.dom.btnResetNightDimmer.addEventListener('click', () => {
      this.state.ui.nightDimmerLevel = 0;
      saveState(this.state);
      this.renderNightDimmerUI();
      this.showToast('夜間減光フィルターを解除（0%）しました');
    });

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

  renderNightDimmerUI() {
    const level = Math.min(75, Math.max(0, Math.round(Number(this.state.ui.nightDimmerLevel) || 0)));
    this.dom.nightDimmerOverlay.style.setProperty('--dimmer-alpha', (level / 100).toFixed(2));
    this.dom.nightDimmerOverlay.dataset.dimmerLevel = String(level);

    if (document.activeElement !== this.dom.sliderNightDimmer) {
      this.dom.sliderNightDimmer.value = String(level);
    }
    this.dom.valueNightDimmer.textContent = `${level}%`;
    this.dom.btnResetNightDimmer.disabled = level === 0;
  }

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
      this._updateAllClocks();
    }
  }

  /* ==========================================================================
     ローカルQA検証時 (?qa=1) 専用模擬バー
     ========================================================================== */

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
        this.monitor?.simulateAdForTest(id, { videoId: 'AD_MOCK_ID1', duration: 30, adState: null });
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-sim-ad-clear', '本編復帰', (id) => {
        this.monitor?.clearAdSimulationForTest(id);
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-standby-check', '待機再確認', (id) => {
        this.monitor?.triggerStandbyCheckNowForTest(id);
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-standby-start', '待機LIVE開始模擬', (id) => {
        this.monitor?.simulateStandbyLiveStartForTest(id);
      })
    );
    bar.appendChild(
      makeBtn('qa-btn-sim-ended', '配信終了模擬(ENDED)', (id) => {
        this.monitor?.simulateStreamEndedForTest(id);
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
