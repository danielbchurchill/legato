#!/usr/bin/env node
// Makes the tray and menu-bar icons in src-tauri/icons/tray/ from the brand
// mark (#636). The mark is never redrawn: every icon is the alpha of
// src/assets/brand/black-logo.png, scaled down by exact area coverage (each
// output pixel is the mean alpha of the part of the 1024 px mark it covers)
// and filled with one colour.
//
//   tray-template.png / @2x  black, for the macOS menu bar, which uses only
//                            the alpha and tints it (icon_as_template)
//   tray-light.png / @2x     white, for a dark taskbar or panel
//   tray-dark.png / @2x      black, for a light one
//
// Run it again whenever the mark changes:
//
//   node scripts/make-tray-icons.mjs [--menu-bar 18|22] [--centre weight|box] [--out <dir>]
//
// --menu-bar is the template's size in points. tray-icon draws a macOS
//   menu-bar image 18 points tall whatever its pixel size, so 18 (the
//   default) makes 18 and 36 px drawn one pixel to one screen pixel on a
//   Retina display, with the mark 16 points wide. 22 is the v4 brief as
//   written: 22 and 44 px with the mark 16 of 22, which the menu bar then
//   shrinks to 18 points. Every icon takes the same proportion, 16 of 18 or
//   16 of 22, so Windows and Linux match the menu bar.
// --centre puts the mark's weight (its alpha centroid, the default) or its
//   bounding box on the icon's centre.
// --out writes somewhere other than src-tauri/icons/tray, to compare.
//
// It needs nothing but Node: PNGs are read and written with node:zlib.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const { values: options } = parseArgs({
  options: {
    "menu-bar": { type: "string", default: "18" },
    centre: { type: "string", default: "weight" },
    out: { type: "string" },
  },
});
const menuBar = Number(options["menu-bar"]);
if (menuBar !== 18 && menuBar !== 22) throw new Error(`--menu-bar is 18 or 22, not ${options["menu-bar"]}`);
if (options.centre !== "weight" && options.centre !== "box") throw new Error(`--centre is weight or box, not ${options.centre}`);

const root = path.resolve(import.meta.dirname, "..");
const source = path.join(root, "src/assets/brand/black-logo.png");
const outDir = options.out ? path.resolve(options.out) : path.join(root, "src-tauri/icons/tray");

const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

// Windows draws a tray icon 16 px at 100%, so 32 and 64 px cover up to 400%.
// A Linux panel draws it 22 px or more and gets the larger one.
const icons = [
  { file: "tray-template.png", size: menuBar, color: BLACK },
  { file: "tray-template@2x.png", size: menuBar * 2, color: BLACK },
  { file: "tray-light.png", size: 32, color: WHITE },
  { file: "tray-light@2x.png", size: 64, color: WHITE },
  { file: "tray-dark.png", size: 32, color: BLACK },
  { file: "tray-dark@2x.png", size: 64, color: BLACK },
];

/** How much of the icon's width the mark spans. */
const FILL = 16 / menuBar;

const mark = readAlpha(source);
const ink = inkBounds(mark);
const anchor = options.centre === "box" ? { x: (ink.x0 + ink.x1) / 2, y: (ink.y0 + ink.y1) / 2 } : centroid(mark);
const table = summedArea(mark);

mkdirSync(outDir, { recursive: true });
for (const icon of icons) {
  const scale = (icon.size * FILL) / (ink.x1 - ink.x0);
  const alpha = rasterize(table, mark, icon.size, scale, anchor);
  writeFileSync(path.join(outDir, icon.file), encodePng(icon.size, icon.size, alpha, icon.color));
  console.log(`make-tray-icons: ${icon.file} ${icon.size}x${icon.size}`);
}
console.log(`make-tray-icons: the mark 16 of ${menuBar} wide, its ${options.centre} at (${anchor.x.toFixed(1)}, ${anchor.y.toFixed(1)}) of ${mark.width} px`);

/** The source's alpha channel and size. Only 8-bit RGBA, not interlaced, as the brand files are. */
function readAlpha(file) {
  const png = readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  const data = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [depth, colorType, , , interlace] = body.subarray(8, 13);
      if (depth !== 8 || colorType !== 6 || interlace !== 0) {
        throw new Error(`${file}: expected 8-bit RGBA, not interlaced (depth ${depth}, colour type ${colorType}, interlace ${interlace})`);
      }
    } else if (type === "IDAT") {
      data.push(body);
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? pixels[y * stride + i - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= 4 ? pixels[(y - 1) * stride + i - 4] : 0;
      pixels[y * stride + i] = (line[i] + predict(filter, left, up, upLeft)) & 0xff;
    }
  }
  const alpha = new Float64Array(width * height);
  for (let i = 0; i < width * height; i++) alpha[i] = pixels[i * 4 + 3] / 255;
  return { width, height, alpha };
}

function predict(filter, left, up, upLeft) {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4: {
      const p = left + up - upLeft;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - upLeft);
      return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
    }
    default:
      throw new Error(`unknown PNG filter ${filter}`);
  }
}

/** The box around every pixel with any ink, in pixel edges: x1 and y1 are exclusive. */
function inkBounds({ width, height, alpha }) {
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] > 0) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1);
        y1 = Math.max(y1, y + 1);
      }
    }
  }
  return { x0, y0, x1, y1 };
}

/** Where the mark's weight is: the mean of its pixel centres, weighted by alpha. */
function centroid({ width, height, alpha }) {
  let sum = 0;
  let x = 0;
  let y = 0;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const a = alpha[row * width + col];
      sum += a;
      x += a * (col + 0.5);
      y += a * (row + 0.5);
    }
  }
  return { x: x / sum, y: y / sum };
}

/** S[y][x] = the sum of alpha above and left of the pixel corner (x, y). */
function summedArea({ width, height, alpha }) {
  const w = width + 1;
  const sums = new Float64Array(w * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += alpha[y * width + x];
      sums[(y + 1) * w + x + 1] = sums[y * w + x + 1] + row;
    }
  }
  return sums;
}

/**
 * The summed area at any point, not only a pixel corner. Each source pixel is a
 * square of even alpha, so the table is bilinear between corners and this is exact.
 */
function areaAt(sums, { width, height }, x, y) {
  const cx = Math.min(Math.max(x, 0), width);
  const cy = Math.min(Math.max(y, 0), height);
  const ix = Math.min(Math.floor(cx), width - 1);
  const iy = Math.min(Math.floor(cy), height - 1);
  const fx = cx - ix;
  const fy = cy - iy;
  const w = width + 1;
  const s00 = sums[iy * w + ix];
  const s10 = sums[iy * w + ix + 1];
  const s01 = sums[(iy + 1) * w + ix];
  const s11 = sums[(iy + 1) * w + ix + 1];
  return s00 * (1 - fx) * (1 - fy) + s10 * fx * (1 - fy) + s01 * (1 - fx) * fy + s11 * fx * fy;
}

/** Each output pixel's coverage, 0–255, with the anchor on the icon's centre. */
function rasterize(sums, source, size, scale, anchor) {
  const out = new Uint8Array(size * size);
  const toSource = (v, centre) => (v - size / 2) / scale + centre;
  for (let y = 0; y < size; y++) {
    const sy0 = toSource(y, anchor.y);
    const sy1 = toSource(y + 1, anchor.y);
    for (let x = 0; x < size; x++) {
      const sx0 = toSource(x, anchor.x);
      const sx1 = toSource(x + 1, anchor.x);
      const covered =
        areaAt(sums, source, sx1, sy1) - areaAt(sums, source, sx0, sy1) - areaAt(sums, source, sx1, sy0) + areaAt(sums, source, sx0, sy0);
      out[y * size + x] = Math.round((255 * covered) / ((sx1 - sx0) * (sy1 - sy0)));
    }
  }
  return out;
}

/**
 * An 8-bit RGBA PNG. Every pixel carries the mark's colour, the transparent
 * ones too, so an OS that resamples it never blends in a dark fringe.
 */
function encodePng(width, height, alpha, [r, g, b]) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    for (let x = 0; x < width; x++) {
      raw.set([r, g, b, alpha[y * width + x]], row + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}
