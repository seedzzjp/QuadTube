/**
 * QuadTube 4画面瞬間同期（共有URL ?q=... コンパクトエンコード／デコード）
 * - 現在の4枠ソース（動画ID/チャンネルID）・メモ・レイアウト・ズーム設定を最小キーで圧縮
 * - YouTube Data APIキーや個人設定は一切含めない安全設計
 */

import { parseYouTubeInput } from './parser.js';

function clampInt(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * UTF-8 文字列を URL-safe Base64（パディング省略）へ変換する
 */
function encodeUtf8ToBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * URL-safe Base64 を UTF-8 文字列へ復元する
 */
function decodeBase64UrlToUtf8(b64url) {
  const clean = String(b64url ?? '').trim();
  if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean)) {
    throw new Error('共有パラメータの形式が不正です。');
  }
  let base64 = clean.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * 現在のアプリ状態からコンパクトな 4画面共有 URL（?q=...）を生成する
 * ※セキュリティ上、YouTube Data APIキーやローカル設定は一切含めない
 * @param {object} state
 * @param {string} [baseUrl] 省略時は現在の origin + pathname を使用（GitHub Pages サブディレクトリ対応）
 * @returns {{ url: string, encoded: string, summary: { projectName: string, layoutMode: string, activeSlotCount: number, hasCustomZoom: boolean } }}
 */
export function buildQuadShareUrl(state, baseUrl = null) {
  const activeProject = state.activePresetId
    ? state.presets.find((p) => p.id === state.activePresetId)
    : null;
  const projectName = String(activeProject?.name || '共有4画面').trim().slice(0, 32);
  const layoutMode = state.ui?.layoutMode === 'main-sub' ? 'main-sub' : 'grid-2x2';

  let activeSlotCount = 0;
  let hasCustomZoom = false;

  // 視覚配置（左上1〜右下4）順にエンコードして受け手でも同じ見た目で復元する
  const positions = Array.isArray(state.ui?.slotPositions) ? state.ui.slotPositions : [0, 1, 2, 3];
  const compactSlots = [0, 1, 2, 3].map((pos) => {
    const mappedIdx = positions.indexOf(pos);
    const slot = state.slots[mappedIdx !== -1 ? mappedIdx : pos];
    if (!slot || (!slot.sourceId && !slot.channelId)) {
      return [];
    }
    activeSlotCount += 1;
    // チャンネル追従系モード（channel_live / api_search）は受信側でも最新ライブを追従できるようチャンネルID優先でエンコード
    const shareAsChannel =
      Boolean(slot.channelId) &&
      (slot.mode === 'channel_live' || slot.mode === 'api_search' || slot.sourceType === 'channel');
    const typeCode = shareAsChannel ? 'c' : 'v';
    const shareId = shareAsChannel ? slot.channelId : slot.sourceId;
    if (!shareId) {
      return [];
    }
    const memo = String(slot.memo || '').trim().slice(0, 24);
    const zScale = clampInt(slot.zoomScale, 100, 160, 100);
    const zX = clampInt(slot.zoomX, -30, 30, 0);
    const zY = clampInt(slot.zoomY, -30, 30, 0);
    const customZoom = zScale !== 100 || zX !== 0 || zY !== 0;

    if (customZoom) {
      hasCustomZoom = true;
      return [typeCode, shareId, memo, zScale, zX, zY];
    }
    if (memo) {
      return [typeCode, shareId, memo];
    }
    return [typeCode, shareId];
  });

  const payload = {
    v: 1,
    n: projectName,
    l: layoutMode === 'main-sub' ? 'm' : '2',
    s: compactSlots
  };

  const encoded = encodeUtf8ToBase64Url(JSON.stringify(payload));
  const resolvedBase =
    baseUrl ||
    `${window.location.origin}${window.location.pathname}`;
  const url = `${resolvedBase}?q=${encoded}`;

  return {
    url,
    encoded,
    summary: {
      projectName,
      layoutMode,
      activeSlotCount,
      hasCustomZoom
    }
  };
}

/**
 * 共有クエリパラメータ ?q=... の値を検証・復元する
 * @param {string} encodedParam
 * @returns {{ projectName: string, layoutMode: 'grid-2x2' | 'main-sub', slots: Array<{ sourceType: 'video' | 'channel' | null, sourceId: string | null, rawInput: string, memo: string, zoomScale: number, zoomX: number, zoomY: number }> }}
 */
export function decodeQuadShareParam(encodedParam) {
  const jsonText = decodeBase64UrlToUtf8(encodedParam);
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('共有URLのデータ解析に失敗しました。');
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.s)) {
    throw new Error('有効なQuadTube共有データではありません。');
  }

  const projectName =
    typeof parsed.n === 'string' && parsed.n.trim() ? parsed.n.trim().slice(0, 40) : '共有4画面';
  const layoutMode = parsed.l === 'm' ? 'main-sub' : 'grid-2x2';

  let validSourceCount = 0;
  const slots = [0, 1, 2, 3].map((idx) => {
    const entry = parsed.s[idx];
    if (!Array.isArray(entry) || entry.length < 2) {
      return {
        sourceType: null,
        sourceId: null,
        rawInput: '',
        memo: '',
        zoomScale: 100,
        zoomX: 0,
        zoomY: 0
      };
    }

    const rawId = String(entry[1] ?? '').trim();
    const checked = parseYouTubeInput(rawId);
    if (checked.type !== 'video' && checked.type !== 'channel') {
      return {
        sourceType: null,
        sourceId: null,
        rawInput: '',
        memo: '',
        zoomScale: 100,
        zoomX: 0,
        zoomY: 0
      };
    }

    validSourceCount += 1;
    const memo = typeof entry[2] === 'string' ? entry[2].trim().slice(0, 32) : '';
    const zoomScale = clampInt(entry[3], 100, 160, 100);
    const zoomX = clampInt(entry[4], -30, 30, 0);
    const zoomY = clampInt(entry[5], -30, 30, 0);

    return {
      sourceType: checked.type,
      sourceId: checked.id,
      rawInput: checked.id,
      mode: checked.type === 'channel' ? 'channel_live' : 'video',
      channelId: checked.type === 'channel' ? checked.id : null,
      searchKeyword: '',
      memo,
      zoomScale,
      zoomX,
      zoomY
    };
  });

  if (validSourceCount === 0) {
    throw new Error('共有URLに有効な動画またはチャンネルが含まれていません。');
  }

  return {
    projectName,
    layoutMode,
    slots
  };
}
