/**
 * QuadTube 長時間運用・タブレット快適機能モジュール（フェーズ4）
 *
 * 1. 画面スリープ防止（Screen Wake Lock API）
 *    - 未対応ブラウザでもエラーを出さず安全に分岐
 *    - visibilitychange によるバックグラウンド復帰時の自動再取得
 * 2. コントロールバー自動非表示
 *    - 無操作5秒（設定秒数）で上部バー・各枠操作バーを自動非表示（モーダル・入力中は除外）
 *    - 画面端タブタップで即座に再表示
 * 3. 誤タップ防止ロック
 *    - 透明ガードレイヤーで全枠・全操作を無効化
 *    - 画面端の専用ボタン2秒長押し（プログレス表示付き）のみで解除
 * 4. スリープタイマー
 *    - OFF / 30分 / 60分 / 90分 / 120分（残り時間カウントダウン表示）
 *    - 時間到達で全4画面一時停止・全ミュート・Wake Lock解除を実行
 */

import { saveState } from './storage.js';

const UNLOCK_HOLD_MS = 2000; // 誤タップ防止ロック解除の長押し時間（2秒）

export class QuadTabletManager {
  /**
   * @param {object} params
   * @param {object} params.state アプリ状態オブジェクト
   * @param {import('./player.js').QuadPlayerManager} params.playerManager プレーヤー管理インスタンス
   * @param {() => boolean} params.isInteractionSuspended モーダル開閉・入力中などで自動非表示を一時停止すべきか判定
   * @param {() => void} params.onStateChange UI再描画コールバック
   * @param {(message: string, options?: { isError?: boolean }) => void} params.onNotify トースト通知コールバック
   * @param {() => void} params.onSleepTimerExpired スリープタイマー満了時のUI更新・通知コールバック
   */
  constructor({
    state,
    playerManager,
    isInteractionSuspended,
    onStateChange,
    onNotify,
    onSleepTimerExpired
  }) {
    this.state = state;
    this.playerManager = playerManager;
    this.isInteractionSuspended = isInteractionSuspended;
    this.onStateChange = onStateChange;
    this.onNotify = onNotify;
    this.onSleepTimerExpired = onSleepTimerExpired;

    // 1. Screen Wake Lock ランタイム状態
    this.wakeLockSentinel = null;
    this.wakeLockSupported = this._checkWakeLockSupport();
    this.wakeLockStatus = this.wakeLockSupported ? 'off' : 'unsupported'; // 'unsupported' | 'off' | 'active' | 'waiting'
    this.stoppedBySleepTimer = false;

    // 2. コントロールバー自動非表示ランタイム状態
    this.controlsAutoHidden = false;
    this.autoHideTimerId = null;
    this._lastActivityResetAt = 0;

    // 3. 誤タップ防止ロックランタイム状態（リロード時は必ず解除状態で起動）
    this.isTouchLocked = false;
    this.unlockHoldProgress = 0; // 0 〜 1
    this._unlockHoldStartTs = null;
    this._unlockRafId = null;
    this._onUnlockProgress = null;

    // 4. スリープタイマーランタイム状態
    this.sleepTimerSelectedMinutes = 0;
    this.sleepTimerEndAt = null;
    this.sleepTimerRemainingSec = 0;
    this.sleepTimerIntervalId = null;

    this._boundVisibilityChange = () => this._handleVisibilityChange();
    this._boundUserActivity = (ev) => this._handleUserActivity(ev);
    this._boundPointerMove = () => this._handlePointerMove();
  }

  /**
   * Screen Wake Lock API 対応有無を安全に検出する
   */
  _checkWakeLockSupport() {
    try {
      return (
        typeof navigator !== 'undefined' &&
        'wakeLock' in navigator &&
        navigator.wakeLock !== null &&
        typeof navigator.wakeLock.request === 'function'
      );
    } catch {
      return false;
    }
  }

  /**
   * 各種リスナー登録および保存設定の初期反映を行う
   */
  init() {
    document.addEventListener('visibilitychange', this._boundVisibilityChange);

    // 自動非表示タイマーリセット用の操作検知リスナー
    window.addEventListener('pointerdown', this._boundUserActivity, true);
    window.addEventListener('keydown', this._boundUserActivity, true);
    window.addEventListener('touchstart', this._boundUserActivity, true);
    window.addEventListener('wheel', this._boundUserActivity, { passive: true });
    window.addEventListener('pointermove', this._boundPointerMove, { passive: true });

    // 保存設定で画面スリープ防止がONだった場合は安全に取得を試みる
    if (this.state.ui.wakeLockEnabled) {
      if (this.wakeLockSupported) {
        this.requestWakeLock({ silent: true });
      } else {
        this.wakeLockStatus = 'unsupported';
      }
    }

    // 保存設定でコントロールバー自動非表示がONだった場合はカウントダウン開始
    if (this.state.ui.autoHideControls) {
      this.resetAutoHideTimer();
    }

    this._emitChange();
  }

  /* ==========================================================================
     1. 画面スリープ防止（Screen Wake Lock API）
     ========================================================================== */

  /**
   * Wake Lock の ON/OFF を切り替える
   */
  async toggleWakeLock() {
    if (!this.wakeLockSupported) {
      this.state.ui.wakeLockEnabled = false;
      this.wakeLockStatus = 'unsupported';
      saveState(this.state);
      this._emitChange();
      this._notify('このブラウザ環境は画面スリープ防止（Wake Lock API）に未対応です');
      return;
    }

    if (this.state.ui.wakeLockEnabled) {
      await this.releaseWakeLock({ keepSetting: false });
      this._notify('画面スリープ防止を OFF にしました');
    } else {
      this.stoppedBySleepTimer = false;
      this.state.ui.wakeLockEnabled = true;
      saveState(this.state);
      const acquired = await this.requestWakeLock({ silent: false });
      if (acquired) {
        this._notify('画面スリープ防止を ON にしました（画面を常時点灯します）');
      }
    }
  }

  /**
   * Screen Wake Lock を安全に取得する（未対応・権限拒否でもエラーを出さない）
   * @param {{ silent?: boolean }} [options]
   */
  async requestWakeLock({ silent = false } = {}) {
    if (!this.wakeLockSupported) {
      this.wakeLockStatus = 'unsupported';
      this._emitChange();
      return false;
    }

    if (this.wakeLockSentinel && !this.wakeLockSentinel.released) {
      this.wakeLockStatus = 'active';
      this._emitChange();
      return true;
    }

    if (document.visibilityState !== 'visible') {
      this.wakeLockStatus = 'waiting';
      this._emitChange();
      return false;
    }

    try {
      const sentinel = await navigator.wakeLock.request('screen');
      this.wakeLockSentinel = sentinel;
      this.wakeLockStatus = 'active';

      sentinel.addEventListener('release', () => {
        if (this.wakeLockSentinel === sentinel) {
          this.wakeLockSentinel = null;
          if (this.state.ui.wakeLockEnabled && !this.stoppedBySleepTimer) {
            this.wakeLockStatus = 'waiting';
          } else {
            this.wakeLockStatus = this.wakeLockSupported ? 'off' : 'unsupported';
          }
          this._emitChange();
        }
      });

      this._emitChange();
      return true;
    } catch {
      // 省電力モード・HTTPS外・ブラウザポリシー等で取得不可の場合も安全に待機状態へフォールバック
      this.wakeLockSentinel = null;
      this.wakeLockStatus = 'waiting';
      this._emitChange();
      if (!silent) {
        this._notify('スリープ防止の取得を待機中です（省電力設定やHTTPS環境をご確認ください）');
      }
      return false;
    }
  }

  /**
   * 保持している Screen Wake Lock を解放する
   * @param {{ keepSetting?: boolean }} [options]
   */
  async releaseWakeLock({ keepSetting = false } = {}) {
    if (!keepSetting) {
      this.state.ui.wakeLockEnabled = false;
      saveState(this.state);
    }

    const sentinel = this.wakeLockSentinel;
    this.wakeLockSentinel = null;

    if (sentinel && !sentinel.released) {
      try {
        await sentinel.release();
      } catch {
        // 既にOS側で解放済みの場合も無視
      }
    }

    this.wakeLockStatus = this.wakeLockSupported
      ? this.state.ui.wakeLockEnabled
        ? 'waiting'
        : 'off'
      : 'unsupported';
    this._emitChange();
  }

  /**
   * visibilitychange: バックグラウンドから復帰した際に Wake Lock を自動再取得する
   */
  _handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      if (this.state.ui.wakeLockEnabled && !this.stoppedBySleepTimer && this.wakeLockSupported) {
        this.requestWakeLock({ silent: true });
      }
    }
  }

  /* ==========================================================================
     2. コントロールバー自動非表示
     ========================================================================== */

  toggleAutoHideControls() {
    this.state.ui.autoHideControls = !this.state.ui.autoHideControls;
    saveState(this.state);

    if (this.state.ui.autoHideControls) {
      this.controlsAutoHidden = false;
      this.resetAutoHideTimer();
      const sec = this.state.ui.autoHideDelaySec || 5;
      this._notify(`コントロールバー自動非表示を ON（${sec}秒無操作で非表示）にしました`);
    } else {
      this._clearAutoHideTimer();
      this.controlsAutoHidden = false;
      this._notify('コントロールバー自動非表示を OFF にしました');
    }

    this._emitChange();
  }

  _clearAutoHideTimer() {
    if (this.autoHideTimerId !== null) {
      clearTimeout(this.autoHideTimerId);
      this.autoHideTimerId = null;
    }
  }

  /**
   * 自動非表示タイマーを開始・リセットする
   */
  resetAutoHideTimer() {
    this._clearAutoHideTimer();

    if (!this.state.ui.autoHideControls || this.controlsAutoHidden) {
      return;
    }

    const delayMs = Math.max(2, Number(this.state.ui.autoHideDelaySec) || 5) * 1000;
    this.autoHideTimerId = window.setTimeout(() => {
      this.autoHideTimerId = null;
      if (!this.state.ui.autoHideControls) return;

      // モーダル表示中・テキスト入力フォーカス中・誤タップロック中は自動非表示を延期する
      if (this.isTouchLocked || this._isInputFocused() || this._isSuspended()) {
        this.resetAutoHideTimer();
        return;
      }

      this.controlsAutoHidden = true;
      this._emitChange();
    }, delayMs);
  }

  /**
   * 非表示になっているコントロールバーを画面端タブタップ等で即座に再表示する
   */
  showControlsFromAutoHide() {
    this.controlsAutoHidden = false;
    this._emitChange();
    if (this.state.ui.autoHideControls) {
      this.resetAutoHideTimer();
    }
  }

  _isInputFocused() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  _isSuspended() {
    return typeof this.isInteractionSuspended === 'function'
      ? Boolean(this.isInteractionSuspended())
      : false;
  }

  _handleUserActivity(_ev) {
    // 待機中だった Wake Lock があればユーザー操作タイミングで再試行
    if (
      this.state.ui.wakeLockEnabled &&
      !this.stoppedBySleepTimer &&
      this.wakeLockSupported &&
      this.wakeLockStatus === 'waiting'
    ) {
      this.requestWakeLock({ silent: true });
    }

    if (!this.state.ui.autoHideControls || this.controlsAutoHidden) return;
    this.resetAutoHideTimer();
  }

  _handlePointerMove() {
    if (!this.state.ui.autoHideControls || this.controlsAutoHidden) return;
    const now = Date.now();
    if (now - this._lastActivityResetAt < 400) return;
    this._lastActivityResetAt = now;
    this.resetAutoHideTimer();
  }

  /* ==========================================================================
     3. 誤タップ防止ロック（2秒長押し解除）
     ========================================================================== */

  lockTouch() {
    if (this.isTouchLocked) return;
    this.isTouchLocked = true;
    this.unlockHoldProgress = 0;
    this._clearAutoHideTimer();
    this._emitChange();
    this._notify('誤タップ防止ロックをONにしました（右上のボタンを2秒長押しで解除）');
  }

  unlockTouch({ silent = false } = {}) {
    this.cancelUnlockHold();
    if (!this.isTouchLocked) return;
    this.isTouchLocked = false;
    this._emitChange();

    if (this.state.ui.autoHideControls && !this.controlsAutoHidden) {
      this.resetAutoHideTimer();
    }
    if (!silent) {
      this._notify('誤タップ防止ロックを解除しました');
    }
  }

  /**
   * 専用解除ボタンの長押し（2秒）を開始する
   * @param {(progress: number, remainingSec: number) => void} onProgress
   */
  startUnlockHold(onProgress) {
    if (!this.isTouchLocked) return;
    this.cancelUnlockHold();

    this._onUnlockProgress = onProgress;
    this._unlockHoldStartTs = performance.now();
    this.unlockHoldProgress = 0;

    const tick = (now) => {
      if (this._unlockHoldStartTs === null || !this.isTouchLocked) return;
      const elapsed = now - this._unlockHoldStartTs;
      const progress = Math.min(1, elapsed / UNLOCK_HOLD_MS);
      const remainingSec = Math.max(0, (UNLOCK_HOLD_MS - elapsed) / 1000);
      this.unlockHoldProgress = progress;

      if (typeof this._onUnlockProgress === 'function') {
        this._onUnlockProgress(progress, remainingSec);
      }

      if (elapsed >= UNLOCK_HOLD_MS) {
        this.unlockTouch();
        return;
      }

      this._unlockRafId = window.requestAnimationFrame(tick);
    };

    this._unlockRafId = window.requestAnimationFrame(tick);
  }

  /**
   * 2秒未満で指を離した場合に長押しをキャンセルする
   * @returns {boolean} 途中でキャンセルされた場合 true
   */
  cancelUnlockHold() {
    const wasHolding = this._unlockHoldStartTs !== null;
    const elapsed = wasHolding ? performance.now() - this._unlockHoldStartTs : 0;

    if (this._unlockRafId !== null) {
      window.cancelAnimationFrame(this._unlockRafId);
      this._unlockRafId = null;
    }
    this._unlockHoldStartTs = null;
    this.unlockHoldProgress = 0;

    if (typeof this._onUnlockProgress === 'function') {
      this._onUnlockProgress(0, UNLOCK_HOLD_MS / 1000);
    }
    this._onUnlockProgress = null;

    return wasHolding && elapsed < UNLOCK_HOLD_MS;
  }

  /* ==========================================================================
     4. スリープタイマー（OFF / 30 / 60 / 90 / 120分）
     ========================================================================== */

  /**
   * スリープタイマーを分単位で設定する（0でOFF）
   * @param {number} minutes
   */
  setSleepTimerMinutes(minutes) {
    const num = Number(minutes);
    if (!Number.isFinite(num) || num <= 0) {
      const hadTimer = this.sleepTimerEndAt !== null;
      this.clearSleepTimer();
      if (hadTimer) {
        this._notify('スリープタイマーを解除しました');
      }
      return;
    }

    this.stoppedBySleepTimer = false;
    this.sleepTimerSelectedMinutes = num;
    this._startSleepCountdownMs(Math.round(num * 60 * 1000));

    const label = num >= 1 ? `${num}分` : `${Math.round(num * 60)}秒（検証用）`;
    this._notify(`スリープタイマーを ${label} に設定しました`);
  }

  _startSleepCountdownMs(durationMs) {
    this._stopSleepInterval();
    this.sleepTimerEndAt = Date.now() + durationMs;
    this.sleepTimerRemainingSec = Math.max(1, Math.ceil(durationMs / 1000));
    this._emitChange();

    this.sleepTimerIntervalId = window.setInterval(() => {
      if (this.sleepTimerEndAt === null) {
        this._stopSleepInterval();
        return;
      }
      const remainingMs = this.sleepTimerEndAt - Date.now();
      if (remainingMs <= 0) {
        this.executeSleepTimerExpiration();
      } else {
        this.sleepTimerRemainingSec = Math.ceil(remainingMs / 1000);
        this._emitChange();
      }
    }, 500);
  }

  _stopSleepInterval() {
    if (this.sleepTimerIntervalId !== null) {
      clearInterval(this.sleepTimerIntervalId);
      this.sleepTimerIntervalId = null;
    }
  }

  clearSleepTimer() {
    this._stopSleepInterval();
    this.sleepTimerSelectedMinutes = 0;
    this.sleepTimerEndAt = null;
    this.sleepTimerRemainingSec = 0;
    this._emitChange();
  }

  /**
   * スリープタイマー時間到達時の全停止処理:
   * 1) 4画面すべてを一時停止
   * 2) 4画面すべてをミュート＆永続化
   * 3) Screen Wake Lock を解除して OS スリープを許可
   * 4) 誤タップロック中であれば解除し、通知を表示
   */
  async executeSleepTimerExpiration() {
    this.clearSleepTimer();
    this.stoppedBySleepTimer = true;

    // 1. 全4画面を一時停止
    this.playerManager.pauseAll();

    // 2. 全4画面をミュート
    this.state.slots.forEach((slot) => {
      slot.muted = true;
    });
    saveState(this.state);
    this.playerManager.syncAllSlotsAudio({ fromUserAction: false });

    // 3. Screen Wake Lock を解除（設定もOFFにして再取得を防ぐ）
    await this.releaseWakeLock({ keepSetting: false });

    // 4. 誤タップロック・自動非表示を解除して停止通知を確認可能にする
    if (this.isTouchLocked) {
      this.unlockTouch({ silent: true });
    }
    this.controlsAutoHidden = false;
    this._clearAutoHideTimer();

    this._emitChange();

    if (typeof this.onSleepTimerExpired === 'function') {
      this.onSleepTimerExpired();
    }
  }

  /**
   * 残り秒数を `MM:SS` または `H:MM:SS` 形式へフォーマットする
   */
  formatSleepRemaining() {
    const total = Math.max(0, Math.floor(this.sleepTimerRemainingSec));
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (hours > 0) {
      return `${hours}:${pad(mins)}:${pad(secs)}`;
    }
    return `${pad(mins)}:${pad(secs)}`;
  }

  /**
   * UI描画用の現在ステータススナップショットを返す
   */
  getStatus() {
    return {
      wakeLockSupported: this.wakeLockSupported,
      wakeLockEnabled: Boolean(this.state.ui.wakeLockEnabled),
      wakeLockStatus: this.wakeLockStatus,
      autoHideControls: Boolean(this.state.ui.autoHideControls),
      autoHideDelaySec: Number(this.state.ui.autoHideDelaySec) || 5,
      controlsAutoHidden: this.controlsAutoHidden,
      isTouchLocked: this.isTouchLocked,
      sleepTimerActive: this.sleepTimerEndAt !== null,
      sleepTimerSelectedMinutes: this.sleepTimerSelectedMinutes,
      sleepTimerRemainingText: this.sleepTimerEndAt !== null ? this.formatSleepRemaining() : ''
    };
  }

  _emitChange() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.getStatus());
    }
  }

  _notify(message, options) {
    if (typeof this.onNotify === 'function') {
      this.onNotify(message, options);
    }
  }
}

export { UNLOCK_HOLD_MS };
