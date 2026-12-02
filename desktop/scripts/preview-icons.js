'use strict';

// 把 build/ 下两版鲸鱼图标合成到深/浅底上，便于目视检查形状是否一致。
//   node scripts/preview-icons.js [out.png]
// 输出一张横向对比图：左=深色版贴浅底，右=浅色版贴深底（两版应完全同形）。

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BUILD_DIR = path.join(__dirname, '..', 'build');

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

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const tb = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tb, data])));
  return Buffer.concat([len, tb, data, crc]);
}

function decodePng(file) {
  const b = fs.readFileSync(file);
  let p = 8;
  let w = 0;
  let h = 0;
  const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p);
    const type = b.toString('ascii', p + 4, p + 8);
    if (type === 'IHDR') {
      w = b.readUInt32BE(p + 8);
      h = b.readUInt32BE(p + 12);
    } else if (type === 'IDAT') idat.push(b.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * 4;
  const px = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? cur[x - 4] : 0;
      const up = prev[x];
      const c = x >= 4 ? prev[x - 4] : 0;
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
    cur.copy(px, y * stride);
    prev = cur;
  }
  return { w, h, px };
}

/** 把 src 以 alpha-over 混合到 dst 的 (dx,dy)，dst 为 RGB 三通道。 */
function blend(dst, dstW, src, dx, dy, bg) {
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const s = (y * src.w + x) * 4;
      const a = src.px[s + 3] / 255;
      if (a === 0) continue;
      const d = ((dy + y) * dstW + (dx + x)) * 3;
      for (let k = 0; k < 3; k++) dst[d + k] = Math.round(src.px[s + k] * a + bg[k] * (1 - a));
    }
  }
}

function main() {
  const out = process.argv[2] || path.join(BUILD_DIR, 'icons-preview.png');
  const dark = decodePng(path.join(BUILD_DIR, 'icon.png'));
  const light = decodePng(path.join(BUILD_DIR, 'icon-light.png'));

  const PAD = 24;
  const W = dark.w * 2 + PAD * 3;
  const H = dark.h + PAD * 2;
  const rgb = Buffer.alloc(W * H * 3);

  // 整个画布先铺中间灰，再贴两种底
  for (let i = 0; i < W * H; i++) {
    rgb[i * 3] = 40;
    rgb[i * 3 + 1] = 40;
    rgb[i * 3 + 2] = 44;
  }
  const lightBg = [249, 250, 251];
  const darkBg = [21, 21, 23];
  // 左块浅底
  for (let y = PAD; y < PAD + dark.h; y++) {
    for (let x = PAD; x < PAD + dark.w; x++) {
      const d = (y * W + x) * 3;
      lightBg.forEach((v, k) => { rgb[d + k] = v; });
    }
  }
  // 右块深底
  for (let y = PAD; y < PAD + dark.h; y++) {
    for (let x = PAD * 2 + dark.w; x < PAD * 2 + dark.w * 2; x++) {
      const d = (y * W + x) * 3;
      darkBg.forEach((v, k) => { rgb[d + k] = v; });
    }
  }
  blend(rgb, W, dark, PAD, PAD, lightBg);
  blend(rgb, W, light, PAD * 2 + dark.w, PAD, darkBg);

  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    rgb.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(out, png);
  console.log(`已生成 ${out}（${W}x${H}，左=深色版贴浅底 / 右=浅色版贴深底）`);
}

main();
