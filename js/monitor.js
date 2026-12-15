/**
 * QuadTube ライブ自動最新化・フリーズ自動復旧・CM自動対策モジュール（フェーズ3＋フェーズ5）
 *
 * 主な責務:
 * 1. 安全なライブ判定（getVideoData()?.isLive 安全参照 ＋ channel枠 ＋ getDuration() 増加検知）
 *    により、通常動画（VOD）の誤シークを防止する。
 * 2. 定期自動最新化（5/10/15/30分間隔、プリセット切替後15秒待機、再生中かつ遅延15秒以上の枠のみ、
 *    通信スパイク防止のため1秒ずつずらして seekTo(duration, true) を実行）。
 * 3. 再生エラー・フリーズ自動復旧（ヘルスチェック：一時エラーまたは20秒以上のバッファリング／
 *    再生位置停止を検知した該当枠のみ自動再読込。最大リトライ回数と段階的クールダウンで
 *    無限ループを防止し、復旧後も元のミュート・音量を維持）。
 * 4. CM（広告）推測検知・自動ミュート・チャンネル自動復帰（フェーズ5）
 *    - クロスオリジン制約下で 動画ID不一致 / ライブ尺急減(<=120秒) / getAdState補助判定 を監視。
 *    - モードA（強制リロード: 3秒待機後自動復帰）とモードB（安全・推奨: CM中一時ミュート＋60秒超過or停止/エラー時復帰）。
 *    - 60秒クールダウン ＋ 5分以内最大2回上限で無限リロードループを防止。
 *    - 既存のフリーズ自動復旧と共通の枠ごと排他ロック（isRecovering）で競合を防止。
 */

const POLL_INTERVAL_MS = 2000; // ヘルスチェック・遅延計測・CM監視の共通周期（2秒）
const STAGGER_DELAY_MS = 1000; // 複数枠最新化時のスタッガー間隔（1秒ずらし）
const AUTO_SYNC_MIN_DELAY_SEC = 15; // 定期自動最新化の遅延しきい値（15秒以上）
const PRESET_COOLDOWN_MS = 15000; // プリセット切替後の自動最新化・CM検知の待機時間（15秒）

const FREEZE_THRESHOLD_MS = 20000; // バッファリング／スタックのフリーズ判定時間（20秒）
const MAX_RECOVERY_RETRIES = 3; // フリーズ自動復旧の連続最大リトライ回数
const RECOVERY_COOLDOWNS_MS = [15000, 30000, 60000]; // 段階的クールダウン（15s → 30s → 60s）
const HEALTHY_RESET_MS = 6000; // 正常再生がこの時間続いたらフリーズリトライカウンタをリセット
const RECOVERING_LOCK_TIMEOUT_MS = 15000; // 共通排他フラグ (isRecovering) の安全自動解放上限（15秒）

// CM自動対策 定数
const AD_GRACE_PERIOD_MS = 15000; // 読込・切替・再読込直後のCM誤検知防止グレース期間（15秒）
const AD_SHORT_DURATION_MAX_SEC = 120; // ライブ配信の尺急減判定しきい値（2分以下）
const AD_FORCE_RELOAD_WAIT_MS = 3000; // モードA：CM検知後に自動復帰へ移行する待機時間（3秒）
const AD_MUTE_TIMEOUT_MS = 60000; // モードB：本編に戻らない場合に自動復帰へ移行する上限時間（60秒）
const AD_RECOVERY_COOLDOWN_MS = 60000; // CM自動復帰後のクールダウン期間（60秒）
const AD_RECOVERY_WINDOW_MS = 300000; // 連続自動復帰回数の計測ウィンドウ（5分間）
const AD_MAX_RECOVERIES_IN_WINDOW = 2; // 5分以内の自動復帰最大回数（2回）
const NETWORK_RECOVERY_WAIT_MS = 3000; // Wi-Fi/回線復帰後の安定待機時間（3秒）

// 最新ライブ自動追っかけ（日替わり配信切替の自動再接続）定数（フェーズ10）
const AUTO_FOLLOW_ENDED_COOLDOWN_MS = 15000; // ENDED 連続発火のクールダウン（15秒）
const AUTO_FOLLOW_ERROR_COOLDOWN_MS = 30000; // エラー起因の自動追っかけクールダウン（30秒）
const AUTO_FOLLOW_WINDOW_MS = 300000; // 連続自動追従の計測ウィンドウ（5分間）
const AUTO_FOLLOW_MAX_ENDED_IN_WINDOW = 3; // 5分以内のENDED自動追従上限（3回）
const AUTO_FOLLOW_MAX_ERROR_IN_WINDOW = 2; // 5分以内のエラー自動追従上限（2回）

// 再読み込みしても解決しない恒久エラーコード（無限リロード対象外）
const PERMANENT_ERROR_CODES = new Set([2, 100, 101, 150]);

export class QuadMonitor {
  /**
   * @param {object} params
   * @param {object} params.state アプリ状態オブジェクト
   * @param {import('./player.js').QuadPlayerManager} params.playerManager プレーヤー管理インスタンス
   * @param {(slotId: number, info: object) => void} params.onSlotMonitorUpdate 監視状態更新通知
   * @param {(message: string, options?: { isError?: boolean }) => void} params.onNotify トースト通知コールバック
   */
  constructor({
    state,
    playerManager,
    onSlotMonitorUpdate,
    onNotify,
    onNetworkStatusChange,
    onLiveStarted,
    onApiSearchNeeded
  }) {
    this.state = state;
    this.playerManager = playerManager;
    this.onSlotMonitorUpdate = onSlotMonitorUpdate;
    this.onNotify = onNotify;
    this.onNetworkStatusChange = onNetworkStatusChange;
    this.onLiveStarted = onLiveStarted;
    this.onApiSearchNeeded = onApiSearchNeeded;

    this.pollTimerId = null;
    this.autoSyncTimerId = null;
    this.staggerTimerIds = [];
    this.presetCooldownUntil = 0;

    // Wi-Fi/回線監視ランタイム状態（フェーズ7）
    this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    this.networkRecovering = false;
    this.networkWaitTimerId = null;
    this.networkStaggerTimerIds = [];
    this._boundOnline = () => this._handleNetworkOnline();
    this._boundOffline = () => this._handleNetworkOffline();

    // 各枠のランタイム監視データ
    this.slots = [0, 1, 2, 3].map((slotId) => this._createEmptySlotMonitor(slotId));
  }

  _createEmptySlotMonitor(slotId) {
    const now = Date.now();
    return {
      slotId,
      // ライブ判定用メトリクス
      kind: 'none', // 'none' | 'live' | 'vod'
      delaySec: null,
      dvrAvailable: false,
      lastDuration: 0,
      durationGrowthCount: 0,
      durationGrowing: false,
      lastSyncAt: 0,
      lastSyncAction: null,

      // ヘルスチェック・自動復旧用メトリクス（isRecovering はCM自動復帰と共通排他）
      bufferingSince: null,
      lastTimeSample: null,
      stuckSince: null,
      healthyPlayingSince: null,
      retryCount: 0,
      nextRetryAllowedAt: 0,
      recoveryExhausted: false,
      isRecovering: false,
      recoveringSource: null, // 'health' | 'ad' | null
      recoveringStartedAt: 0,
      recoveryStatusText: '',

      // CM検知・自動ミュート・チャンネル自動復帰用メトリクス（フェーズ5）
      expectedVideoId: null,
      seenNormalLiveDuration: false,
      adGraceUntil: now + AD_GRACE_PERIOD_MS,
      adDetected: false,
      adDetectedAt: null,
      adReason: '',
      adStatus: 'none', // 'none' | 'cm-muted' | 'recovering' | 'cooldown' | 'paused'
      adStatusLabel: '',
      adCooldownUntil: 0,
      adRecoveryTimestamps: [],
      adLoopSuppressed: false,
      adLoopSuppressedNotified: false,
      adRecoveryCountTotal: 0,

      // 待機チャンネル「ライブ開始」自動検知（フェーズ9）
      standbyNextCheckAt: 0,
      standbyCheckCount: 0,
      liveStartedNoticeActive: false,
      liveStartedNoticeUntil: 0,

      // 最新ライブ自動追っかけ（フェーズ10）
      hasPlayedSuccessfully: false,
      autoFollowCooldownUntil: 0,
      autoFollowTimestamps: [],
      autoFollowPaused: false,
      autoFollowCountTotal: 0,

      // テスト・検証用模擬メトリクス上書き（通常時は null）
      testMetricOverride: null
    };
  }

  /**
   * 監視タイマーおよび定期ライブ最新化タイマーを開始する
   */
  start() {
    this.stop();
    this.pollTimerId = window.setInterval(() => this._pollTick(), POLL_INTERVAL_MS);
    this.rescheduleAutoSyncTimer();
    window.addEventListener('online', this._boundOnline);
    window.addEventListener('offline', this._boundOffline);
    this._emitNetworkStatus();
  }

  /**
   * 全タイマーおよびネットワーク監視リスナーを停止する
   */
  stop() {
    if (this.pollTimerId !== null) {
      clearInterval(this.pollTimerId);
      this.pollTimerId = null;
    }
    this._clearAutoSyncTimer();
    this._clearStaggerTimers();
    this._clearNetworkTimers();
    window.removeEventListener('online', this._boundOnline);
    window.removeEventListener('offline', this._boundOffline);
  }

  _clearNetworkTimers() {
    if (this.networkWaitTimerId !== null) {
      clearTimeout(this.networkWaitTimerId);
      this.networkWaitTimerId = null;
    }
    this.networkStaggerTimerIds.forEach((id) => clearTimeout(id));
    this.networkStaggerTimerIds = [];
  }

  _emitNetworkStatus() {
    if (typeof this.onNetworkStatusChange === 'function') {
      this.onNetworkStatusChange({
        online: this.isOnline,
        recovering: this.networkRecovering
      });
    }
  }

  /**
   * 回線切断（offline）検知ハンドラ
   */
  _handleNetworkOffline() {
    this.isOnline = false;
    this.networkRecovering = false;
    this._clearNetworkTimers();
    this._emitNetworkStatus();
    this._notify('オフラインになりました（回線復帰時に自動で再同期します）', { isError: true });
  }

  /**
   * 回線復帰（online）検知ハンドラ：3秒待機後に異常枠を1秒ずつずらして一括自動リカバリ
   */
  _handleNetworkOnline({ waitMs = NETWORK_RECOVERY_WAIT_MS } = {}) {
    this.isOnline = true;
    this._clearNetworkTimers();
    this.networkRecovering = true;
    this._emitNetworkStatus();

    const safeWait = Math.max(0, Number(waitMs));
    this.networkWaitTimerId = window.setTimeout(() => {
      this.networkWaitTimerId = null;
      if (!this.isOnline) {
        this.networkRecovering = false;
        this._emitNetworkStatus();
        return;
      }
      this._runNetworkRecoveryBatch();
    }, safeWait);
  }

  /**
   * 回線復帰後にエラー・停止・バッファリング状態の枠を抽出し、1秒ずらしで自動再読込＆最新同期する
   */
  _runNetworkRecoveryBatch() {
    const now = Date.now();
    const targets = [];

    for (let slotId = 0; slotId < 4; slotId += 1) {
      const cfg = this.state.slots[slotId];
      const m = this.slots[slotId];
      const metrics = this._getEffectiveMetrics(slotId);
      if (!cfg || !cfg.sourceType || !cfg.sourceId || !metrics) continue;

      // すでに排他ロック中なら二重リロードしない
      if (this._isSlotRecoveringLocked(m, now)) continue;

      const needsRecovery =
        !metrics.isReady ||
        Boolean(metrics.errorMessage) ||
        metrics.playerState === -1 ||
        metrics.playerState === 0 ||
        metrics.playerState === 3 ||
        metrics.playerState === 5;

      if (needsRecovery) {
        targets.push(slotId);
      }
    }

    if (targets.length === 0) {
      this.networkRecovering = false;
      this._emitNetworkStatus();
      this._notify('オンラインに復帰しました（全画面正常再生中）');
      return;
    }

    this._notify(`回線復帰を検知しました（${targets.length}枠を1秒ずつずらして自動リカバリします）`);

    targets.forEach((slotId, idx) => {
      const delay = idx * STAGGER_DELAY_MS;
      const runOne = () => {
        if (!this.isOnline) return;
        const m = this.slots[slotId];
        const cfg = this.state.slots[slotId];
        const ts = Date.now();
        if (!m || !cfg || !cfg.sourceType || !cfg.sourceId) return;
        if (this._isSlotRecoveringLocked(m, ts)) return;

        m.isRecovering = true;
        m.recoveringSource = 'network';
        m.recoveringStartedAt = ts;
        m.adGraceUntil = ts + AD_GRACE_PERIOD_MS;
        m.recoveryStatusText = '回線復帰中';
        m.bufferingSince = null;
        m.stuckSince = null;
        m.recoveryExhausted = false;
        m.lastSyncAt = ts;
        m.lastSyncAction = 'network-recover';

        this.playerManager.reloadSlotPreservingState(slotId, {
          preferSoftReload: false,
          seekToLiveOnReady: m.kind === 'live',
          clearCmTempMuted: false,
          fromUserAction: this.playerManager.hasUserInteracted
        });
        this._emitUpdate(slotId);

        if (idx === targets.length - 1) {
          this.networkRecovering = false;
          this._emitNetworkStatus();
        }
      };

      if (delay === 0) {
        runOne();
      } else {
        const timerId = window.setTimeout(runOne, delay);
        this.networkStaggerTimerIds.push(timerId);
      }
    });
  }

  /**
   * テスト・検証用：オフライン／オンライン復帰を模擬実行する
   */
  simulateNetworkOfflineForTest() {
    this._handleNetworkOffline();
    return { online: this.isOnline, recovering: this.networkRecovering };
  }

  simulateNetworkOnlineForTest(options = {}) {
    this._handleNetworkOnline(options);
    return { online: this.isOnline, recovering: this.networkRecovering };
  }

  _clearAutoSyncTimer() {
    if (this.autoSyncTimerId !== null) {
      clearInterval(this.autoSyncTimerId);
      this.autoSyncTimerId = null;
    }
  }

  _clearStaggerTimers() {
    this.staggerTimerIds.forEach((id) => clearTimeout(id));
    this.staggerTimerIds = [];
  }

  /**
   * プリセット切替直後に呼び出し、15秒間の待機グレースを設定＆全枠のCMループ抑止カウントをリセットする
   */
  notifyPresetSwitched() {
    const now = Date.now();
    this.presetCooldownUntil = now + PRESET_COOLDOWN_MS;
    this._clearStaggerTimers();

    for (let slotId = 0; slotId < 4; slotId += 1) {
      const m = this.slots[slotId];
      if (!m) continue;
      m.adGraceUntil = now + AD_GRACE_PERIOD_MS;
      m.adDetected = false;
      m.adDetectedAt = null;
      m.adReason = '';
      m.adStatus = 'none';
      m.adStatusLabel = '';
      m.adCooldownUntil = 0;
      m.adRecoveryTimestamps = [];
      m.adLoopSuppressed = false;
      m.adLoopSuppressedNotified = false;
      m.autoFollowCooldownUntil = 0;
      m.autoFollowTimestamps = [];
      m.autoFollowPaused = false;
      m.testMetricOverride = null;
      this.playerManager.setSlotCmTempMuted(slotId, false);
      this._emitUpdate(slotId);
    }
  }

  /**
   * CM自動対策のON/OFF切替時に呼び出し、OFF時は一時ミュートと状態バッジを即時クリアする
   */
  notifyAdGuardConfigChanged() {
    if (!this.state.adGuard?.enabled) {
      for (let slotId = 0; slotId < 4; slotId += 1) {
        this._clearSlotAdActiveState(slotId, { resetLoopState: false });
      }
    } else {
      const now = Date.now();
      for (let slotId = 0; slotId < 4; slotId += 1) {
        this._inspectSlot(slotId, now);
      }
    }
  }

  /**
   * スロットのソース変更・クリア・手動再読込時にその枠の監視カウンタ（CMループ抑止含む）を完全リセットする
   * @param {number} slotId
   */
  resetSlotMonitor(slotId) {
    const prev = this.slots[slotId];
    if (!prev) return;
    this.playerManager.setSlotCmTempMuted(slotId, false);
    this.slots[slotId] = this._createEmptySlotMonitor(slotId);
    this._emitUpdate(slotId);
  }

  /**
   * 指定スロットの現在の監視ステータスを取得する
   * @param {number} slotId
   */
  getSlotMonitorInfo(slotId) {
    const m = this.slots[slotId];
    return {
      kind: m.kind,
      delaySec: m.delaySec,
      dvrAvailable: m.dvrAvailable,
      lastSyncAt: m.lastSyncAt,
      lastSyncAction: m.lastSyncAction,
      retryCount: m.retryCount,
      maxRetries: MAX_RECOVERY_RETRIES,
      recoveryExhausted: m.recoveryExhausted,
      isRecovering: m.isRecovering,
      recoveringSource: m.recoveringSource,
      recoveryStatusText: m.recoveryStatusText,
      // CM自動対策ステータス
      expectedVideoId: m.expectedVideoId,
      adDetected: m.adDetected,
      adReason: m.adReason,
      adStatus: m.adStatus,
      adStatusLabel: m.adStatusLabel,
      adLoopSuppressed: m.adLoopSuppressed,
      adRecoveryCountInWindow: m.adRecoveryTimestamps.length,
      adRecoveryCountTotal: m.adRecoveryCountTotal,
      // 待機チャンネル監視ステータス（フェーズ9）
      standbyNextCheckAt: m.standbyNextCheckAt,
      standbyCheckCount: m.standbyCheckCount,
      liveStartedNoticeActive: m.liveStartedNoticeActive,
      // 最新ライブ自動追っかけステータス（フェーズ10）
      autoFollowPaused: m.autoFollowPaused,
      autoFollowCountTotal: m.autoFollowCountTotal
    };
  }

  /**
   * 外部非同期処理（API最新ライブ再探索など）の完了時に共通排他ロックを安全に解放する
   * @param {number} slotId
   * @param {string | null} [expectedSource=null]
   */
  releaseSlotRecoveringLock(slotId, expectedSource = null) {
    const m = this.slots[slotId];
    if (!m) return;
    if (expectedSource && m.recoveringSource !== expectedSource) return;
    m.isRecovering = false;
    m.recoveringSource = null;
    m.recoveringStartedAt = 0;
    m.recoveryStatusText = '';
    this._emitUpdate(slotId);
  }

  _emitUpdate(slotId) {
    if (typeof this.onSlotMonitorUpdate === 'function') {
      this.onSlotMonitorUpdate(slotId, this.getSlotMonitorInfo(slotId));
    }
  }

  /**
   * 定期ライブ最新化タイマーを設定（ON/OFF・間隔変更時に呼び出す）
   */
  rescheduleAutoSyncTimer() {
    this._clearAutoSyncTimer();

    if (!this.state.liveSync?.enabled) {
      return;
    }

    const minutes = Number(this.state.liveSync.intervalMinutes) || 10;
    const intervalMs = Math.max(1, minutes) * 60 * 1000;

    this.autoSyncTimerId = window.setInterval(() => {
      this.runAutoLiveSync();
    }, intervalMs);
  }

  /**
   * 枠ごとの共通リロード排他フラグ (isRecovering) がロック中か判定（タイムアウト安全解放付き）
   */
  _isSlotRecoveringLocked(m, now) {
    if (!m.isRecovering) return false;
    if (m.recoveringStartedAt > 0 && now - m.recoveringStartedAt >= RECOVERING_LOCK_TIMEOUT_MS) {
      m.isRecovering = false;
      m.recoveringSource = null;
      m.recoveringStartedAt = 0;
      m.recoveryStatusText = '';
      if (m.adStatus === 'recovering') {
        m.adStatus = m.adLoopSuppressed ? 'paused' : 'none';
        m.adStatusLabel = m.adLoopSuppressed ? '復帰一時停止（手動復帰可）' : '';
      }
      return false;
    }
    return true;
  }

  /**
   * 2秒周期のメイン監視ティック（ライブ判定・遅延算出・フリーズ検知・CM検知）
   */
  _pollTick() {
    const now = Date.now();
    for (let slotId = 0; slotId < 4; slotId += 1) {
      this._inspectSlot(slotId, now);
    }
  }

  /**
   * 単一スロットのメトリクス取得（通常は実プレーヤー、テスト模擬時のみ上書きマージ）
   */
  _getEffectiveMetrics(slotId) {
    const raw = this.playerManager.getSlotPlaybackMetrics(slotId);
    const m = this.slots[slotId];
    if (!raw || !m || !m.testMetricOverride) {
      return raw;
    }
    return {
      ...raw,
      ...m.testMetricOverride
    };
  }

  /**
   * 単一スロットのライブ判定・遅延秒数・ヘルスチェック・CM推測検知を実行する
   */
  _inspectSlot(slotId, now) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    const metrics = this._getEffectiveMetrics(slotId);

    if (!cfg || !cfg.sourceType || !cfg.sourceId || !metrics || !metrics.activeId) {
      if (
        m.kind !== 'none' ||
        m.delaySec !== null ||
        m.recoveryExhausted ||
        m.isRecovering ||
        m.adDetected ||
        m.adStatus !== 'none'
      ) {
        this.playerManager.setSlotCmTempMuted(slotId, false);
        this.slots[slotId] = this._createEmptySlotMonitor(slotId);
        this._emitUpdate(slotId);
      }
      return;
    }

    // タイムアウトによる排他ロック安全解放チェック
    this._isSlotRecoveringLocked(m, now);

    // 動画ID指定枠は expectedVideoId を即座に確定
    if (cfg.sourceType === 'video' && cfg.sourceId) {
      m.expectedVideoId = cfg.sourceId;
    }

    // 1. duration 増加検知（初回 0 -> 正値 の変化は除外し、正値からの明確な増加が2回以上でライブ判定）
    //    ※CM検知中はCMの短い尺で lastDuration を汚染しないようスキップ
    if (metrics.isReady && metrics.playerState === 1) {
      m.hasPlayedSuccessfully = true;
    }
    if (!m.adDetected && metrics.isReady && metrics.playerState === 1 && metrics.duration > 0) {
      if (m.lastDuration > 0 && metrics.duration > m.lastDuration + 0.5) {
        m.durationGrowthCount += 1;
        if (m.durationGrowthCount >= 2) {
          m.durationGrowing = true;
        }
      }
      m.lastDuration = metrics.duration;
    }

    // 2. 安全なライブ判定（通常動画VODの誤シーク防止）
    let nextKind = 'vod';
    if (cfg.sourceType === 'channel') {
      nextKind = 'live';
    } else if (metrics.isLiveFlag === true) {
      nextKind = 'live';
    } else if (metrics.isLiveFlag === false) {
      nextKind = m.durationGrowing ? 'live' : 'vod';
    } else if (m.durationGrowing) {
      nextKind = 'live';
    } else {
      nextKind = 'vod';
    }

    m.kind = nextKind;
    m.dvrAvailable = metrics.duration > 0;

    if (nextKind === 'live' && metrics.isReady && metrics.duration > 0 && !m.adDetected) {
      m.delaySec = Math.max(0, Math.round(metrics.duration - metrics.currentTime));
    } else {
      m.delaySec = null;
    }

    // 3. CM（広告）推測検知・自動ミュート・チャンネル自動復帰（フェーズ5）
    this._checkSlotAdGuard(slotId, cfg, metrics, now);

    // 4. 待機チャンネルのライブ開始自動検知（フェーズ9・APIクォータ0）
    this._checkSlotStandbyWatch(slotId, cfg, metrics, now);

    // 5. ヘルスチェック（バッファリング20秒以上継続 または 再生位置20秒以上停止）
    this._checkSlotHealth(slotId, metrics, now);

    this._emitUpdate(slotId);
  }

  /* ==========================================================================
     待機チャンネル「ライブ開始」自動検知（フェーズ9・APIクォータ消費ゼロ）
     ========================================================================== */

  _getStandbyIntervalMs() {
    const mins = Number(this.state.standbyWatch?.intervalMinutes);
    const valid = [3, 5, 10].includes(mins) ? mins : 5;
    return valid * 60 * 1000;
  }

  /**
   * 特定枠の待機監視 ON/OFF 変更時に次回チェック時刻を初期化する
   * @param {number} slotId
   */
  notifyStandbyWatchChanged(slotId) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg) return;

    if (cfg.standbyWatch && cfg.sourceType === 'channel') {
      m.standbyNextCheckAt = Date.now() + this._getStandbyIntervalMs();
      m.liveStartedNoticeActive = false;
      m.liveStartedNoticeUntil = 0;
    } else {
      m.standbyNextCheckAt = 0;
      if (m.recoveringSource === 'standby') {
        m.isRecovering = false;
        m.recoveringSource = null;
        m.recoveringStartedAt = 0;
        m.recoveryStatusText = '';
      }
    }
    this._emitUpdate(slotId);
  }

  /**
   * 待機監視チェック間隔変更時に全待機枠の次回チェック時刻を再設定する
   */
  rescheduleStandbyWatches() {
    const now = Date.now();
    const intervalMs = this._getStandbyIntervalMs();
    for (let slotId = 0; slotId < 4; slotId += 1) {
      const cfg = this.state.slots[slotId];
      const m = this.slots[slotId];
      if (cfg?.standbyWatch && cfg.sourceType === 'channel' && m) {
        m.standbyNextCheckAt = now + intervalMs;
        this._emitUpdate(slotId);
      }
    }
  }

  /**
   * 枠上の「🔴 LIVE開始」点滅バッジを手動消去する
   * @param {number} slotId
   */
  dismissLiveStartedNotice(slotId) {
    const m = this.slots[slotId];
    if (!m) return;
    m.liveStartedNoticeActive = false;
    m.liveStartedNoticeUntil = 0;
    this._emitUpdate(slotId);
  }

  /**
   * 待機監視中スロットの PLAYING 遷移検知およびバックグラウンド定期再チェック
   */
  _checkSlotStandbyWatch(slotId, cfg, metrics, now) {
    const m = this.slots[slotId];
    if (!m) return;

    if (m.liveStartedNoticeActive && m.liveStartedNoticeUntil > 0 && now >= m.liveStartedNoticeUntil) {
      m.liveStartedNoticeActive = false;
      m.liveStartedNoticeUntil = 0;
    }

    if (!cfg.standbyWatch || cfg.sourceType !== 'channel') {
      return;
    }

    // 1. プレーヤーが PLAYING (1) へ遷移したらライブ開始と判定し、待機監視を自動完了
    if (metrics.playerState === 1 && !metrics.errorMessage) {
      cfg.standbyWatch = false;
      m.standbyNextCheckAt = 0;
      if (m.recoveringSource === 'standby') {
        m.isRecovering = false;
        m.recoveringSource = null;
        m.recoveringStartedAt = 0;
        m.recoveryStatusText = '';
      }
      m.liveStartedNoticeActive = true;
      m.liveStartedNoticeUntil = now + 60000;
      if (typeof this.onLiveStarted === 'function') {
        this.onLiveStarted(slotId);
      }
      return;
    }

    // 2. 未再生（エラー／停止／待機）状態なら設定間隔ごとに1枠のみ再チェック
    if (!this.isOnline) return;
    if (m.standbyNextCheckAt === 0) {
      m.standbyNextCheckAt = now + this._getStandbyIntervalMs();
      return;
    }

    if (now >= m.standbyNextCheckAt && !this._isSlotRecoveringLocked(m, now)) {
      m.standbyNextCheckAt = now + this._getStandbyIntervalMs();
      m.standbyCheckCount += 1;
      m.isRecovering = true;
      m.recoveringSource = 'standby';
      m.recoveringStartedAt = now;
      m.recoveryStatusText = '配信開始を確認中';
      m.adGraceUntil = now + AD_GRACE_PERIOD_MS;

      this.playerManager.reloadSlotPreservingState(slotId, {
        preferSoftReload: false,
        fromUserAction: this.playerManager.hasUserInteracted
      });
    }
  }

  /* ==========================================================================
     CM（広告）推測検知・自動ミュート・チャンネル自動復帰（フェーズ5）
     ========================================================================== */

  _clearSlotAdActiveState(slotId, { resetLoopState = false } = {}) {
    const m = this.slots[slotId];
    if (!m) return;

    m.adDetected = false;
    m.adDetectedAt = null;
    m.adReason = '';
    if (resetLoopState) {
      m.adCooldownUntil = 0;
      m.adRecoveryTimestamps = [];
      m.adLoopSuppressed = false;
      m.adLoopSuppressedNotified = false;
    }
    if (m.adStatus !== 'recovering') {
      m.adStatus = m.adLoopSuppressed && !resetLoopState ? 'paused' : 'none';
      m.adStatusLabel =
        m.adLoopSuppressed && !resetLoopState ? '復帰一時停止（手動復帰可）' : '';
    }
    this.playerManager.setSlotCmTempMuted(slotId, false);
    this._emitUpdate(slotId);
  }

  /**
   * クロスオリジン制約下でのCM推測検知とモードA/Bの動作実行
   */
  _checkSlotAdGuard(slotId, cfg, metrics, now) {
    const m = this.slots[slotId];

    // CM自動対策が OFF の場合は一時ミュート等を解除して何もしない
    if (!this.state.adGuard?.enabled) {
      if (m.adDetected || m.adStatus !== 'none' || metrics.cmTempMuted) {
        this._clearSlotAdActiveState(slotId, { resetLoopState: false });
      }
      return;
    }

    const isAdStateFlag = typeof metrics.adState === 'number' && metrics.adState > 0;

    // 本編情報の学習（広告フラグが立っておらず、通常尺で再生中のとき）
    if (metrics.isReady && metrics.playerState === 1 && !isAdStateFlag) {
      const isNormalDuration =
        metrics.duration === 0 || metrics.duration > AD_SHORT_DURATION_MAX_SEC;

      if (m.kind === 'live' && isNormalDuration) {
        m.seenNormalLiveDuration = true;
      }
      if (cfg.sourceType === 'channel' && !m.expectedVideoId && metrics.videoId && isNormalDuration) {
        m.expectedVideoId = metrics.videoId;
      }
    }

    // プリセット切替直後・読込直後・自動復帰直後の 15秒グレース期間中は誤検知防止のため判定スキップ
    const inGracePeriod = now < this.presetCooldownUntil || now < m.adGraceUntil;
    if (inGracePeriod) {
      return;
    }

    // 恒久エラー状態や未準備状態は対象外（ただし既にCM検知中ならモードBのエラー/停止時復帰へ流す）
    if (!metrics.isReady && !m.adDetected) {
      return;
    }

    // ユーザーが一時停止中 (PAUSED === 2) の枠は誤検知を避けてスキップ
    if (metrics.playerState === 2 && !m.adDetected) {
      return;
    }

    // --- 3つの推測検知条件を評価 ---
    let detectedReason = '';
    const isPlayingOrBuffering = metrics.playerState === 1 || metrics.playerState === 3;

    // 条件3（補助判定）: getAdState() が広告再生中を示した場合
    if (isAdStateFlag) {
      detectedReason = '広告再生状態を検知 (getAdState)';
    }

    // 条件1: 動画IDの不一致（expectedVideoId と異なる、または空になった場合）
    if (
      !detectedReason &&
      isPlayingOrBuffering &&
      m.expectedVideoId &&
      (!metrics.videoId || metrics.videoId !== m.expectedVideoId)
    ) {
      detectedReason = '動画IDの不一致を検知';
    }

    // 条件2: ライブ再生時間の急減（通常尺ライブ再生中に 0 < duration <= 120 秒へ変化）
    if (
      !detectedReason &&
      isPlayingOrBuffering &&
      m.kind === 'live' &&
      m.seenNormalLiveDuration &&
      metrics.duration > 0 &&
      metrics.duration <= AD_SHORT_DURATION_MAX_SEC
    ) {
      detectedReason = `ライブ尺の急減を検知（${Math.round(metrics.duration)}秒）`;
    }

    const mode =
      this.state.adGuard?.mode === 'force-reload' ? 'force-reload' : 'mute-first';

    // === ケースA: CM（または本編からの逸脱）を検知中 ===
    if (detectedReason) {
      if (!m.adDetected) {
        m.adDetected = true;
        m.adDetectedAt = now;
        m.adReason = detectedReason;
        // 元の音声設定（state.slots[].muted/volume）を破壊せず即座に一時ミュート
        this.playerManager.setSlotCmTempMuted(slotId, true);
      }

      const elapsedMs = now - (m.adDetectedAt || now);
      const isStoppedOrErrored =
        metrics.playerState === 0 ||
        metrics.playerState === -1 ||
        metrics.playerState === 5 ||
        Boolean(metrics.errorMessage);

      // 自動復帰を発動すべきか判定
      const shouldRecover =
        mode === 'force-reload'
          ? elapsedMs >= AD_FORCE_RELOAD_WAIT_MS
          : elapsedMs >= AD_MUTE_TIMEOUT_MS || isStoppedOrErrored;

      if (shouldRecover) {
        this._attemptAdRecovery(slotId, cfg, metrics, now);
      } else if (!m.isRecovering) {
        // 待機中・一時ミュート中のバッジ状態を反映
        if (m.adLoopSuppressed) {
          m.adStatus = 'paused';
          m.adStatusLabel = '復帰一時停止（手動復帰可）';
        } else if (now < m.adCooldownUntil) {
          m.adStatus = 'cooldown';
          m.adStatusLabel = 'ループ抑止';
        } else {
          m.adStatus = 'cm-muted';
          m.adStatusLabel = 'CMミュート中';
        }
      }
      return;
    }

    // === ケースB: CM検知中に再生停止/エラーへ遷移した場合（モードB: 停止時復帰） ===
    if (m.adDetected) {
      const isStoppedOrErrored =
        metrics.playerState === 0 ||
        metrics.playerState === -1 ||
        metrics.playerState === 5 ||
        Boolean(metrics.errorMessage);

      if (isStoppedOrErrored) {
        this._attemptAdRecovery(slotId, cfg, metrics, now);
        return;
      }

      // === ケースC: 本編への復帰を確認（元のミュート・音量へ自動復元） ===
      if (metrics.playerState === 1 || metrics.playerState === 3) {
        m.adDetected = false;
        m.adDetectedAt = null;
        m.adReason = '';
        this.playerManager.setSlotCmTempMuted(slotId, false);

        if (m.adLoopSuppressed) {
          m.adStatus = 'paused';
          m.adStatusLabel = '復帰一時停止（手動復帰可）';
        } else if (now < m.adCooldownUntil) {
          m.adStatus = 'cooldown';
          m.adStatusLabel = 'ループ抑止';
        } else {
          m.adStatus = 'none';
          m.adStatusLabel = '';
        }

        this._notify(`枠 ${slotId + 1}: 本編復帰を検知し、元の音声設定を復元しました`);
      }
      return;
    }

    // === ケースD: 通常時（クールダウン終了で「ループ抑止」バッジを自動解除） ===
    if (m.adStatus === 'cooldown' && now >= m.adCooldownUntil) {
      m.adStatus = m.adLoopSuppressed ? 'paused' : 'none';
      m.adStatusLabel = m.adLoopSuppressed ? '復帰一時停止（手動復帰可）' : '';
    }
  }

  /**
   * CM検知からのチャンネル／動画自動復帰を実行する
   * - 共通排他フラグ (isRecovering) チェック
   * - 5分以内最大2回上限 ＋ 60秒クールダウンによる無限リロードループ防止
   */
  _attemptAdRecovery(slotId, cfg, _metrics, now) {
    const m = this.slots[slotId];
    if (!m || !cfg || !cfg.sourceType || !cfg.sourceId) return;

    // 既存のフリーズ自動復旧と競合しないよう共通の排他フラグを確認
    if (this._isSlotRecoveringLocked(m, now)) {
      return;
    }

    // 直近5分以内の自動復帰履歴のみを残す
    m.adRecoveryTimestamps = m.adRecoveryTimestamps.filter(
      (ts) => now - ts <= AD_RECOVERY_WINDOW_MS
    );

    // 1. 連続上限チェック（5分以内に最大2回）
    if (m.adLoopSuppressed || m.adRecoveryTimestamps.length >= AD_MAX_RECOVERIES_IN_WINDOW) {
      m.adLoopSuppressed = true;
      m.adStatus = 'paused';
      m.adStatusLabel = '復帰一時停止（手動復帰可）';
      // 復帰は停止するがCM中の一時ミュートは維持する
      if (m.adDetected) {
        this.playerManager.setSlotCmTempMuted(slotId, true);
      }
      if (!m.adLoopSuppressedNotified) {
        m.adLoopSuppressedNotified = true;
        this._notify(
          `枠 ${slotId + 1}: 5分以内に自動復帰が${AD_MAX_RECOVERIES_IN_WINDOW}回発動したため自動復帰を一時停止しました（手動復帰可）`,
          { isError: true }
        );
      }
      this._emitUpdate(slotId);
      return;
    }

    // 2. クールダウンチェック（直近の自動復帰から60秒間は再復帰しない）
    if (now < m.adCooldownUntil) {
      m.adStatus = 'cooldown';
      m.adStatusLabel = 'ループ抑止';
      if (m.adDetected) {
        this.playerManager.setSlotCmTempMuted(slotId, true);
      }
      this._emitUpdate(slotId);
      return;
    }

    // 3. 自動復帰の実行（排他ロック取得・履歴記録・60秒クールダウン・15秒グレース開始）
    m.adRecoveryTimestamps.push(now);
    m.adRecoveryCountTotal += 1;
    m.adCooldownUntil = now + AD_RECOVERY_COOLDOWN_MS;
    m.adGraceUntil = now + AD_GRACE_PERIOD_MS;

    m.isRecovering = true;
    m.recoveringSource = 'ad';
    m.recoveringStartedAt = now;
    m.recoveryStatusText = '';
    m.bufferingSince = null;
    m.stuckSince = null;

    m.adDetected = false;
    m.adDetectedAt = null;
    m.adReason = '';
    m.adStatus = 'recovering';
    m.adStatusLabel = '自動復帰中';

    const isChannel = cfg.sourceType === 'channel';
    // チャンネルID枠は embed/live_stream?channel=UC... 再初期化、動画ID枠は loadVideoById（ライブなら最新シーク）
    this.playerManager.reloadSlotPreservingState(slotId, {
      preferSoftReload: !isChannel,
      seekToLiveOnReady: !isChannel && m.kind === 'live',
      clearCmTempMuted: true,
      fromUserAction: this.playerManager.hasUserInteracted
    });

    this._emitUpdate(slotId);
    this._notify(
      `枠 ${slotId + 1}: CM検知のため元の${isChannel ? 'チャンネル' : '動画'}へ自動復帰します（${m.adRecoveryTimestamps.length}/${AD_MAX_RECOVERIES_IN_WINDOW}回目）`
    );
  }

  /* ==========================================================================
     再生エラー・フリーズ自動復旧（フェーズ3 ヘルスチェック）
     ========================================================================== */

  /**
   * 再生エラー・バッファリング停滞・再生位置スタックの検知と自動復旧トリガー
   */
  _checkSlotHealth(slotId, metrics, now) {
    const m = this.slots[slotId];

    // エラーが既に恒久エラーまたはリトライ上限停止中の場合は追加のバッファ判定をしない
    if (m.recoveryExhausted) {
      m.bufferingSince = null;
      m.stuckSince = null;
      return;
    }

    const state = metrics.playerState;

    // バッファリング状態 (YT.PlayerState.BUFFERING === 3)
    if (state === 3) {
      m.healthyPlayingSince = null;
      m.stuckSince = null;
      if (m.bufferingSince === null) {
        m.bufferingSince = now;
      } else if (
        now - m.bufferingSince >= FREEZE_THRESHOLD_MS &&
        now >= m.nextRetryAllowedAt &&
        !this._isSlotRecoveringLocked(m, now)
      ) {
        m.bufferingSince = null;
        this._attemptAutoRecovery(slotId, 'バッファリングが20秒以上継続');
      }
      return;
    }

    m.bufferingSince = null;

    // 再生中 (YT.PlayerState.PLAYING === 1) の再生位置進行チェック
    if (state === 1 && metrics.isReady) {
      const curr = metrics.currentTime;
      const nearEnd = metrics.duration > 0 && metrics.duration - curr < 1.5;

      if (m.lastTimeSample !== null && Math.abs(curr - m.lastTimeSample) < 0.05 && !nearEnd) {
        m.healthyPlayingSince = null;
        if (m.stuckSince === null) {
          m.stuckSince = now;
        } else if (
          now - m.stuckSince >= FREEZE_THRESHOLD_MS &&
          now >= m.nextRetryAllowedAt &&
          !this._isSlotRecoveringLocked(m, now)
        ) {
          m.stuckSince = null;
          this._attemptAutoRecovery(slotId, '再生位置が20秒以上停止');
        }
      } else {
        // 正常に再生が進行している
        m.stuckSince = null;
        m.lastTimeSample = curr;
        if (m.isRecovering) {
          m.isRecovering = false;
          m.recoveringSource = null;
          m.recoveringStartedAt = 0;
          m.recoveryStatusText = '';
          if (m.adStatus === 'recovering') {
            m.adStatus = m.adLoopSuppressed ? 'paused' : 'none';
            m.adStatusLabel = m.adLoopSuppressed ? '復帰一時停止（手動復帰可）' : '';
          }
        }
        if (m.retryCount > 0) {
          if (m.healthyPlayingSince === null) {
            m.healthyPlayingSince = now;
          } else if (now - m.healthyPlayingSince >= HEALTHY_RESET_MS) {
            m.retryCount = 0;
            m.nextRetryAllowedAt = 0;
            m.healthyPlayingSince = null;
          }
        }
      }
      return;
    }

    // 一時停止 (2) や終了 (0) 時はフリーズとみなさない
    m.stuckSince = null;
    m.lastTimeSample = null;
    m.healthyPlayingSince = null;
  }

  /**
   * YT.Player の onError 発生時に player.js から呼び出されるハンドラ
   * @param {number} slotId
   * @param {number} errorCode
   * @param {string} _errorMessage
   */
  handlePlayerError(slotId, errorCode, _errorMessage) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m) return;

    // 待機監視中のチャンネルが未配信エラーを返した場合は排他ロックだけ解放し次回間隔まで静かに待機する
    if (cfg?.standbyWatch && cfg.sourceType === 'channel') {
      m.isRecovering = false;
      m.recoveringSource = null;
      m.recoveringStartedAt = 0;
      m.recoveryStatusText = '';
      this._emitUpdate(slotId);
      return;
    }

    // 恒久エラー（2: 無効ID, 100: 削除/非公開, 101/150: 埋め込み不可・現在未配信）
    // ※自動追っかけモード（channel_live / api_search）で「一度再生成功した後に」100/101/150が発生した場合
    //   （＝日替わり配信枠が切り替わって旧枠が終了したケース）のみクールダウン付きで最新ライブへ自動再接続する。
    //   読込直後から元々未配信の場合は無駄な再接続やトースト連打を行わず、待機監視案内に委ねる。
    if (PERMANENT_ERROR_CODES.has(Number(errorCode))) {
      if (
        Number(errorCode) !== 2 &&
        m.hasPlayedSuccessfully &&
        cfg &&
        cfg.channelId &&
        (cfg.mode === 'channel_live' || cfg.mode === 'api_search')
      ) {
        const triggered = this._triggerAutoFollowReconnect(slotId, {
          reason: 'error',
          errorCode: Number(errorCode)
        });
        if (triggered) {
          return;
        }
      }
      m.isRecovering = false;
      m.recoveringSource = null;
      m.recoveringStartedAt = 0;
      m.recoveryStatusText = '';
      this._emitUpdate(slotId);
      return;
    }

    // CM検知中にエラーが発生した場合はCM自動復帰側へ委譲（共通排他により二重実行を防止）
    if (this.state.adGuard?.enabled && m.adDetected) {
      const metrics = this._getEffectiveMetrics(slotId);
      this._attemptAdRecovery(slotId, cfg, metrics, Date.now());
      return;
    }

    // 自動追っかけモードのチャンネル枠で一時エラーが発生した場合も最新ライブ再接続を試行
    if (cfg && cfg.channelId && (cfg.mode === 'channel_live' || cfg.mode === 'api_search')) {
      const triggered = this._triggerAutoFollowReconnect(slotId, {
        reason: 'error',
        errorCode: Number(errorCode)
      });
      if (triggered) {
        return;
      }
    }

    // 一時的・HTML5エラー (コード5等) はフリーズ自動復旧を試行
    this._attemptAutoRecovery(slotId, `再生エラー（コード: ${errorCode}）`);
  }

  /**
   * 配信終了（YT.PlayerState.ENDED === 0）検知時に player.js から即時呼び出されるハンドラ
   * - channel_live モード: チャンネルライブiframeを再読込して新しい配信枠へ自動接続
   * - api_search モード: APIで最新ライブを再探索して新しい動画IDへ自動切替
   * @param {number} slotId
   */
  handleSlotEnded(slotId) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg || !cfg.channelId) return false;
    if (cfg.mode !== 'channel_live' && cfg.mode !== 'api_search') return false;

    // CM自動対策がCM検知中ならそちらの復旧ロジックに委譲
    if (this.state.adGuard?.enabled && m.adDetected) {
      return false;
    }

    return this._triggerAutoFollowReconnect(slotId, { reason: 'ended' });
  }

  /**
   * 最新ライブ自動追っかけの再接続・再探索をクールダウンおよび回数上限つきで安全に実行する
   * @param {number} slotId
   * @param {{ reason: 'ended' | 'error', errorCode?: number }} params
   * @returns {boolean} 実行を開始した場合 true
   */
  _triggerAutoFollowReconnect(slotId, { reason, errorCode = null }) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg || !cfg.channelId) return false;
    if (cfg.mode !== 'channel_live' && cfg.mode !== 'api_search') return false;
    if (!this.isOnline) return false;

    const now = Date.now();
    if (this._isSlotRecoveringLocked(m, now)) {
      return false;
    }

    // 5分ウィンドウ内の自動追従履歴を整理
    m.autoFollowTimestamps = m.autoFollowTimestamps.filter(
      (ts) => now - ts <= AUTO_FOLLOW_WINDOW_MS
    );

    const maxInWindow =
      reason === 'error' ? AUTO_FOLLOW_MAX_ERROR_IN_WINDOW : AUTO_FOLLOW_MAX_ENDED_IN_WINDOW;

    if (m.autoFollowTimestamps.length >= maxInWindow) {
      if (!m.autoFollowPaused) {
        m.autoFollowPaused = true;
        m.recoveryStatusText = '自動追従一時停止（手動再読込可）';
        this._notify(
          `枠 ${slotId + 1}: 短時間に配信切替が続いたため自動追っかけを一時停止しました（手動再読込で再開可）`,
          { isError: true }
        );
      }
      this._emitUpdate(slotId);
      return false;
    }

    if (now < m.autoFollowCooldownUntil) {
      return false;
    }

    const cooldownMs =
      reason === 'error' ? AUTO_FOLLOW_ERROR_COOLDOWN_MS : AUTO_FOLLOW_ENDED_COOLDOWN_MS;
    m.autoFollowTimestamps.push(now);
    m.autoFollowCountTotal += 1;
    m.autoFollowCooldownUntil = now + cooldownMs;
    m.autoFollowPaused = false;
    m.adGraceUntil = now + AD_GRACE_PERIOD_MS;

    m.isRecovering = true;
    m.recoveringSource = 'autofollow';
    m.recoveringStartedAt = now;
    m.bufferingSince = null;
    m.stuckSince = null;

    if (cfg.mode === 'api_search' && typeof this.onApiSearchNeeded === 'function') {
      m.recoveryStatusText = 'API最新ライブ再探索中';
      this._emitUpdate(slotId);
      const triggerLabel =
        reason === 'ended'
          ? '配信終了を検知'
          : `再生エラー(${errorCode ?? '?'})を検知`;
      this._notify(`枠 ${slotId + 1}: ${triggerLabel}したためAPIで最新ライブを再探索します`);
      this.onApiSearchNeeded(slotId, reason);
      return true;
    }

    // 標準 channel_live モード: 該当1枠のみ /embed/live_stream?channel=UC... を再接続
    cfg.sourceType = 'channel';
    cfg.sourceId = cfg.channelId;
    m.expectedVideoId = null;
    m.recoveryStatusText = '最新ライブへ自動切替中';
    this.playerManager.reloadSlotPreservingState(slotId, {
      preferSoftReload: false,
      clearCmTempMuted: true,
      fromUserAction: this.playerManager.hasUserInteracted
    });
    this._emitUpdate(slotId);

    const triggerLabel =
      reason === 'ended' ? '配信終了を検知' : `配信切替/エラー(${errorCode ?? '?'})を検知`;
    this._notify(`枠 ${slotId + 1}: ${triggerLabel}したため最新ライブへ自動再接続します`);
    return true;
  }

  /**
   * 該当1枠のみフリーズ自動復旧を実行する（最大リトライ回数・クールダウン制御、共通排他、音声設定維持）
   * @param {number} slotId
   * @param {string} reason
   */
  _attemptAutoRecovery(slotId, reason) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg || !cfg.sourceType || !cfg.sourceId) return;

    const now = Date.now();

    // CM自動復帰と競合しないよう共通の排他ロックをチェック
    if (this._isSlotRecoveringLocked(m, now)) {
      return;
    }

    // クールダウン期間中なら重複実行を抑制
    if (now < m.nextRetryAllowedAt) {
      return;
    }

    // 最大リトライ回数到達時は無限ループを防止して自動復旧を停止
    if (m.retryCount >= MAX_RECOVERY_RETRIES) {
      m.recoveryExhausted = true;
      m.isRecovering = false;
      m.recoveringSource = null;
      m.recoveringStartedAt = 0;
      m.recoveryStatusText = '自動復旧停止（上限到達）';
      this.playerManager.setSlotErrorMessage(
        slotId,
        `自動復旧を停止しました（${reason}が連続${MAX_RECOVERY_RETRIES}回発生）。手動で「再読み込み」をお試しください。`
      );
      this._emitUpdate(slotId);
      this._notify(`枠 ${slotId + 1}: 自動復旧の上限（${MAX_RECOVERY_RETRIES}回）に達したため停止しました`, {
        isError: true
      });
      return;
    }

    const attemptIndex = m.retryCount; // 0, 1, 2
    m.retryCount += 1;
    const cooldownMs =
      RECOVERY_COOLDOWNS_MS[Math.min(attemptIndex, RECOVERY_COOLDOWNS_MS.length - 1)];
    m.nextRetryAllowedAt = now + cooldownMs;
    m.adGraceUntil = now + AD_GRACE_PERIOD_MS;

    m.isRecovering = true;
    m.recoveringSource = 'health';
    m.recoveringStartedAt = now;
    m.bufferingSince = null;
    m.stuckSince = null;
    m.recoveryStatusText = `自動復旧中 (${m.retryCount}/${MAX_RECOVERY_RETRIES})`;

    // ライブ枠なら最新から、VOD枠なら直前の再生位置から復帰
    const metrics = this.playerManager.getSlotPlaybackMetrics(slotId);
    const resumeSeconds =
      m.kind === 'vod' && metrics && metrics.currentTime > 2 ? metrics.currentTime : undefined;

    // 1回目は動画枠ならソフトリロード、2回目以降またはチャンネル枠は1枠のみ再構築
    const preferSoftReload = cfg.sourceType === 'video' && m.retryCount === 1;

    this.playerManager.reloadSlotPreservingState(slotId, {
      preferSoftReload,
      startSeconds: resumeSeconds,
      clearCmTempMuted: true,
      fromUserAction: this.playerManager.hasUserInteracted
    });

    this._emitUpdate(slotId);
    this._notify(
      `枠 ${slotId + 1} を自動復旧しています（${reason}・${m.retryCount}/${MAX_RECOVERY_RETRIES}回目）`
    );
  }

  /**
   * ユーザー手動の再読み込み（フリーズ・CMループ抑止カウンタを全リセットし音声・音量を維持したまま再読込）
   * @param {number} slotId
   */
  manualRecoverSlot(slotId) {
    const cfg = this.state.slots[slotId];
    if (!cfg || !cfg.sourceType || !cfg.sourceId) return;

    this.resetSlotMonitor(slotId);
    this.playerManager.reloadSlotPreservingState(slotId, {
      preferSoftReload: false,
      clearCmTempMuted: true,
      fromUserAction: true
    });
    this._notify(`枠 ${slotId + 1} を再読み込みしました（音声設定を維持・復帰カウントをリセット）`);
  }

  /* ==========================================================================
     ライブ定期最新化（フェーズ3）
     ========================================================================== */

  /**
   * 定期自動ライブ最新化を実行する
   * - プリセット切替後15秒間は待機（スキップ）
   * - 対象ON かつ ライブ判定 かつ 再生中 かつ 遅延15秒以上 かつ CM非検知中 の枠のみ1秒ずらしで実行
   */
  runAutoLiveSync() {
    if (!this.state.liveSync?.enabled) return [];

    const now = Date.now();
    if (now < this.presetCooldownUntil) {
      return [];
    }

    for (let i = 0; i < 4; i += 1) {
      this._inspectSlot(i, now);
    }

    const targets = [];
    for (let slotId = 0; slotId < 4; slotId += 1) {
      const cfg = this.state.slots[slotId];
      const m = this.slots[slotId];
      const metrics = this._getEffectiveMetrics(slotId);

      if (
        cfg &&
        cfg.liveSyncTarget &&
        m.kind === 'live' &&
        !m.adDetected &&
        !m.isRecovering &&
        metrics &&
        metrics.isReady &&
        metrics.playerState === 1 &&
        m.dvrAvailable &&
        typeof m.delaySec === 'number' &&
        m.delaySec >= AUTO_SYNC_MIN_DELAY_SEC
      ) {
        targets.push(slotId);
      }
    }

    if (targets.length === 0) {
      return [];
    }

    this._scheduleStaggeredSync(targets, { isManual: false });
    return targets;
  }

  /**
   * 全体「今すぐ最新へ」ボタンによる手動一括最新化（対象ONのライブ枠を1秒ずらしで実行）
   * - 通常動画（VOD）は誤シーク防止のため自動除外する
   */
  syncAllLiveSlotsNow() {
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) {
      this._inspectSlot(i, now);
    }

    const liveTargets = [];
    let skippedVodCount = 0;

    for (let slotId = 0; slotId < 4; slotId += 1) {
      const cfg = this.state.slots[slotId];
      const m = this.slots[slotId];
      if (!cfg || !cfg.sourceId) continue;

      if (m.kind === 'vod') {
        skippedVodCount += 1;
        continue;
      }
      if (m.kind === 'live' && cfg.liveSyncTarget) {
        liveTargets.push(slotId);
      }
    }

    if (liveTargets.length === 0) {
      if (skippedVodCount > 0) {
        this._notify(
          '最新化対象のライブ配信がありません（通常動画は誤シーク防止のためスキップしました）'
        );
      } else {
        this._notify('最新化対象がONのライブ配信枠がありません');
      }
      return [];
    }

    this._scheduleStaggeredSync(liveTargets, { isManual: true });

    const suffix =
      liveTargets.length > 1 ? `（${liveTargets.length}枠を1秒ずつずらして順次実行）` : '';
    this._notify(`ライブ配信を最新位置へ同期します${suffix}`);
    return liveTargets;
  }

  /**
   * 各枠の個別「LIVE最新」ボタンによる手動最新化
   * @param {number} slotId
   */
  syncSingleSlotNow(slotId) {
    const now = Date.now();
    this._inspectSlot(slotId, now);

    const cfg = this.state.slots[slotId];
    const m = this.slots[slotId];

    if (!cfg || !cfg.sourceId) {
      this._notify(`枠 ${slotId + 1} は未読込です`);
      return false;
    }

    // 通常動画（VOD）の誤シークを厳格に防止
    if (m.kind !== 'live') {
      this._notify(
        `枠 ${slotId + 1} は通常動画（アーカイブ）のため末尾への誤シークを防止しました`
      );
      return false;
    }

    this._executeSlotLiveSync(slotId, { isManual: true });
    return true;
  }

  /**
   * 複数枠の最新化を1秒（1000ms）ずつずらして順次実行する（通信スパイク防止）
   */
  _scheduleStaggeredSync(slotIds, { isManual }) {
    this._clearStaggerTimers();

    slotIds.forEach((slotId, orderIndex) => {
      const delayMs = orderIndex * STAGGER_DELAY_MS;
      if (delayMs === 0) {
        this._executeSlotLiveSync(slotId, { isManual });
      } else {
        const timerId = window.setTimeout(() => {
          this._executeSlotLiveSync(slotId, { isManual });
        }, delayMs);
        this.staggerTimerIds.push(timerId);
      }
    });
  }

  /**
   * 1枠分の最新ライブ追いつき処理を実行する
   */
  _executeSlotLiveSync(slotId, { isManual }) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    const metrics = this._getEffectiveMetrics(slotId);

    if (!m || !cfg || !cfg.sourceId || !metrics) return;
    if (m.kind !== 'live') return;

    const now = Date.now();

    if (metrics.isReady && metrics.duration > 0) {
      this.playerManager.seekSlotTo(slotId, metrics.duration, true);
      if (metrics.playerState !== 1) {
        this.playerManager.playSlot(slotId);
      }
      m.lastSyncAt = now;
      m.lastSyncAction = 'seek';
      m.delaySec = 0;
      this._emitUpdate(slotId);

      if (isManual) {
        this._notify(`枠 ${slotId + 1} を最新ライブ位置へシークしました`);
      }
      return;
    }

    // DVR無効等で duration === 0 の手動実行時: 音声設定を維持したまま再読み込み
    if (isManual) {
      m.adGraceUntil = now + AD_GRACE_PERIOD_MS;
      m.lastSyncAt = now;
      m.lastSyncAction = 'reload';
      this.playerManager.reloadSlotPreservingState(slotId, {
        preferSoftReload: false,
        clearCmTempMuted: true,
        fromUserAction: true
      });
      this._emitUpdate(slotId);
      this._notify(`枠 ${slotId + 1} を音声維持のまま再読み込みして最新化しました`);
    }
  }

  /* ==========================================================================
     テスト・検証用模擬API（コンソール／自動テストからCM検知・復帰・ループ抑止を検証）
     ========================================================================== */

  /**
   * 指定スロットにCM発生を模擬注入し、即座に監視ロジックを実行する
   * @param {number} slotId 0〜3
   * @param {{ videoId?: string, duration?: number, adState?: number | null, playerState?: number, isLiveFlag?: boolean, errorMessage?: string | null, skipGrace?: boolean }} [override]
   */
  simulateAdForTest(slotId, override = {}) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg || !cfg.sourceId) return null;

    const now = Date.now();
    if (override.skipGrace !== false) {
      this.presetCooldownUntil = 0;
      m.adGraceUntil = 0;
    }

    // チャンネル枠で本編ID未学習の場合はテスト用に仮想本編IDとライブ尺フラグを補完
    if (cfg.sourceType === 'channel' && !m.expectedVideoId) {
      m.expectedVideoId = 'LIVE_MAIN_EXPECTED';
    }
    if (cfg.sourceType === 'channel' || override.isLiveFlag) {
      m.seenNormalLiveDuration = true;
    }

    m.testMetricOverride = {
      isReady: true,
      playerState: override.playerState ?? 1,
      videoId: override.videoId !== undefined ? override.videoId : 'AD_MOCK_VIDEO',
      duration: override.duration !== undefined ? override.duration : 30,
      adState: override.adState !== undefined ? override.adState : 1,
      isLiveFlag: override.isLiveFlag,
      errorMessage: override.errorMessage ?? null
    };

    this._inspectSlot(slotId, now);
    return this.getSlotMonitorInfo(slotId);
  }

  /**
   * 模擬CM状態を解除して本編再生へ戻し、即座に監視ロジックを実行する
   * @param {number} slotId
   */
  clearAdSimulationForTest(slotId) {
    const m = this.slots[slotId];
    if (!m) return null;
    m.testMetricOverride = null;
    this._inspectSlot(slotId, Date.now());
    return this.getSlotMonitorInfo(slotId);
  }

  /**
   * 模擬テスト用に該当枠のCMタイマー時刻を進め（経過をシミュレートし）、即座に監視ロジックを実行する
   * @param {number} slotId
   * @param {number} deltaMs 進めるミリ秒（例: 3500 / 61000）
   */
  advanceAdClockForTest(slotId, deltaMs) {
    const m = this.slots[slotId];
    if (!m) return null;
    const shift = Number(deltaMs) || 0;
    if (m.adDetectedAt !== null) m.adDetectedAt -= shift;
    if (m.adGraceUntil > 0) m.adGraceUntil -= shift;
    if (m.adCooldownUntil > 0) m.adCooldownUntil -= shift;
    if (m.recoveringStartedAt > 0) m.recoveringStartedAt -= shift;
    if (this.presetCooldownUntil > 0) this.presetCooldownUntil -= shift;
    m.adRecoveryTimestamps = m.adRecoveryTimestamps.map((ts) => ts - shift);

    this._inspectSlot(slotId, Date.now());
    return this.getSlotMonitorInfo(slotId);
  }

  /**
   * テスト・検証用：待機監視中のチャンネルでライブ配信開始（PLAYING遷移）を模擬発火する
   * @param {number} slotId
   */
  simulateStandbyLiveStartForTest(slotId) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg || cfg.sourceType !== 'channel' || !cfg.sourceId) return null;

    if (!cfg.standbyWatch) {
      cfg.standbyWatch = true;
      this.notifyStandbyWatchChanged(slotId);
    }

    m.testMetricOverride = {
      isReady: true,
      playerState: 1,
      errorMessage: null,
      videoId: 'LIVE_START1',
      duration: 600,
      isLiveFlag: true
    };
    this._inspectSlot(slotId, Date.now());
    m.testMetricOverride = null;
    return this.getSlotMonitorInfo(slotId);
  }

  /**
   * テスト・検証用：待機監視の次回定期再チェックを即時実行する
   * @param {number} slotId
   */
  triggerStandbyCheckNowForTest(slotId) {
    const m = this.slots[slotId];
    const cfg = this.state.slots[slotId];
    if (!m || !cfg || cfg.sourceType !== 'channel' || !cfg.standbyWatch) return null;
    m.standbyNextCheckAt = Date.now() - 1;
    this._inspectSlot(slotId, Date.now());
    return this.getSlotMonitorInfo(slotId);
  }

  /**
   * テスト・検証用：配信終了（YT.PlayerState.ENDED）を模擬発火して最新ライブ自動追っかけを検証する
   * @param {number} slotId
   */
  simulateStreamEndedForTest(slotId) {
    const m = this.slots[slotId];
    if (!m) return null;
    m.autoFollowCooldownUntil = 0;
    m.isRecovering = false;
    m.recoveringSource = null;
    const triggered = this.handleSlotEnded(slotId);
    return {
      triggered,
      monitor: this.getSlotMonitorInfo(slotId)
    };
  }

  _notify(message, options) {
    if (typeof this.onNotify === 'function') {
      this.onNotify(message, options);
    }
  }
}

export {
  STAGGER_DELAY_MS,
  AUTO_SYNC_MIN_DELAY_SEC,
  PRESET_COOLDOWN_MS,
  FREEZE_THRESHOLD_MS,
  MAX_RECOVERY_RETRIES,
  AD_GRACE_PERIOD_MS,
  AD_SHORT_DURATION_MAX_SEC,
  AD_FORCE_RELOAD_WAIT_MS,
  AD_MUTE_TIMEOUT_MS,
  AD_RECOVERY_COOLDOWN_MS,
  AD_RECOVERY_WINDOW_MS,
  AD_MAX_RECOVERIES_IN_WINDOW
};
