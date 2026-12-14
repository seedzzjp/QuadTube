/**
 * QuadTube ローカルQRコード生成モジュール（ISO/IEC 18004 準拠・外部通信ゼロ）
 * - Byteモード（UTF-8対応）、Version 1〜20自動選択、誤り訂正レベル M（長文時は L へ自動フォールバック）
 * - Reed-Solomon GF(256) ECC、全8マスクパターンのペナルティ評価、Canvas直接描画に対応
 */

// Alignment pattern center coordinates (ISO/IEC 18004 Annex E, Version 1〜20)
const ALIGNMENT_CENTERS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90]
];

// [ecCodewordsPerBlock, group1Blocks, group1DataCW, group2Blocks, group2DataCW]
// Error Correction Level M (format bits: 00)
const EC_TABLE_M = [
  null,
  [10, 1, 16, 0, 0], // V1
  [16, 1, 28, 0, 0], // V2
  [26, 1, 44, 0, 0], // V3
  [18, 2, 32, 0, 0], // V4
  [24, 2, 43, 0, 0], // V5
  [16, 4, 27, 0, 0], // V6
  [18, 4, 31, 0, 0], // V7
  [22, 2, 38, 2, 39], // V8
  [22, 3, 36, 2, 37], // V9
  [26, 4, 43, 1, 44], // V10
  [30, 1, 50, 4, 51], // V11
  [22, 6, 36, 2, 37], // V12
  [22, 8, 37, 1, 38], // V13
  [24, 4, 40, 5, 41], // V14
  [24, 5, 41, 5, 42], // V15
  [28, 7, 45, 3, 46], // V16
  [28, 10, 46, 1, 47], // V17
  [26, 9, 43, 4, 44], // V18
  [26, 3, 44, 11, 45], // V19
  [26, 3, 41, 13, 42] // V20
];

// Error Correction Level L (format bits: 01) — 超長文URL時のフォールバック用
const EC_TABLE_L = [
  null,
  [7, 1, 19, 0, 0],
  [10, 1, 34, 0, 0],
  [15, 1, 55, 0, 0],
  [20, 1, 80, 0, 0],
  [26, 1, 108, 0, 0],
  [18, 2, 68, 0, 0],
  [20, 2, 78, 0, 0],
  [24, 2, 97, 0, 0],
  [30, 2, 116, 0, 0],
  [18, 2, 68, 2, 69],
  [20, 4, 81, 0, 0],
  [24, 2, 92, 2, 93],
  [26, 4, 107, 0, 0],
  [30, 3, 115, 1, 116],
  [22, 5, 87, 1, 88],
  [24, 5, 98, 1, 99],
  [28, 1, 107, 5, 108],
  [30, 5, 120, 1, 121],
  [28, 3, 113, 4, 114],
  [28, 3, 107, 5, 108]
];

// GF(256) 乗算（原始多項式 0x11D）
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

// Reed-Solomon 生成多項式（次数 degree の先頭1を省略した係数配列）
function rsComputeDivisor(degree) {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) {
        result[j] ^= result[j + 1];
      }
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

// Reed-Solomon 剰余（誤り訂正コードワード）算出
function rsComputeRemainder(data, divisor) {
  const result = new Uint8Array(divisor.length);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ result[0];
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let j = 0; j < divisor.length; j += 1) {
      result[j] ^= gfMul(divisor[j], factor);
    }
  }
  return result;
}

/**
 * 入力バイト列に収まる最小の (version, level) を選択する
 */
function selectVersionAndLevel(byteLength) {
  const plans = [
    { level: 'M', formatBits: 0b00, table: EC_TABLE_M },
    { level: 'L', formatBits: 0b01, table: EC_TABLE_L }
  ];

  for (const plan of plans) {
    for (let ver = 1; ver <= 20; ver += 1) {
      const [, g1B, g1D, g2B, g2D] = plan.table[ver];
      const totalDataCW = g1B * g1D + g2B * g2D;
      const countBits = ver <= 9 ? 8 : 16;
      const requiredBits = 4 + countBits + byteLength * 8;
      if (requiredBits <= totalDataCW * 8) {
        return { version: ver, ...plan, spec: plan.table[ver], totalDataCW };
      }
    }
  }
  throw new Error('共有URLが長すぎるためQRコードを生成できませんでした。');
}

/**
 * Byteモードのデータコードワード列とECCインターリーブ最終コードワード列を構築する
 */
function buildCodewords(utf8Bytes, version, spec, totalDataCW) {
  const [ecPerBlock, g1B, g1D, g2B, g2D] = spec;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  // Character count indicator (V1-9: 8bit, V10-26: 16bit)
  pushBits(utf8Bytes.length, version <= 9 ? 8 : 16);
  // Payload bytes
  for (let i = 0; i < utf8Bytes.length; i += 1) {
    pushBits(utf8Bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const capBits = totalDataCW * 8;
  const termLen = Math.min(4, capBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }
  // Pad bytes alternating 0xEC, 0x11
  let padToggle = 0;
  while (bits.length < capBits) {
    pushBits(padToggle % 2 === 0 ? 0xec : 0x11, 8);
    padToggle += 1;
  }

  const dataCW = new Uint8Array(totalDataCW);
  for (let i = 0; i < totalDataCW; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j];
    }
    dataCW[i] = b;
  }

  // Split into RS blocks & compute EC codewords
  const divisor = rsComputeDivisor(ecPerBlock);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1B; i += 1) {
    const blk = dataCW.subarray(offset, offset + g1D);
    offset += g1D;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, divisor));
  }
  for (let i = 0; i < g2B; i += 1) {
    const blk = dataCW.subarray(offset, offset + g2D);
    offset += g2D;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, divisor));
  }

  // Interleave data codewords then EC codewords
  const maxDataLen = Math.max(g1D, g2D);
  const finalCW = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) {
        finalCW.push(dataBlocks[b][i]);
      }
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      finalCW.push(ecBlocks[b][i]);
    }
  }

  return new Uint8Array(finalCW);
}

/**
 * 機能パターン（ファインダー・セパレータ・タイミング・アライメント・予約領域）を配置する
 */
function createFunctionMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunction[r][c] = 1;
  };

  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Finder patterns + 1-module white separators
  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const dark = dist !== 2 && dist !== 4;
        setFn(cy + dy, cx + dx, dark);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version];
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const r = centers[i];
      const c = centers[j];
      // Skip corners occupied by finder patterns
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
          setFn(r + dy, c + dx, dark);
        }
      }
    }
  }

  // Reserve Format Info areas + Dark Module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFn(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFn(size - 1 - i, 8, false);
  }
  // Dark Module
  setFn(size - 8, 8, true);

  // Version Information (Version >= 7)
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const verBits = (version << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { size, modules, isFunction };
}

/**
 * フォーマット情報（15bit BCH XOR 0x5412）を2箇所へ書き込む
 */
function writeFormatBits(modules, size, ecFormatBits, mask) {
  const data = (ecFormatBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;

  const getBit = (idx) => (bits >>> idx) & 1;

  // Copy 1 (top-left)
  modules[8][0] = getBit(14);
  modules[8][1] = getBit(13);
  modules[8][2] = getBit(12);
  modules[8][3] = getBit(11);
  modules[8][4] = getBit(10);
  modules[8][5] = getBit(9);
  modules[8][7] = getBit(8);
  modules[8][8] = getBit(7);
  modules[7][8] = getBit(6);
  modules[5][8] = getBit(5);
  modules[4][8] = getBit(4);
  modules[3][8] = getBit(3);
  modules[2][8] = getBit(2);
  modules[1][8] = getBit(1);
  modules[0][8] = getBit(0);

  // Copy 2 (bottom-left vertical + top-right horizontal)
  for (let i = 0; i < 7; i += 1) {
    modules[size - 1 - i][8] = getBit(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8][size - 8 + i] = getBit(7 - i);
  }
}

/**
 * コードワード列をジグザグ走査でデータ領域へ配置する
 */
function placeDataCodewords(modules, isFunction, size, codewords) {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (!isFunction[r][c]) {
          let dark = 0;
          if (bitIndex < totalBits) {
            dark = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          }
          modules[r][c] = dark;
          bitIndex += 1;
        }
      }
    }
    upward = !upward;
  }
}

function shouldInvert(mask, r, c) {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

/**
 * ISO/IEC 18004 マスクペナルティ評価（低いほど読み取り安定性が高い）
 */
function computePenaltyScore(modules, size) {
  let score = 0;

  // Rule 1: 5+ same-color runs in rows & cols
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 with 4 light modules on either side
  const isPattern = (arr) => {
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    let m1 = true;
    let m2 = true;
    for (let i = 0; i < 11; i += 1) {
      if (arr[i] !== p1[i]) m1 = false;
      if (arr[i] !== p2[i]) m2 = false;
    }
    return m1 || m2;
  };
  const slice = new Uint8Array(11);
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c <= size - 11; c += 1) {
      for (let k = 0; k < 11; k += 1) slice[k] = modules[r][c + k];
      if (isPattern(slice)) score += 40;
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r <= size - 11; r += 1) {
      for (let k = 0; k < 11; k += 1) slice[k] = modules[r + k][c];
      if (isPattern(slice)) score += 40;
    }
  }

  // Rule 4: Balance of dark vs light modules
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      darkCount += modules[r][c];
    }
  }
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  score += Math.max(0, k) * 10;

  return score;
}

/**
 * テキスト文字列からQRコードマトリクスを生成する
 * @param {string} text
 * @returns {{ version: number, level: string, size: number, modules: Uint8Array[] }}
 */
export function encodeQrMatrix(text) {
  const utf8Bytes = new TextEncoder().encode(String(text ?? ''));
  const { version, level, formatBits, spec, totalDataCW } = selectVersionAndLevel(utf8Bytes.length);
  const codewords = buildCodewords(utf8Bytes, version, spec, totalDataCW);
  const { size, modules: baseModules, isFunction } = createFunctionMatrix(version);
  placeDataCodewords(baseModules, isFunction, size, codewords);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseModules.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunction[r][c] && shouldInvert(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatBits(candidate, size, formatBits, mask);
    const score = computePenaltyScore(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return {
    version,
    level,
    mask: bestMask,
    size,
    modules: bestModules
  };
}

/**
 * Canvas 要素へ鮮明なQRコード（4モジュール余白のクワイエットゾーン付き）をローカル描画する
 * @param {HTMLCanvasElement} canvas
 * @param {string} text
 * @param {{ size?: number, margin?: number, darkColor?: string, lightColor?: string }} [options]
 */
export function renderQrCodeToCanvas(canvas, text, options = {}) {
  const qr = encodeQrMatrix(text);
  const targetPx = Math.max(160, Math.round(Number(options.size) || 240));
  const margin = Math.max(2, Math.round(Number(options.margin) || 4));
  const darkColor = options.darkColor || '#000000';
  const lightColor = options.lightColor || '#ffffff';

  const totalModules = qr.size + margin * 2;
  const scale = Math.max(2, Math.floor(targetPx / totalModules));
  const renderedSize = totalModules * scale;

  canvas.width = renderedSize;
  canvas.height = renderedSize;

  const ctx = canvas.getContext('2d');
  if (!ctx) return qr;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = lightColor;
  ctx.fillRect(0, 0, renderedSize, renderedSize);

  ctx.fillStyle = darkColor;
  for (let r = 0; r < qr.size; r += 1) {
    const y = (r + margin) * scale;
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.modules[r][c]) {
        ctx.fillRect((c + margin) * scale, y, scale, scale);
      }
    }
  }

  return qr;
}
