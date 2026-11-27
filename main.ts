// png-squeeze: lossless PNG re-encoder, written from scratch.
// Strategy: decode the stored RGBA screenshot, reduce the colour type
// (palette / grey / RGB / RGBA as the pixels allow), pick the best PNG
// filter per row by minimum signed-byte sum, and keep the smallest of a
// couple of zlib level-9 encodings. Pure Node stdlib, deterministic.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- CRC-32 (PNG, ISO 3309) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}
function ihdr(w, h, colourType) {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(w, 0); d.writeUInt32BE(h, 4);
  d[8] = 8; d[9] = colourType;
  return chunk('IHDR', d);
}

// ---- PNG decode to RGBA ----
const CHAN = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
function decodePng(buf) {
  if (buf.length < 8 || buf[0] !== 137 || buf[1] !== 80) throw new Error('bad PNG signature');
  let off = 8, width = 0, height = 0, colourType = 6, bitDepth = 8;
  let plte = null, trns = null;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colourType = data[9];
      if (bitDepth !== 8 || data[12] !== 0) throw new Error('unsupported IHDR');
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const ch = CHAN[colourType];
  const stride = width * ch;
  const rgba = Buffer.alloc(width * height * 4);
  let prev = null;
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    const bpp = ch;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) pred = paeth(a, b, c);
      cur[i] = (row[i] + pred) & 0xff;
    }
    prev = cur;
    // expand to RGBA
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colourType === 6) { rgba[o] = cur[x * 4]; rgba[o + 1] = cur[x * 4 + 1]; rgba[o + 2] = cur[x * 4 + 2]; rgba[o + 3] = cur[x * 4 + 3]; }
      else if (colourType === 2) { rgba[o] = cur[x * 3]; rgba[o + 1] = cur[x * 3 + 1]; rgba[o + 2] = cur[x * 3 + 2]; rgba[o + 3] = 255; }
      else if (colourType === 0) { const g = cur[x]; rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = 255; }
      else if (colourType === 4) { const g = cur[x * 2]; rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = cur[x * 2 + 1]; }
      else if (colourType === 3) {
        const idx = cur[x];
        rgba[o] = plte[idx * 3]; rgba[o + 1] = plte[idx * 3 + 1]; rgba[o + 2] = plte[idx * 3 + 2];
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { rgba, width, height };
}

// ---- filter one row, return signed-sum cost ----
function filterRowInto(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) { out.set(cur); return; }
  if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = (cur[i] - (i >= bpp ? cur[i - bpp] : 0)) & 0xff;
  } else if (type === 2) {
    if (!prev) { out.set(cur); return; }
    for (let i = 0; i < n; i++) out[i] = (cur[i] - prev[i]) & 0xff;
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      out[i] = (cur[i] - ((a + b) >> 1)) & 0xff;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      out[i] = (cur[i] - paeth(a, b, c)) & 0xff;
    }
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
// Entropy proxy: -sum_v n_v * log2(n_v) over the row's byte histogram
// (lower = more concentrated = cheaper for the Huffman stage). Reuses one
// counter array and a touched list so no allocation happens per row.
const ENT_CNT = new Int32Array(256);
const ENT_TOUCHED = new Int32Array(256);
const ENT_LOG = (() => {
  const t = new Float64Array(8192);
  for (let n = 2; n < t.length; n++) t[n] = n * Math.log2(n);
  return t;
})();
function entropyCost(row) {
  let touched = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    if (ENT_CNT[v] === 0) ENT_TOUCHED[touched++] = v;
    ENT_CNT[v]++;
  }
  let s = 0;
  for (let k = 0; k < touched; k++) { const v = ENT_TOUCHED[k]; s += ENT_LOG[ENT_CNT[v]]; ENT_CNT[v] = 0; }
  return -s;
}

// Filter whole image. `mode` is 'minsum' (per-row best of the five filters
// by signed-byte sum) or 'paeth' (Paeth on every row). Returns filtered bytes.
function filterImage(samples, width, height, bpp, mode) {
  const stride = width * bpp;
  const raw = Buffer.alloc(height * (stride + 1));
  const trials = [];
  for (let t = 0; t < 5; t++) trials.push(Buffer.alloc(stride));
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let bestType = 0;
    if (mode === 'paeth' || mode === 'none' || mode === 'sub' || mode === 'up' || mode === 'avg') {
      // One fixed filter on every row: raw runs (None) often beat adaptive
      // filtering on flat screenshots, where LZ matches exact repeats.
      bestType = { paeth: 4, none: 0, sub: 1, up: 2, avg: 3 }[mode];
      filterRowInto(bestType, cur, prev, bpp, trials[bestType]);
    } else if (mode === 'entropy') {
      let bestSum = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRowInto(t, cur, prev, bpp, trials[t]);
        const s = entropyCost(trials[t]);
        if (s < bestSum) { bestSum = s; bestType = t; }
      }
    } else {
      let bestSum = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRowInto(t, cur, prev, bpp, trials[t]);
        const s = signedSum(trials[t]);
        if (s < bestSum) { bestSum = s; bestType = t; }
      }
    }
    raw[y * (stride + 1)] = bestType;
    trials[bestType].copy(raw, y * (stride + 1) + 1);
  }
  return raw;
}

// ---- encode one image ----
function encode(rgba, width, height) {
  const npix = width * height;
  // Analyse pixels in one pass.
  let allGrey = true, allOpaque = true, alphaVaries = false;
  const seen = new Map(); // rgba key -> palette index (first-appearance order)
  let distinct = 0;
  for (let i = 0; i < npix; i++) {
    const o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], a = rgba[o + 3];
    if (r !== g || g !== b) allGrey = false;
    if (a !== 255) { allOpaque = false; alphaVaries = true; }
    if (distinct <= 256) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      if (!seen.has(key)) { seen.set(key, distinct); distinct++; }
    }
  }

  let colourType, samples, bpp, plte = null, trns = null;
  // Greyscale first: a grey image's values are smooth in brightness order,
  // while a palette would scramble that order into arbitrary indices.
  if (allGrey) {
    if (allOpaque) { colourType = 0; bpp = 1; samples = Buffer.alloc(npix); for (let i = 0; i < npix; i++) samples[i] = rgba[i * 4]; }
    else { colourType = 4; bpp = 2; samples = Buffer.alloc(npix * 2); for (let i = 0; i < npix; i++) { samples[i * 2] = rgba[i * 4]; samples[i * 2 + 1] = rgba[i * 4 + 3]; } }
  } else if (distinct <= 256) {
    colourType = 3; bpp = 1;
    samples = Buffer.alloc(npix);
    const pal = Buffer.alloc(distinct * 3);
    const alphas = Buffer.alloc(distinct);
    for (const [key, idx] of seen) {
      pal[idx * 3] = (key >>> 24) & 0xff;
      pal[idx * 3 + 1] = (key >>> 16) & 0xff;
      pal[idx * 3 + 2] = (key >>> 8) & 0xff;
      alphas[idx] = key & 0xff;
    }
    for (let i = 0; i < npix; i++) {
      const o = i * 4;
      const key = (rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3];
      samples[i] = seen.get(key);
    }
    plte = pal;
    if (alphaVaries) {
      let last = distinct - 1;
      while (last > 0 && alphas[last] === 255) last--;
      trns = alphas.subarray(0, last + 1);
    }
  } else if (allOpaque) {
    colourType = 2; bpp = 3; samples = Buffer.alloc(npix * 3);
    for (let i = 0; i < npix; i++) { samples[i * 3] = rgba[i * 4]; samples[i * 3 + 1] = rgba[i * 4 + 1]; samples[i * 3 + 2] = rgba[i * 4 + 2]; }
  } else {
    colourType = 6; bpp = 4; samples = rgba;
  }

  // Signed-sum is only a proxy for compressed size, and Paeth / entropy
  // win on some images: try all three filterings, compress each at level 9,
  // keep the smaller; then try other zlib strategies on the winner.
  let best = null, bestFiltered = null;
  for (const mode of ['minsum', 'paeth', 'entropy', 'none', 'sub', 'up', 'avg']) {
    const filtered = filterImage(samples, width, height, bpp, mode);
    const z = deflateSync(filtered, { level: 9, memLevel: 9 });
    if (!best || z.length < best.length) { best = z; bestFiltered = filtered; }
  }
  for (const strategy of [1, 3]) {
    const z = deflateSync(bestFiltered, { level: 9, memLevel: 9, strategy });
    if (z.length < best.length) best = z;
  }
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr(width, height, colourType)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', best));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

for (const id of readdirSync(IN_DIR).sort()) {
  const src = join(IN_DIR, id, 'image.png');
  const { rgba, width, height } = decodePng(readFileSync(src));
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'image.png'), encode(rgba, width, height));
}
