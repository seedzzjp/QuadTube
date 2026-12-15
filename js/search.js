/**
 * QuadTube チャンネル・ライブ検索モジュール（フェーズ6）
 *
 * 特徴:
 * - YouTube Data API v3 連携（チャンネル検索 / 現在ライブ中の配信検索、最大8件）
 * - APIキーはプロジェクトJSONと完全分離した localStorage 独立キー（quadtube_yt_api_key_v1）で管理
 * - 同一キーワード・同一モードの検索結果をメモリ＋sessionStorageにキャッシュしクォータ消費を抑制
 * - APIキー未設定時は内蔵の「ローカルチャンネル辞書」からキーワード検索できるフォールバックを搭載
 */

const API_KEY_STORAGE_KEY = 'quadtube_yt_api_key_v1';
const SEARCH_CACHE_SESSION_KEY = 'quadtube_search_cache_v1';
const CHANNEL_RESOLVE_CACHE_KEY = 'quadtube_channel_resolve_cache_v1';
const API_LIVE_SEARCH_CACHE_KEY = 'quadtube_api_live_cache_v1';
const YT_SEARCH_ENDPOINT = 'https://www.googleapis.com/youtube/v3/search';
const YT_VIDEOS_ENDPOINT = 'https://www.googleapis.com/youtube/v3/videos';
const YT_CHANNELS_ENDPOINT = 'https://www.googleapis.com/youtube/v3/channels';
const MAX_RESULTS = 8;
const API_LIVE_CACHE_TTL_MS = 30 * 60 * 1000; // 同一チャンネルのAPI最新ライブ探索キャッシュ: 最低30分
const CHANNEL_RESOLVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 動画ID・ハンドル解決キャッシュ: 24時間

const memoryCache = new Map();

/**
 * 主要ニュース・気象ライブチャンネル（APIキー未設定でもワンタップ登録可能・埋め込み対応）
 */
export const RECOMMENDED_LIVE_CHANNELS = [
  {
    channelId: 'UCGCZAYq5Xxojl_tSXcVJhiQ',
    shortLabel: 'ANN',
    channelTitle: 'ANNnewsCH',
    handle: '@ANNnewsCH',
    category: 'ニュース'
  },
  {
    channelId: 'UCuTAXTexrhetbOe3zgskJBQ',
    shortLabel: '日テレ',
    channelTitle: '日テレNEWS',
    handle: '@ntv_news',
    category: 'ニュース'
  },
  {
    channelId: 'UC6AG81pAkf6Lbi_1VC5NmPA',
    shortLabel: 'TBS',
    channelTitle: 'TBS NEWS DIG',
    handle: '@tbsnewsdig',
    category: 'ニュース'
  },
  {
    channelId: 'UCNsidkYpIAQ4QaufptQBPHQ',
    shortLabel: 'ウェザー',
    channelTitle: 'ウェザーニュース',
    handle: '@weathernews',
    category: '気象・災害'
  },
  {
    channelId: 'UCkKVQ_GNjd8FbAuT6xDcWgg',
    shortLabel: 'テレ東BIZ',
    channelTitle: 'テレ東BIZ',
    handle: '@tvtokyobiz',
    category: '経済'
  }
];

/**
 * APIキー未設定時でも主要 @ハンドル をAPIクォータ0で解決できるローカルマップ
 */
const LOCAL_HANDLE_MAP = {
  annnewsch: { channelId: 'UCGCZAYq5Xxojl_tSXcVJhiQ', channelTitle: 'ANNnewsCH' },
  ntv_news: { channelId: 'UCuTAXTexrhetbOe3zgskJBQ', channelTitle: '日テレNEWS' },
  ntvnews: { channelId: 'UCuTAXTexrhetbOe3zgskJBQ', channelTitle: '日テレNEWS' },
  tbsnewsdig: { channelId: 'UC6AG81pAkf6Lbi_1VC5NmPA', channelTitle: 'TBS NEWS DIG' },
  weathernews: { channelId: 'UCNsidkYpIAQ4QaufptQBPHQ', channelTitle: 'ウェザーニュース' },
  tvtokyobiz: { channelId: 'UCkKVQ_GNjd8FbAuT6xDcWgg', channelTitle: 'テレ東BIZ' },
  txbiz: { channelId: 'UCkKVQ_GNjd8FbAuT6xDcWgg', channelTitle: 'テレ東BIZ' },
  nasa: { channelId: 'UCLA_DiR1FfKNvjuUpBHmylQ', channelTitle: 'NASA' },
  lofigirl: { channelId: 'UCSJ4gkVC6NrvII8umztf0Ow', channelTitle: 'Lofi Girl' }
};

/**
 * ローカル辞書用の軽量インラインSVGサムネイルを生成する
 */
function buildCategoryThumbSvg(icon, bgHex, label) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" width="160" height="90">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bgHex}" stop-opacity="0.38"/>
        <stop offset="100%" stop-color="#0f172a" stop-opacity="0.96"/>
      </linearGradient>
    </defs>
    <rect width="160" height="90" rx="8" fill="#0f172a"/>
    <rect width="160" height="90" rx="8" fill="url(#g)"/>
    <text x="80" y="47" font-size="30" text-anchor="middle" dominant-baseline="central">${icon}</text>
    <text x="80" y="76" font-size="11" font-family="sans-serif" font-weight="700" fill="#e2e8f0" text-anchor="middle">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

/**
 * APIキー未設定時のフォールバック用 ローカルチャンネル辞書
 * （日本の主要ニュース・気象／災害・スポーツ・ライブカメラ等のサンプルデータ）
 */
const LOCAL_CHANNEL_DIRECTORY = [
  {
    channelId: 'UCGCZAYq5Xxojl_tSXcVJhiQ',
    channelTitle: 'ANNnewsCH',
    liveTitle: '【LIVE】最新ニュース・報道ライブ（ANNnewsCH）',
    description: 'テレビ朝日系の24時間ニュースライブ・最新報道速報チャンネル。',
    category: 'ニュース',
    icon: '📰',
    color: '#38bdf8',
    keywords: 'ニュース 報道 速報 テレビ朝日 テレ朝 ann news 災害 地震 政治 経済',
    sampleVideoId: null
  },
  {
    channelId: 'UCuTAXTexrhetbOe3zgskJBQ',
    channelTitle: '日テレNEWS',
    liveTitle: '【LIVE】日テレNEWS24 最新ニュース・速報ライブ',
    description: '日本テレビ報道局の最新ニュース・緊急会見・気象防災速報を配信。',
    category: 'ニュース',
    icon: '📰',
    color: '#0ea5e9',
    keywords: 'ニュース 報道 速報 日本テレビ 日テレ ntv news24 災害 地震 防災',
    sampleVideoId: null
  },
  {
    channelId: 'UC6AG81pAkf6Lbi_1VC5NmPA',
    channelTitle: 'TBS NEWS DIG Powered by JNN',
    liveTitle: '【LIVE】TBS NEWS DIG 最新ニュース・ライブ配信',
    description: 'TBS・JNN系列の最新ニュース、会見中継、災害時の緊急ライブ配信。',
    category: 'ニュース',
    icon: '📰',
    color: '#2563eb',
    keywords: 'ニュース 報道 速報 tbs jnn news dig 災害 地震 会見',
    sampleVideoId: null
  },
  {
    channelId: 'UCkKVQ_GNjd8FbAuT6xDcWgg',
    channelTitle: 'テレ東BIZ',
    liveTitle: '【LIVE】経済・マーケット・ビジネス最新ニュース（テレ東BIZ）',
    description: 'テレビ東京の経済・株価・マーケット・国際ニュース解説チャンネル。',
    category: 'ニュース',
    icon: '📈',
    color: '#f59e0b',
    keywords: 'ニュース 経済 株 マーケット 為替 ビジネス テレ東 テレビ東京 biz',
    sampleVideoId: null
  },
  {
    channelId: 'UCNsidkYpIAQ4QaufptQBPHQ',
    channelTitle: 'ウェザーニュース',
    liveTitle: '【LIVE】ウェザーニュースLiVE 24時間お天気・地震・台風生放送',
    description: '24時間365日生放送の気象情報・地震速報・台風・ゲリラ豪雨解説。',
    category: '災害・気象',
    icon: '🚨',
    color: '#ef4444',
    keywords: '災害 気象 天気 地震 台風 警報 防災 ウェザーニュース weathernews ライブ',
    sampleVideoId: null
  },
  {
    channelId: 'UCQ5nddG8v2kX0e5bB9xY9sA',
    channelTitle: '防災・地震リアルタイム監視（サンプル）',
    liveTitle: '【LIVE】全国地震・津波・河川ライブ監視モニター（サンプル）',
    description: '災害時の複数画面監視テンプレート用サンプルエントリ（API登録で公式検索可）。',
    category: '災害・気象',
    icon: '🚨',
    color: '#dc2626',
    keywords: '災害 防災 地震 津波 河川 監視 気象 緊急 警報',
    sampleVideoId: null
  },
  {
    channelId: 'UCLA_DiR1FfKNvjuUpBHmylQ',
    channelTitle: 'NASA',
    liveTitle: '【LIVE】NASA ISS 地球ライブカメラ・宇宙中継',
    description: '国際宇宙ステーション（ISS）からの地球ライブ映像やロケット打上げ中継。',
    category: 'ライブカメラ',
    icon: '📷',
    color: '#a855f7',
    keywords: 'ライブカメラ 宇宙 地球 国際宇宙ステーション iss nasa カメラ ライブ',
    sampleVideoId: null
  },
  {
    channelId: 'UCSJ4gkVC6NrvII8umztf0Ow',
    channelTitle: 'Lofi Girl',
    liveTitle: 'lofi hip hop radio - beats to relax/study to',
    description: '24時間配信の作業用BGM・リラックスライブストリーム。',
    category: 'ライブカメラ',
    icon: '🎵',
    color: '#8b5cf6',
    keywords: '音楽 bgm 作業用 lofi ローファイ ライブ ラジオ 24時間',
    sampleVideoId: null
  },
  {
    channelId: 'UC_x5XG1OV2P6uZZ5FSM9Ttw',
    channelTitle: 'Google for Developers',
    liveTitle: 'Google Developers ライブ・イベント中継',
    description: 'Google の開発者向け基調講演・技術イベント公式チャンネル（テスト再生対応）。',
    category: 'その他',
    icon: '💻',
    color: '#14b8a6',
    keywords: '技術 開発 google developers テスト 動画 サンプル',
    sampleVideoId: 'M7lc1UVf-VE'
  },
  {
    channelId: 'UCSMOQeBJ2RAnuFungnQOxLg',
    channelTitle: 'Blender',
    liveTitle: 'Blender 公式オープンムービー・制作配信',
    description: 'オープンソース3D制作ソフト Blender の公式動画・デモ映像（4Kテスト再生対応）。',
    category: 'ライブカメラ',
    icon: '🎬',
    color: '#f97316',
    keywords: 'blender 4k テスト 動画 サンプル カメラ 映像',
    sampleVideoId: 'aqz-KE-bpKQ'
  },
  {
    channelId: 'UC0v-tlzsn0QZwJnkiaUSJVQ',
    channelTitle: 'スポーツ中継・速報チャンネル（サンプル）',
    liveTitle: '【LIVE】スポーツ試合速報・ハイライト（API登録で公式検索可）',
    description: '野球・サッカー・モータースポーツ等の多視点視聴向けサンプルエントリ。',
    category: 'スポーツ',
    icon: '⚾',
    color: '#22c55e',
    keywords: 'スポーツ 野球 サッカー プロ野球 mlb 試合 中継 速報 ハイライト sports',
    sampleVideoId: null
  },
  {
    channelId: 'UC7_YxT-KID8kRbqZo7MyscQ',
    channelTitle: '渋谷・空港・富士山ライブカメラ（サンプル）',
    liveTitle: '【LIVE】日本各地の街角・交通・自然ライブカメラ（API登録で公式検索可）',
    description: '渋谷スクランブル交差点・羽田空港・富士山等の定点観測向けサンプル。',
    category: 'ライブカメラ',
    icon: '📷',
    color: '#06b6d4',
    keywords: 'ライブカメラ カメラ 渋谷 空港 羽田 富士山 鉄道 定点 観光 天気',
    sampleVideoId: null
  }
];

/**
 * YouTube Data APIキーを独立した localStorage キーから読み込む
 * @returns {string}
 */
export function loadYouTubeApiKey() {
  try {
    return (window.localStorage.getItem(API_KEY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

/**
 * YouTube Data APIキーを独立した localStorage キーへ保存し、検索キャッシュをクリアする
 * @param {string} rawKey
 */
export function saveYouTubeApiKey(rawKey) {
  const trimmed = String(rawKey ?? '').trim();
  try {
    if (trimmed) {
      window.localStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  } catch (err) {
    console.warn('[QuadTube] APIキーの保存に失敗しました:', err);
  }
  clearSearchCache();
  clearApiLiveCache();
  return trimmed;
}

/**
 * YouTube Data APIキーを削除する
 */
export function clearYouTubeApiKey() {
  return saveYouTubeApiKey('');
}

/**
 * APIキーが設定済みかどうか返す
 */
export function hasYouTubeApiKey() {
  return Boolean(loadYouTubeApiKey());
}

/**
 * メモリおよび sessionStorage の検索キャッシュをクリアする
 */
export function clearSearchCache() {
  memoryCache.clear();
  try {
    window.sessionStorage.removeItem(SEARCH_CACHE_SESSION_KEY);
  } catch {
    // sessionStorage 無効環境では無視
  }
}

function getCacheKey(mode, query) {
  return `${mode}::${String(query ?? '').trim().toLowerCase()}`;
}

function readCachedResults(cacheKey) {
  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey);
  }
  try {
    const raw = window.sessionStorage.getItem(SEARCH_CACHE_SESSION_KEY);
    if (!raw) return null;
    const store = JSON.parse(raw);
    if (store && typeof store === 'object' && Array.isArray(store[cacheKey])) {
      memoryCache.set(cacheKey, store[cacheKey]);
      return store[cacheKey];
    }
  } catch {
    // パースエラー時はキャッシュミス扱い
  }
  return null;
}

function writeCachedResults(cacheKey, items) {
  memoryCache.set(cacheKey, items);
  try {
    const raw = window.sessionStorage.getItem(SEARCH_CACHE_SESSION_KEY);
    const store = raw ? JSON.parse(raw) : {};
    const nextStore = store && typeof store === 'object' ? store : {};
    nextStore[cacheKey] = items;

    // キャッシュ肥大化防止（最大40クエリまで保持）
    const keys = Object.keys(nextStore);
    if (keys.length > 40) {
      keys.slice(0, keys.length - 40).forEach((k) => delete nextStore[k]);
    }
    window.sessionStorage.setItem(SEARCH_CACHE_SESSION_KEY, JSON.stringify(nextStore));
  } catch {
    // 容量超過やプライベートモード時はメモリキャッシュのみで動作継続
  }
}

/**
 * YouTube API の snippet に含まれる基本的なHTML文字実体参照を安全にテキストへ復号する
 */
function decodeHtmlEntities(str) {
  if (typeof str !== 'string' || !str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

/**
 * ローカル内蔵チャンネル辞書からキーワード絞り込み検索を行う（APIキー未設定時フォールバック）
 * @param {{ query: string, mode: 'channel' | 'live' }} params
 */
export function searchLocalDirectory({ query, mode = 'channel' }) {
  const trimmed = String(query ?? '').trim().toLowerCase();
  const tokens = trimmed ? trimmed.split(/[\s\u3000]+/).filter(Boolean) : [];

  const matched = LOCAL_CHANNEL_DIRECTORY.filter((entry) => {
    if (tokens.length === 0) return true;
    const haystack = [
      entry.channelTitle,
      entry.liveTitle,
      entry.description,
      entry.category,
      entry.keywords,
      entry.channelId
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  }).slice(0, MAX_RESULTS);

  const items = matched.map((entry) => ({
    channelId: entry.channelId,
    videoId: mode === 'live' ? entry.sampleVideoId : null,
    channelTitle: entry.channelTitle,
    title: mode === 'live' ? entry.liveTitle : entry.channelTitle,
    description: entry.description,
    thumbnailUrl: buildCategoryThumbSvg(entry.icon, entry.color, entry.category),
    isLiveResult: mode === 'live',
    isLocalSample: true
  }));

  return {
    source: 'local',
    fromCache: false,
    items,
    error: null
  };
}

/**
 * YouTube Data API v3 エラーレスポンスを日本語メッセージへ変換する
 */
function translateYouTubeApiError(status, payload) {
  const reason =
    payload?.error?.errors?.[0]?.reason ||
    payload?.error?.details?.[0]?.reason ||
    '';
  const apiMessage = payload?.error?.message || '';

  if (
    status === 400 &&
    (reason === 'keyInvalid' ||
      reason === 'API_KEY_INVALID' ||
      apiMessage.toLowerCase().includes('api key'))
  ) {
    return 'YouTube Data APIキーが無効です。「⚙ 管理」のAPI設定から正しいキーを入力してください（HTTP 400）。';
  }

  if (
    status === 403 &&
    (reason === 'quotaExceeded' ||
      reason === 'dailyLimitExceeded' ||
      reason === 'rateLimitExceeded')
  ) {
    return 'YouTube Data API の1日の利用上限（クォータ）を超過しました。リセット後に再試行するか、URL／チャンネルIDを直接入力してください（HTTP 403）。';
  }

  if (status === 403) {
    return 'APIキーの権限・リファラ制限・またはYouTube Data API v3の未有効化によりアクセスが拒否されました（HTTP 403）。Google Cloud Console の設定をご確認ください。';
  }

  if (status === 429) {
    return 'リクエストが集中しています。少し時間をおいてから再検索してください（HTTP 429）。';
  }

  return `YouTube 検索APIエラーが発生しました（HTTP ${status}）。時間をおいて再試行してください。`;
}

/**
 * チャンネルまたは現在ライブ中の配信を検索する
 * - APIキー未設定時：ローカル内蔵辞書から検索
 * - APIキー設定時：キャッシュ確認後、YouTube Data API v3 へリクエスト
 *
 * @param {{ query: string, mode?: 'channel' | 'live', bypassCache?: boolean }} params
 * @returns {Promise<{ source: 'api' | 'local', fromCache: boolean, items: Array<object>, error: string | null }>}
 */
export async function searchYouTube({ query, mode = 'channel', bypassCache = false }) {
  const safeMode = mode === 'live' ? 'live' : 'channel';
  const trimmedQuery = String(query ?? '').trim();
  const apiKey = loadYouTubeApiKey();

  // APIキー未設定時はローカル内蔵辞書へフォールバック
  if (!apiKey) {
    return searchLocalDirectory({ query: trimmedQuery, mode: safeMode });
  }

  if (!trimmedQuery) {
    return {
      source: 'api',
      fromCache: false,
      items: [],
      error: '検索キーワードを入力して「検索」を押してください。'
    };
  }

  // キャッシュ確認（同一キーワード・同一モードの重複リクエスト防止）
  const cacheKey = getCacheKey(safeMode, trimmedQuery);
  if (!bypassCache) {
    const cached = readCachedResults(cacheKey);
    if (cached) {
      return {
        source: 'api',
        fromCache: true,
        items: cached,
        error: null
      };
    }
  }

  const params = new URLSearchParams({
    part: 'snippet',
    maxResults: String(MAX_RESULTS),
    q: trimmedQuery,
    key: apiKey
  });

  if (safeMode === 'live') {
    params.set('type', 'video');
    params.set('eventType', 'live');
  } else {
    params.set('type', 'channel');
  }

  try {
    const response = await fetch(`${YT_SEARCH_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      return {
        source: 'api',
        fromCache: false,
        items: [],
        error: translateYouTubeApiError(response.status, data)
      };
    }

    const rawItems = Array.isArray(data?.items) ? data.items : [];
    const items = rawItems
      .map((item) => {
        const snippet = item?.snippet || {};
        const channelId =
          safeMode === 'channel'
            ? item?.id?.channelId || snippet.channelId || ''
            : snippet.channelId || '';
        const videoId = safeMode === 'live' ? item?.id?.videoId || null : null;
        const channelTitle = decodeHtmlEntities(snippet.channelTitle || snippet.title || '');
        const title = decodeHtmlEntities(snippet.title || channelTitle || '');
        const description = decodeHtmlEntities(snippet.description || '');
        const thumb =
          snippet.thumbnails?.medium?.url ||
          snippet.thumbnails?.default?.url ||
          buildCategoryThumbSvg(safeMode === 'live' ? '🔴' : '📺', '#38bdf8', 'YouTube');

        if (!channelId && !videoId) return null;

        return {
          channelId,
          videoId,
          channelTitle: channelTitle || title,
          title,
          description: description || '（説明なし）',
          thumbnailUrl: thumb,
          isLiveResult: safeMode === 'live',
          isLocalSample: false
        };
      })
      .filter(Boolean)
      .slice(0, MAX_RESULTS);

    writeCachedResults(cacheKey, items);

    return {
      source: 'api',
      fromCache: false,
      items,
      error: null
    };
  } catch {
    return {
      source: 'api',
      fromCache: false,
      items: [],
      error: 'YouTube 検索サーバーへ接続できませんでした。通信環境をご確認ください。'
    };
  }
}

/* ==========================================================================
   最新ライブ自動追っかけ機能向け APIユーティリティ（フェーズ10）
   - videos.list / channels.list によるチャンネルID抽出（1ユニット消費・24時間キャッシュ）
   - search.list による複数同時ライブ局向け最新ライブ自動探索（100ユニット消費・30分キャッシュ）
   ========================================================================== */

function readLocalJsonStore(storageKey) {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalJsonStore(storageKey, store, maxEntries = 80) {
  try {
    const keys = Object.keys(store);
    if (keys.length > maxEntries) {
      keys
        .sort((a, b) => (store[a]?.fetchedAt || 0) - (store[b]?.fetchedAt || 0))
        .slice(0, keys.length - maxEntries)
        .forEach((k) => delete store[k]);
    }
    window.localStorage.setItem(storageKey, JSON.stringify(store));
  } catch {
    // ストレージ容量超過や制限環境では無視して動作継続
  }
}

function buildApiLiveCacheKey(channelId, keyword = '') {
  return `${String(channelId ?? '').trim()}::${String(keyword ?? '').trim().toLowerCase()}`;
}

/**
 * 指定チャンネルのAPI最新ライブ探索キャッシュ情報を取得する
 * @param {string} channelId
 * @param {string} [keyword='']
 * @returns {{ videoId: string, title: string, channelTitle: string, fetchedAt: number, isValid: boolean, remainingMinutes: number } | null}
 */
export function getApiLiveCacheInfo(channelId, keyword = '') {
  if (!channelId) return null;
  const store = readLocalJsonStore(API_LIVE_SEARCH_CACHE_KEY);
  const key = buildApiLiveCacheKey(channelId, keyword);
  const entry = store[key];
  if (!entry || typeof entry.videoId !== 'string' || !entry.videoId) return null;
  const ageMs = Date.now() - (Number(entry.fetchedAt) || 0);
  const remainingMs = API_LIVE_CACHE_TTL_MS - ageMs;
  return {
    videoId: entry.videoId,
    title: entry.title || '',
    channelTitle: entry.channelTitle || '',
    fetchedAt: Number(entry.fetchedAt) || 0,
    isValid: remainingMs > 0,
    remainingMinutes: Math.max(0, Math.ceil(remainingMs / 60000))
  };
}

/**
 * API最新ライブ探索キャッシュを全消去する
 */
export function clearApiLiveCache() {
  try {
    window.localStorage.removeItem(API_LIVE_SEARCH_CACHE_KEY);
  } catch {
    // 無視
  }
}

/**
 * テスト・検証用または既知結果のキャッシュ手動書込み
 */
export function writeApiLiveCacheEntry(channelId, keyword, { videoId, title = '', channelTitle = '' }) {
  if (!channelId || !videoId) return;
  const store = readLocalJsonStore(API_LIVE_SEARCH_CACHE_KEY);
  const key = buildApiLiveCacheKey(channelId, keyword);
  store[key] = {
    videoId,
    title: String(title || '').slice(0, 100),
    channelTitle: String(channelTitle || '').slice(0, 80),
    fetchedAt: Date.now()
  };
  writeLocalJsonStore(API_LIVE_SEARCH_CACHE_KEY, store, 60);
}

/**
 * 動画IDからチャンネルID (UC...) を取得する（videos.list / 消費クォータ1ユニット・24時間キャッシュ）
 * @param {string} videoId 11文字の動画ID
 * @returns {Promise<{ channelId: string | null, channelTitle: string, videoTitle: string, fromCache: boolean, needsApiKey?: boolean, error: string | null }>}
 */
export async function resolveChannelFromVideoId(videoId) {
  const cleanId = String(videoId ?? '').trim();
  if (!cleanId) {
    return { channelId: null, channelTitle: '', videoTitle: '', fromCache: false, error: '動画IDが空です。' };
  }

  // 1. ローカル辞書にサンプル動画IDとして登録済みなら即解決
  const localHit = LOCAL_CHANNEL_DIRECTORY.find((d) => d.sampleVideoId === cleanId);
  if (localHit) {
    return {
      channelId: localHit.channelId,
      channelTitle: localHit.channelTitle,
      videoTitle: localHit.liveTitle,
      fromCache: true,
      error: null
    };
  }

  // 2. 24時間キャッシュ確認
  const cacheKey = `vid::${cleanId}`;
  const cacheStore = readLocalJsonStore(CHANNEL_RESOLVE_CACHE_KEY);
  const cached = cacheStore[cacheKey];
  if (cached && cached.channelId && Date.now() - (cached.fetchedAt || 0) < CHANNEL_RESOLVE_CACHE_TTL_MS) {
    return {
      channelId: cached.channelId,
      channelTitle: cached.channelTitle || '',
      videoTitle: cached.videoTitle || '',
      fromCache: true,
      error: null
    };
  }

  // 3. APIキー確認
  const apiKey = loadYouTubeApiKey();
  if (!apiKey) {
    return {
      channelId: null,
      channelTitle: '',
      videoTitle: '',
      fromCache: false,
      needsApiKey: true,
      error: '動画URLからチャンネルIDを自動抽出するには、設定画面でYouTube Data APIキーを登録してください（1回の取得につき1ユニットのみ消費）。'
    };
  }

  // 4. videos.list (part=snippet) 呼び出し（1ユニット）
  const params = new URLSearchParams({
    part: 'snippet',
    id: cleanId,
    key: apiKey
  });

  try {
    const response = await fetch(`${YT_VIDEOS_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      return {
        channelId: null,
        channelTitle: '',
        videoTitle: '',
        fromCache: false,
        error: translateYouTubeApiError(response.status, data)
      };
    }

    const snippet = data?.items?.[0]?.snippet;
    const channelId = snippet?.channelId || null;
    const channelTitle = decodeHtmlEntities(snippet?.channelTitle || '');
    const videoTitle = decodeHtmlEntities(snippet?.title || '');

    if (!channelId) {
      return {
        channelId: null,
        channelTitle: '',
        videoTitle: '',
        fromCache: false,
        error: '指定された動画からチャンネルIDを取得できませんでした。'
      };
    }

    cacheStore[cacheKey] = { channelId, channelTitle, videoTitle, fetchedAt: Date.now() };
    writeLocalJsonStore(CHANNEL_RESOLVE_CACHE_KEY, cacheStore, 100);

    return { channelId, channelTitle, videoTitle, fromCache: false, error: null };
  } catch {
    return {
      channelId: null,
      channelTitle: '',
      videoTitle: '',
      fromCache: false,
      error: 'YouTube API へ接続できませんでした。通信環境をご確認ください。'
    };
  }
}

/**
 * ハンドル (@handle) からチャンネルID (UC...) を取得する
 * - 主要チャンネルはローカルマップでAPI不要・0ユニット解決
 * - それ以外は channels.list (forHandle) で取得（1ユニット消費・24時間キャッシュ）
 * @param {string} rawHandle '@ANNnewsCH' または 'ANNnewsCH'
 * @returns {Promise<{ channelId: string | null, channelTitle: string, fromCache: boolean, fromLocalMap?: boolean, needsApiKey?: boolean, error: string | null }>}
 */
export async function resolveChannelFromHandle(rawHandle) {
  const cleanHandle = String(rawHandle ?? '').trim().replace(/^@+/, '');
  if (!cleanHandle) {
    return { channelId: null, channelTitle: '', fromCache: false, error: 'ハンドルが空です。' };
  }

  // 1. ローカル主要チャンネルマップ（API不要・0ユニット）
  const localEntry = LOCAL_HANDLE_MAP[cleanHandle.toLowerCase()];
  if (localEntry) {
    return {
      channelId: localEntry.channelId,
      channelTitle: localEntry.channelTitle,
      fromCache: true,
      fromLocalMap: true,
      error: null
    };
  }

  // 2. 24時間キャッシュ確認
  const cacheKey = `handle::${cleanHandle.toLowerCase()}`;
  const cacheStore = readLocalJsonStore(CHANNEL_RESOLVE_CACHE_KEY);
  const cached = cacheStore[cacheKey];
  if (cached && cached.channelId && Date.now() - (cached.fetchedAt || 0) < CHANNEL_RESOLVE_CACHE_TTL_MS) {
    return {
      channelId: cached.channelId,
      channelTitle: cached.channelTitle || '',
      fromCache: true,
      error: null
    };
  }

  // 3. APIキー確認
  const apiKey = loadYouTubeApiKey();
  if (!apiKey) {
    return {
      channelId: null,
      channelTitle: '',
      fromCache: false,
      needsApiKey: true,
      error: `「@${cleanHandle}」のチャンネルID自動取得にはYouTube Data APIキーの登録が必要です（未登録の場合はUCから始まる24文字のチャンネルID、または主要ニュース候補をご利用ください）。`
    };
  }

  // 4. channels.list (part=snippet&forHandle=...) 呼び出し（1ユニット）
  const params = new URLSearchParams({
    part: 'snippet',
    forHandle: cleanHandle,
    key: apiKey
  });

  try {
    const response = await fetch(`${YT_CHANNELS_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      return {
        channelId: null,
        channelTitle: '',
        fromCache: false,
        error: translateYouTubeApiError(response.status, data)
      };
    }

    const item = data?.items?.[0];
    const channelId = item?.id || null;
    const channelTitle = decodeHtmlEntities(item?.snippet?.title || '');

    if (!channelId) {
      return {
        channelId: null,
        channelTitle: '',
        fromCache: false,
        error: `ハンドル「@${cleanHandle}」に一致するチャンネルが見つかりませんでした。`
      };
    }

    cacheStore[cacheKey] = { channelId, channelTitle, fetchedAt: Date.now() };
    writeLocalJsonStore(CHANNEL_RESOLVE_CACHE_KEY, cacheStore, 100);

    return { channelId, channelTitle, fromCache: false, error: null };
  } catch {
    return {
      channelId: null,
      channelTitle: '',
      fromCache: false,
      error: 'YouTube API へ接続できませんでした。通信環境をご確認ください。'
    };
  }
}

/**
 * 複数同時ライブ局向け：YouTube Data API search.list でチャンネル内の最新ライブ動画IDを自動探索する
 * - 必須パラメータ: channelId, eventType=live, type=video, videoEmbeddable=true, order=date（任意で q=keyword）
 * - クォータ保護（100ユニット/回）: 同一チャンネル＋キーワードは最低30分間 localStorage キャッシュを再利用
 *
 * @param {{ channelId: string, keyword?: string, bypassCache?: boolean }} params
 * @returns {Promise<{ videoId: string | null, title: string, channelTitle: string, fromCache: boolean, remainingMinutes?: number, needsApiKey?: boolean, error: string | null }>}
 */
export async function findLatestLiveVideoByApi({ channelId, keyword = '', bypassCache = false }) {
  const cleanChannelId = String(channelId ?? '').trim();
  const cleanKeyword = String(keyword ?? '').trim();

  if (!cleanChannelId || !/^UC[\w-]{22}$/.test(cleanChannelId)) {
    return {
      videoId: null,
      title: '',
      channelTitle: '',
      fromCache: false,
      error: '有効なチャンネルID（UC...）が設定されていません。'
    };
  }

  const apiKey = loadYouTubeApiKey();
  if (!apiKey) {
    return {
      videoId: null,
      title: '',
      channelTitle: '',
      fromCache: false,
      needsApiKey: true,
      error: 'API最新ライブ自動探索を使用するには、設定画面でYouTube Data APIキーを登録してください。'
    };
  }

  // 1. 30分キャッシュ確認（手動再探索・配信終了時以外はキャッシュを優先して100ユニット消費を防ぐ）
  if (!bypassCache) {
    const cached = getApiLiveCacheInfo(cleanChannelId, cleanKeyword);
    if (cached && cached.isValid && cached.videoId) {
      return {
        videoId: cached.videoId,
        title: cached.title,
        channelTitle: cached.channelTitle,
        fromCache: true,
        remainingMinutes: cached.remainingMinutes,
        error: null
      };
    }
  }

  // 2. search.list 呼び出し（埋め込み可能な最新ライブ配信を取得）
  const params = new URLSearchParams({
    part: 'snippet',
    channelId: cleanChannelId,
    eventType: 'live',
    type: 'video',
    videoEmbeddable: 'true',
    order: 'date',
    maxResults: '5',
    key: apiKey
  });
  if (cleanKeyword) {
    params.set('q', cleanKeyword);
  }

  try {
    const response = await fetch(`${YT_SEARCH_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      return {
        videoId: null,
        title: '',
        channelTitle: '',
        fromCache: false,
        error: translateYouTubeApiError(response.status, data)
      };
    }

    const items = Array.isArray(data?.items) ? data.items : [];
    const hit = items.find((item) => item?.id?.videoId);
    if (!hit) {
      const kwText = cleanKeyword ? `（キーワード「${cleanKeyword}」）` : '';
      return {
        videoId: null,
        title: '',
        channelTitle: '',
        fromCache: false,
        error: `現在このチャンネルで条件に合う埋め込み可能なライブ配信が見つかりません${kwText}。`
      };
    }

    const videoId = hit.id.videoId;
    const title = decodeHtmlEntities(hit.snippet?.title || '');
    const channelTitle = decodeHtmlEntities(hit.snippet?.channelTitle || '');

    writeApiLiveCacheEntry(cleanChannelId, cleanKeyword, { videoId, title, channelTitle });

    return {
      videoId,
      title,
      channelTitle,
      fromCache: false,
      remainingMinutes: Math.round(API_LIVE_CACHE_TTL_MS / 60000),
      error: null
    };
  } catch {
    return {
      videoId: null,
      title: '',
      channelTitle: '',
      fromCache: false,
      error: 'YouTube API へ接続できませんでした。通信環境をご確認ください。'
    };
  }
}

export { LOCAL_CHANNEL_DIRECTORY, API_KEY_STORAGE_KEY, API_LIVE_CACHE_TTL_MS };
