/**
 * QuadTube 状態管理・localStorage 永続化モジュール
 * - 全設定・4枠の状態・プリセット（将来フェーズ含む）を安全に保存・復元する
 */

import { sanitizePreset, createDefaultProjects } from './presets.js';

const STORAGE_KEY = 'quadtube_state_v1';
const CHANNEL_ID_REGEX = /^UC[\w-]{22}$/;
const VALID_FOLLOW_MODES = ['video', 'channel_live', 'api_search'];
const VALID_PLAYBACK_RATES = [1.0, 1.25, 1.5, 2.0];
const VALID_AD_GUARD_MODES = ['mute-first', 'force-reload'];
const VALID_MINI_CLOCK_POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const VALID_STANDBY_INTERVALS = [3, 5, 10];
const MAX_HISTORY_ITEMS = 25;

/**
 * デフォルトのスロット状態を生成する
 * @param {number} id スロットID (0〜3)
 */
export function createDefaultSlot(id) {
  return {
    id,
    rawInput: '',
    sourceType: null, // 'video' | 'channel' | null
    sourceId: null,
    mode: 'video', // 'video' | 'channel_live' | 'api_search'
    channelId: null, // 'UC...' (24文字)
    searchKeyword: '', // api_search モード用のタイトルキーワード（任意）
    memo: '',
    muted: true,
    volume: 100,
    lastNonZeroVolume: 100,
    playbackRate: 1.0,
    liveSyncTarget: true,
    zoomScale: 100,
    zoomX: 0,
    zoomY: 0,
    standbyWatch: false
  };
}

/**
 * アプリ全体のデフォルト状態を生成する
 */
export function createDefaultState() {
  return {
    version: 1,
    ui: {
      topBarCollapsed: false,
      layoutMode: 'grid-2x2',
      slotPositions: [0, 1, 2, 3],
      playbackRateGlobal: 1.0,
      focusAutoSolo: true,
      focusAutoPauseOthers: false,
      autoHideControls: false,
      autoHideDelaySec: 5,
      wakeLockEnabled: false,
      duckingLevel: 25,
      miniClockEnabled: false,
      miniClockShowSeconds: false,
      miniClockPosition: 'bottom-right',
      nightDimmerLevel: 0,
      sidebarCollapsed: false
    },
    liveSync: {
      enabled: false,
      intervalMinutes: 10
    },
    adGuard: {
      enabled: false,
      mode: 'mute-first' // 'mute-first'（モードB：推奨） | 'force-reload'（モードA）
    },
    standbyWatch: {
      intervalMinutes: 5,
      soundEnabled: true
    },
    slots: [
      createDefaultSlot(0),
      createDefaultSlot(1),
      createDefaultSlot(2),
      createDefaultSlot(3)
    ],
    presets: createDefaultProjects(),
    defaultProjectsInitialized: true,
    activePresetId: null,
    favorites: [],
    history: []
  };
}

/**
 * お気に入りチャンネル・動画エントリを安全に正規化する
 */
export function sanitizeFavoriteItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sourceType =
    raw.sourceType === 'channel' || raw.sourceType === 'video' ? raw.sourceType : null;
  const sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.trim() : '';
  if (!sourceType || !sourceId) return null;

  const title =
    (typeof raw.title === 'string' && raw.title.trim()) ||
    (sourceType === 'channel' ? `チャンネル (${sourceId})` : `動画 (${sourceId})`);

  return {
    id:
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : `fav_${sourceType}_${sourceId}`,
    sourceType,
    sourceId,
    title: title.slice(0, 80),
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 160) : '',
    thumbnailUrl: typeof raw.thumbnailUrl === 'string' ? raw.thumbnailUrl.trim() : '',
    addedAt: Number.isFinite(Number(raw.addedAt)) ? Number(raw.addedAt) : Date.now()
  };
}

/**
 * 直近履歴エントリを安全に正規化する
 */
export function sanitizeHistoryItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sourceType =
    raw.sourceType === 'channel' || raw.sourceType === 'video' ? raw.sourceType : null;
  const sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.trim() : '';
  if (!sourceType || !sourceId) return null;

  const title =
    (typeof raw.title === 'string' && raw.title.trim()) ||
    (sourceType === 'channel' ? `チャンネル (${sourceId})` : `動画 (${sourceId})`);

  return {
    sourceType,
    sourceId,
    title: title.slice(0, 80),
    usedAt: Number.isFinite(Number(raw.usedAt)) ? Number(raw.usedAt) : Date.now()
  };
}

/**
 * 直近履歴へ追加（同一ソースは先頭へ移動し重複防止、最大25件）
 */
export function recordHistoryEntry(state, { sourceType, sourceId, title }) {
  if (!state || !Array.isArray(state.history)) return;
  if ((sourceType !== 'channel' && sourceType !== 'video') || !sourceId) return;

  const normalized = sanitizeHistoryItem({
    sourceType,
    sourceId,
    title,
    usedAt: Date.now()
  });
  if (!normalized) return;

  state.history = [
    normalized,
    ...state.history.filter(
      (item) => !(item.sourceType === normalized.sourceType && item.sourceId === normalized.sourceId)
    )
  ].slice(0, MAX_HISTORY_ITEMS);
}

/**
 * 数値を範囲内にクランプする
 */
function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * 再生速度を検証する
 */
function sanitizePlaybackRate(rate, fallback = 1.0) {
  const num = Number(rate);
  return VALID_PLAYBACK_RATES.includes(num) ? num : fallback;
}

/**
 * 保存済みデータを検証し、デフォルト値と安全にマージする
 */
function sanitizeState(raw) {
  const defaults = createDefaultState();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const rawUi = raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
  const slotPositions =
    Array.isArray(rawUi.slotPositions) &&
    rawUi.slotPositions.length === 4 &&
    [0, 1, 2, 3].every((n) => rawUi.slotPositions.includes(n))
      ? [...rawUi.slotPositions]
      : defaults.ui.slotPositions;

  const ui = {
    topBarCollapsed: Boolean(rawUi.topBarCollapsed),
    layoutMode: rawUi.layoutMode === 'main-sub' ? 'main-sub' : 'grid-2x2',
    slotPositions,
    playbackRateGlobal: sanitizePlaybackRate(rawUi.playbackRateGlobal, 1.0),
    focusAutoSolo:
      typeof rawUi.focusAutoSolo === 'boolean' ? rawUi.focusAutoSolo : true,
    focusAutoPauseOthers: Boolean(rawUi.focusAutoPauseOthers),
    autoHideControls: Boolean(rawUi.autoHideControls),
    autoHideDelaySec: clampInt(rawUi.autoHideDelaySec, 2, 60, 5),
    wakeLockEnabled: Boolean(rawUi.wakeLockEnabled),
    duckingLevel: clampInt(rawUi.duckingLevel, 15, 40, 25),
    miniClockEnabled: Boolean(rawUi.miniClockEnabled),
    miniClockShowSeconds: Boolean(rawUi.miniClockShowSeconds),
    miniClockPosition: VALID_MINI_CLOCK_POSITIONS.includes(rawUi.miniClockPosition)
      ? rawUi.miniClockPosition
      : 'bottom-right',
    nightDimmerLevel: clampInt(rawUi.nightDimmerLevel, 0, 75, 0),
    sidebarCollapsed: Boolean(rawUi.sidebarCollapsed)
  };

  const rawLiveSync =
    raw.liveSync && typeof raw.liveSync === 'object' ? raw.liveSync : {};
  const validIntervals = [5, 10, 15, 30];
  const liveSync = {
    enabled: Boolean(rawLiveSync.enabled),
    intervalMinutes: validIntervals.includes(Number(rawLiveSync.intervalMinutes))
      ? Number(rawLiveSync.intervalMinutes)
      : 10
  };

  const rawAdGuard =
    raw.adGuard && typeof raw.adGuard === 'object' ? raw.adGuard : {};
  const adGuard = {
    enabled: Boolean(rawAdGuard.enabled),
    mode: VALID_AD_GUARD_MODES.includes(rawAdGuard.mode)
      ? rawAdGuard.mode
      : 'mute-first'
  };

  const rawStandby =
    raw.standbyWatch && typeof raw.standbyWatch === 'object' ? raw.standbyWatch : {};
  const standbyWatch = {
    intervalMinutes: VALID_STANDBY_INTERVALS.includes(Number(rawStandby.intervalMinutes))
      ? Number(rawStandby.intervalMinutes)
      : 5,
    soundEnabled:
      typeof rawStandby.soundEnabled === 'boolean' ? rawStandby.soundEnabled : true
  };

  const rawSlots = Array.isArray(raw.slots) ? raw.slots : [];
  const slots = [0, 1, 2, 3].map((idx) => {
    const def = createDefaultSlot(idx);
    const item = rawSlots[idx];
    if (!item || typeof item !== 'object') return def;

    let sourceType =
      item.sourceType === 'video' || item.sourceType === 'channel'
        ? item.sourceType
        : null;
    let sourceId =
      sourceType && typeof item.sourceId === 'string' && item.sourceId.trim()
        ? item.sourceId.trim()
        : null;

    // 追従モード・チャンネルID・API探索キーワードの正規化（既存データとの完全後方互換）
    const explicitChannelId =
      typeof item.channelId === 'string' && CHANNEL_ID_REGEX.test(item.channelId.trim())
        ? item.channelId.trim()
        : null;
    const inferredChannelId =
      sourceType === 'channel' && sourceId && CHANNEL_ID_REGEX.test(sourceId) ? sourceId : null;
    const channelId = explicitChannelId || inferredChannelId;

    let mode = VALID_FOLLOW_MODES.includes(item.mode)
      ? item.mode
      : sourceType === 'channel'
        ? 'channel_live'
        : 'video';

    if (mode === 'channel_live') {
      if (channelId) {
        sourceType = 'channel';
        sourceId = channelId;
      } else {
        mode = 'video';
      }
    } else if (mode === 'api_search') {
      if (!channelId) {
        mode = 'video';
      } else if (!sourceId) {
        // まだ動画ID未解決の場合はチャンネルIDをフォールバック保持
        sourceType = 'channel';
        sourceId = channelId;
      }
    }

    const searchKeyword =
      typeof item.searchKeyword === 'string' ? item.searchKeyword.trim().slice(0, 60) : '';

    const volume = clampInt(item.volume, 0, 100, 100);
    const lastNonZeroVolume = clampInt(
      item.lastNonZeroVolume,
      1,
      100,
      volume > 0 ? volume : 100
    );

    return {
      id: idx,
      rawInput: typeof item.rawInput === 'string' ? item.rawInput : '',
      sourceType: sourceId ? sourceType : null,
      sourceId,
      mode,
      channelId,
      searchKeyword,
      memo: typeof item.memo === 'string' ? item.memo : '',
      muted: volume === 0 ? true : typeof item.muted === 'boolean' ? item.muted : true,
      volume,
      lastNonZeroVolume,
      playbackRate: sanitizePlaybackRate(item.playbackRate, 1.0),
      liveSyncTarget:
        typeof item.liveSyncTarget === 'boolean' ? item.liveSyncTarget : true,
      zoomScale: clampInt(item.zoomScale, 100, 160, 100),
      zoomX: clampInt(item.zoomX, -30, 30, 0),
      zoomY: clampInt(item.zoomY, -30, 30, 0),
      standbyWatch: Boolean(
        sourceId && (sourceType === 'channel' || mode === 'channel_live') && item.standbyWatch
      )
    };
  });

  const rawPresets = Array.isArray(raw.presets)
    ? raw.presets.map((p, idx) => sanitizePreset(p, idx)).filter(Boolean)
    : [];

  // 初回またはフェーズ6へのアップグレード時のみ、初期4プロジェクト（ニュース/災害・気象/スポーツ/ライブカメラ）を安全にマージ
  let presets = rawPresets;
  const defaultProjectsInitialized = Boolean(raw.defaultProjectsInitialized);
  if (!defaultProjectsInitialized) {
    const existingIds = new Set(rawPresets.map((p) => p.id));
    const defaultsToAdd = createDefaultProjects().filter((p) => !existingIds.has(p.id));
    presets = [...defaultsToAdd, ...rawPresets];
  }

  const activePresetId =
    typeof raw.activePresetId === 'string' && presets.some((p) => p.id === raw.activePresetId)
      ? raw.activePresetId
      : null;

  // お気に入り（重複除去）
  const seenFavKeys = new Set();
  const favorites = Array.isArray(raw.favorites)
    ? raw.favorites
        .map((f) => sanitizeFavoriteItem(f))
        .filter((f) => {
          if (!f) return false;
          const k = `${f.sourceType}:${f.sourceId}`;
          if (seenFavKeys.has(k)) return false;
          seenFavKeys.add(k);
          return true;
        })
    : [];

  // 直近履歴（重複除去・最大25件）
  const seenHistKeys = new Set();
  const history = Array.isArray(raw.history)
    ? raw.history
        .map((h) => sanitizeHistoryItem(h))
        .filter((h) => {
          if (!h) return false;
          const k = `${h.sourceType}:${h.sourceId}`;
          if (seenHistKeys.has(k)) return false;
          seenHistKeys.add(k);
          return true;
        })
        .slice(0, MAX_HISTORY_ITEMS)
    : [];

  return {
    version: 1,
    ui,
    liveSync,
    adGuard,
    standbyWatch,
    slots,
    presets,
    defaultProjectsInitialized: true,
    activePresetId,
    favorites,
    history
  };
}

/**
 * localStorage から状態を復元する
 */
export function loadState() {
  try {
    const json = window.localStorage.getItem(STORAGE_KEY);
    if (!json) return createDefaultState();
    const parsed = JSON.parse(json);
    return sanitizeState(parsed);
  } catch (err) {
    console.warn('[QuadTube] localStorage からの復元に失敗したため初期状態を使用します:', err);
    return createDefaultState();
  }
}

let saveTimerId = null;
let pendingState = null;

/**
 * localStorage へ即座に保存する
 */
export function saveState(state) {
  if (saveTimerId !== null) {
    clearTimeout(saveTimerId);
    saveTimerId = null;
  }
  pendingState = null;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('[QuadTube] localStorage への保存に失敗しました:', err);
  }
}

/**
 * 高頻度更新（音量スライダー等）向けにデバウンスして保存する
 */
export function scheduleSaveState(state, delayMs = 150) {
  pendingState = state;
  if (saveTimerId !== null) {
    clearTimeout(saveTimerId);
  }
  saveTimerId = window.setTimeout(() => {
    saveTimerId = null;
    if (pendingState) {
      saveState(pendingState);
    }
  }, delayMs);
}

// ページ離脱・リロード直前に未保存の変更があれば確実に書き込む
window.addEventListener('beforeunload', () => {
  if (pendingState) {
    saveState(pendingState);
  }
});

export {
  VALID_FOLLOW_MODES,
  VALID_PLAYBACK_RATES,
  VALID_AD_GUARD_MODES,
  VALID_MINI_CLOCK_POSITIONS,
  VALID_STANDBY_INTERVALS,
  MAX_HISTORY_ITEMS
};
