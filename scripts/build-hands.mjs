// The home hero's hands: Michelangelo's Creation of Adam (c. 1512, public
// domain) keyed off its sky into a small mask the ASCII renderer samples.
//
//   assets/creation-of-adam.png  ->  public/img/creation-mask.png   R = hand coverage, G = shade
//                                    public/img/creation-mask.json  size, gap, fingertips
//
// Skin is warm and saturated; the sky is blue at the top and a pale pink
// lower down, both far less saturated, and the fresco's cracks over the sky
// are grey, so a saturation + warmth key separates the hands and drops the
// cracks. Run by hand when the source image changes: npm run build:hands
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = PNG.sync.read(readFileSync(join(root, "assets", "creation-of-adam.png")));

// the band that holds both hands (the hill in the lower left is cut away)
const CROP = { x: 0, y: 150, w: src.width, h: 320 };
const SCALE = 2 / 3;
const W = Math.round(CROP.w * SCALE), H = Math.round(CROP.h * SCALE);

const isSkin = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx > 70 && (mx - mn) / mx > 0.32 && r - b > 58 && r >= g;
};

// 1. downsample: coverage of skin pixels and their mean luminance per cell
const cover = new Float32Array(W * H), shade = new Float32Array(W * H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let n = 0, skin = 0, lum = 0;
    const x0 = CROP.x + Math.floor(x / SCALE), x1 = CROP.x + Math.floor((x + 1) / SCALE);
    const y0 = CROP.y + Math.floor(y / SCALE), y1 = CROP.y + Math.floor((y + 1) / SCALE);
    for (let sy = y0; sy < y1; sy++) {
      for (let sx = x0; sx < x1; sx++) {
        const i = (sy * src.width + sx) * 4;
        const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2];
        n++;
        if (isSkin(r, g, b)) {
          skin++;
          lum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        }
      }
    }
    cover[y * W + x] = skin / n;
    shade[y * W + x] = skin ? lum / skin : 0;
  }
}

// 2. binary mask, closed (dilate, erode) to bridge cracks across the skin
let mask = Uint8Array.from(cover, (c) => (c > 0.45 ? 1 : 0));
const morph = (m, keep) => {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let any = 0, all = 1;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const v = m[Math.min(H - 1, Math.max(0, y + dy)) * W + Math.min(W - 1, Math.max(0, x + dx))];
          any |= v; all &= v;
        }
      out[y * W + x] = keep === "dilate" ? any : all;
    }
  return out;
};
mask = morph(morph(mask, "dilate"), "erode");

// 3. keep the big components only (the two arms), then fill their holes
const label = new Int32Array(W * H).fill(-1);
const sizes = [];
for (let i = 0; i < W * H; i++) {
  if (!mask[i] || label[i] >= 0) continue;
  const id = sizes.length, stack = [i];
  label[i] = id;
  let size = 0;
  while (stack.length) {
    const j = stack.pop();
    size++;
    const x = j % W, y = (j / W) | 0;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const k = ny * W + nx;
      if (mask[k] && label[k] < 0) { label[k] = id; stack.push(k); }
    }
  }
  sizes.push(size);
}
const big = new Set(sizes.map((s, id) => [s, id]).sort((a, b) => b[0] - a[0]).slice(0, 2).map(([, id]) => id));
for (let i = 0; i < W * H; i++) mask[i] = mask[i] && big.has(label[i]) ? 1 : 0;
// holes: background not reachable from the border
const outside = new Uint8Array(W * H), stack = [];
for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
while (stack.length) {
  const j = stack.pop();
  if (outside[j] || mask[j]) continue;
  outside[j] = 1;
  const x = j % W, y = (j / W) | 0;
  if (x > 0) stack.push(j - 1);
  if (x < W - 1) stack.push(j + 1);
  if (y > 0) stack.push(j - W);
  if (y < H - 1) stack.push(j + W);
}
for (let i = 0; i < W * H; i++) if (!mask[i] && !outside[i]) mask[i] = 1;

// 4. the gap: the empty column run between the two arms near their tips
const colHas = (x) => { for (let y = 0; y < H; y++) if (mask[y * W + x]) return true; return false; };
let gapFrom = -1, gapTo = -1;
for (let x = Math.round(W * 0.3); x < Math.round(W * 0.7); x++) {
  if (!colHas(x)) { if (gapFrom < 0) gapFrom = x; gapTo = x; } else if (gapFrom >= 0) break;
}
const split = gapFrom >= 0 ? (gapFrom + gapTo) / 2 : W / 2;
const tip = (side) => {
  let best = null;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!mask[y * W + x]) continue;
      if (side === "L" && x < split && (!best || x > best[0])) best = [x, y];
      if (side === "R" && x > split && (!best || x < best[0])) best = [x, y];
    }
  return best;
};

// 5. write: R = coverage (soft edge kept where the mask is on), G = shade
const out = new PNG({ width: W, height: H });
for (let i = 0; i < W * H; i++) {
  out.data[i * 4] = mask[i] ? Math.round(255 * Math.max(0.55, Math.min(1, cover[i] + 0.25))) : 0;
  out.data[i * 4 + 1] = mask[i] ? Math.round(255 * (shade[i] || 0.55)) : 0;
  out.data[i * 4 + 2] = 0;
  out.data[i * 4 + 3] = 255;
}
const dest = join(root, "public", "img");
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, "creation-mask.png"), PNG.sync.write(out, { colorType: 2 }));
const meta = { w: W, h: H, split, tipL: tip("L"), tipR: tip("R"), source: "Michelangelo, The Creation of Adam, c. 1512 (public domain)" };
writeFileSync(join(dest, "creation-mask.json"), JSON.stringify(meta) + "\n");
console.log("build-hands:", JSON.stringify(meta));
