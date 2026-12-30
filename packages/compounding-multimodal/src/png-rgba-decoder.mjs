/**
 * Zero-Dependency Pure-Node PNG -> RGBA8 Decoder (`packages/compounding-multimodal/src/png-rgba-decoder.mjs`).
 *
 * Decodes real Chromium `page.screenshot({ type: 'png' })` buffers into canonical `Uint8Array`
 * RGBA8 pixel buffers for `MediaArena` using only `node:zlib` (supporting non-interlaced 8-bit
 * Grayscale [0], RGB [2], Grayscale+Alpha [4], and RGBA [6] PNGs with all 5 scanline filters).
 */

import { inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngToRgba8(pngBuffer) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('decodePngToRgba8: invalid PNG signature.');
  }

  let widthPx = 0;
  let heightPx = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`decodePngToRgba8: truncated PNG chunk "${type}".`);
    }

    if (type === 'IHDR') {
      widthPx = buf.readUInt32BE(dataStart);
      heightPx = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (widthPx <= 0 || heightPx <= 0) {
    throw new Error('decodePngToRgba8: missing or invalid IHDR dimensions.');
  }
  if (bitDepth !== 8) {
    throw new Error(`decodePngToRgba8: unsupported bit depth ${bitDepth} (expected 8).`);
  }
  if (interlace !== 0) {
    throw new Error('decodePngToRgba8: interlaced PNGs are unsupported.');
  }

  const channelsByColorType = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const bpp = channelsByColorType[colorType];
  if (!bpp) {
    throw new Error(`decodePngToRgba8: unsupported PNG colorType ${colorType}.`);
  }

  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = widthPx * bpp;
  const expectedRawLen = heightPx * (stride + 1);
  if (raw.length < expectedRawLen) {
    throw new Error(`decodePngToRgba8: inflated length ${raw.length} < expected ${expectedRawLen}.`);
  }

  const recon = new Uint8Array(heightPx * stride);
  for (let y = 0; y < heightPx; y += 1) {
    const filterType = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let i = 0; i < stride; i += 1) {
      const x = raw[srcRow + i];
      const a = i >= bpp ? recon[dstRow + i - bpp] : 0;
      const b = y > 0 ? recon[prevRow + i] : 0;
      const c = y > 0 && i >= bpp ? recon[prevRow + i - bpp] : 0;

      let val;
      if (filterType === 0) val = x;
      else if (filterType === 1) val = (x + a) & 0xff;
      else if (filterType === 2) val = (x + b) & 0xff;
      else if (filterType === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`decodePngToRgba8: invalid scanline filter ${filterType} at row ${y}.`);
      recon[dstRow + i] = val;
    }
  }

  const rgbaBytes = new Uint8Array(widthPx * heightPx * 4);
  if (colorType === 6) {
    rgbaBytes.set(recon);
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgbaBytes[j] = recon[i];
      rgbaBytes[j + 1] = recon[i + 1];
      rgbaBytes[j + 2] = recon[i + 2];
      rgbaBytes[j + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < recon.length; i += 1, j += 4) {
      rgbaBytes[j] = recon[i];
      rgbaBytes[j + 1] = recon[i];
      rgbaBytes[j + 2] = recon[i];
      rgbaBytes[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
      rgbaBytes[j] = recon[i];
      rgbaBytes[j + 1] = recon[i];
      rgbaBytes[j + 2] = recon[i];
      rgbaBytes[j + 3] = recon[i + 1];
    }
  }

  return { rgbaBytes, widthPx, heightPx };
}
