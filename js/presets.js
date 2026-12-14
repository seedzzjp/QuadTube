/**
 * QuadTube プロジェクト（拡張プリセット）管理・JSONエクスポート／インポートモジュール
 * （フェーズ2＋フェーズ6拡張）
 *
 * 機能:
 * - プロジェクトごとの アイコン・アクセントカラー・4枠URL/CH ID/ラベル・切替時音声モード4種・推奨レイアウト3種 の管理
 * - 初期テンプレート4種（ニュース / 災害・気象 / スポーツ / ライブカメラ）の提供
 * - 新規作成・上書き・編集・削除・並び替え
 * - PC⇔タブレット移行用のJSONエクスポート／インポート（旧v1形式後方互換・APIキー非含有を保証）
 */

export const VALID_AUDIO_MODES = ['keep', 'all-mute', 'top-left-solo', 'all-on'];

export const AUDIO_MODE_LABELS = {
  keep: '音声維持',
  'all-mute': '全ミュート',
  'top-left-solo': '左上ソロ',
  'all-on': '4画面同時'
};

export const VALID_LAYOUT_MODES = ['keep', 'grid-2x2', 'main-sub'];

export const LAYOUT_MODE_LABELS = {
  keep: 'レイアウト維持',
  'grid-2x2': '2×2均等',
  'main-sub': '1大＋3小'
};

export const PROJECT_ICON_OPTIONS = [
  '📰',
  '🚨',
  '⚾',
  '📷',
  '📺',
  '🎮',
  '🎵',
  '📈',
  '🌍',
  '⭐'
];

export const PROJECT_COLOR_OPTIONS = [
  { value: '#38bdf8', label: 'ブルー' },
  { value: '#ef4444', label: 'レッド' },
  { value: '#22c55e', label: 'グリーン' },
  { value: '#a855f7', label: 'パープル' },
  { value: '#f59e0b', label: 'アンバー' },
  { value: '#ec4899', label: 'ピンク' },
  { value: '#14b8a6', label: 'ティール' }
];

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

/**
 * 一意なプロジェクトIDを生成する
 */
export function generatePresetId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `proj_${Date.now()}_${rand}`;
}

/**
 * 音声モード値を検証・正規化する
 * @param {string} mode
 * @returns {'keep' | 'all-mute' | 'top-left-solo' | 'all-on'}
 */
export function sanitizeAudioMode(mode) {
  return VALID_AUDIO_MODES.includes(mode) ? mode : 'keep';
}

/**
 * レイアウトモード値を検証・正規化する
 * @param {string} mode
 * @returns {'keep' | 'grid-2x2' | 'main-sub'}
 */
export function sanitizeLayoutMode(mode) {
  return VALID_LAYOUT_MODES.includes(mode) ? mode : 'keep';
}

/**
 * アクセントカラーを安全なHEX文字列に正規化する
 */
export function sanitizeAccentColor(color, fallback = '#38bdf8') {
  if (typeof color === 'string' && HEX_COLOR_REGEX.test(color.trim())) {
    return color.trim();
  }
  return fallback;
}

/**
 * 絵文字アイコン文字列を安全に正規化する
 */
export function sanitizeProjectIcon(icon, fallback = '📺') {
  const trimmed = typeof icon === 'string' ? icon.trim() : '';
  return trimmed ? trimmed.slice(0, 4) : fallback;
}

/**
 * 初期テンプレート4プロジェクトを生成する
 * ※中身は後からチャンネル検索や手動入力で自由に変更・上書き・削除可能
 */
export function createDefaultProjects() {
  return [
    {
      id: 'proj_default_news',
      name: 'ニュース',
      icon: '📰',
      accentColor: '#38bdf8',
      audioMode: 'top-left-solo',
      layoutMode: 'grid-2x2',
      slots: [
        { rawInput: 'UCGCZAYq5Xxojl_tSXcVJhiQ', memo: 'ANNnewsCH' },
        { rawInput: 'UCuTAXTexrhetbOe3zgskJBQ', memo: '日テレNEWS' },
        { rawInput: 'UC6AG81pAkf6Lbi_1VC5NmPA', memo: 'TBS NEWS DIG' },
        { rawInput: 'UCNsidkYpIAQ4QaufptQBPHQ', memo: 'ウェザーニュース' }
      ]
    },
    {
      id: 'proj_default_disaster',
      name: '災害・気象',
      icon: '🚨',
      accentColor: '#ef4444',
      audioMode: 'top-left-solo',
      layoutMode: 'main-sub',
      slots: [
        { rawInput: 'UCNsidkYpIAQ4QaufptQBPHQ', memo: 'ウェザーニュース' },
        { rawInput: 'UCGCZAYq5Xxojl_tSXcVJhiQ', memo: 'ANN 報道' },
        { rawInput: 'UCuTAXTexrhetbOe3zgskJBQ', memo: '日テレ 防災' },
        { rawInput: 'UC6AG81pAkf6Lbi_1VC5NmPA', memo: 'TBS 速報' }
      ]
    },
    {
      id: 'proj_default_sports',
      name: 'スポーツ',
      icon: '⚾',
      accentColor: '#22c55e',
      audioMode: 'top-left-solo',
      layoutMode: 'main-sub',
      slots: [
        { rawInput: '', memo: 'メイン試合' },
        { rawInput: '', memo: 'サブ試合1' },
        { rawInput: '', memo: 'サブ試合2' },
        { rawInput: '', memo: '速報・解説' }
      ]
    },
    {
      id: 'proj_default_livecam',
      name: 'ライブカメラ',
      icon: '📷',
      accentColor: '#a855f7',
      audioMode: 'all-mute',
      layoutMode: 'grid-2x2',
      slots: [
        { rawInput: 'UCLA_DiR1FfKNvjuUpBHmylQ', memo: 'NASA 宇宙ライブ' },
        { rawInput: 'UCSJ4gkVC6NrvII8umztf0Ow', memo: 'Lofi 作業BGM' },
        { rawInput: '', memo: 'ライブカメラ3' },
        { rawInput: '', memo: 'ライブカメラ4' }
      ]
    }
  ];
}

/**
 * 単一のプロジェクト（プリセット）オブジェクトを安全に正規化する
 * @param {any} raw
 * @param {number} [fallbackIndex=0]
 */
export function sanitizePreset(raw, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object') return null;

  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `${generatePresetId()}_${fallbackIndex}`;

  const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
  const name = rawName || `プロジェクト ${fallbackIndex + 1}`;
  const icon = sanitizeProjectIcon(raw.icon, '📺');
  const accentColor = sanitizeAccentColor(raw.accentColor, '#38bdf8');
  const audioMode = sanitizeAudioMode(raw.audioMode);
  const layoutMode = sanitizeLayoutMode(raw.layoutMode);

  const rawSlots = Array.isArray(raw.slots) ? raw.slots : [];
  const slots = [0, 1, 2, 3].map((idx) => {
    const item = rawSlots[idx];
    if (!item || typeof item !== 'object') {
      return { rawInput: '', memo: '', zoomScale: 100, zoomX: 0, zoomY: 0 };
    }
    const zScale = Number.isFinite(Number(item.zoomScale))
      ? Math.min(160, Math.max(100, Math.round(Number(item.zoomScale))))
      : 100;
    const zX = Number.isFinite(Number(item.zoomX))
      ? Math.min(30, Math.max(-30, Math.round(Number(item.zoomX))))
      : 0;
    const zY = Number.isFinite(Number(item.zoomY))
      ? Math.min(30, Math.max(-30, Math.round(Number(item.zoomY))))
      : 0;
    return {
      rawInput: typeof item.rawInput === 'string' ? item.rawInput.trim() : '',
      memo: typeof item.memo === 'string' ? item.memo.trim() : '',
      zoomScale: zScale,
      zoomX: zX,
      zoomY: zY
    };
  });

  return {
    id,
    name,
    icon,
    accentColor,
    audioMode,
    layoutMode,
    slots
  };
}

/**
 * 現在のアプリ状態（4枠の入力値・メモ）から新規プロジェクトオブジェクトを作成する
 * @param {object} state
 * @param {{ name: string, icon?: string, accentColor?: string, audioMode?: string, layoutMode?: string }} params
 */
export function createPresetFromState(
  state,
  { name, icon = '📺', accentColor = '#38bdf8', audioMode = 'top-left-solo', layoutMode = 'keep' }
) {
  const trimmedName =
    String(name ?? '').trim() || `プロジェクト ${state.presets.length + 1}`;
  return {
    id: generatePresetId(),
    name: trimmedName,
    icon: sanitizeProjectIcon(icon, '📺'),
    accentColor: sanitizeAccentColor(accentColor, '#38bdf8'),
    audioMode: sanitizeAudioMode(audioMode),
    layoutMode: sanitizeLayoutMode(layoutMode),
    slots: [0, 1, 2, 3].map((idx) => ({
      rawInput: state.slots[idx]?.rawInput || '',
      memo: state.slots[idx]?.memo || '',
      zoomScale: Number(state.slots[idx]?.zoomScale) || 100,
      zoomX: Number(state.slots[idx]?.zoomX) || 0,
      zoomY: Number(state.slots[idx]?.zoomY) || 0
    }))
  };
}

/**
 * 既存プロジェクトの4枠データを現在のアプリ状態で上書きする
 * @param {object} targetPreset
 * @param {object} state
 */
export function overwritePresetFromState(targetPreset, state) {
  targetPreset.slots = [0, 1, 2, 3].map((idx) => ({
    rawInput: state.slots[idx]?.rawInput || '',
    memo: state.slots[idx]?.memo || '',
    zoomScale: Number(state.slots[idx]?.zoomScale) || 100,
    zoomX: Number(state.slots[idx]?.zoomX) || 0,
    zoomY: Number(state.slots[idx]?.zoomY) || 0
  }));
  return targetPreset;
}

/**
 * プロジェクト配列＋お気に入りチャンネル帳を移行用の整形済みJSON文字列へシリアライズする
 * ※セキュリティ上、YouTube Data APIキーは一切含めない
 * @param {Array<object>} presets
 * @param {Array<object>} [favorites=[]]
 * @returns {string}
 */
export function exportPresetsToJson(presets, favorites = []) {
  const cleanList = Array.isArray(presets)
    ? presets.map((p, i) => sanitizePreset(p, i)).filter(Boolean)
    : [];

  const cleanFavorites = Array.isArray(favorites)
    ? favorites
        .filter((f) => f && (f.sourceType === 'channel' || f.sourceType === 'video') && f.sourceId)
        .map((f) => ({
          id: f.id || `fav_${f.sourceType}_${f.sourceId}`,
          sourceType: f.sourceType,
          sourceId: String(f.sourceId).trim(),
          title: String(f.title || f.sourceId).trim().slice(0, 80),
          description: String(f.description || '').trim().slice(0, 160),
          thumbnailUrl: String(f.thumbnailUrl || '').trim(),
          addedAt: Number(f.addedAt) || Date.now()
        }))
    : [];

  const payload = {
    app: 'QuadTube',
    version: 3,
    exportedAt: new Date().toISOString(),
    projects: cleanList,
    favorites: cleanFavorites
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * インポートされたJSON文字列を解析・検証し、プロジェクト配列とお気に入り配列を返す
 * - v3（projects + favorites）、v2（projects）、v1（presets）、配列形式すべてに対応
 * @param {string} jsonText
 * @returns {{ projects: Array<object>, favorites: Array<object> }}
 */
export function parseImportedBundleJson(jsonText) {
  const trimmed = String(jsonText ?? '').trim();
  if (!trimmed) {
    throw new Error('JSONテキストが入力されていません。');
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(
      'JSONの形式が正しくありません。コピーしたテキスト全体が貼り付けられているか確認してください。'
    );
  }

  let rawList = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.projects)) {
    rawList = parsed.projects;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.presets)) {
    rawList = parsed.presets;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.slots)) {
    rawList = [parsed];
  }

  const rawFavorites =
    parsed && typeof parsed === 'object' && Array.isArray(parsed.favorites)
      ? parsed.favorites
      : [];

  const sanitizedProjects = Array.isArray(rawList)
    ? rawList.map((item, idx) => sanitizePreset(item, idx)).filter(Boolean)
    : [];

  const sanitizedFavorites = rawFavorites
    .filter((f) => f && (f.sourceType === 'channel' || f.sourceType === 'video') && f.sourceId)
    .map((f) => ({
      id: typeof f.id === 'string' && f.id.trim() ? f.id.trim() : `fav_${f.sourceType}_${f.sourceId}`,
      sourceType: f.sourceType,
      sourceId: String(f.sourceId).trim(),
      title: String(f.title || f.sourceId).trim().slice(0, 80),
      description: String(f.description || '').trim().slice(0, 160),
      thumbnailUrl: String(f.thumbnailUrl || '').trim(),
      addedAt: Number(f.addedAt) || Date.now()
    }));

  if (sanitizedProjects.length === 0 && sanitizedFavorites.length === 0) {
    throw new Error(
      '有効なプロジェクトまたはお気に入りデータが見つかりません。QuadTubeのエクスポートJSONを貼り付けてください。'
    );
  }

  return {
    projects: sanitizedProjects,
    favorites: sanitizedFavorites
  };
}

/**
 * 後方互換ラッパー（プロジェクト配列のみ返す）
 */
export function parseImportedPresetsJson(jsonText) {
  return parseImportedBundleJson(jsonText).projects;
}

/**
 * 既存リストへマージする際、IDの重複を避けて安全に追加する
 * @param {Array<object>} existingPresets
 * @param {Array<object>} importedPresets
 * @returns {Array<object>}
 */
export function mergePresets(existingPresets, importedPresets) {
  const usedIds = new Set(existingPresets.map((p) => p.id));
  const merged = [...existingPresets];

  importedPresets.forEach((preset, idx) => {
    const copy = sanitizePreset(preset, existingPresets.length + idx);
    if (!copy) return;
    if (usedIds.has(copy.id)) {
      copy.id = `${generatePresetId()}_${idx}`;
    }
    usedIds.add(copy.id);
    merged.push(copy);
  });

  return merged;
}
