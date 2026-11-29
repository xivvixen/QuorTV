'use strict';
/**
 * 零依赖纯 JS QR 码矩阵编码器 + SVG Data URL 生成器（移植自 webTV/web/js/qrcode.js）
 * 支持 byte 模式（UTF-8）、纠错等级 M、版本 1-10（最多 ~210 字节，覆盖夸克/百度/UC/115/阿里云盘登录链接）
 */

const EXP = [];
const LOG = [];
(function () {
  let x = 1;
  for (let j = 0; j < 255; j++) {
    EXP[j] = x;
    LOG[x] = j;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
})();

function gmul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function genPoly(n) {
  let g = [1];
  for (let j = 0; j < n; j++) {
    const next = new Array(g.length + 1).fill(0);
    for (let k = 0; k < g.length; k++) {
      next[k] ^= g[k];
      next[k + 1] ^= gmul(g[k], EXP[j]);
    }
    g = next;
  }
  return g;
}

function rsEncode(data, ecLen) {
  const gen = genPoly(ecLen);
  const res = data.slice();
  for (let j = 0; j < ecLen; j++) res.push(0);
  for (let j = 0; j < data.length; j++) {
    const coef = res[j];
    if (coef !== 0) {
      for (let k = 1; k < gen.length; k++) res[j + k] ^= gmul(gen[k], coef);
    }
  }
  return res.slice(data.length);
}

const RS_M = {
  1: [1, 26, 16],
  2: [1, 44, 28],
  3: [1, 70, 44],
  4: [2, 50, 32],
  5: [2, 67, 43],
  6: [4, 43, 27],
  7: [4, 49, 31],
  8: [2, 60, 38, 2, 61, 39],
  9: [3, 58, 36, 2, 59, 37],
  10: [4, 69, 43, 1, 70, 44],
};

const ALIGN = {
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

const G15 = 0x537;
const G18 = 0x1f25;
const MASK15 = 0x5412;

function bitLen(n) {
  let l = 0;
  while (n) {
    l++;
    n = n >>> 1;
  }
  return l;
}

function bchRem(data, gen) {
  let d = data;
  while (bitLen(d) - bitLen(gen) >= 0) d ^= gen << (bitLen(d) - bitLen(gen));
  return d;
}

function formatBits(mask) {
  const data = mask; // ECC M = 0b00
  return ((data << 10) | bchRem(data << 10, G15)) ^ MASK15;
}

function versionBits(ver) {
  return (ver << 12) | bchRem(ver << 12, G18);
}

function groups(ver) {
  const t = RS_M[ver];
  const out = [[t[0], t[1], t[2]]];
  if (t.length > 3) out.push([t[3], t[4], t[5]]);
  return out;
}

function dataCodewords(ver) {
  return groups(ver).reduce((sum, g) => sum + g[0] * g[2], 0);
}

function capacityBytes(ver) {
  const bits = dataCodewords(ver) * 8;
  const head = 4 + (ver <= 9 ? 8 : 16);
  return Math.floor((bits - head - 4) / 8);
}

const MASK_FN = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(m, size) {
  let score = 0;
  let dark = 0;
  const P1 = [true, false, true, true, true, false, true, false, false, false, false];
  const P2 = [false, false, false, false, true, false, true, true, true, false, true];
  function matchAt(arr, start, pat) {
    if (start < 0 || start + pat.length > arr.length) return false;
    for (let j = 0; j < pat.length; j++) if (Boolean(arr[start + j]) !== pat[j]) return false;
    return true;
  }
  for (let r = 0; r < size; r++) {
    let run = 1;
    const line = [];
    for (let c = 0; c < size; c++) {
      line.push(m[r][c]);
      if (m[r][c]) dark++;
      if (c > 0 && m[r][c] === m[r][c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
    for (let idx = 0; idx + 11 <= size; idx++) {
      if (matchAt(line, idx, P1) || matchAt(line, idx, P2)) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    const line = [];
    for (let r = 0; r < size; r++) {
      line.push(m[r][c]);
      if (r > 0 && m[r][c] === m[r - 1][c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
    for (let idx = 0; idx + 11 <= size; idx++) {
      if (matchAt(line, idx, P1) || matchAt(line, idx, P2)) score += 40;
    }
  }
  for (let r = 0; r + 1 < size; r++) {
    for (let c = 0; c + 1 < size; c++) {
      if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
    }
  }
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

function emptyMat(size, val) {
  return Array.from({ length: size }, () => new Array(size).fill(val));
}

function build(ver, codewords, maskIdx) {
  const size = 17 + ver * 4;
  const m = emptyMat(size, false);
  const reserved = emptyMat(size, false);

  function finder(tr, tc) {
    for (let dr2 = -1; dr2 <= 7; dr2++) {
      for (let dc2 = -1; dc2 <= 7; dc2++) {
        const rr2 = tr + dr2;
        const cc2 = tc + dc2;
        if (rr2 < 0 || cc2 < 0 || rr2 >= size || cc2 >= size) continue;
        const edge = dr2 === -1 || dr2 === 7 || dc2 === -1 || dc2 === 7;
        const core =
          dr2 >= 0 &&
          dr2 <= 6 &&
          dc2 >= 0 &&
          dc2 <= 6 &&
          (dr2 === 0 || dr2 === 6 || dc2 === 0 || dc2 === 6 || (dr2 >= 2 && dr2 <= 4 && dc2 >= 2 && dc2 <= 4));
        m[rr2][cc2] = !edge && core;
        reserved[rr2][cc2] = true;
      }
    }
  }
  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);

  for (let r = 8; r < size - 8; r++) {
    if (!reserved[r][6]) {
      m[r][6] = r % 2 === 0;
      reserved[r][6] = true;
    }
  }
  for (let c = 8; c < size - 8; c++) {
    if (!reserved[6][c]) {
      m[6][c] = c % 2 === 0;
      reserved[6][c] = true;
    }
  }

  const ap = ALIGN[ver] || [];
  for (let k = 0; k < ap.length; k++) {
    for (let j = 0; j < ap.length; j++) {
      const rr = ap[k];
      const cc = ap[j];
      if ((rr <= 8 && cc <= 8) || (rr <= 8 && cc >= size - 8) || (rr >= size - 8 && cc <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          m[rr + dr][cc + dc] = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          reserved[rr + dr][cc + dc] = true;
        }
      }
    }
  }

  for (let k = 0; k < 9; k++) {
    reserved[8][k] = true;
    reserved[k][8] = true;
  }
  for (let k = 0; k < 8; k++) {
    reserved[8][size - 1 - k] = true;
    reserved[size - 1 - k][8] = true;
  }
  if (ver >= 7) {
    for (let rr = 0; rr < 6; rr++) {
      for (let cc = size - 11; cc <= size - 9; cc++) {
        reserved[rr][cc] = true;
        reserved[cc][rr] = true;
      }
    }
  }

  let bitIdx = 0;
  let up = true;
  const maskFn = MASK_FN[maskIdx];
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let cc = 0; cc < 2; cc++) {
        const c = col - cc;
        if (reserved[r][c]) continue;
        let bit = 0;
        const byteI = bitIdx >> 3;
        const bitI = 7 - (bitIdx & 7);
        if (byteI < codewords.length) bit = (codewords[byteI] >> bitI) & 1;
        bitIdx++;
        let darkv = bit === 1;
        if (maskFn(r, c)) darkv = !darkv;
        m[r][c] = darkv;
      }
    }
    up = !up;
  }

  const fb = formatBits(maskIdx);
  for (let k = 0; k < 15; k++) {
    const b = ((fb >> k) & 1) === 1;
    if (k < 6) m[k][8] = b;
    else if (k < 8) m[k + 1][8] = b;
    else m[size - 15 + k][8] = b;

    if (k < 8) m[8][size - k - 1] = b;
    else if (k === 8) m[8][7] = b;
    else m[8][14 - k] = b;
  }
  m[size - 8][8] = true;

  if (ver >= 7) {
    const vb = versionBits(ver);
    for (let k = 0; k < 18; k++) {
      const vb1 = ((vb >> k) & 1) === 1;
      m[Math.floor(k / 3)][(k % 3) + size - 11] = vb1;
      m[(k % 3) + size - 11][Math.floor(k / 3)] = vb1;
    }
  }
  return m;
}

function encode(text) {
  const bytes = Array.from(Buffer.from(String(text == null ? '' : text), 'utf8'));
  let ver = 0;
  for (let v = 1; v <= 10; v++) {
    if (bytes.length <= capacityBytes(v)) {
      ver = v;
      break;
    }
  }
  if (!ver) throw new Error('QRCode: content too long (' + bytes.length + ' bytes)');

  const capBits = dataCodewords(ver) * 8;
  const bits = [];
  function put(nn, ll) {
    for (let jj = ll - 1; jj >= 0; jj--) bits.push((nn >> jj) & 1);
  }
  put(4, 4);
  put(bytes.length, ver <= 9 ? 8 : 16);
  for (let k = 0; k < bytes.length; k++) put(bytes[k], 8);
  put(0, Math.min(4, capBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padv = [0xec, 0x11];
  let pi = 0;
  while (bits.length < capBits) {
    put(padv[pi], 8);
    pi = 1 - pi;
  }

  const codewords = [];
  for (let j = 0; j < bits.length; j += 8) {
    let b2 = 0;
    for (let k = 0; k < 8; k++) b2 = (b2 << 1) | bits[j + k];
    codewords.push(b2);
  }

  const g = groups(ver);
  const blocks = [];
  let idx = 0;
  let maxD = 0;
  let maxE = 0;
  for (let gi = 0; gi < g.length; gi++) {
    const [cnt, total, dcount] = g[gi];
    const ecount = total - dcount;
    for (let bi = 0; bi < cnt; bi++) {
      const d = codewords.slice(idx, idx + dcount);
      idx += dcount;
      blocks.push({ data: d, ec: rsEncode(d, ecount), ecLen: ecount });
      if (d.length > maxD) maxD = d.length;
      if (ecount > maxE) maxE = ecount;
    }
  }
  const inter = [];
  for (let j = 0; j < maxD; j++) {
    for (let bi = 0; bi < blocks.length; bi++) if (j < blocks[bi].data.length) inter.push(blocks[bi].data[j]);
  }
  for (let j = 0; j < maxE; j++) {
    for (let bi = 0; bi < blocks.length; bi++) if (j < blocks[bi].ecLen) inter.push(blocks[bi].ec[j]);
  }

  const size = 17 + ver * 4;
  let best = null;
  let bestScore = -1;
  for (let mIdx = 0; mIdx < 8; mIdx++) {
    const mm = build(ver, inter, mIdx);
    const sc = penalty(mm, size);
    if (best === null || sc < bestScore) {
      best = mm;
      bestScore = sc;
    }
  }
  return { size, version: ver, modules: best };
}

function toSvgDataUrl(text, opts) {
  opts = opts || {};
  const qr = encode(text);
  const quiet = typeof opts.quiet === 'number' ? opts.quiet : 4;
  const total = qr.size + quiet * 2;
  const dark = opts.dark || '#000000';
  const light = opts.light || '#ffffff';
  let paths = '';
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) {
        paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${light}"/><path d="${paths}" fill="${dark}"/></svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

module.exports = { encode, toSvgDataUrl };
