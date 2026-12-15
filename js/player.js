/**
 * QuadTube YouTube IFrame Player API ラッパー・4枠プレーヤー管理モジュール
 *
 * 厳守事項:
 * - ドメインは必ず https://www.youtube.com を使用（youtube-nocookie.com 禁止）
 * - 初期読込時は playsinline: 1, mute: 1, enablejsapi: 1 を指定
 * - 動画ID → 動画ID は loadVideoById で高速差し替え
 * - チャンネルID (UC...) は /embed/live_stream?channel=UC... の iframe に YT.Player を紐付け
 * - 動画ID ⇔ チャンネルID 間（または別チャンネルID）のみ対象1枠だけを再初期化
 */

const YOUTUBE_HOST = 'https://www.youtube.com';
const YOUTUBE_API_SRC = 'https://www.youtube.com/iframe_api';

let ytApiPromise = null;

/**
 * YouTube IFrame Player API スクリプトを1度だけ読み込み準備完了を待機する
 * @returns {Promise<typeof window.YT>}
 */
export function ensureYouTubeAPI() {
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise((resolve, reject) => {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevCallback === 'function') {
        prevCallback();
      }
      resolve(window.YT);
    };

    const existingScript = document.querySelector(`script[src="${YOUTUBE_API_SRC}"]`);
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = YOUTUBE_API_SRC;
      script.async = true;
      script.onerror = () => {
        ytApiPromise = null;
        reject(new Error('YouTube IFrame API の読み込みに失敗しました。通信環境を確認してください。'));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

/**
 * YouTube エラーコードを日本語メッセージへ変換する
 * @param {number} code
 * @param {'video' | 'channel' | null} sourceType
 */
function translatePlayerError(code, sourceType) {
  switch (Number(code)) {
    case 2:
      return '無効な動画IDまたはパラメータが指定されました（エラー: 2）';
    case 5:
      return 'HTML5プレーヤーで再生エラーが発生しました（エラー: 5）';
    case 100:
      return '動画が見つからないか、非公開・削除されています（エラー: 100）';
    case 101:
    case 150:
      return sourceType === 'channel'
        ? '現在ライブ配信が行われていないか、埋め込み再生が制限されています（エラー: ' + code + '）'
        : '配信者・投稿者の設定により外部サイトでの埋め込み再生が許可されていません（エラー: ' + code + '）';
    default:
      return `プレーヤーエラーが発生しました（コード: ${code}）`;
  }
}

/**
 * 例外安全にプレーヤーメソッドを呼び出す
 */
function safePlayerCall(fn) {
  try {
    return fn();
  } catch (err) {
    console.debug('[QuadTube] YT.Player 呼び出しスキップ:', err);
    return undefined;
  }
}

export class QuadPlayerManager {
  /**
   * @param {object} params
   * @param {(slotId: number) => object} params.getSlotConfig スロット設定取得関数
   * @param {(slotId: number, status: object) => void} params.onSlotStatusChange 状態変更通知コールバック
   * @param {(blocked: boolean) => void} params.onAutoplayAudioBlockChange 自動再生制限による一時ミュート通知
   * @param {(slotId: number, errorCode: number, errorMessage: string) => void} [params.onSlotError] エラー通知コールバック
   * @param {(slotId: number) => void} [params.onSlotEnded] 配信・再生終了（ENDED）通知コールバック
   * @param {(slotId: number, sourceType: string | null, sourceId: string | null) => void} [params.onSlotSourceChanged] ソース変更通知コールバック
   */
  constructor({
    getSlotConfig,
    onSlotStatusChange,
    onAutoplayAudioBlockChange,
    onSlotError,
    onSlotEnded,
    onSlotSourceChanged
  }) {
    this.getSlotConfig = getSlotConfig;
    this.onSlotStatusChange = onSlotStatusChange;
    this.onAutoplayAudioBlockChange = onAutoplayAudioBlockChange;
    this.onSlotError = onSlotError;
    this.onSlotEnded = onSlotEnded;
    this.onSlotSourceChanged = onSlotSourceChanged;

    // ユーザーがページ内で一度でも操作（タップ・クリック・キー操作）を行ったかどうか
    this.hasUserInteracted = false;
    this._bindUserActivationListeners();

    this.entries = [0, 1, 2, 3].map((slotId) => ({
      slotId,
      mountEl: null,
      player: null,
      isReady: false,
      activeType: null, // 'video' | 'channel' | null
      activeId: null,
      pendingVideoId: null,
      playerState: -1,
      generation: 0,
      autoplayAudioBlocked: false,
      cmTempMuted: false,
      pendingSeekToLive: false,
      errorMessage: null
    }));
  }

  /**
   * ユーザーの初回操作を検知するリスナーを登録
   */
  _bindUserActivationListeners() {
    const markInteracted = () => {
      this.hasUserInteracted = true;
      window.removeEventListener('pointerdown', markInteracted, true);
      window.removeEventListener('keydown', markInteracted, true);
      window.removeEventListener('touchstart', markInteracted, true);
    };
    window.addEventListener('pointerdown', markInteracted, true);
    window.addEventListener('keydown', markInteracted, true);
    window.addEventListener('touchstart', markInteracted, true);
  }

  /**
   * 各スロットの固定マウントDOM要素を紐付ける（起動時に1回だけ呼ぶ）
   * @param {HTMLElement[]} mountElements 4枠分のマウント要素配列
   */
  attachMountElements(mountElements) {
    mountElements.forEach((el, idx) => {
      if (this.entries[idx]) {
        this.entries[idx].mountEl = el;
      }
    });
  }

  /**
   * 自動再生制限で一時ミュートされている枠が1つ以上あるか返す
   */
  hasAnyAutoplayBlockedAudio() {
    return this.entries.some((e) => e.autoplayAudioBlocked && e.activeId !== null);
  }

  /**
   * 一時ミュート状態をまとめて再評価・通知する
   */
  _notifyAutoplayBlockState() {
    if (typeof this.onAutoplayAudioBlockChange === 'function') {
      this.onAutoplayAudioBlockChange(this.hasAnyAutoplayBlockedAudio());
    }
  }

  /**
   * スロットが現在「実際に音声出力ON（アンミュート状態）」かどうかを判定する
   * @param {number} slotId
   */
  isSlotEffectivelyAudible(slotId) {
    const entry = this.entries[slotId];
    const cfg = this.getSlotConfig(slotId);
    if (!entry || !cfg) return false;
    if (!cfg.sourceType || !cfg.sourceId) return false;
    if (entry.autoplayAudioBlocked || entry.cmTempMuted) return false;
    return !cfg.muted && cfg.volume > 0;
  }

  /**
   * 指定スロットの現在のランタイム情報を取得する
   * @param {number} slotId
   */
  getEntryStatus(slotId) {
    const entry = this.entries[slotId];
    return {
      isReady: entry.isReady,
      activeType: entry.activeType,
      activeId: entry.activeId,
      playerState: entry.playerState,
      autoplayAudioBlocked: entry.autoplayAudioBlocked,
      cmTempMuted: entry.cmTempMuted,
      errorMessage: entry.errorMessage,
      effectivelyAudible: this.isSlotEffectivelyAudible(slotId)
    };
  }

  /**
   * CM検知中の一時ミュート状態を制御する（ユーザー本来の muted/volume 設定は破壊しない）
   * @param {number} slotId
   * @param {boolean} tempMuted
   */
  setSlotCmTempMuted(slotId, tempMuted) {
    const entry = this.entries[slotId];
    if (!entry) return;
    const next = Boolean(tempMuted);
    if (entry.cmTempMuted === next) return;

    entry.cmTempMuted = next;
    if (next) {
      if (entry.player && entry.isReady) {
        safePlayerCall(() => entry.player.mute());
      }
      this._emitSlotStatus(slotId);
    } else {
      // 本編復帰時は元のミュート・音量設定へ復元
      this.syncSlotAudio(slotId);
    }
  }

  /**
   * UIへスロット状態を通知する
   */
  _emitSlotStatus(slotId) {
    if (typeof this.onSlotStatusChange === 'function') {
      this.onSlotStatusChange(slotId, this.getEntryStatus(slotId));
    }
  }

  /**
   * 指定スロットのプレーヤーのみを破棄して空状態に戻す（他3枠には一切影響しない）
   * @param {number} slotId
   */
  destroySlot(slotId) {
    const entry = this.entries[slotId];
    if (!entry) return;

    entry.generation += 1;
    if (entry.player) {
      safePlayerCall(() => entry.player.stopVideo());
      safePlayerCall(() => entry.player.destroy());
      entry.player = null;
    }
    if (entry.mountEl) {
      entry.mountEl.innerHTML = '';
    }
    entry.isReady = false;
    entry.activeType = null;
    entry.activeId = null;
    entry.pendingVideoId = null;
    entry.playerState = -1;
    entry.autoplayAudioBlocked = false;
    entry.cmTempMuted = false;
    entry.pendingSeekToLive = false;
    entry.errorMessage = null;

    this._emitSlotStatus(slotId);
    this._notifyAutoplayBlockState();
    if (typeof this.onSlotSourceChanged === 'function') {
      this.onSlotSourceChanged(slotId, null, null);
    }
  }

  /**
   * 指定スロットに動画IDまたはチャンネルIDを読み込む
   * @param {number} slotId 0〜3
   * @param {'video' | 'channel' | null} sourceType
   * @param {string | null} sourceId
   * @param {{ forceReload?: boolean, fromUserAction?: boolean }} [options]
   */
  async loadSlotSource(slotId, sourceType, sourceId, options = {}) {
    const entry = this.entries[slotId];
    if (!entry || !entry.mountEl) return;

    if (options.fromUserAction) {
      this.hasUserInteracted = true;
      entry.autoplayAudioBlocked = false;
    }

    // 1. 空欄クリア時
    if (!sourceType || !sourceId) {
      this.destroySlot(slotId);
      return;
    }

    // 2. 同一ソースが既に読み込まれている場合はスキップ（不要な再読込防止）
    if (
      !options.forceReload &&
      entry.player &&
      entry.activeType === sourceType &&
      entry.activeId === sourceId
    ) {
      this.syncSlotAudio(slotId, { fromUserAction: options.fromUserAction });
      this.syncSlotPlaybackRate(slotId);
      return;
    }

    // 3. 動画ID → 動画ID の切替時は既存 YT.Player を破棄せず loadVideoById で差し替え
    if (
      !options.forceReload &&
      entry.player &&
      entry.activeType === 'video' &&
      sourceType === 'video'
    ) {
      entry.activeId = sourceId;
      entry.errorMessage = null;

      if (entry.isReady) {
        entry.pendingVideoId = null;
        safePlayerCall(() => entry.player.loadVideoById(sourceId));
        this.syncSlotAudio(slotId, { fromUserAction: options.fromUserAction });
        this.syncSlotPlaybackRate(slotId);
      } else {
        entry.pendingVideoId = sourceId;
      }
      if (typeof this.onSlotSourceChanged === 'function') {
        this.onSlotSourceChanged(slotId, sourceType, sourceId);
      }
      this._emitSlotStatus(slotId);
      return;
    }

    // 4. 初回読込、または video ⇔ channel 間（もしくは別チャンネルID）への変更時は該当1枠のみ再初期化
    this.destroySlot(slotId);
    const currentGen = entry.generation;
    entry.activeType = sourceType;
    entry.activeId = sourceId;
    entry.errorMessage = null;
    if (typeof this.onSlotSourceChanged === 'function') {
      this.onSlotSourceChanged(slotId, sourceType, sourceId);
    }
    this._emitSlotStatus(slotId);

    try {
      await ensureYouTubeAPI();
    } catch (err) {
      if (currentGen !== entry.generation) return;
      entry.errorMessage = err.message || 'YouTube API の読み込みに失敗しました。';
      this._emitSlotStatus(slotId);
      return;
    }

    // API待機中に別のリクエストが来て世代が進んでいたら中断
    if (currentGen !== entry.generation) return;

    if (sourceType === 'video') {
      this._createVideoPlayer(entry, currentGen, sourceId);
    } else if (sourceType === 'channel') {
      this._createChannelLivePlayer(entry, currentGen, sourceId);
    }
  }

  /**
   * 通常動画・ライブ動画ID用の YT.Player を構築する
   */
  _createVideoPlayer(entry, gen, videoId) {
    const targetDiv = document.createElement('div');
    targetDiv.id = `yt-slot-${entry.slotId}-gen-${gen}`;
    entry.mountEl.appendChild(targetDiv);

    const playerVars = {
      autoplay: 1,
      playsinline: 1,
      mute: 1,
      enablejsapi: 1,
      rel: 0
    };
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      playerVars.origin = window.location.origin;
    }

    entry.player = new window.YT.Player(targetDiv, {
      host: YOUTUBE_HOST,
      width: '100%',
      height: '100%',
      videoId,
      playerVars,
      events: {
        onReady: (ev) => this._handlePlayerReady(entry.slotId, gen, ev),
        onStateChange: (ev) => this._handlePlayerStateChange(entry.slotId, gen, ev),
        onError: (ev) => this._handlePlayerError(entry.slotId, gen, ev)
      }
    });

    const iframe = entry.mountEl.querySelector('iframe');
    if (iframe) {
      iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      iframe.title = `QuadTube 枠${entry.slotId + 1} 動画プレーヤー`;
    }
  }

  /**
   * チャンネルID（UC...）最新ライブ自動追従用の iframe + YT.Player を構築する
   */
  _createChannelLivePlayer(entry, gen, channelId) {
    const iframe = document.createElement('iframe');
    iframe.id = `yt-slot-${entry.slotId}-gen-${gen}`;

    const params = new URLSearchParams({
      channel: channelId,
      enablejsapi: '1',
      playsinline: '1',
      mute: '1',
      autoplay: '1',
      rel: '0'
    });
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      params.set('origin', window.location.origin);
    }

    iframe.src = `${YOUTUBE_HOST}/embed/live_stream?${params.toString()}`;
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.setAttribute('allowfullscreen', '');
    iframe.title = `QuadTube 枠${entry.slotId + 1} チャンネルライブプレーヤー`;

    entry.mountEl.appendChild(iframe);

    entry.player = new window.YT.Player(iframe, {
      events: {
        onReady: (ev) => this._handlePlayerReady(entry.slotId, gen, ev),
        onStateChange: (ev) => this._handlePlayerStateChange(entry.slotId, gen, ev),
        onError: (ev) => this._handlePlayerError(entry.slotId, gen, ev)
      }
    });
  }

  /**
   * YT.Player onReady ハンドラ
   */
  _handlePlayerReady(slotId, gen, _event) {
    const entry = this.entries[slotId];
    if (!entry || gen !== entry.generation) return;

    entry.isReady = true;

    // 準備完了前に別の動画IDへ差し替え予約されていた場合
    if (
      entry.activeType === 'video' &&
      entry.pendingVideoId &&
      entry.pendingVideoId !== entry.activeId
    ) {
      const nextVideoId = entry.pendingVideoId;
      entry.pendingVideoId = null;
      entry.activeId = nextVideoId;
      safePlayerCall(() => entry.player.loadVideoById(nextVideoId));
    }

    const cfg = this.getSlotConfig(slotId);
    if (cfg) {
      safePlayerCall(() => entry.player.setVolume(cfg.volume));
      safePlayerCall(() => entry.player.setPlaybackRate(cfg.playbackRate));

      if (!cfg.muted && cfg.volume > 0 && !entry.cmTempMuted) {
        if (this.hasUserInteracted) {
          entry.autoplayAudioBlocked = false;
          safePlayerCall(() => {
            entry.player.unMute();
            entry.player.setVolume(cfg.volume);
            entry.player.playVideo();
          });
        } else {
          // リロード直後（ユーザー未操作時）は自動再生ブロックを防ぐため mute: 1 のまま再生開始し、ワンタップ音声復元を案内
          entry.autoplayAudioBlocked = true;
          safePlayerCall(() => {
            entry.player.mute();
            entry.player.playVideo();
          });
        }
      } else {
        entry.autoplayAudioBlocked = false;
        safePlayerCall(() => {
          entry.player.mute();
          entry.player.playVideo();
        });
      }
    }

    this._emitSlotStatus(slotId);
    this._notifyAutoplayBlockState();
  }

  /**
   * YT.Player onStateChange ハンドラ
   */
  _handlePlayerStateChange(slotId, gen, event) {
    const entry = this.entries[slotId];
    if (!entry || gen !== entry.generation) return;

    entry.playerState = Number(event.data);

    // 再生開始または頭出し完了時にエラー表示をクリアし、再生速度・音声設定を同期
    if (
      entry.playerState === window.YT.PlayerState.PLAYING ||
      entry.playerState === window.YT.PlayerState.CUED
    ) {
      if (entry.errorMessage) {
        entry.errorMessage = null;
      }
      const cfg = this.getSlotConfig(slotId);
      if (cfg && entry.isReady) {
        const currentRate = safePlayerCall(() => entry.player.getPlaybackRate());
        if (currentRate && currentRate !== cfg.playbackRate) {
          safePlayerCall(() => entry.player.setPlaybackRate(cfg.playbackRate));
        }
        if (entry.pendingSeekToLive && entry.playerState === window.YT.PlayerState.PLAYING) {
          entry.pendingSeekToLive = false;
          const dur = safePlayerCall(() => entry.player.getDuration());
          if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
            safePlayerCall(() => entry.player.seekTo(dur, true));
          }
        }
        if (!entry.autoplayAudioBlocked) {
          if (cfg.muted || cfg.volume === 0 || entry.cmTempMuted) {
            if (safePlayerCall(() => !entry.player.isMuted())) {
              safePlayerCall(() => entry.player.mute());
            }
          } else {
            if (safePlayerCall(() => entry.player.isMuted())) {
              safePlayerCall(() => entry.player.unMute());
            }
            safePlayerCall(() => entry.player.setVolume(cfg.volume));
          }
        }
      }
    }

    this._emitSlotStatus(slotId);

    // 配信終了（YT.PlayerState.ENDED === 0）時に最新ライブ自動追っかけモジュールへ即時通知
    const endedState = window.YT?.PlayerState?.ENDED ?? 0;
    if (entry.playerState === endedState && typeof this.onSlotEnded === 'function') {
      this.onSlotEnded(slotId);
    }
  }

  /**
   * YT.Player onError ハンドラ
   */
  _handlePlayerError(slotId, gen, event) {
    const entry = this.entries[slotId];
    if (!entry || gen !== entry.generation) return;

    const code = Number(event?.data);
    entry.errorMessage = translatePlayerError(code, entry.activeType);
    this._emitSlotStatus(slotId);

    if (typeof this.onSlotError === 'function') {
      this.onSlotError(slotId, code, entry.errorMessage);
    }
  }

  /**
   * 指定スロットの音声状態（ミュート・音量）を実プレーヤーへ反映する
   * ※ユーザー操作から呼ばれた場合は一時ミュート制限も解除する
   * @param {number} slotId
   * @param {{ fromUserAction?: boolean }} [options]
   */
  syncSlotAudio(slotId, options = {}) {
    const entry = this.entries[slotId];
    const cfg = this.getSlotConfig(slotId);
    if (!entry || !cfg) return;

    if (options.fromUserAction) {
      this.hasUserInteracted = true;
      entry.autoplayAudioBlocked = false;
    }

    if (entry.player && entry.isReady) {
      safePlayerCall(() => entry.player.setVolume(cfg.volume));
      if (cfg.muted || cfg.volume === 0 || entry.autoplayAudioBlocked || entry.cmTempMuted) {
        safePlayerCall(() => entry.player.mute());
      } else {
        safePlayerCall(() => {
          entry.player.unMute();
          entry.player.setVolume(cfg.volume);
        });
      }
    }

    this._emitSlotStatus(slotId);
    this._notifyAutoplayBlockState();
  }

  /**
   * 全4枠の音声状態を一括同期する（ユーザー操作による一時ミュート解除を含む）
   */
  syncAllSlotsAudio(options = {}) {
    for (let i = 0; i < 4; i += 1) {
      this.syncSlotAudio(i, options);
    }
  }

  /**
   * 自動再生制限で一時ミュートになっていた枠の音声を保存状態通りに復元する
   */
  restoreAutoplayBlockedAudio() {
    this.hasUserInteracted = true;
    for (let i = 0; i < 4; i += 1) {
      const entry = this.entries[i];
      if (entry.autoplayAudioBlocked) {
        entry.autoplayAudioBlocked = false;
      }
      this.syncSlotAudio(i, { fromUserAction: true });
    }
    this._notifyAutoplayBlockState();
  }

  /**
   * 指定スロットの再生速度を実プレーヤーへ反映する
   * @param {number} slotId
   */
  syncSlotPlaybackRate(slotId) {
    const entry = this.entries[slotId];
    const cfg = this.getSlotConfig(slotId);
    if (!entry || !cfg) return;

    if (entry.player && entry.isReady) {
      safePlayerCall(() => entry.player.setPlaybackRate(cfg.playbackRate));
    }
    this._emitSlotStatus(slotId);
  }

  /**
   * 指定スロットを再生する
   */
  playSlot(slotId) {
    const entry = this.entries[slotId];
    if (entry && entry.player && entry.isReady && entry.activeId) {
      safePlayerCall(() => entry.player.playVideo());
    }
  }

  /**
   * 指定スロットを一時停止する
   */
  pauseSlot(slotId) {
    const entry = this.entries[slotId];
    if (entry && entry.player && entry.isReady && entry.activeId) {
      safePlayerCall(() => entry.player.pauseVideo());
    }
  }

  /**
   * 指定スロットの再生／一時停止をトグルする
   */
  togglePlaySlot(slotId) {
    const entry = this.entries[slotId];
    if (!entry || !entry.player || !entry.isReady || !entry.activeId) return;

    const playingState = window.YT?.PlayerState?.PLAYING ?? 1;
    const bufferingState = window.YT?.PlayerState?.BUFFERING ?? 3;
    if (entry.playerState === playingState || entry.playerState === bufferingState) {
      this.pauseSlot(slotId);
    } else {
      this.playSlot(slotId);
    }
  }

  /**
   * 読込済みの全4枠を一括再生する
   */
  playAll() {
    for (let i = 0; i < 4; i += 1) {
      this.playSlot(i);
    }
  }

  /**
   * 読込済みの全4枠を一括一時停止する
   */
  pauseAll() {
    for (let i = 0; i < 4; i += 1) {
      this.pauseSlot(i);
    }
  }

  /**
   * ライブ判定・遅延計算・ヘルスチェック・CM推測検知用に各枠の再生メトリクスを安全に取得する
   * ※すべての非公式プロパティ参照は try-catch (safePlayerCall) で保護
   * @param {number} slotId
   */
  getSlotPlaybackMetrics(slotId) {
    const entry = this.entries[slotId];
    if (!entry) return null;

    let currentTime = 0;
    let duration = 0;
    let isLiveFlag = undefined;
    let videoId = '';
    let adState = null;
    let isMuted = true;
    let volume = 0;

    if (entry.player && entry.isReady) {
      const rawCurrent = safePlayerCall(() => entry.player.getCurrentTime());
      if (typeof rawCurrent === 'number' && Number.isFinite(rawCurrent) && rawCurrent >= 0) {
        currentTime = rawCurrent;
      }

      const rawDuration = safePlayerCall(() => entry.player.getDuration());
      if (typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration >= 0) {
        duration = rawDuration;
      }

      const videoData = safePlayerCall(() => entry.player.getVideoData?.());
      if (videoData && typeof videoData === 'object') {
        if ('isLive' in videoData) {
          isLiveFlag = Boolean(videoData.isLive);
        }
        if (typeof videoData.video_id === 'string') {
          const trimmedId = videoData.video_id.trim();
          // channel live_stream 未解決時にYouTube APIが返す仮文字列 "live_stream" は実動画IDから除外
          if (trimmedId && trimmedId.toLowerCase() !== 'live_stream') {
            videoId = trimmedId;
          }
        }
      }

      const rawAdState = safePlayerCall(() =>
        typeof entry.player.getAdState === 'function' ? entry.player.getAdState() : null
      );
      if (typeof rawAdState === 'number' && Number.isFinite(rawAdState)) {
        adState = rawAdState;
      }

      const rawMuted = safePlayerCall(() => entry.player.isMuted?.());
      if (typeof rawMuted === 'boolean') {
        isMuted = rawMuted;
      }

      const rawVol = safePlayerCall(() => entry.player.getVolume?.());
      if (typeof rawVol === 'number' && Number.isFinite(rawVol)) {
        volume = rawVol;
      }
    }

    return {
      isReady: entry.isReady,
      activeType: entry.activeType,
      activeId: entry.activeId,
      playerState: entry.playerState,
      currentTime,
      duration,
      isLiveFlag,
      videoId,
      adState,
      isMuted,
      volume,
      cmTempMuted: entry.cmTempMuted,
      errorMessage: entry.errorMessage
    };
  }

  /**
   * 指定スロットの再生位置をシークする
   * @param {number} slotId
   * @param {number} seconds
   * @param {boolean} [allowSeekAhead=true]
   */
  seekSlotTo(slotId, seconds, allowSeekAhead = true) {
    const entry = this.entries[slotId];
    if (!entry || !entry.player || !entry.isReady) return false;
    safePlayerCall(() => entry.player.seekTo(seconds, allowSeekAhead));
    return true;
  }

  /**
   * 現在の音声設定（ミュート・音量）・再生速度を保持したまま該当1枠のみ再読み込みする
   * - DVR無効ライブの手動最新化、フリーズ自動復旧、CM自動復帰で使用する
   * @param {number} slotId
   * @param {{ preferSoftReload?: boolean, startSeconds?: number, seekToLiveOnReady?: boolean, clearCmTempMuted?: boolean, fromUserAction?: boolean }} [options]
   */
  reloadSlotPreservingState(slotId, options = {}) {
    const entry = this.entries[slotId];
    const cfg = this.getSlotConfig(slotId);
    if (!entry || !cfg || !cfg.sourceType || !cfg.sourceId) return;

    // 音声設定（ミュート・音量・速度）は state.slots[slotId] の値をそのまま維持して再適用する
    const preserveMuted = cfg.muted;
    const preserveVolume = cfg.volume;
    const preserveRate = cfg.playbackRate;

    if (options.clearCmTempMuted !== false) {
      entry.cmTempMuted = false;
    }

    if (options.fromUserAction) {
      this.hasUserInteracted = true;
      entry.autoplayAudioBlocked = false;
    }

    // 動画ID枠のソフトリロード（既存YT.Player再利用）
    if (
      options.preferSoftReload &&
      cfg.sourceType === 'video' &&
      entry.player &&
      entry.isReady &&
      entry.activeType === 'video'
    ) {
      entry.errorMessage = null;
      entry.pendingSeekToLive = Boolean(options.seekToLiveOnReady);
      const loadArg =
        typeof options.startSeconds === 'number' && options.startSeconds > 1
          ? { videoId: cfg.sourceId, startSeconds: Math.floor(options.startSeconds) }
          : cfg.sourceId;

      safePlayerCall(() => entry.player.loadVideoById(loadArg));
      cfg.muted = preserveMuted;
      cfg.volume = preserveVolume;
      cfg.playbackRate = preserveRate;
      this.syncSlotAudio(slotId, { fromUserAction: options.fromUserAction });
      this.syncSlotPlaybackRate(slotId);
      this._emitSlotStatus(slotId);
      return;
    }

    // 該当1枠のみ再構築（他3枠には一切影響しない）
    cfg.muted = preserveMuted;
    cfg.volume = preserveVolume;
    cfg.playbackRate = preserveRate;
    entry.pendingSeekToLive = Boolean(options.seekToLiveOnReady);
    this.loadSlotSource(slotId, cfg.sourceType, cfg.sourceId, {
      forceReload: true,
      fromUserAction: options.fromUserAction
    });
  }

  /**
   * 外部（monitor等）からスロットのエラー表示テキストを上書き・クリアする
   */
  setSlotErrorMessage(slotId, message) {
    const entry = this.entries[slotId];
    if (!entry) return;
    entry.errorMessage = message || null;
    this._emitSlotStatus(slotId);
  }
}
