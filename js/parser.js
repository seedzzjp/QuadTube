/**
 * QuadTube URL / 動画ID / チャンネルID 解析ユーティリティ
 *
 * 対応形式:
 * - 通常URL: https://www.youtube.com/watch?v=VIDEO_ID
 * - 短縮URL: https://youtu.be/VIDEO_ID
 * - ライブ/ショート/埋め込みURL: youtube.com/live/VIDEO_ID, /shorts/VIDEO_ID, /embed/VIDEO_ID
 * - 動画ID単体: 11文字の英数字・ハイフン・アンダースコア
 * - チャンネルライブ埋め込みURL: youtube.com/embed/live_stream?channel=UC...
 * - チャンネルURL: youtube.com/channel/UC... (末尾 /live 等含む)
 * - チャンネルID単体: UCから始まる24文字のID
 * - ハンドルURL / ハンドル単体: youtube.com/@handle (/live 等含む), @handle
 */

const VIDEO_ID_REGEX = /^[\w-]{11}$/;
const CHANNEL_ID_REGEX = /^UC[\w-]{22}$/;
const HANDLE_REGEX = /^@[A-Za-z0-9._-]{3,30}$/;

/**
 * 入力文字列を解析して種別とIDを返す
 * @param {string} rawInput
 * @param {number} [depth=0] iframeタグ抽出用の再帰深さ
 * @returns {{ type: 'empty' | 'video' | 'channel' | 'handle' | 'error', id: string | null, handle?: string, raw: string, message?: string }}
 */
export function parseYouTubeInput(rawInput, depth = 0) {
  const trimmed = String(rawInput ?? '').trim();

  if (!trimmed) {
    return { type: 'empty', id: null, raw: '' };
  }

  // 1. 生のチャンネルID (UC + 22文字 = 24文字)
  if (CHANNEL_ID_REGEX.test(trimmed)) {
    return { type: 'channel', id: trimmed, raw: trimmed };
  }

  // 2. 生のハンドル (@handle)
  if (HANDLE_REGEX.test(trimmed)) {
    return { type: 'handle', id: trimmed, handle: trimmed.slice(1), raw: trimmed };
  }

  // 3. 生の動画ID (11文字)
  if (VIDEO_ID_REGEX.test(trimmed)) {
    return { type: 'video', id: trimmed, raw: trimmed };
  }

  // 3. 埋め込み <iframe> タグが丸ごと貼り付けられた場合は src 属性を抽出
  if (depth === 0 && trimmed.includes('<iframe')) {
    const srcMatch = trimmed.match(/\bsrc=["']([^"']+)["']/i);
    if (srcMatch && srcMatch[1]) {
      return parseYouTubeInput(srcMatch[1], 1);
    }
  }

  // 4. URLとしての解析（プロトコル省略の youtube.com/... や youtu.be/... にも対応）
  let candidateUrl = trimmed;
  if (!/^https?:\/\//i.test(candidateUrl) && /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(candidateUrl)) {
    candidateUrl = `https://${candidateUrl}`;
  }

  try {
    const url = new URL(candidateUrl);
    const host = url.hostname.toLowerCase().replace(/^(www\.|m\.|music\.)/, '');

    // 短縮URL: youtu.be/VIDEO_ID
    if (host === 'youtu.be') {
      const seg = url.pathname.split('/').filter(Boolean)[0] || '';
      if (VIDEO_ID_REGEX.test(seg)) {
        return { type: 'video', id: seg, raw: trimmed };
      }
    }

    // youtube.com 系ドメイン（万一 youtube-nocookie.com URL が貼られてもIDを抽出し正規ドメインで再生する）
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const segments = url.pathname.split('/').filter(Boolean);
      const first = segments[0] || '';
      const second = segments[1] || '';

      // /embed/live_stream?channel=UC...
      if (first === 'embed' && second === 'live_stream') {
        const ch = url.searchParams.get('channel') || '';
        if (CHANNEL_ID_REGEX.test(ch)) {
          return { type: 'channel', id: ch, raw: trimmed };
        }
      }

      // クエリパラメータ ?v=VIDEO_ID (/watch?v=... 等)
      const vParam = url.searchParams.get('v') || '';
      if (VIDEO_ID_REGEX.test(vParam)) {
        return { type: 'video', id: vParam, raw: trimmed };
      }

      // /live/VIDEO_ID, /embed/VIDEO_ID, /shorts/VIDEO_ID, /v/VIDEO_ID
      if (
        (first === 'live' || first === 'embed' || first === 'shorts' || first === 'v') &&
        VIDEO_ID_REGEX.test(second)
      ) {
        return { type: 'video', id: second, raw: trimmed };
      }

      // /channel/UC... (/channel/UC.../live 等も含む)
      if (first === 'channel' && CHANNEL_ID_REGEX.test(second)) {
        return { type: 'channel', id: second, raw: trimmed };
      }

      // クエリパラメータに channel_id=UC... や channel=UC... が含まれる場合
      const chParam =
        url.searchParams.get('channel_id') || url.searchParams.get('channel') || '';
      if (CHANNEL_ID_REGEX.test(chParam)) {
        return { type: 'channel', id: chParam, raw: trimmed };
      }

      // @ハンドル形式 (https://www.youtube.com/@ANNnewsCH, /@ANNnewsCH/live 等)
      if (first.startsWith('@')) {
        const decodedFirst = decodeURIComponent(first);
        if (HANDLE_REGEX.test(decodedFirst)) {
          return {
            type: 'handle',
            id: decodedFirst,
            handle: decodedFirst.slice(1),
            raw: trimmed
          };
        }
      }

      // 旧カスタムURL形式 (/c/... や /user/...) の案内
      if (first === 'c' || first === 'user') {
        return {
          type: 'error',
          id: null,
          raw: trimmed,
          message:
            '旧カスタムURL形式（/c/ や /user/）は直接指定できません。「@ハンドル」URL、動画URL、または「UC」から始まる24文字のチャンネルIDを入力してください。'
        };
      }
    }
  } catch {
    // URLパース失敗時は下の共通エラーへフォールバック
  }

  return {
    type: 'error',
    id: null,
    raw: trimmed,
    message:
      '有効なYouTube URL、@ハンドル、動画ID（11文字）、または「UC」から始まるチャンネルID（24文字）を入力してください。'
  };
}

// 共有テキスト中に埋め込まれたYouTube URL・チャンネルID抽出用正規表現
const SHARED_YOUTUBE_URL_REGEX =
  /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/[^\s<>"'「」『』（）()【】]+/gi;
const SHARED_CHANNEL_ID_REGEX = /\b(UC[\w-]{22})\b/;

/**
 * Web Share Target API で渡されたクエリパラメータ (url / text / title) から
 * 有効な YouTube URL・動画ID・チャンネルID・@ハンドルを安全に抽出する
 * @param {{ url?: string | null, text?: string | null, title?: string | null }} params
 * @returns {{ type: 'video' | 'channel' | 'handle', id: string, handle?: string, raw: string, sharedTitle: string } | null}
 */
export function extractYouTubeFromSharedParams({ url = '', text = '', title = '' } = {}) {
  const cleanTitle = String(title ?? '').trim().slice(0, 80);
  const candidates = [String(url ?? '').trim(), String(text ?? '').trim(), cleanTitle].filter(
    Boolean
  );

  for (const candidate of candidates) {
    // 1. そのまま単一URLまたはIDとして解析できる場合
    const direct = parseYouTubeInput(candidate);
    if (direct.type === 'video' || direct.type === 'channel' || direct.type === 'handle') {
      return {
        type: direct.type,
        id: direct.id,
        handle: direct.handle,
        raw: direct.raw,
        sharedTitle: cleanTitle
      };
    }

    // 2. 共有文言（タイトルやコメント付きテキスト）に含まれる YouTube URL を正規表現抽出
    SHARED_YOUTUBE_URL_REGEX.lastIndex = 0;
    const urlMatches = candidate.match(SHARED_YOUTUBE_URL_REGEX);
    if (urlMatches) {
      for (const matchedUrl of urlMatches) {
        const cleanedUrl = matchedUrl.replace(/[.,、。!?！？;；]+$/, '');
        const parsed = parseYouTubeInput(cleanedUrl);
        if (parsed.type === 'video' || parsed.type === 'channel' || parsed.type === 'handle') {
          return {
            type: parsed.type,
            id: parsed.id,
            handle: parsed.handle,
            raw: parsed.raw,
            sharedTitle: cleanTitle
          };
        }
      }
    }

    // 3. テキスト中に含まれる生のチャンネルID (UC...) を抽出
    const chMatch = candidate.match(SHARED_CHANNEL_ID_REGEX);
    if (chMatch && chMatch[1]) {
      return {
        type: 'channel',
        id: chMatch[1],
        raw: chMatch[1],
        sharedTitle: cleanTitle
      };
    }
  }

  return null;
}
