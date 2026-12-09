/* creation.js: the home hero. The hands from Michelangelo's Creation of Adam
   (c. 1512, public domain), drawn in glyphs: the human hand in shading
   characters, the reaching hand made of code that streams through its
   shape. A spark waits in the gap; bring the pointer there (or tap) and it
   charges, bridges, and sends a ripple into the background currents. Code
   drips off the machine hand and pools at the base.

   The mask is public/img/creation-mask.png (scripts/build-hands.mjs).
   Plain JS, no dependencies. Reduced motion: one still frame. Any error:
   the canvas is removed and the hero is the headline alone. */
(function () {
  "use strict";

  var FPS = 30;
  var FONT_PX = 8, FONT_PX_SMALL = 6.5;
  var DRIPS_MAX = 46, DRIPS_MAX_SMALL = 14;
  var DRIP_RATE = 7, DRIP_RATE_SMALL = 2.5; // per second
  var GRAVITY = 520, DRIP_VMAX = 380;      // CSS px/s^2, px/s
  var CODE_SPEED = 11;                      // characters per second through the hand
  var CHARGE_R = 110;                       // pointer distance that charges the spark (CSS px)
  var RAMP = " .:-=+*#%@";
  var CODE =
    'const reply = await claude.messages.create({ model, tools, messages }); ' +
    'for (const block of reply.content) { if (block.type !== "tool_use") continue; ' +
    "const tool = registry.get(block.name); " +
    'if (!tool) { messages.push(reject(block, "unknown tool")); continue; } ' +
    "const args = tool.schema.safeParse(block.input); " +
    "if (!args.success) { messages.push(retry(block, args.error)); continue; } " +
    "if (tool.writes && !(await human.approve(block))) { trace.blocked(block); continue; } " +
    "messages.push(result(block, await tool.run(args.data))); } " +
    "await evals.score(trace); ";

  var root = document.documentElement;
  var wrap, canvas, ctx, mask, meta, atlas = {}, handCanvas, fillCanvas;
  var arms = { l: null, r: null }, band = null;
  var W = 0, H = 0, dpr = 1, cw = 5, ch = 10, cols = 0, rows = 0, small = false, reduce = false, canHover = false;
  var cells = null;     // per cell: -1 empty, else shade 0..1
  var side = null;      // per cell: 0 human, 1 machine
  var edge = null;      // per cell: 1 on the silhouette's edge
  var emitters = [];    // machine cells with nothing below: where drips start
  var view = { x0: 0, y0: 0, s: 1 }; // mask -> CSS px: x = (mx - x0) * s
  var gap = { x: 0, y: 0, lx: 0, ly: 0, rx: 0, ry: 0 };
  var colors = { ink: "#14181c", moss: "#3f6b52", copper: "#8c5230", paper: "#e9ecef" }, night = false;
  var drips = [], pool = null, charge = 0, flash = 0, cooldown = 0, autoFired = false;
  var ptr = { x: -1e4, y: -1e4, in: false };
  // The lens: around the pointer the line between human and machine moves.
  // Skin turns to code, code turns to skin, dissolving at the rim.
  var lens = { x: -1e4, y: -1e4, s: 0 };
  var LENS_R = 112, LENS_R_SMALL = 64;
  // The entrance: on load the hands assemble out of the currents, from the
  // screen edges toward the fingertips; the spark lights when they arrive.
  var arr = null, gd = null, flyD = null, introDone = false, introEnd = 0, FLY = 0.42;
  var fireT = -10; // when the gap last fired: a pulse of light runs up both arms
  // Precomputed per layout, so a frame touches only the cells it changes:
  var cCol = null, cRow = null;     // column and row of every cell
  var mIdx = null;                  // the machine hand's cells
  var ord = null;                   // hand cells in order of arrival
  var byGd = null, gdS = null;      // hand cells by distance from the gap, and those distances
  var landPtr = 0, startPtr = 0;    // entrance progress through ord
  var introGlyph, introFill;        // the landed part of the entrance, built a cell at a time
  var machineCanvas, mctx, mOff = -1, mLand = 0; // the code layer, redrawn when the code moves
  var flyX = 0, flyY = 0, flyP = 0; // fly() results (no allocation per cell)
  var raf = 0, running = false, visible = true, last = 0, t = 0, spawnAcc = 0;

  function fail(e) {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    if (wrap) wrap.classList.add("creation-off");
    if (e && window.console) console.warn("creation:", e);
  }

  function token(name, fb) {
    var v = getComputedStyle(root).getPropertyValue(name).trim();
    return /^#[0-9a-f]{6}$/i.test(v) ? v : fb;
  }
  function applyTheme() {
    colors.ink = token("--color-ink", "#14181c");
    colors.moss = token("--color-accent", "#3f6b52");
    colors.copper = token("--color-copper", "#8c5230");
    colors.paper = token("--color-paper", "#e9ecef");
    var n = parseInt(colors.paper.slice(1), 16);
    night = (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255 < 0.35;
  }

  // one row of glyphs (ASCII 32..126, then a middle dot) per colour
  var CHARS = (function () { var s = ""; for (var i = 32; i < 127; i++) s += String.fromCharCode(i); return s + "·"; })();
  function glyphIndex(c) { var k = c.charCodeAt(0); return k >= 32 && k < 127 ? k - 32 : 95; }
  function buildAtlas(color) {
    var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    var c = document.createElement("canvas");
    c.width = pw * CHARS.length; c.height = ph;
    var x = c.getContext("2d");
    x.fillStyle = color;
    x.textAlign = "center"; x.textBaseline = "middle";
    x.font = "500 " + (small ? FONT_PX_SMALL : FONT_PX) * dpr + 'px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';
    for (var i = 1; i < CHARS.length; i++) x.fillText(CHARS[i], i * pw + pw / 2, ph / 2 + 0.5 * dpr);
    return c;
  }
  function glyph(color, c, col, row, alpha) {
    if (alpha <= 0.01) return;
    var a = atlas[color], pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.drawImage(a, glyphIndex(c) * pw, 0, pw, ph, col * pw, row * ph, pw, ph);
  }

  function glyphPx(color, c, x, y, alpha) { // at a device-pixel position
    if (alpha <= 0.01) return;
    var a = atlas[color], pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.drawImage(a, glyphIndex(c) * pw, 0, pw, ph, Math.round(x), Math.round(y), pw, ph);
  }
  /* ---- the mask -> cells ------------------------------------------------- */
  function loadMask() {
    return Promise.all([
      fetch("/static/img/creation-mask.json").then(function (r) { if (!r.ok) throw new Error("mask meta"); return r.json(); }),
      // decoded off the main thread where the browser can (createImageBitmap),
      // so reading the pixels below doesn't stall the first frames
      fetch("/static/img/creation-mask.png").then(function (r) {
        if (!r.ok) throw new Error("mask image");
        return r.blob();
      }).then(function (blob) {
        if (window.createImageBitmap) return createImageBitmap(blob);
        return new Promise(function (res, rej) {
          var img = new Image();
          img.onload = function () { res(img); };
          img.onerror = function () { rej(new Error("mask image")); };
          img.src = URL.createObjectURL(blob);
        });
      }),
    ]).then(function (got) {
      meta = got[0];
      var img = got[1];
      var c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      var x = c.getContext("2d", { willReadFrequently: true }); // a CPU canvas: no GPU readback
      x.drawImage(img, 0, 0);
      mask = x.getImageData(0, 0, img.width, img.height).data;
      arms.l = armModel(0, -1);
      arms.r = armModel(meta.w - 1, 1);
      // the band the hands themselves occupy, away from the arms' cut ends
      var top = meta.h, bot = 0;
      for (var yy = 0; yy < meta.h; yy++)
        for (var xx = Math.round(meta.w * 0.15); xx < Math.round(meta.w * 0.85); xx++)
          if (px(xx, yy) >= 0) { if (yy < top) top = yy; if (yy > bot) bot = yy; }
      band = { top: top, bot: bot };
    });
  }
  // shade 0..1 where the painting has skin, -1 elsewhere (no allocation:
  // this runs a few hundred thousand times per layout)
  function px(x, y) {
    if (x < 0 || y < 0 || x >= meta.w || y >= meta.h) return -1;
    var i = (y * meta.w + x) << 2;
    return mask[i] ? mask[i + 1] / 255 : -1;
  }
  function sample(mx, my) { // coverage and shade at a mask point
    var x = Math.floor(mx), y = Math.floor(my); // (floor, not |0: mx can be negative)
    if (x >= 0 && x < meta.w) return px(x, y);
    // Past the painting's edge each arm keeps going, along the line its top
    // and bottom edges were already taking, with the edge column's shading
    // laid across it: so on a wide screen the arms reach in from the corners.
    var a = x < 0 ? arms.l : arms.r;
    if (!a) return -1;
    var d = mx - a.x;
    var top = a.top + a.st * d, bot = a.bot + a.sb * d;
    // the arm may thicken toward the shoulder a little, never balloon or pinch
    var T = a.bot - a.top, c = (top + bot) / 2, half = Math.max(0.7 * T, Math.min(1.35 * T, bot - top)) / 2;
    top = c - half; bot = c + half;
    if (my < top || my > bot) return -1;
    var t = (my - top) / Math.max(1, bot - top);
    // The skin comes from the painted arm itself, read back and forth along
    // its last columns like a mirror: real fresco texture, no streaks, and no
    // seam at the edge, where the reflection starts at the edge column.
    var P = a.spans.length - 1, u = Math.abs(d) % (2 * P);
    if (u > P) u = 2 * P - u;
    var k = Math.round(u), sp = a.spans[k], cx = a.x - (x < 0 ? -1 : 1) * k;
    var ey = Math.round(sp[0] + t * (sp[1] - sp[0]));
    var q = px(cx, ey);
    if (q < 0) q = px(cx, ey - 1);
    if (q < 0) q = px(cx, ey + 1);
    return q < 0 ? a.shade : q;
  }
  // The straight-line model of an arm where it leaves the painting: its edge
  // column, and the slopes of its top and bottom edges over the last columns.
  function armModel(edgeX, dir) {
    function span(x) {
      var t = -1, b = -1;
      for (var y = 0; y < meta.h; y++) if (px(x, y) >= 0) { if (t < 0) t = y; b = y; }
      return t < 0 ? null : [t, b];
    }
    var e = span(edgeX), far = span(edgeX - dir * 24);
    if (!e || !far) return null;
    var lim = 0.6; // keep the extension from bending away wildly
    // slopes per unit of d = mx - edgeX (negative d on the left)
    var st = Math.max(-lim, Math.min(lim, (e[0] - far[0]) / (dir * 24)));
    var sb = Math.max(-lim, Math.min(lim, (e[1] - far[1]) / (dir * 24)));
    var sum = 0, n = 0;
    for (var y = e[0]; y <= e[1]; y++) { var q = px(edgeX, y); if (q >= 0) { sum += q; n++; } }
    // the columns the extension mirrors, stopping where the arm turns into hand
    var spans = [e];
    for (var u = 1; u <= 40; u++) {
      var sp = span(edgeX - dir * u);
      if (!sp || sp[1] - sp[0] < (e[1] - e[0]) * 0.6) break;
      spans.push(sp);
    }
    if (spans.length < 2) spans.push(e);
    return { x: edgeX, top: e[0], bot: e[1], st: st, sb: sb, spans: spans, shade: n ? sum / n : 0.5 };
  }

  function layout() {
    var r = wrap.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    small = W < 640;
    // device pixels per CSS pixel, capped so a very wide screen does not
    // push a 5000 px canvas through every composite
    dpr = Math.min(window.devicePixelRatio || 1, 2, Math.max(1, 3600 / W));
    var f = small ? FONT_PX_SMALL : FONT_PX;
    var pw = Math.max(3, Math.round(f * 0.6 * dpr)), ph = Math.max(5, Math.round(f * 1.2 * dpr));
    cw = pw / dpr; ch = ph / dpr;
    cols = Math.floor(W / cw); rows = Math.floor(H / ch);
    canvas.width = cols * pw; canvas.height = rows * ph;
    canvas.style.width = cols * cw + "px"; canvas.style.height = rows * ch + "px";
    applyTheme();
    atlas.ink = buildAtlas(colors.ink);
    atlas.moss = buildAtlas(colors.moss);
    atlas.copper = buildAtlas(colors.copper);

    // fit: the canvas runs edge to edge. The band the hands occupy fills the
    // height and the gap sits at the centre; the arms run off the sides (and
    // past the painting, extended, on very wide screens). On narrow screens
    // the middle of the painting fills the width, so the fingertips and the
    // gap stay large enough to read.
    var bandH = (band.bot - band.top) + 10, avail = rows * ch - ch * 3;
    var s = avail / bandH;
    if (small) s = Math.min(s, (cols * cw) / (meta.w * 0.56));
    view.s = s;
    view.x0 = meta.split - (cols * cw) / s / 2;      // the gap at the centre
    view.y0 = band.top - 5 - Math.max(0, (avail - bandH * s) / 2) / s;

    var n = cols * rows;
    cells = new Float32Array(n).fill(-1);
    side = new Uint8Array(n);
    edge = new Uint8Array(n);
    for (var row = 0; row < rows; row++) {
      for (var col = 0; col < cols; col++) {
        var mx = view.x0 + (col + 0.5) * cw / s, my = view.y0 + (row + 0.5) * ch / s;
        // a cell is on if most of four samples inside it are
        var on = 0, sh = 0, dx = cw / s / 4, dy = ch / s / 4;
        for (var k = 0; k < 4; k++) {
          var q = sample(mx + (k & 1 ? dx : -dx), my + (k & 2 ? dy : -dy));
          if (q >= 0) { on++; sh += q; }
        }
        if (on >= 2) {
          var i = row * cols + col;
          cells[i] = sh / on;
          side[i] = mx > meta.split ? 1 : 0;
        }
      }
    }
    // stretch each hand's shading to the full range: the fresco's skin
    // spans a narrow band of luminance, and glyphs need contrast
    // (percentiles from a 1024-bin histogram: linear time, no sort)
    var hist = new Uint32Array(1024);
    for (var sd = 0; sd < 2; sd++) {
      hist.fill(0);
      var cnt = 0;
      for (i = 0; i < n; i++) if (cells[i] >= 0 && side[i] === sd) { hist[(cells[i] * 1023) | 0]++; cnt++; }
      if (cnt < 10) continue;
      var lo = -1, hi = 1, acc0 = 0;
      for (var hb = 0; hb < 1024; hb++) {
        acc0 += hist[hb];
        if (lo < 0 && acc0 >= cnt * 0.04) lo = hb / 1023;
        if (acc0 >= cnt * 0.96) { hi = hb / 1023; break; }
      }
      for (i = 0; i < n; i++) if (cells[i] >= 0 && side[i] === sd) cells[i] = Math.max(0, Math.min(1, (cells[i] - lo) / Math.max(0.05, hi - lo)));
    }
    // soften the fresco's speckle: a small blur among lit cells, so the
    // glyph ramp reads as modelling instead of noise
    var sm = new Float32Array(n);
    for (row = 0; row < rows; row++) {
      for (col = 0; col < cols; col++) {
        i = row * cols + col;
        if (cells[i] < 0) { sm[i] = -1; continue; }
        var acc = cells[i] * 2, wsum = 2;
        for (var oy = -1; oy <= 1; oy++) for (var ox = -1; ox <= 1; ox++) {
          if (!ox && !oy) continue;
          var rr = row + oy, cc = col + ox;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          var v = cells[rr * cols + cc];
          if (v >= 0 && side[rr * cols + cc] === side[i]) { acc += v; wsum++; }
        }
        sm[i] = acc / wsum;
      }
    }
    cells = sm;
    emitters = [];
    for (row = 0; row < rows; row++) {
      for (col = 0; col < cols; col++) {
        i = row * cols + col;
        if (cells[i] < 0) continue;
        var up = row > 0 ? cells[i - cols] : -1, dn = row < rows - 1 ? cells[i + cols] : -1;
        var lf = col > 0 ? cells[i - 1] : -1, rt = col < cols - 1 ? cells[i + 1] : -1;
        if (up < 0 || dn < 0 || lf < 0 || rt < 0) edge[i] = 1;
        if (side[i] === 1 && dn < 0 && row < rows - 2) emitters.push(i);
      }
    }
    pool = new Float32Array(cols);
    var toX = function (mx) { return (mx - view.x0) * s; }, toY = function (my) { return (my - view.y0) * s; };
    gap.lx = toX(meta.tipL[0] + 0.5); gap.ly = toY(meta.tipL[1] + 0.5);
    gap.rx = toX(meta.tipR[0] + 0.5); gap.ry = toY(meta.tipR[1] + 0.5);
    gap.x = (gap.lx + gap.rx) / 2; gap.y = (gap.ly + gap.ry) / 2;
    gd = new Float32Array(n); arr = new Float32Array(n); flyD = new Float32Array(n);
    var far = [1, 1];
    for (i = 0; i < n; i++) {
      if (cells[i] < 0) continue;
      var dx = (i % cols + 0.5) * cw - gap.x, dy = (((i / cols) | 0) + 0.5) * ch - gap.y;
      gd[i] = Math.sqrt(dx * dx + dy * dy);
      if (gd[i] > far[side[i]]) far[side[i]] = gd[i];
    }
    for (i = 0; i < n; i++) {
      if (cells[i] < 0) continue;
      var hh = Math.sin(i * 91.3458) * 47453.5453; hh -= Math.floor(hh);
      var gn = Math.min(1, gd[i] / Math.min(far[side[i]], W * 0.55));
      arr[i] = 0.1 + (1 - gn) * 1.45 + hh * 0.3;
      flyD[i] = 40 + hh * 140;
      if (arr[i] + FLY > introEnd) introEnd = arr[i] + FLY;
    }
    cCol = new Uint16Array(n); cRow = new Uint16Array(n);
    var hand = [], mach = [];
    for (i = 0; i < n; i++) {
      cRow[i] = (i / cols) | 0; cCol[i] = i - cRow[i] * cols;
      if (cells[i] < 0) continue;
      hand.push(i);
      if (side[i]) mach.push(i);
    }
    mIdx = Int32Array.from(mach);
    ord = Int32Array.from(hand.slice().sort(function (a, b) { return arr[a] - arr[b]; }));
    byGd = Int32Array.from(hand.sort(function (a, b) { return gd[a] - gd[b]; }));
    gdS = new Float32Array(byGd.length);
    for (i = 0; i < byGd.length; i++) gdS[i] = gd[byGd[i]];
    function layer() { var c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height; return c; }
    machineCanvas = layer(); mctx = machineCanvas.getContext("2d"); mOff = -1;
    if (!introDone) {
      introGlyph = layer(); introFill = layer();
      landPtr = 0; startPtr = 0; mLand = 0;
    }
    paintHand();
    draw();
  }

  // the human hand does not move: drawn once per layout, then copied
  function paintHand() {
    handCanvas = document.createElement("canvas");
    handCanvas.width = canvas.width; handCanvas.height = canvas.height;
    var keep = ctx;
    ctx = handCanvas.getContext("2d");
    // Every cell of both hands sits on page colour, so the currents behind
    // never show through the skin and the hands read as solid forms.
    // (on their own layer, drawn under everything each frame, so the light
    // from the gap falls on the glyphs and not on this backing)
    var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    fillCanvas = document.createElement("canvas");
    fillCanvas.width = canvas.width; fillCanvas.height = canvas.height;
    var fx = fillCanvas.getContext("2d");
    fx.fillStyle = colors.paper;
    fx.globalAlpha = 0.94;
    for (var j = 0; j < cells.length; j++) if (cells[j] >= 0) fx.fillRect((j % cols) * pw, ((j / cols) | 0) * ph, pw, ph);
    for (var i = 0; i < cells.length; i++) {
      if (cells[i] < 0 || side[i] !== 0) continue;
      var col = i % cols, row = (i / cols) | 0;
      // Glyph density is ink. On paper ink is shadow, so dark skin gets dense
      // glyphs; on the night theme ink is light, so lit skin does.
      var lum = cells[i], d = night ? 0.22 + lum * 0.78 : 1 - lum;
      var k = Math.max(1, Math.min(9, 1 + Math.floor(d * 8.99)));
      if (edge[i]) k = Math.max(k, 3);
      var a = (night ? 0.4 : 0.5) + d * 0.5 + (edge[i] ? 0.08 : 0);
      glyph("ink", RAMP[k], col, row, a);
      // a little warmth in the deepest shadows
      if (lum < 0.3 && ((col * 7 + row * 13) % 7 === 0)) glyph("copper", RAMP[Math.max(2, Math.min(9, k))], col, row, 0.28);
    }
    ctx.globalAlpha = 1;
    ctx = keep;
  }

  /* ---- one frame --------------------------------------------------------- */
  // How strongly cell i sits in the lens: 0 outside, 1 at the centre. The rim
  // is dithered by a hash that changes a few times a second, so it fizzes.
  var lensTick = 0;
  function lensAt(i) {
    if (lens.s < 0.01) return 0;
    var R = small ? LENS_R_SMALL : LENS_R;
    var x = (i % cols + 0.5) * cw - lens.x, y = (((i / cols) | 0) + 0.5) * ch - lens.y;
    var d2 = x * x + y * y;
    if (d2 > R * R) return 0;
    var f = (1 - Math.sqrt(d2) / R) * lens.s;
    var h = Math.sin(i * 12.9898 + lensTick * 0.371) * 43758.5453;
    h -= Math.floor(h);
    return f * 1.6 > h ? (f * 1.6 - h < 0.12 ? 2 : 1) : 0; // 2 = rim
  }
  function skin(i, col, row, alpha) {
    var lum = Math.max(0, cells[i]), d = night ? 0.22 + lum * 0.78 : 1 - lum;
    var k = Math.max(2, Math.min(9, 2 + Math.floor(d * 7.99)));
    glyph("ink", RAMP[k], col, row, alpha);
  }
  // where a flying cell is, a seconds into its flight: it comes in from its
  // own side along a curve, decelerating, and fades up as it lands
  function fly(i, a) {
    var u = a / FLY; if (u > 1) u = 1;
    var e = 1 - (1 - u) * (1 - u) * (1 - u), r = (1 - e) * flyD[i], dir = side[i] ? 1 : -1;
    flyP = u * 1.6 > 1 ? 1 : u * 1.6;
    flyX = dir * r * dpr;
    flyY = (-dir * r * 0.55 + Math.sin(i * 0.37 + u * 3) * (1 - e) * 10) * dpr;
  }
  // one cell of the code hand, into whatever ctx is current
  function codeCell(i, off) {
    var col = cCol[i], row = cRow[i], c = CODE[(row * 97 + col + off) % CODE.length];
    var a = edge[i] ? 0.95 : 0.24 + cells[i] * 0.72;
    if (c === " ") { glyph("moss", "·", col, row, a * 0.5); return; }
    glyph(((col * 31 + row * 17 + off * 3) % 97) === 0 ? "copper" : "moss", c, col, row, a);
  }
  function buildMachine(off) {
    var keep = ctx;
    ctx = mctx;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, machineCanvas.width, machineCanvas.height);
    if (introDone) for (var k = 0; k < mIdx.length; k++) codeCell(mIdx[k], off);
    else for (k = 0; k < landPtr; k++) if (side[ord[k]]) codeCell(ord[k], off);
    ctx = keep;
    mOff = off; mLand = introDone ? ord.length : landPtr;
  }
  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    lensTick = (t * 7) | 0;
    var off = (t * CODE_SPEED) | 0, L = CODE.length;
    var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    var k, i;
    if (!introDone && t > introEnd) { introDone = true; introGlyph = introFill = null; mOff = -1; }

    // the human hand: one copy of a layer drawn once per layout. During the
    // entrance each cell is copied into the landed layer once, when it lands;
    // only the cells in flight are drawn one by one.
    if (introDone) ctx.drawImage(handCanvas, 0, 0);
    else {
      var gx0 = introGlyph.getContext("2d"), fx0 = introFill.getContext("2d");
      while (landPtr < ord.length && arr[ord[landPtr]] + FLY <= t) {
        i = ord[landPtr++];
        var sx = cCol[i] * pw, sy = cRow[i] * ph;
        fx0.drawImage(fillCanvas, sx, sy, pw, ph, sx, sy, pw, ph);
        if (!side[i]) gx0.drawImage(handCanvas, sx, sy, pw, ph, sx, sy, pw, ph);
      }
      while (startPtr < ord.length && arr[ord[startPtr]] <= t) startPtr++;
      ctx.drawImage(introGlyph, 0, 0);
      for (k = landPtr; k < startPtr; k++) {
        i = ord[k];
        if (side[i]) continue;
        fly(i, t - arr[i]);
        ctx.globalAlpha = flyP;
        ctx.drawImage(handCanvas, cCol[i] * pw, cRow[i] * ph, pw, ph, Math.round(cCol[i] * pw + flyX), Math.round(cRow[i] * ph + flyY), pw, ph);
      }
    }

    // the machine hand: its code layer is rebuilt only when the code moves
    // (about 11 times a second), not every frame
    if (off !== mOff) buildMachine(off);
    ctx.globalAlpha = 1;
    ctx.drawImage(machineCanvas, 0, 0);
    if (!introDone) {
      for (k = mLand; k < startPtr; k++) {
        i = ord[k];
        if (!side[i]) continue;
        var fa = t - arr[i];
        if (fa >= FLY) { codeCell(i, off); continue; } // landed since the layer was built
        fly(i, fa);
        var mc = CODE[(cRow[i] * 97 + cCol[i] + off) % L];
        glyphPx(flyP > 0.7 ? "moss" : "copper", mc === " " ? "·" : mc, cCol[i] * pw + flyX, cRow[i] * ph + flyY, flyP * 0.9);
      }
    }

    // the lens: around the pointer, skin becomes code and code becomes skin
    if (lens.s > 0.01) {
      var R = small ? LENS_R_SMALL : LENS_R;
      var c0 = Math.max(0, Math.floor((lens.x - R) / cw)), c1 = Math.min(cols - 1, Math.ceil((lens.x + R) / cw));
      var r0 = Math.max(0, Math.floor((lens.y - R) / ch)), r1 = Math.min(rows - 1, Math.ceil((lens.y + R) / ch));
      for (var lr = r0; lr <= r1; lr++) {
        for (var lc = c0; lc <= c1; lc++) {
          var li = lr * cols + lc;
          if (cells[li] < 0 || (!introDone && arr[li] + FLY > t)) continue;
          var m = lensAt(li);
          if (!m) continue;
          ctx.clearRect(lc * pw, lr * ph, pw, ph);
          if (side[li]) {
            if (m === 1) skin(li, lc, lr, 0.9); else glyph("copper", RAMP[6], lc, lr, 0.9);
          } else {
            var lch = CODE[(lr * 97 + lc + off) % L];
            glyph(m === 2 ? "copper" : "moss", lch === " " ? "·" : lch, lc, lr, m === 2 ? 0.95 : 0.85);
          }
        }
      }
    }

    // after a firing, a band of light runs from the fingertips up both arms;
    // the cells in the band are found by binary search over their distance
    var pa = t - fireT;
    if (pa < 2.2) {
      var front = pa * Math.max(W, 800) * 0.42, bw = 26 + pa * 30, fade = 1 - pa / 2.2;
      var lo = 0, hi = gdS.length, want = front - bw;
      while (lo < hi) { var mid = (lo + hi) >>> 1; if (gdS[mid] < want) lo = mid + 1; else hi = mid; }
      for (k = lo; k < gdS.length && gdS[k] <= front + bw; k++) {
        i = byGd[k];
        var pk = (1 - Math.abs(gdS[k] - front) / bw) * fade;
        glyph("copper", side[i] ? CODE[(i * 7 + off) % L] : RAMP[Math.min(9, 5 + ((pk * 4.99) | 0))], cCol[i], cRow[i], pk * 0.95);
      }
    }

    // light from the gap: it falls on the fingertips first and breathes with
    // the spark's charge. Painted only over its own square, onto glyphs only.
    var le = Math.max(charge, flash), breathe = 0.5 + 0.5 * Math.sin(t * 1.3);
    var lr0 = Math.max(W, 600) * (0.16 + 0.06 * breathe + 0.1 * le) * dpr;
    var lgx = gap.x * dpr, lgy = gap.y * dpr;
    var lg = ctx.createRadialGradient(lgx, lgy, 0, lgx, lgy, lr0);
    lg.addColorStop(0, hexA(colors.copper, 0.95));
    lg.addColorStop(0.22, hexA(colors.copper, 0.7 + 0.25 * le));
    lg.addColorStop(0.55, hexA(colors.copper, 0.22 + 0.2 * le));
    lg.addColorStop(1, hexA(colors.copper, 0));
    ctx.globalCompositeOperation = "source-atop";
    ctx.globalAlpha = 1;
    ctx.fillStyle = lg;
    ctx.fillRect(lgx - lr0, lgy - lr0, lr0 * 2, lr0 * 2);
    ctx.globalCompositeOperation = "source-over";

    // drips and their trails
    for (var d = 0; d < drips.length; d++) {
      var p = drips[d];
      var hc = Math.floor(p.x / cw), hr = Math.floor(p.y / ch);
      for (var q = 0; q < p.trail; q++) {
        var tr = hr - q - 1;
        if (tr < 0 || cellAt(hc, tr) >= 0) break;
        glyph("moss", p.tc[q % p.tc.length], hc, tr, (1 - q / p.trail) * 0.62 * p.life);
      }
      if (hr < rows) glyph(p.hot ? "copper" : "moss", p.c, hc, hr, 0.95 * p.life);
    }
    // the pool at the base
    for (var pc = 0; pc < cols; pc++) {
      if (pool[pc] > 0.02) glyph("moss", pool[pc] > 0.5 ? "~" : pool[pc] > 0.25 ? "-" : ".", pc, rows - 1, pool[pc] * 0.6);
    }

    drawSpark();
    // the backing goes in under everything drawn above
    ctx.globalCompositeOperation = "destination-over";
    ctx.globalAlpha = 1;
    ctx.drawImage(introDone ? fillCanvas : introFill, 0, 0);
    ctx.globalCompositeOperation = "source-over";
  }
  function cellAt(col, row) { return col < 0 || row < 0 || col >= cols || row >= rows ? -1 : cells[row * cols + col]; }

  // the gap: a pulse that charges, then a bridge of light
  function drawSpark() {
    var pulse = 0.5 + 0.5 * Math.sin(t * 3.1);
    var e = Math.max(charge, flash);
    var R = (16 + 34 * e + 6 * pulse) * dpr;
    var gx = gap.x * dpr, gy = gap.y * dpr;
    var g = ctx.createRadialGradient(gx, gy, 0, gx, gy, R);
    g.addColorStop(0, hexA(colors.copper, (night ? 0.55 : 0.35) * (0.45 + 0.55 * e)));
    g.addColorStop(1, hexA(colors.copper, 0));
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.fillRect(gx - R, gy - R, R * 2, R * 2);
    // glyphs along the line between the fingertips
    var steps = Math.max(2, Math.ceil(Math.hypot(gap.rx - gap.lx, gap.ry - gap.ly) / cw));
    for (var s = 0; s <= steps; s++) {
      var u = s / steps;
      var x = gap.lx + (gap.rx - gap.lx) * u, y = gap.ly + (gap.ry - gap.ly) * u + Math.sin(u * Math.PI) * -2;
      var col = Math.floor(x / cw), row = Math.floor(y / ch);
      if (cellAt(col, row) >= 0) continue;
      var jit = Math.sin(t * 23 + s * 2.3);
      var c = flash > 0.2 ? "=" : e > 0.6 ? (jit > 0 ? "~" : "-") : jit > 0.6 ? "*" : jit > -0.2 ? "·" : "+";
      glyph(flash > 0.2 || e > 0.6 ? "copper" : "ink", c, col, row, 0.35 + 0.65 * Math.max(e, pulse * 0.6));
    }
  }
  function hexA(h, a) {
    var n = parseInt(h.slice(1), 16);
    return "rgba(" + (n >> 16) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a.toFixed(3) + ")";
  }

  /* ---- motion ------------------------------------------------------------ */
  function spawn(fromGap) {
    var max = small ? DRIPS_MAX_SMALL : DRIPS_MAX;
    if (drips.length >= max || !emitters.length) return;
    var x, y;
    if (fromGap) { x = gap.x + (Math.random() - 0.5) * 30; y = gap.y + ch; }
    else {
      var i = emitters[(Math.random() * emitters.length) | 0];
      x = (i % cols + 0.5) * cw; y = (((i / cols) | 0) + 1) * ch;
    }
    var at = (Math.random() * CODE.length) | 0, c = CODE[at];
    if (c === " ") c = ";";
    drips.push({
      x: x, y: y, vy: fromGap ? 60 + Math.random() * 120 : 0, c: c, hot: Math.random() < 0.18,
      tc: CODE.substr(at, 6).replace(/ /g, "."), trail: 3 + ((Math.random() * 6) | 0), life: 1,
      hold: fromGap ? 0 : 0.3 + Math.random() * 1.2, // a bead forms before it falls
    });
  }

  function step(dt) {
    t += dt;
    var k = 1 - Math.exp(-dt * 14);
    if (lens.s < 0.01 && ptr.in) { lens.x = ptr.x; lens.y = ptr.y; }
    lens.x += (ptr.x - lens.x) * k; lens.y += (ptr.y - lens.y) * k;
    lens.s += ((ptr.in ? 1 : 0) - lens.s) * (1 - Math.exp(-dt * (ptr.in ? 6 : 3)));
    // charge from the pointer near the gap; fire at full charge
    var near = ptr.in && Math.hypot(ptr.x - gap.x, ptr.y - gap.y) < CHARGE_R;
    charge = Math.max(0, Math.min(1, charge + (near ? dt * 1.1 : -dt * 0.6)));
    if (cooldown > 0) cooldown -= dt;
    if (charge >= 1 && cooldown <= 0) fire();
    if (!autoFired && t > Math.max(1.2, introEnd - 0.1)) { autoFired = true; fire(0.7); }
    flash = Math.max(0, flash - dt * 1.6);

    spawnAcc += dt * (small ? DRIP_RATE_SMALL : DRIP_RATE);
    while (spawnAcc > 1) { spawnAcc -= 1; spawn(false); }
    var floor = (rows - 1) * ch;
    for (var i = drips.length - 1; i >= 0; i--) {
      var p = drips[i];
      if (p.hold > 0) { p.hold -= dt; continue; }
      p.vy = Math.min(DRIP_VMAX, p.vy + GRAVITY * dt);
      p.y += p.vy * dt;
      if (p.y >= floor) {
        var pc = Math.max(0, Math.min(cols - 1, Math.floor(p.x / cw)));
        for (var k = -2; k <= 2; k++) if (pool[pc + k] !== undefined) pool[pc + k] = Math.min(1, pool[pc + k] + (k ? 0.25 : 0.6));
        // the pool hands the drop on to the background currents
        if (window.currents && Math.random() < 0.35) {
          var r = canvas.getBoundingClientRect();
          window.currents.ripple(r.left + p.x, r.top + floor, 0.22);
        }
        drips.splice(i, 1);
      }
    }
    for (var c = 0; c < cols; c++) pool[c] *= Math.exp(-dt * 0.9);
  }

  function fire(strength) {
    cooldown = 2.4;
    charge = 0;
    flash = 1;
    fireT = t;
    for (var i = 0; i < (small ? 5 : 12); i++) spawn(true);
    if (window.currents) {
      var r = canvas.getBoundingClientRect();
      window.currents.ripple(r.left + gap.x, r.top + gap.y, strength == null ? 1 : strength);
    }
  }

  function frame(now) {
    raf = 0;
    if (!running) return;
    if (now - last >= 1000 / FPS - 2) {
      var dt = Math.min(0.08, (now - last) / 1000 || 0.033);
      last = now;
      try { step(dt); draw(); } catch (e) { fail(e); return; }
    }
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (running || reduce || !visible || document.hidden) return;
    running = true; last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }

  // a still frame for reduced motion: the code at rest, a few drops mid-fall
  function still() {
    t = 4.2; charge = 0.35; introDone = true;
    drips = [];
    for (var i = 0; i < Math.min(emitters.length, small ? 4 : 9); i++) {
      var e = emitters[(i * 7919) % emitters.length];
      drips.push({ x: (e % cols + 0.5) * cw, y: (((e / cols) | 0) + 2 + (i % 4) * 2) * ch, vy: 0, c: CODE[(i * 13) % CODE.length], hot: i % 4 === 0, tc: "await", trail: 2 + (i % 3), life: 1, hold: 0 });
    }
    draw();
  }

  /* ---- headline: a glyph-decode reveal ----------------------------------- */
  function decode(h) {
    if (!h || reduce) return;
    var text = h.textContent;
    h.setAttribute("aria-label", text.trim());
    var noise = "01<>/{}[]=+*#%;:._";
    var spans = [];
    h.textContent = "";
    text.split(/(\s+)/).forEach(function (part) {
      if (/^\s+$/.test(part)) { h.appendChild(document.createTextNode(part)); return; }
      var word = document.createElement("span");
      word.className = "decode-word";
      word.setAttribute("aria-hidden", "true");
      for (var i = 0; i < part.length; i++) {
        var s = document.createElement("span");
        s.className = "decode-ch";
        s.textContent = part[i];
        s.dataset.ch = part[i];
        word.appendChild(s);
        spans.push(s);
      }
      h.appendChild(word);
    });
    // each character keeps its own width while it scrambles: no reflow
    spans.forEach(function (s) { s.style.width = s.getBoundingClientRect().width + "px"; });
    var t0 = performance.now(), dur = 900;
    function tick(now) {
      var u = (now - t0) / dur;
      for (var i = 0; i < spans.length; i++) {
        var s = spans[i], at = (i / spans.length) * 0.7;
        if (u > at + 0.3) { if (s.textContent !== s.dataset.ch) { s.textContent = s.dataset.ch; s.classList.add("decode-done"); } }
        else if (u > at) s.textContent = noise[(Math.random() * noise.length) | 0];
      }
      if (u < 1.05) requestAnimationFrame(tick);
      else spans.forEach(function (s) { s.textContent = s.dataset.ch; s.style.width = ""; s.classList.add("decode-done"); });
    }
    requestAnimationFrame(tick);
  }

  function init() {
    wrap = document.querySelector("[data-creation]");
    if (!wrap) return;
    canvas = wrap.querySelector("canvas");
    if (!canvas || !canvas.getContext) return fail();
    ctx = canvas.getContext("2d");
    if (!ctx) return fail();
    var mqReduce = matchMedia("(prefers-reduced-motion: reduce)");
    reduce = mqReduce.matches;
    canHover = matchMedia("(hover: hover) and (pointer: fine)").matches;
    decode(document.querySelector("[data-decode]"));
    loadMask().then(function () {
      layout();
      wrap.classList.add("creation-on");
      // Size and colours follow the window and the theme in both modes; with
      // reduced motion each change redraws the still frame.
      var resizeTimer = 0;
      window.addEventListener("resize", function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () { try { layout(); if (reduce) still(); } catch (e) { fail(e); } }, 150);
      }, { passive: true });
      document.addEventListener("themechange", function () { try { layout(); if (reduce) still(); } catch (e) { fail(e); } });
      if (reduce) { still(); return; }
      wrap.addEventListener("pointermove", function (e) {
        var r = canvas.getBoundingClientRect();
        ptr.x = e.clientX - r.left; ptr.y = e.clientY - r.top; ptr.in = true;
      }, { passive: true });
      wrap.addEventListener("pointerleave", function () { ptr.in = false; });
      wrap.addEventListener("click", function () { if (cooldown <= 0) fire(); });
      document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else start(); });
      if ("IntersectionObserver" in window) {
        new IntersectionObserver(function (es) { visible = es[0].isIntersecting; if (visible) start(); else stop(); }).observe(wrap);
      }
      start();
    }).catch(fail);
  }

  function boot() {
    var go = function () { try { init(); } catch (e) { fail(e); } };
    var fonts = document.fonts;
    if (!fonts || !fonts.load) return go();
    var done = false, once = function () { if (!done) { done = true; go(); } };
    setTimeout(once, 1500);
    fonts.load('500 9px "IBM Plex Mono"').then(once, once);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
