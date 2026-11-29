/* ==========================================================================
   HoldMate — qr.js
   ISO/IEC 18004 compliant QR Code encoder (Byte mode, ECC Level M, V1–V6).
   Works in both browser (attaches HM.qrSvg / HM.encodeQr) and Node (module.exports).
   ========================================================================== */
(function (root) {
  'use strict';

  // GF(256) tables with primitive polynomial 0x11d (285)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

  function rsGenPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const res = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      res.copyWithin(0, 1);
      res[ecLen - 1] = 0;
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return res;
  }

  // Versions 1..6 at ECC Level M: [totalDataCW, ecPerBlock, numBlocks]
  const VERSIONS_M = {
    1: { dataCW: 16, ecPerBlock: 10, blocks: 1, align: [] },
    2: { dataCW: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
    3: { dataCW: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
    4: { dataCW: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
    5: { dataCW: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
    6: { dataCW: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] }
  };

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
    return Uint8Array.from(Buffer.from(String(str), 'utf8'));
  }

  function pickVersion(byteLen) {
    // 4-bit mode + 8-bit count = 12 bits overhead -> needs Math.ceil((12 + 8*byteLen)/8) = byteLen + 2 data CW
    const neededCW = byteLen + 2;
    for (let v = 1; v <= 6; v++) {
      if (VERSIONS_M[v].dataCW >= neededCW) return v;
    }
    throw new Error('QR payload too long (max 106 bytes)');
  }

  function buildCodewords(bytes, spec) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const maxBits = spec.dataCW * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const padBytes = [0xec, 0x11];
    let pIdx = 0;
    while (bits.length < maxBits) {
      pushBits(padBytes[pIdx & 1], 8);
      pIdx++;
    }

    const data = new Uint8Array(spec.dataCW);
    for (let i = 0; i < spec.dataCW; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      data[i] = b;
    }

    // Split into equal blocks (V1..V6 Level M all have equal-sized blocks)
    const blockSize = spec.dataCW / spec.blocks;
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = data.subarray(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }

    const out = [];
    for (let i = 0; i < blockSize; i++) {
      for (let b = 0; b < spec.blocks; b++) out.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (let b = 0; b < spec.blocks; b++) out.push(ecBlocks[b][i]);
    }
    return Uint8Array.from(out);
  }

  function computeFormatBits(mask) {
    // ECC Level M = 0b00
    const data = mask & 0x7;
    let rem = data << 10;
    const gen = 0x537;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= gen << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  const MASK_FN = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ];

  function penaltyScore(grid) {
    const n = grid.length;
    let score = 0;

    // Rule 1: 5+ consecutive same-color modules in row or column
    for (let r = 0; r < n; r++) {
      let runR = 1, runC = 1;
      for (let c = 1; c < n; c++) {
        if (grid[r][c] === grid[r][c - 1]) runR++;
        else { if (runR >= 5) score += 3 + (runR - 5); runR = 1; }
        if (grid[c][r] === grid[c - 1][r]) runC++;
        else { if (runC >= 5) score += 3 + (runC - 5); runC = 1; }
      }
      if (runR >= 5) score += 3 + (runR - 5);
      if (runC >= 5) score += 3 + (runC - 5);
    }

    // Rule 2: 2x2 same-color blocks
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
      }
    }

    // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side
    const matchPat = (arr, i, p) => p.every((v, k) => arr[i + k] === v);
    const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (let i = 0; i < n; i++) {
      const col = new Uint8Array(n);
      for (let r = 0; r < n; r++) col[r] = grid[r][i];
      for (let k = 0; k <= n - 11; k++) {
        if (matchPat(grid[i], k, P1) || matchPat(grid[i], k, P2)) score += 40;
        if (matchPat(col, k, P1) || matchPat(col, k, P2)) score += 40;
      }
    }

    // Rule 4: dark module percentage balance
    let dark = 0;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (grid[r][c]) dark++;
    const pct = (dark * 100) / (n * n);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function encodeQr(text) {
    const bytes = toUtf8Bytes(text);
    const version = pickVersion(bytes.length);
    const spec = VERSIONS_M[version];
    const size = version * 4 + 17;
    const codewords = buildCodewords(bytes, spec);

    const base = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, val) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      base[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const on =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, on ? 1 : 0);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    for (const r0 of spec.align) {
      for (const c0 of spec.align) {
        if (isFunc[r0][c0]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFunc(r0 + dr, c0 + dc, on ? 1 : 0);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      const bit = i % 2 === 0 ? 1 : 0;
      if (!isFunc[6][i]) setFunc(6, i, bit);
      if (!isFunc[i][6]) setFunc(i, 6, bit);
    }

    // Dark module + reserve format info areas
    setFunc(4 * version + 9, 8, 1);
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!isFunc[8][i]) setFunc(8, i, 0);
        if (!isFunc[i][8]) setFunc(i, 8, 0);
      }
    }
    for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, 0);
    for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, 0);

    // Place data + EC bits in zig-zag order
    const totalBits = codewords.length * 8;
    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (isFunc[r][c]) continue;
          const bit = bitIdx < totalBits ? (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
          base[r][c] = bit;
          bitIdx++;
        }
      }
      upward = !upward;
    }

    // Evaluate all 8 masks and pick the lowest penalty
    let bestMask = 0;
    let bestScore = Infinity;
    let bestGrid = null;

    for (let mask = 0; mask < 8; mask++) {
      const g = base.map((row) => new Uint8Array(row));
      const fn = MASK_FN[mask];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && fn(r, c)) g[r][c] ^= 1;
        }
      }
      const fmt = computeFormatBits(mask);
      // Format copy 1 (top-left)
      for (let i = 0; i <= 5; i++) g[8][i] = (fmt >>> (14 - i)) & 1;
      g[8][7] = (fmt >>> 8) & 1;
      g[8][8] = (fmt >>> 7) & 1;
      g[7][8] = (fmt >>> 6) & 1;
      for (let i = 9; i <= 14; i++) g[14 - i][8] = (fmt >>> (14 - i)) & 1;
      // Format copy 2 (bottom-left + top-right)
      for (let i = 0; i < 7; i++) g[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
      for (let i = 7; i < 15; i++) g[8][size - 15 + i] = (fmt >>> (14 - i)) & 1;

      const s = penaltyScore(g);
      if (s < bestScore) {
        bestScore = s;
        bestMask = mask;
        bestGrid = g;
      }
    }

    return { version, size, mask: bestMask, grid: bestGrid, codewords };
  }

  function qrSvg(text, quiet = 2) {
    const q = Math.max(2, Math.min(4, Number(quiet) > 10 ? 2 : Number(quiet) || 2));
    const { size, grid } = encodeQr(text);
    const full = size + q * 2;
    let path = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c]) path += `M${c + q},${r + q}h1v1h-1z`;
      }
    }
    return `<svg viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="Scannable QR code"><rect width="${full}" height="${full}" fill="#FFFFFF"/><path d="${path}" fill="#061440"/></svg>`;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { encodeQr, qrSvg, rsRemainder, computeFormatBits };
  }
  if (root && typeof root === 'object') {
    const HM = (root.HM = root.HM || {});
    HM.encodeQr = encodeQr;
    HM.qrSvg = qrSvg;
  }
})(typeof window !== 'undefined' ? window : globalThis);
