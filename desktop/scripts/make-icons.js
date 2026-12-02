'use strict';

// 从 build/icon.png（正版 OrcaMind/DSH 鲸鱼，深蓝 #020E36 单色剪影 + 透明抠空）
// 派生出两个变体和一套多尺寸 ICO：
//
//   build/icon.png         256x256 深色版（原有，未改动；窗口/EXE 默认图标）
//   build/icon-light.png   256x256 浅色版（同形状，仅把 RGB 换成 #FFFFFF，alpha 原样）
//   build/icon-dark.ico    16/20/24/32/40/48/64/128/256 深色多尺寸
//   build/icon-light.ico   同上，浅色
//
// 关键约束：**绝不重绘鲸鱼**。浅色版是同一张 alpha 通道换色，几何完全一致。
// 纯 Node 实现（零依赖），输出可复现——同样的输入两次生成逐字节相同。
//
//   node scripts/make-icons.js
//
// ICO 编码：≤64 用 32bpp DIB（兼容性最好），128/256 用 PNG（避免单文件臃肿）。

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BUILD_DIR = path.join(__dirname, '..', 'build');
const SRC_PNG = path.join(BUILD_DIR, 'icon.png');

const DARK_RGB = [0x02, 0x0e, 0x36]; // 与源图主色一致
const LIGHT_RGB = [0xff, 0xff, 0xff];

/** ICO 内用 DIB 编码的最大边长；更大的尺寸用 PNG 条目。 */
const DIB_MAX = 64;
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

// ---------- PNG 解码（只支持本项目自产/已知的 8 位 RGBA 非隔行 PNG） ----------

function decodePng(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file} 不是 PNG`);
  let p = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p);
    const type = b.toString('ascii', p + 4, p + 8);
    if (type === 'IHDR') {
      w = b.readUInt32BE(p + 8);
      h = b.readUInt32BE(p + 12);
      bitDepth = b[p + 16];
      colorType = b[p + 17];
      if (b[p + 20] !== 0) throw new Error('不支持隔行 PNG');
    } else if (type === 'IDAT') {
      idat.push(b.subarray(p + 8, p + 8 + len));
    }
    p += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6) throw new Error(`${file}: 仅支持 8 位 RGBA`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const up = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (ft === 1) v = (v + a) & 255;
      else if (ft === 2) v = (v + up) & 255;
      else if (ft === 3) v = (v + ((a + up) >> 1)) & 255;
      else if (ft === 4) {
        const pp = a + up - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - up);
        const pc = Math.abs(pp - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
      }
      cur[x] = v;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { w, h, px: out };
}

// ---------- PNG 编码 ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// ---------- 重采样：面积平均 alpha（源为单色剪影，颜色恒定） ----------

/**
 * 从母版 alpha 通道按面积平均缩放到目标尺寸。
 * 用「覆盖面积加权」而不是最近邻/双线性，缩到 16px 时边缘不会抖。
 * @param src 母版 { w, h, px: RGBA }
 * @returns 目标尺寸的 alpha 数组，长度 size*size
 */
function rescaleAlpha(src, size) {
  const { w, h, px } = src;
  const rx = w / size;
  const ry = h / size;
  const out = new Uint8Array(size * size);
  for (let ty = 0; ty < size; ty++) {
    const y0 = ty * ry;
    const y1 = y0 + ry;
    for (let tx = 0; tx < size; tx++) {
      const x0 = tx * rx;
      const x1 = x0 + rx;
      let sum = 0;
      let area = 0;
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
        const oy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        if (oy <= 0) continue;
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
          const ox = Math.min(x1, sx + 1) - Math.max(x0, sx);
          if (ox <= 0) continue;
          const a = px[(sy * w + sx) * 4 + 3];
          if (a !== 0) sum += a * ox * oy;
          area += ox * oy;
        }
      }
      out[ty * size + tx] = area > 0 ? Math.round(sum / area) : 0;
    }
  }
  return out;
}

function composeRgba(alpha, size, rgb) {
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const a = alpha[i];
    const o = i * 4;
    // 全透明像素的 RGB 归零，避免某些管线把底色算进去
    buf[o] = a === 0 ? 0 : rgb[0];
    buf[o + 1] = a === 0 ? 0 : rgb[1];
    buf[o + 2] = a === 0 ? 0 : rgb[2];
    buf[o + 3] = a;
  }
  return buf;
}

// ---------- ICO 编码 ----------

/** 32bpp DIB 条目：BITMAPINFOHEADER + 自下而上的 BGRA + 全零 AND 掩码。 */
function dibEntry(rgba, size) {
  const header = Buffer.alloc(40);
  const maskRow = Math.ceil(size / 32) * 4;
  const xorSize = size * size * 4;
  const maskSize = maskRow * size;
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // XOR + AND 两段的高度
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16); // BI_RGB
  header.writeUInt32LE(xorSize + maskSize, 20);
  const xor = Buffer.alloc(xorSize);
  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4; // DIB 自下而上
    const dstRow = y * size * 4;
    for (let x = 0; x < size; x++) {
      const s = srcRow + x * 4;
      const d = dstRow + x * 4;
      xor[d] = rgba[s + 2]; // B
      xor[d + 1] = rgba[s + 1]; // G
      xor[d + 2] = rgba[s]; // R
      xor[d + 3] = rgba[s + 3]; // A
    }
  }
  return Buffer.concat([header, xor, Buffer.alloc(maskSize)]);
}

function encodeIco(entries) {
  const dir = Buffer.alloc(6 + entries.length * 16);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2); // 1 = icon
  dir.writeUInt16LE(entries.length, 4);
  let offset = dir.length;
  const blobs = [];
  entries.forEach((entry, i) => {
    const o = 6 + i * 16;
    dir[o] = entry.size >= 256 ? 0 : entry.size;
    dir[o + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(entry.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += entry.data.length;
    blobs.push(entry.data);
  });
  return Buffer.concat([dir, ...blobs]);
}

// ---------- 主流程 ----------

function build(alphaAt, rgb) {
  return ICO_SIZES.map((size) => {
    const rgba = composeRgba(alphaAt(size), size, rgb);
    const data = size <= DIB_MAX ? dibEntry(rgba, size) : encodePng(size, rgba);
    return { size, data };
  });
}

function main() {
  const src = decodePng(SRC_PNG);
  if (src.w !== 256 || src.h !== 256) throw new Error(`母版应为 256x256，实际 ${src.w}x${src.h}`);

  // 母版 alpha：先校验它确实是单色剪影（浅色版只换色、不动形状的前提）
  let nonTransparent = 0;
  let offColor = 0;
  for (let i = 0; i < src.w * src.h; i++) {
    const o = i * 4;
    const a = src.px[o + 3];
    if (a > 8) {
      nonTransparent++;
      const dr = Math.abs(src.px[o] - DARK_RGB[0]);
      const dg = Math.abs(src.px[o + 1] - DARK_RGB[1]);
      const db = Math.abs(src.px[o + 2] - DARK_RGB[2]);
      if (dr + dg + db > 24) offColor++;
    }
  }
  if (nonTransparent === 0) throw new Error('母版全透明，疑似资源损坏');
  if (offColor / nonTransparent > 0.02) {
    throw new Error(
      `母版不是单色剪影（${offColor}/${nonTransparent} 像素偏离 #020E36），` +
      '浅色版无法靠换色派生，请人工确认图标来源'
    );
  }

  const cache = new Map();
  const alphaAt = (size) => {
    if (!cache.has(size)) cache.set(size, rescaleAlpha(src, size));
    return cache.get(size);
  };

  const lightMaster = composeRgba(alphaAt(256), 256, LIGHT_RGB);
  fs.writeFileSync(path.join(BUILD_DIR, 'icon-light.png'), encodePng(256, lightMaster));

  const darkIco = encodeIco(build(alphaAt, DARK_RGB));
  fs.writeFileSync(path.join(BUILD_DIR, 'icon-dark.ico'), darkIco);
  const lightIco = encodeIco(build(alphaAt, LIGHT_RGB));
  fs.writeFileSync(path.join(BUILD_DIR, 'icon-light.ico'), lightIco);

  console.log(`已生成 icon-light.png（256x256，${lightMaster.length} 字节）`);
  console.log(`已生成 icon-dark.ico（${ICO_SIZES.join('/')}，${darkIco.length} 字节）`);
  console.log(`已生成 icon-light.ico（${ICO_SIZES.join('/')}，${lightIco.length} 字节）`);
  console.log(`母版校验：不透明像素 ${nonTransparent}，偏离主色 ${offColor}（阈值 2%）`);
}

main();
