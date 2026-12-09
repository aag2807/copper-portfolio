/* currents.js: the page background, water drawn in glyphs.
   A ripple simulation runs on the GPU (the wave equation on a grid, in
   floating-point textures). The pointer is a stick dragged through it, a
   click drops a stone, and now and then a raindrop lands. What you see is a
   pool floor: caustic light, bent by the waves above it, with glyphs that
   follow the wave crests and catch copper where the surface faces the light.

   WebGL2, three passes: the water steps forward on its grid, the picture is
   computed once per glyph cell into a small texture, then every pixel looks
   up its cell's glyph in an atlas. Plain JS, no dependencies. Reduced
   motion: one still frame. No float render targets: the caustics without
   the ripples. No WebGL2: a still frame drawn with canvas 2D. Any error: the
   canvas is removed and the page reads exactly as it would without it.
   Koi swim under the surface. Each one is a chain of points steered by a
   few simple urges (wander, keep off the cards, keep apart, come and look at
   a cursor that rests, scatter from a fast one, go for food), drawn in the
   same glyph grid as the water, bent by the waves above it, with a shadow
   on the floor and a wake pushed into the simulation. A click on open water
   drops a pellet of food. Lily pads float on the surface above them, out in
   the margins: the waves rock them, the water under them is still, so
   ripples bend round them, and a click or a passing fish pushes them.
   window.currents.ripple(x, y, strength) drops a stone (the hero uses it). */
(function () {
  "use strict";

  /* ---- tuning knobs ------------------------------------------------------ */
  var FONT_PX = 11, FONT_PX_SMALL = 10; // glyph size (CSS px); cell = 0.6em x 1.2em
  var LANE = 27;              // (canvas 2D fallback) spacing between current lines
  var ANGLE = -0.6;           // (canvas 2D fallback) flow direction (rad)
  var SIM_STEPS = 64;         // water steps per second (ripples spread ~300 px/s)
  var DAMP = 0.991;           // per step: how long ripples last (half-life ~1.2 s)
  var STICK_R = 9;            // the stick's radius in the water (CSS px)
  var CAUSTIC = 560;          // size of the caustic pattern (CSS px)
  var REFRACT = 520;          // how far the waves bend the pool floor
  var RAIN = 0.9;             // raindrops per second
  var FPS = 60, FPS_SMALL = 30;
  var DPR_MAX = 2, DPR_MAX_SMALL = 1.5;
  var A_DAY = 0.3, A_NIGHT = 0.62; // alpha ceiling of a glyph
  var READ_DIM = 0.5;         // <body data-sky="dim">: long-form reading pages
  var CENTER_CALM = 0.42;     // alpha kept in the reading column (1 = no calm)
  var EASE = 18;              // stick follow rate (1/s)
  var DROPS = 8;              // stones per frame, at most
  var ISLANDS = 16;           // cards the water breaks on, at most
  var ISLAND_SEL = ".panel, .rule-grid, .trace, .island";
  var SCROLL_PARALLAX = 0.35; // the field moves this fraction of a scroll
  var KOI_MAX = 4, KSEG = 12; // fish at most; spine points sent to the GPU per fish
  var KOI_CHAIN = 18;         // spine points simulated per fish
  var KOI_A_DAY = 0.7, KOI_A_NIGHT = 0.85; // alpha ceiling of a fish glyph
  var FOOD_MAX = 6, FOOD_LIFE = 9;
  var PAD_MAX = 6, PAD_PARALLAX = 0.5; // lily pads at most; they ride the surface, nearer than the floor // pellets at once; seconds before one sinks away
  var GLYPHS = " .·:-=+*#%@|/\\~o°"; // 0 blank, 1-10 intensity ramp, 11 | 12 / 13 \ 14 ~, 15 o (eye), 16 ° (food)

  var root = document.documentElement;
  var canvas, gl, ctx2d;
  var W = 0, H = 0, dpr = 1, cw = 6, ch = 12, cols = 0, rows = 0;
  var small = false, reduce = false, canHover = false, night = false, dim = false;
  var ink = [20, 24, 28], copper = [140, 82, 48], moss = [63, 107, 82], alphaMax = A_DAY;
  var progField, progBlit, progSim, vao, fieldTex, fieldFbo, atlasTex, U = {}, V = {};
  var water = false, simTex = [], simFbo = [], simCur = 0, sw = 1, sh = 1, simPx = 6, simAcc = 0;
  var drops = new Float32Array(DROPS * 4), nDrops = 0, rainClock = 0;
  var islands = new Float32Array(ISLANDS * 4), islandEls = [], islandClock = 0;
  var stick = { ax: 0, ay: 0, bx: 0, by: 0, f: 0, has: false };
  var raf = 0, running = false, last = 0, t0 = 0, tSim = 0, resizeTimer = 0;
  var scroll = 0, scrollVel = 0, lastScrollY = 0;
  var m = { x: -1e4, y: -1e4, tx: -1e4, ty: -1e4, on: 0, ton: 0 };
  var hud = null, frames = 0, fpsClock = 0, fps = 0;
  var koi = [], food = [], koiTint = [200, 90, 50], koiA = KOI_A_DAY, pStill = 0, pSpeed = 0, clock = 0;
  var kSpine = new Float32Array(KOI_MAX * KSEG * 2), kInfo = new Float32Array(KOI_MAX * 4);
  var kBox = new Float32Array(KOI_MAX * 4), kFin = new Float32Array(KOI_MAX * 4);
  var kAux = new Float32Array(KOI_MAX * 4), kEye = new Float32Array(KOI_MAX * 4);
  var kWake = new Float32Array(KOI_MAX * 4), kWakeF = new Float32Array(4), kWakeR = new Float32Array(4);
  var foodU = new Float32Array(FOOD_MAX * 4), ZERO4 = new Float32Array(4);
  var pads = [], padU = new Float32Array(PAD_MAX * 4), padU2 = new Float32Array(PAD_MAX * 4), padA = 0.6, padTint = [63, 107, 82], padSoft = 1;

  function fail() {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    if (hud) hud.textContent = "";
  }

  function hex(name, fb) {
    var v = getComputedStyle(root).getPropertyValue(name).trim();
    var r = /^#([0-9a-f]{6})$/i.exec(v) || /^#([0-9a-f]{6})$/i.exec(fb);
    var n = parseInt(r[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  function applyTheme() {
    var p = hex("--color-paper", "#e9ecef");
    night = (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 < 0.35;
    ink = hex("--color-ink", "#14181c");
    copper = hex("--color-copper", "#8c5230");
    moss = hex("--color-accent", "#3f6b52");
    dim = !!(document.body && document.body.getAttribute("data-sky") === "dim");
    alphaMax = (night ? A_NIGHT : A_DAY) * (dim ? READ_DIM : 1) * (small ? 0.8 : 1);
    // koi: the copper pushed a little toward vermilion, brighter at night
    var to = night ? [238, 128, 78] : [190, 74, 38], km = night ? 0.45 : 0.4;
    koiTint = copper.map(function (v, i) { return Math.round(v + (to[i] - v) * km); });
    koiA = (night ? KOI_A_NIGHT : KOI_A_DAY) * (dim ? 0.65 : 1);
    padA = (night ? 0.9 : 0.85) * (dim ? 0.6 : 1);
    // the leaves: the moss, a little deeper and greener
    var lt = night ? [96, 186, 120] : [38, 112, 64];
    padTint = moss.map(function (v, i) { return Math.round(v + (lt[i] - v) * 0.55); });
  }

  /* ---- glyph atlas: one row of glyphs, each exactly one cell ------------- */
  function buildAtlas() {
    var c = document.createElement("canvas");
    var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    c.width = pw * GLYPHS.length; c.height = ph;
    var x = c.getContext("2d");
    x.fillStyle = "#fff";
    x.textAlign = "center"; x.textBaseline = "middle";
    x.font = "400 " + (small ? FONT_PX_SMALL : FONT_PX) * dpr + 'px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';
    for (var i = 1; i < GLYPHS.length; i++) x.fillText(GLYPHS[i], i * pw + pw / 2, ph / 2 + 0.5 * dpr);
    return c;
  }

  /* ---- shaders ----------------------------------------------------------- */
  var VS = "#version 300 es\nlayout(location=0) in vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }";

  // Pass 0, per water texel: one step of the wave equation. R is the height
  // now, G the height a step ago. A stick drags through it; stones drop in.
  var FS_SIM = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D uState; uniform vec2 uSize; uniform float uPx, uDamp;",
    "uniform vec4 uStick; uniform vec2 uStickF; uniform vec4 uDrop[" + DROPS + "]; uniform vec4 uIsland[" + ISLANDS + "];",
    "uniform vec4 uKW[" + KOI_MAX + "]; uniform vec4 uKWF, uKWR; uniform vec4 uPad[" + PAD_MAX + "];",
    "out vec4 o;",
    "float at(ivec2 c){ return texelFetch(uState, clamp(c, ivec2(0), ivec2(uSize) - 1), 0).r; }",
    "float seg(vec2 p, vec2 a, vec2 b){ vec2 ab = b - a; float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0); return length(p - a - ab * t); }",
    "void main(){",
    "  ivec2 c = ivec2(gl_FragCoord.xy);",
    "  vec2 s = texelFetch(uState, c, 0).rg;",
    "  float n = at(c + ivec2(1, 0)) + at(c - ivec2(1, 0)) + at(c + ivec2(0, 1)) + at(c - ivec2(0, 1));",
    "  float h = (n * 0.5 - s.g) * uDamp;",
    // where this texel is, in CSS px from the top left
    "  vec2 p = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) * uPx;",
    "  if (uStickF.x > 0.0) { float d = seg(p, uStick.xy, uStick.zw); h -= uStickF.x * exp(-d * d / (2.0 * uStickF.y * uStickF.y)); }",
    "  for (int i = 0; i < " + DROPS + "; i++) {",
    "    vec4 q = uDrop[i]; if (q.w == 0.0) continue;",
    "    vec2 e = p - q.xy; h -= q.w * exp(-dot(e, e) / (2.0 * q.z * q.z));",
    "  }",
    // each fish pushes the water aside along the front of its body
    "  for (int i = 0; i < " + KOI_MAX + "; i++) {",
    "    if (uKWF[i] <= 0.0) continue;",
    "    float d = seg(p, uKW[i].xy, uKW[i].zw); h -= uKWF[i] * exp(-d * d / (2.0 * uKWR[i] * uKWR[i]));",
    "  }",
    // the cards on the page are islands: the water is held still inside them,
    // so waves reflect off their edges and wrap around them
    "  for (int i = 0; i < " + ISLANDS + "; i++) {",
    "    vec4 b = uIsland[i]; if (b.z <= b.x) continue;",
    "    if (p.x > b.x && p.x < b.z && p.y > b.y && p.y < b.w) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }",
    "  }",
    // a lily pad lies flat on the water and stills it: ripples bend round it
    "  for (int i = 0; i < " + PAD_MAX + "; i++) { vec4 q = uPad[i]; if (q.z > 0.0 && length(p - q.xy) < q.z * 0.85) h *= 0.9; }",
    "  o = vec4(clamp(h, -4.0, 4.0), s.r, 0.0, 1.0);",
    "}"
  ].join("\n");

  // Pass 1, per cell: which glyph, how bright, how copper, how moss.
  var FS_FIELD = [
    "#version 300 es",
    "precision highp float;",
    "uniform vec2 uGrid; uniform vec2 uCell; uniform vec2 uView;",
    "uniform float uTime, uScroll, uCalm, uWater, uPx, uCaustic, uRefract;",
    "uniform sampler2D uSim; uniform vec2 uSimSize;",
    "uniform vec2 uKS[" + KOI_MAX * KSEG + "]; uniform vec4 uKI[" + KOI_MAX + "], uKB[" + KOI_MAX + "], uKF[" + KOI_MAX + "], uKA[" + KOI_MAX + "], uKE[" + KOI_MAX + "];",
    "uniform int uKN; uniform vec4 uFood[" + FOOD_MAX + "]; uniform vec4 uPad[" + PAD_MAX + "], uPad2[" + PAD_MAX + "];",
    "out vec4 o;",
    "float hash2(vec2 v){ return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453); }",
    "float vn(vec2 x){ vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);",
    "  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y); }",
    // a stroke glyph that runs along direction t
    "float stroke(vec2 t){ float a = atan(t.y, t.x); if (a < 0.0) a += 3.14159265; return a < 0.39 || a > 2.75 ? 4.0 : a < 1.18 ? 13.0 : a < 1.96 ? 11.0 : 12.0; }",
    // half-width of a koi body along its length (s: 0 nose, 0.8 where the tail fin starts)
    "float kw(float s){ return s < 0.22 ? 0.42 + 0.58 * sin(s / 0.22 * 1.5708) : mix(1.0, 0.2, pow(clamp((s - 0.22) / 0.58, 0.0, 1.0), 1.25)); }",
    // nearest point on fish k's spine: distance, s, side; dir is the spine's direction there
    "vec3 spine(int k, vec2 p, out vec2 dir){",
    "  float best = 1e9, s = 0.0, side = 1.0; vec2 bd = vec2(1.0, 0.0);",
    "  for (int i = 0; i < " + (KSEG - 1) + "; i++) {",
    "    vec2 a = uKS[k * " + KSEG + " + i], ab = uKS[k * " + KSEG + " + i + 1] - a;",
    "    float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);",
    "    vec2 e = p - a - ab * t; float d = dot(e, e);",
    "    if (d < best) { best = d; s = (float(i) + t) / " + (KSEG - 1) + ".0; side = ab.x * e.y - ab.y * e.x < 0.0 ? -1.0 : 1.0; bd = ab; }",
    "  }",
    "  dir = bd / max(length(bd), 1e-4);",
    "  return vec3(sqrt(best), s, side);",
    "}",
    "float segd(vec2 p, vec2 a, vec2 b, out float t){ vec2 ab = b - a; t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0); return length(p - a - ab * t); }",
    "float H(vec2 p){ vec2 t = p / uPx; return texture(uSim, vec2(t.x / uSimSize.x, 1.0 - t.y / uSimSize.y)).r; }",
    // light on the pool floor: the bright web that waves focus onto the
    // bottom of a pool (an iterated warp; after the well-known water-caustic
    // shaders)
    "float caustic(vec2 q){",
    "  vec2 p = mod(q / uCaustic * 6.2831853, 6.2831853) - 250.0; vec2 i = p;",
    "  float c = 1.0, inten = 0.005;",
    "  for (int n = 0; n < 4; n++) {",
    "    float t = uTime * 0.32 * (1.0 - 3.5 / float(n + 1));",
    "    i = p + vec2(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));",
    "    c += 1.0 / length(vec2(p.x / (sin(i.x + t) / inten), p.y / (cos(i.y + t) / inten)));",
    "  }",
    "  c /= 4.0; c = 1.17 - pow(c, 1.4);",
    "  return clamp(pow(abs(c), 7.0), 0.0, 1.0);",
    "}",
    "void main(){",
    "  vec2 cell = vec2(gl_FragCoord.x - 0.5, uGrid.y - 0.5 - (gl_FragCoord.y - 0.5));",
    "  vec2 p = (cell + 0.5) * uCell;",
    // the surface: height, slope and curvature from the simulation
    "  vec2 grad = vec2(0.0); float lap = 0.0, hgt = 0.0;",
    "  if (uWater > 0.5) {",
    "    float e = uPx;",
    "    float hl = H(p - vec2(e, 0.0)), hr = H(p + vec2(e, 0.0)), hu = H(p - vec2(0.0, e)), hd = H(p + vec2(0.0, e));",
    "    hgt = H(p);",
    "    grad = vec2(hr - hl, hd - hu) / (2.0 * e);",
    "    lap = (hl + hr + hu + hd - 4.0 * hgt);",
    "  }",
    "  vec2 slope = grad * uPx;",  // height change per texel
    "  vec3 nrm = normalize(vec3(-slope * 3.0, 1.0));",
    // the koi, seen through the moving surface
    "  vec2 pk = p + nrm.xy * 18.0;",
    "  float kg = 0.0, kI = 0.0, kPatch = 0.0, shade = 0.0, halo = 0.0;",
    "  for (int k = 0; k < " + KOI_MAX + "; k++) {",
    "    if (k >= uKN) break;",
    "    vec4 bx = uKB[k];",
    "    if (pk.x < bx.x || pk.x > bx.z || pk.y < bx.y || pk.y > bx.w) continue;",
    "    vec4 inf = uKI[k], aux = uKA[k]; float L = inf.x, w = inf.y;",
    // its shadow on the floor, below and to the right
    "    vec2 sd; vec3 sh = spine(k, pk - vec2(w * 0.7, w * 0.95), sd);",
    "    if (sh.y < 0.8 && sh.x < kw(sh.y) * w) shade = max(shade, aux.z);",
    "    vec2 dir; vec3 sp = spine(k, pk, dir);",
    "    float d = sp.x, s = sp.y, lat = sp.z * d, gg = 0.0, ii = 0.0, pt = 0.0;",
    "    if (s < 0.8) {",
    "      float hw = kw(s) * w;",
    "      if (d < hw + 8.0) halo = max(halo, aux.z);",   // a band of still, empty water round the body
    "      if (d < hw) {",
    "        float r = d / hw, z = sqrt(max(1.0 - r * r, 0.0));",
    "        gg = r > 0.84 ? 6.0 : 7.0 + floor(clamp(z * 1.2 - 0.2, 0.0, 0.999) * 3.0);", // + at the rim, * # % toward the back
    "        ii = 0.55 + 0.45 * z;",
    "        float n = vn(vec2(s * 5.0, lat / w * 1.4) + inf.z) * 0.65 + vn(vec2(s * 11.0, lat / w * 3.0) + inf.z * 1.7) * 0.35;",
    "        if (inf.w < 0.5) pt = smoothstep(0.5, 0.56, n) * step(0.05, s);",
    "        else if (inf.w < 1.5) pt = step(length(vec2((s - 0.13) * L, lat)), w * 0.6);",
    "        else pt = s < 0.12 ? 1.0 : 0.85;",
    "      }",
    "    } else {",
    "      float u = (s - 0.8) / 0.2;",
    "      float fw = w * (0.22 + 0.95 * smoothstep(0.0, 1.0, u)) * (0.88 + 0.12 * sin(uTime * 5.0 + lat * 0.25 + inf.z));",
    "      bool fork = u > 0.62 && d / fw < (u - 0.62) / 0.38 * 0.7;",
    "      if (d < fw + 6.0 && !fork) halo = max(halo, aux.z * 0.8);",
    "      if (d < fw && !fork) {",
    "        float ra = lat / fw * 0.7; vec2 rd = vec2(dir.x * cos(ra) - dir.y * sin(ra), dir.x * sin(ra) + dir.y * cos(ra));",
    "        gg = hash2(cell + floor(uTime * 3.0)) > 0.4 ? stroke(rd) : 3.0;",
    "        ii = 0.5 - u * 0.15;",
    "        pt = inf.w > 1.5 ? 0.75 : inf.w < 0.5 ? 0.3 : 0.0;",
    "      }",
    "    }",
    "    if (gg == 0.0) {",
    "      vec4 fb = uKF[k]; vec2 fd = fb.zw;",
    "      for (int j = 0; j < 2; j++) {",
    "        float side = j == 0 ? -1.0 : 1.0; vec2 nn = vec2(-fd.y, fd.x) * side;",
    "        float ang = 0.75 + aux.x * 0.55; vec2 dirF = fd * cos(ang) + nn * sin(ang);",
    "        vec2 base = fb.xy + nn * w * 0.8; float t;",
    "        float dd = segd(pk, base, base + dirF * w * 1.25, t);",
    "        if (dd < w * 0.34 * (1.0 - t * 0.55)) { gg = stroke(dirF); ii = 0.5; pt = inf.w > 1.5 ? 0.7 : 0.0; }",
    "      }",
    "    }",
    "    vec4 e = uKE[k]; vec2 hc = uCell * 0.5;",
    "    if (gg > 0.0 && ((abs(pk.x - e.x) < hc.x && abs(pk.y - e.y) < hc.y) || (abs(pk.x - e.z) < hc.x && abs(pk.y - e.w) < hc.y))) { gg = 15.0; pt = 0.0; ii = 1.0; }",
    "    if (gg > 0.0) { kg = gg; kI = ii * aux.z; kPatch = pt; break; }",
    "  }",
    // the floor, seen through the surface: refraction moves it
    "  vec2 q = p + nrm.xy * uRefract * 0.06 + vec2(0.0, uScroll);",
    // two layers, the second turned and scaled, so the pattern never tiles
    "  vec2 q2 = mat2(0.8, -0.6, 0.6, 0.8) * q * 1.41 + vec2(173.0, 61.0);",
    "  float floorLit = max(caustic(q), caustic(q2) * 0.8);",
    // waves focus light where the surface curves up, and spread it where it
    // curves down
    "  float focus = clamp(-lap * 3.0, -0.6, 1.0);",
    "  float I = floorLit * 0.85 * (1.0 + focus) + max(focus, 0.0) * 0.5;",
    "  I *= 1.0 - 0.7 * shade;",
    "  float dust = step(0.988, hash2(cell)) * 0.12;",
    "  I = max(I, dust);",
    // the sun on the surface: a glint where it faces the light
    "  vec3 L = normalize(vec3(-0.45, -0.55, 0.7)); vec3 hv = normalize(L + vec3(0.0, 0.0, 1.0));",
    "  float spec = pow(max(dot(nrm, hv), 0.0), 60.0) * smoothstep(0.02, 0.12, length(slope));",
    "  float energy = clamp(length(slope) * 4.0, 0.0, 1.0);",
    "  I = clamp(max(I, energy * 0.95) + spec * 0.9, 0.0, 1.0);",
    // calm in the reading column, full strength at the edges
    "  float cx = abs(p.x - uView.x * 0.5) / max(uView.x * 0.5, 1.0);",
    "  float calm = mix(uCalm, 1.0, smoothstep(0.32, 0.86, cx));",
    "  calm = mix(calm, 1.0, clamp(energy * 1.5 + spec, 0.0, 1.0) * 0.32);", // ripples show, gently, under the reading column too
    // glyph: strokes along the wave crests where the water moves, the
    // intensity ramp for light on the floor
    "  float g = 0.0;",
    "  if (I > 0.04) {",
    "    float ramp = 1.0 + floor(clamp(I, 0.0, 0.999) * 7.0);",
    "    g = ramp;",
    "    if (energy > 0.18) {",
    "      vec2 t = vec2(-grad.y, grad.x);",
    "      float ang = atan(t.y, t.x); if (ang < 0.0) ang += 3.14159265;",
    "      g = ang < 0.39 || ang > 2.75 ? 4.0 : ang < 1.18 ? 13.0 : ang < 1.96 ? 11.0 : 12.0;",
    "      if (energy < 0.35 && hash2(cell + floor(uTime * 3.0)) > 0.7) g = 14.0;",
    "    }",
    "    if (spec > 0.45) g = hash2(cell + floor(uTime * 8.0)) > 0.5 ? 7.0 : 6.0;", // a glint: * or +, twinkling
    "  }",
    "  o = vec4(g / 255.0, I * calm, clamp(spec * 1.4, 0.0, 1.0), clamp(energy * 0.9, 0.0, 1.0));",
    // a fish under this cell (unless the sun glints off the surface above
    // it); glyph + 32 marks it, b carries how copper it is
    "  if (kg == 0.0 && halo > 0.5 && spec < 0.45) o = vec4(0.0);",
    "  if (kg > 0.0 && spec < 0.45) {",
    "    float calmK = mix(min(1.0, uCalm + 0.25), 1.0, smoothstep(0.32, 0.86, cx));",
    "    o = vec4((kg + 32.0) / 255.0, clamp(kI * calmK * (0.82 + 0.35 * floorLit), 0.0, 1.0), kPatch, 0.0);",
    "  }",
    // lily pads on the surface, over the fish: a disc with a notch cut to the
    // centre, veins from the middle, a band of clear water round the rim; the
    // waves rock them. b picks the colour: 0 leaf, .5 petal, 1 stamen
    "  for (int i = 0; i < " + PAD_MAX + "; i++) {",
    "    vec4 pd = uPad[i]; if (pd.z <= 0.0) continue;",
    "    vec2 q = p + nrm.xy * 7.0 - pd.xy; float d = length(q);",
    "    if (d > pd.z + 8.0) continue;",
    "    vec4 p2 = uPad2[i];",
    "    float a = mod(atan(q.y, q.x) - pd.w + 3.14159265, 6.2831853) - 3.14159265;",
    "    if (abs(a) < p2.x && d > pd.z * 0.08) continue;",           // the notch: open water
    "    if (d > pd.z) { if (spec < 0.45) o = vec4(0.0); continue; }",   // clear water round the rim
    "    vec2 rd = q / max(d, 1e-3); float gg, b = 0.0, I = 0.5;",
    "    if (d > pd.z - 4.5) { gg = stroke(vec2(-rd.y, rd.x)); I = 1.0; }",
    "    else {",
    "      float va = mod(a + 0.3927, 0.7854) - 0.3927;",
    "      if (abs(va) * d < 2.4 && d > 5.0) { gg = stroke(rd); I = 0.55; }",
    "      else { gg = hash2(floor(cell * 0.5) + pd.xy) > 0.4 ? 5.0 : 6.0; I = 0.78; }",
    "    }",
    "    if (p2.y > 0.5) {",
    "      float rl = pd.z * 0.66, pa = atan(q.y, q.x) + p2.w * 0.3;",
    "      float petal = rl * (0.48 + 0.52 * abs(cos(pa * 3.0)));",
    "      if (d < rl * 0.24) { gg = d < rl * 0.11 ? 10.0 : 7.0; b = 1.0; I = 1.0; }",
    "      else if (d < petal) { gg = d > petal - 4.0 ? stroke(vec2(-rd.y, rd.x)) : stroke(rd); b = 0.5; I = 0.9; }",
    "    }",
    "    o = vec4((gg + 64.0) / 255.0, I * p2.z, b, 0.0);",
    "  }",
    // food floats on the surface, over everything
    "  for (int i = 0; i < " + FOOD_MAX + "; i++) {",
    "    vec4 fd = uFood[i]; if (fd.w <= 0.0) continue;",
    "    if (abs(p.x - fd.x) < uCell.x * 0.5 && abs(p.y - fd.y) < uCell.y * 0.5) o = vec4((32.0 + (fd.z < 3.5 ? 16.0 : 2.0)) / 255.0, fd.w, 1.0, 0.0);",
    "  }",
    "}"
  ].join("\n");

  // Pass 2, per pixel: the cell's glyph from the atlas, in its colour.
  var FS_BLIT = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D uField, uAtlas;",
    "uniform vec2 uCellPx; uniform float uRows, uAlpha, uNight;",
    "uniform vec3 uInk, uCopper, uMoss, uKoi; uniform float uH, uKoiA, uPadA; uniform vec3 uPadC;",
    "out vec4 o;",
    "void main(){",
    "  vec2 px = vec2(gl_FragCoord.x, uH - gl_FragCoord.y);",
    "  vec2 cell = floor(px / uCellPx);",
    "  vec4 f = texelFetch(uField, ivec2(cell.x, uRows - 1.0 - cell.y), 0);",
    "  float g = floor(f.r * 255.0 + 0.5);",
    "  bool pad = g > 63.5; if (pad) g -= 64.0;",
    "  bool fish = !pad && g > 31.5; if (fish) g -= 32.0;",
    "  if (g < 0.5 || f.g < 0.01) { o = vec4(0.0); return; }",
    "  vec2 inCell = px - cell * uCellPx;",
    "  float a = texelFetch(uAtlas, ivec2(int(g) * int(uCellPx.x) + int(inCell.x), int(inCell.y)), 0).a;",
    "  if (pad) { float K = min(a * f.g * uPadA, 0.92); o = vec4((f.b > 0.75 ? uKoi : f.b > 0.25 ? uInk : uPadC) * K, K); return; }",
    "  if (fish) { float K = min(a * f.g * uKoiA * mix(0.8, 1.0, f.b), 0.92); o = vec4(mix(uInk, uKoi, f.b) * K, K); return; }",
    "  vec3 c = mix(mix(uInk, uMoss, f.a * 0.75), uCopper, clamp(f.b * 1.2, 0.0, 1.0));",
    "  float A = a * f.g * uAlpha * (1.0 + f.b * (uNight > 0.5 ? 0.5 : 1.4) + f.a * 0.35);",
    "  A = min(A, 0.95);",
    "  o = vec4(c * A, A);",
    "}"
  ].join("\n");

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function program(fs, names) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    var u = {};
    names.forEach(function (n) { u[n] = gl.getUniformLocation(p, n); });
    return { p: p, u: u };
  }

  function setupGL() {
    gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false, powerPreference: "low-power" });
    if (!gl) return false;
    progField = program(FS_FIELD, ["uGrid", "uCell", "uView", "uTime", "uScroll", "uCalm", "uWater", "uPx", "uCaustic", "uRefract", "uSim", "uSimSize", "uKS", "uKI", "uKB", "uKF", "uKA", "uKE", "uKN", "uFood", "uPad", "uPad2"]);
    // the water needs float render targets; without them, caustics only
    water = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    if (water) progSim = program(FS_SIM, ["uState", "uSize", "uPx", "uDamp", "uStick", "uStickF", "uDrop", "uIsland", "uKW", "uKWF", "uKWR", "uPad"]);
    for (var k = 0; k < 2; k++) { simTex[k] = gl.createTexture(); simFbo[k] = gl.createFramebuffer(); }
    progBlit = program(FS_BLIT, ["uField", "uAtlas", "uCellPx", "uRows", "uAlpha", "uNight", "uInk", "uCopper", "uMoss", "uH", "uKoi", "uKoiA", "uPadA", "uPadC"]);
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    fieldTex = gl.createTexture();
    fieldFbo = gl.createFramebuffer();
    atlasTex = gl.createTexture();
    canvas.addEventListener("webglcontextlost", function (e) { e.preventDefault(); fail(); });
    return true;
  }
  function texParams() {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /* ---- layout ------------------------------------------------------------ */
  function layout() {
    W = innerWidth; H = innerHeight;
    small = W < 768 || !canHover;
    dpr = Math.min(devicePixelRatio || 1, small ? DPR_MAX_SMALL : DPR_MAX);
    var f = small ? FONT_PX_SMALL : FONT_PX;
    // whole device pixels per cell, so atlas and grid line up exactly
    var pw = Math.max(4, Math.round(f * 0.6 * dpr)), ph = Math.max(6, Math.round(f * 1.2 * dpr));
    cw = pw / dpr; ch = ph / dpr;
    cols = Math.ceil(W / cw); rows = Math.ceil(H / ch);
    canvas.width = cols * pw; canvas.height = rows * ph;
    canvas.style.width = cols * cw + "px"; canvas.style.height = rows * ch + "px";
    applyTheme();
    var atlas = buildAtlas();
    if (gl) {
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      texParams();
      gl.bindTexture(gl.TEXTURE_2D, fieldTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      texParams();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fieldFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fieldTex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("fbo");
      // the water: square texels about one glyph wide (zeroed: still water)
      simPx = small ? 8 : Math.max(5, cw);
      sw = Math.ceil(W / simPx) + 1; sh = Math.ceil(H / simPx) + 1;
      for (var k = 0; k < 2; k++) {
        gl.bindTexture(gl.TEXTURE_2D, simTex[k]);
        if (water) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, sw, sh, 0, gl.RGBA, gl.HALF_FLOAT, null);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (water) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, simFbo[k]);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, simTex[k], 0);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { water = false; k = -1; continue; }
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } else {
      V.atlas = atlas;
    }
    if (gl && pads.length !== (W < 768 ? 3 : W < 1200 ? 4 : 6)) spawnPads();
    if (gl && koi.length !== (W < 768 ? 2 : 3)) spawnKoi();
    else if (gl) { for (var ki = 0; ki < koi.length; ki++) { koi[ki].x = Math.min(Math.max(koi[ki].x, 0), W); koi[ki].y = Math.min(Math.max(koi[ki].y, 0), H); } packKoi(); }
    render(true);
  }

  /* ---- one frame --------------------------------------------------------- */
  function render(still, steps) {
    if (gl) return renderGL(still ? 0 : steps);
    return render2d();
  }

  // one step of the water; the stick and the stones go in on the first
  function simStep(first) {
    var P = progSim.u, nxt = 1 - simCur;
    gl.bindFramebuffer(gl.FRAMEBUFFER, simFbo[nxt]);
    gl.viewport(0, 0, sw, sh);
    gl.useProgram(progSim.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, simTex[simCur]); gl.uniform1i(P.uState, 0);
    gl.uniform2f(P.uSize, sw, sh);
    gl.uniform1f(P.uPx, simPx);
    gl.uniform1f(P.uDamp, DAMP);
    gl.uniform4f(P.uStick, stick.ax, stick.ay, stick.bx, stick.by);
    gl.uniform2f(P.uStickF, first ? stick.f : 0, STICK_R);
    if (!first) drops.fill(0);
    gl.uniform4fv(P.uDrop, drops);
    gl.uniform4fv(P.uIsland, islands);
    gl.uniform4fv(P.uKW, kWake);
    gl.uniform4fv(P.uKWF, first ? kWakeF : ZERO4);
    gl.uniform4fv(P.uKWR, kWakeR);
    gl.uniform4fv(P.uPad, padU);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    simCur = nxt;
  }

  function renderGL(steps) {
    gl.bindVertexArray(vao);
    gl.disable(gl.BLEND);
    if (water && steps) {
      for (var s = 0; s < steps; s++) simStep(s === 0);
      drops.fill(0); nDrops = 0; stick.f = 0;
    }
    // pass 1
    gl.bindFramebuffer(gl.FRAMEBUFFER, fieldFbo);
    gl.viewport(0, 0, cols, rows);
    gl.disable(gl.BLEND);
    var P = progField.u;
    gl.useProgram(progField.p);
    gl.uniform2f(P.uGrid, cols, rows);
    gl.uniform2f(P.uCell, cw, ch);
    gl.uniform2f(P.uView, W, H);
    gl.uniform1f(P.uTime, tSim);
    gl.uniform1f(P.uScroll, scroll * SCROLL_PARALLAX);
    gl.uniform1f(P.uCalm, (W < 1024 ? 0.7 : CENTER_CALM) * (night ? 0.72 : 1)); // glyphs glow brighter at night
    gl.uniform1f(P.uWater, water ? 1 : 0);
    gl.uniform1f(P.uPx, simPx);
    gl.uniform1f(P.uCaustic, small ? CAUSTIC * 0.8 : CAUSTIC);
    gl.uniform1f(P.uRefract, REFRACT);
    gl.uniform2f(P.uSimSize, water ? sw : 1, water ? sh : 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, simTex[simCur]); gl.uniform1i(P.uSim, 0);
    gl.uniform2fv(P.uKS, kSpine);
    gl.uniform4fv(P.uKI, kInfo); gl.uniform4fv(P.uKB, kBox); gl.uniform4fv(P.uKF, kFin);
    gl.uniform4fv(P.uKA, kAux); gl.uniform4fv(P.uKE, kEye);
    gl.uniform1i(P.uKN, koi.length);
    gl.uniform4fv(P.uFood, foodU);
    gl.uniform4fv(P.uPad, padU); gl.uniform4fv(P.uPad2, padU2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // pass 2
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    var B = progBlit.u;
    gl.useProgram(progBlit.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fieldTex); gl.uniform1i(B.uField, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.uniform1i(B.uAtlas, 1);
    gl.uniform2f(B.uCellPx, Math.round(cw * dpr), Math.round(ch * dpr));
    gl.uniform1f(B.uRows, rows);
    gl.uniform1f(B.uH, canvas.height);
    gl.uniform1f(B.uAlpha, alphaMax);
    gl.uniform1f(B.uNight, night ? 1 : 0);
    gl.uniform3f(B.uInk, ink[0] / 255, ink[1] / 255, ink[2] / 255);
    gl.uniform3f(B.uCopper, copper[0] / 255, copper[1] / 255, copper[2] / 255);
    gl.uniform3f(B.uMoss, moss[0] / 255, moss[1] / 255, moss[2] / 255);
    gl.uniform3f(B.uKoi, koiTint[0] / 255, koiTint[1] / 255, koiTint[2] / 255);
    gl.uniform1f(B.uKoiA, koiA);
    gl.uniform1f(B.uPadA, padA);
    gl.uniform3f(B.uPadC, padTint[0] / 255, padTint[1] / 255, padTint[2] / 255);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // No WebGL2: the same field, computed in JS, as one still frame.
  function render2d() {
    var x = ctx2d, a = V.atlas, pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, canvas.width, canvas.height);
    var tint = document.createElement("canvas");
    tint.width = a.width; tint.height = a.height;
    var tx = tint.getContext("2d");
    tx.drawImage(a, 0, 0);
    tx.globalCompositeOperation = "source-in";
    tx.fillStyle = "rgb(" + ink.join(",") + ")";
    tx.fillRect(0, 0, tint.width, tint.height);
    var ca = Math.cos(ANGLE), sa = Math.sin(ANGLE);
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var px = (c + 0.5) * cw, py = (r + 0.5) * ch;
        var al = px * ca + py * sa, ac = -px * sa + py * ca;
        var ph2 = ac / LANE + 0.55 * Math.sin(al * 0.0046 + ac * 0.0019) + 0.9 * Math.sin(ac * 0.0016 + al * 0.0011);
        var f = Math.abs((ph2 - Math.floor(ph2)) - 0.5);
        var core = 1 - Math.min(1, Math.max(0, (0.5 - f - 0.05) / 0.15));
        var lane = Math.floor(ph2 + 0.5), h = (Math.sin(lane * 127.1) * 43758.5453) % 1;
        h = h < 0 ? h + 1 : h;
        var pulse = Math.pow(0.5 + 0.5 * Math.sin(6.2832 * (al / (160 + 260 * h) + h)), 2.2);
        var I = core * (0.12 + 0.88 * pulse);
        if (I < 0.05) continue;
        var calm = W >= 1024 ? CENTER_CALM + (1 - CENTER_CALM) * Math.min(1, Math.max(0, (Math.abs(px - W / 2) / (W / 2) - 0.32) / 0.54)) : 0.7;
        var g = I > 0.5 ? 12 : 1 + Math.floor(Math.min(I, 0.99) * 6);
        x.globalAlpha = Math.min(0.95, I * alphaMax * calm);
        x.drawImage(tint, g * pw, 0, pw, ph, c * pw, r * ph, pw, ph);
      }
    }
    x.globalAlpha = 1;
  }

  /* ---- koi ---------------------------------------------------------------- */
  // kohaku (copper patches), tancho (a copper crown), ogon (all copper)
  var KOI_STYLE = [0, 1, 2, 0];
  function wrapA(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
  function kwJS(s) { return s < 0.22 ? 0.42 + 0.58 * Math.sin(s / 0.22 * 1.5708) : 1 + (0.2 - 1) * Math.pow(Math.min(1, (s - 0.22) / 0.58), 1.25); }

  function spawnKoi() {
    var n = W < 768 ? 2 : 3, lens = W < 768 ? [176, 140] : W < 1200 ? [250, 210, 176] : [300, 250, 210];
    koi = [];
    for (var i = 0; i < n; i++) {
      var L = lens[i], a = Math.random() * Math.PI * 2;
      // spread across the width, away from the very middle where the text is
      var x = W * ((i + 0.5) / n) + (Math.random() - 0.5) * W * 0.15, y = H * (0.2 + 0.6 * Math.random());
      var f = { L: L, w: L * 0.1, x: x, y: y, a: a, wander: a, v: 30, phase: Math.random() * 6.3,
        seed: Math.random() * 90, style: KOI_STYLE[i], startle: 0, flee: 0, fade: reduce ? 1 : 0, moved: 0, pts: [] };
      for (var j = 0; j < KOI_CHAIN; j++) f.pts.push([x - Math.cos(a) * j * L / (KOI_CHAIN - 1), y - Math.sin(a) * j * L / (KOI_CHAIN - 1)]);
      koi.push(f);
    }
    // a few seconds of swimming, so they start out curved and spread
    for (var k = 0; k < 240; k++) stepKoi(1 / 60, true);
    packKoi();
  }

  function stepKoi(dt, quiet) {
    clock += dt;
    var nearFood = null;
    for (var fi = food.length - 1; fi >= 0; fi--) {
      food[fi].age += dt;
      if (food[fi].age > FOOD_LIFE) food.splice(fi, 1);
    }
    for (var i = 0; i < koi.length; i++) {
      var f = koi[i], hx = f.x, hy = f.y;
      // wander: a slow drift of the preferred heading
      f.wander += (Math.sin(clock * 0.31 + f.seed) * 0.6 + (Math.random() - 0.5) * 2.4) * dt;
      var dx = Math.cos(f.wander), dy = Math.sin(f.wander);
      var vT = 26 + f.L * 0.05, turn = 1.3;
      // stay in the pool: a soft push back once the head nears an edge
      var M = Math.min(170, W * 0.16), push = 0;
      if (hx < M) { dx += (M - hx) / M * 3; push = 1; }
      if (hx > W - M) { dx -= (hx - W + M) / M * 3; push = 1; }
      if (hy < M) { dy += (M - hy) / M * 3; push = 1; }
      if (hy > H - M) { dy -= (hy - H + M) / M * 3; push = 1; }
      // keep off the cards: steer out of any card the head is about to enter
      for (var c = 0; c < ISLANDS; c++) {
        var bx = islands[c * 4], by = islands[c * 4 + 1], bz = islands[c * 4 + 2], bw = islands[c * 4 + 3];
        if (bz <= bx || (bz - bx) * (bw - by) > W * H * 0.35) continue;
        var pad = 26;
        if (hx > bx - pad && hx < bz + pad && hy > by - pad && hy < bw + pad) {
          var l = hx - bx + pad, r = bz + pad - hx, t = hy - by + pad, b = bw + pad - hy, mn = Math.min(l, r, t, b);
          if (mn === l) dx -= 2.5; else if (mn === r) dx += 2.5; else if (mn === t) dy -= 2.5; else dy += 2.5;
          push = 1;
        }
      }
      // keep apart
      for (var o = 0; o < koi.length; o++) {
        if (o === i) continue;
        var ex = hx - koi[o].x, ey = hy - koi[o].y, ed = Math.hypot(ex, ey), R = (f.L + koi[o].L) * 0.42;
        if (ed < R && ed > 0.1) { dx += ex / ed * (R - ed) / R * 2; dy += ey / ed * (R - ed) / R * 2; }
      }
      // food first; otherwise a cursor that has rested a moment is worth a look
      var best = null, bd = 640;
      for (var q = 0; q < food.length; q++) {
        var fd = Math.hypot(food[q].x - hx, food[q].y - hy);
        if (fd < bd) { bd = fd; best = food[q]; }
      }
      if (best) {
        dx += (best.x - hx) / bd * 4.5; dy += (best.y - hy) / bd * 4.5; vT *= 1.9; turn = 2.6;
        if (bd < Math.max(10, f.w * 0.9)) {
          food.splice(food.indexOf(best), 1);
          if (!quiet) drop(hx, hy, 0.32, 7); // a gulp
        }
      } else if (canHover && m.on > 0.5 && pStill > 0.6) {
        var px = m.x - hx, py = m.y - hy, pd = Math.hypot(px, py);
        if (pd < 280 && pd > 1) {
          if (pd > f.L * 0.45) { dx += px / pd * 2.6; dy += py / pd * 2.6; vT *= 0.8; }
          else { dx += -py / pd * 2; dy += px / pd * 2; vT *= 0.55; } // circle round it, nosing in
        }
      }
      // a fast cursor close by: scatter
      if (canHover && pSpeed > 900 && Math.hypot(m.x - hx, m.y - hy) < 150) { f.startle = 0.7; f.flee = Math.atan2(hy - m.y, hx - m.x); }
      if (f.startle > 0) {
        f.startle -= dt;
        dx += Math.cos(f.flee) * 7; dy += Math.sin(f.flee) * 7; vT *= 3.4; turn = 5.5;
      }
      // once steering takes over, the drift forgets where it was heading
      var want = Math.atan2(dy, dx);
      if (push) f.wander += wrapA(want - f.wander) * Math.min(1, dt * 1.5);
      // a koi turns in an arc, never on the spot (unless it is startled)
      if (f.startle <= 0) turn = Math.min(turn, Math.max(0.3, f.v / (0.28 * f.L)));
      var da = wrapA(want - f.a), tm = turn * dt;
      f.a = wrapA(f.a + Math.max(-tm, Math.min(tm, da)));
      f.v += (vT - f.v) * (1 - Math.exp(-dt * (f.startle > 0 ? 6 : 1.6)));
      // swim in kicks: a little faster on each beat of the tail
      var sp = f.v * (0.82 + 0.36 * Math.max(0, Math.sin(f.phase)));
      f.phase += dt * (2.6 + f.v * 0.07);
      f.x += Math.cos(f.a) * sp * dt; f.y += Math.sin(f.a) * sp * dt;
      f.moved = sp;
      // the body follows the head, link by link
      var seg = f.L / (KOI_CHAIN - 1);
      f.pts[0][0] = f.x; f.pts[0][1] = f.y;
      for (var j = 1; j < KOI_CHAIN; j++) {
        var a0 = f.pts[j - 1], p1 = f.pts[j], lx = p1[0] - a0[0], ly = p1[1] - a0[1], ll = Math.hypot(lx, ly) || 1;
        p1[0] = a0[0] + lx / ll * seg; p1[1] = a0[1] + ly / ll * seg;
      }
      if (f.fade < 1) f.fade = Math.min(1, f.fade + dt / 1.6);
    }
  }

  // what the shaders need: the spine with the swimming wave on it, a box,
  // the pectoral fins, the eyes, the wake
  var tmpS = new Float32Array(KSEG * 2);
  function packKoi() {
    kInfo.fill(0); kBox.fill(0); kWakeF.fill(0); foodU.fill(0);
    for (var i = 0; i < koi.length; i++) {
      var f = koi[i], P = f.pts, last = KOI_CHAIN - 1;
      var amp = f.L * 0.055 * (0.45 + 0.55 * Math.min(1, f.v / 45));
      var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (var j = 0; j < KSEG; j++) {
        var s = j / (KSEG - 1), u = s * last, i0 = Math.min(last - 1, Math.floor(u)), t = u - i0;
        var ax = P[i0][0], ay = P[i0][1], bx = P[i0 + 1][0], by = P[i0 + 1][1];
        var x = ax + (bx - ax) * t, y = ay + (by - ay) * t, tx = bx - ax, ty = by - ay, tl = Math.hypot(tx, ty) || 1;
        var lat = amp * Math.pow(s, 1.4) * Math.sin(f.phase - s * 4.5);
        x += -ty / tl * lat; y += tx / tl * lat;
        tmpS[j * 2] = x; tmpS[j * 2 + 1] = y;
        kSpine[(i * KSEG + j) * 2] = x; kSpine[(i * KSEG + j) * 2 + 1] = y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      var padB = f.w * 2.3 + 8;
      kBox[i * 4] = x0 - padB; kBox[i * 4 + 1] = y0 - padB; kBox[i * 4 + 2] = x1 + padB + f.w * 0.7; kBox[i * 4 + 3] = y1 + padB + f.w;
      kInfo[i * 4] = f.L; kInfo[i * 4 + 1] = f.w; kInfo[i * 4 + 2] = f.seed; kInfo[i * 4 + 3] = f.style;
      // a point and direction along the drawn spine
      var at = function (s) {
        var u = s * (KSEG - 1), k = Math.min(KSEG - 2, Math.floor(u)), t = u - k;
        var ax = tmpS[k * 2], ay = tmpS[k * 2 + 1], bx = tmpS[k * 2 + 2], by = tmpS[k * 2 + 3], l = Math.hypot(bx - ax, by - ay) || 1;
        return [ax + (bx - ax) * t, ay + (by - ay) * t, (bx - ax) / l, (by - ay) / l];
      };
      var fin = at(0.24), eye = at(0.08), ew = kwJS(0.08) * f.w * 0.55;
      kFin[i * 4] = fin[0]; kFin[i * 4 + 1] = fin[1]; kFin[i * 4 + 2] = fin[2]; kFin[i * 4 + 3] = fin[3];
      kEye[i * 4] = eye[0] - eye[3] * ew; kEye[i * 4 + 1] = eye[1] + eye[2] * ew;
      kEye[i * 4 + 2] = eye[0] + eye[3] * ew; kEye[i * 4 + 3] = eye[1] - eye[2] * ew;
      // fins flare when the fish slows or turns, and paddle as it swims
      kAux[i * 4] = 0.5 + 0.5 * Math.sin(f.phase * 0.5 + 1.3) * (f.v < 30 ? 1 : 0.5);
      kAux[i * 4 + 2] = f.fade;
      // the wake: the front half of the body pushes the water, harder the faster it goes
      var mid = at(0.42);
      kWake[i * 4] = tmpS[0]; kWake[i * 4 + 1] = tmpS[1]; kWake[i * 4 + 2] = mid[0]; kWake[i * 4 + 3] = mid[1];
      kWakeF[i] = Math.min(0.1, f.moved * 0.0008) * f.fade;
      kWakeR[i] = f.w * 0.75;
    }
    for (var q = 0; q < food.length && q < FOOD_MAX; q++) {
      var fd = food[q];
      foodU[q * 4] = fd.x; foodU[q * 4 + 1] = fd.y; foodU[q * 4 + 2] = fd.age;
      foodU[q * 4 + 3] = Math.min(1, fd.age * 4) * (1 - Math.max(0, (fd.age - FOOD_LIFE + 2) / 2)) * 0.95;
    }
  }

  /* ---- lily pads ---------------------------------------------------------- */
  function spawnPads() {
    var n = W < 768 ? 3 : W < 1200 ? 4 : 6;
    // the page column is 1280 wide with 32px of padding: the pads stay in
    // what is left either side of it, sized to fit; on a narrow screen there
    // is no margin, so they are small and go anywhere
    var margin = Math.max(0, (W - 1280) / 2) + (W >= 640 ? 32 : 20), wide = margin > 70;
    pads = []; padSoft = wide ? 1 : 0.55; // with no margin they drift over text: keep them faint
    for (var i = 0; i < n; i++) {
      var right = i % 2 === 1;
      var hx = wide ? (right ? W - margin / 2 : margin / 2) + (Math.random() - 0.5) * margin * 0.15 : W * (0.1 + Math.random() * 0.8);
      var r = wide ? Math.min(28 + Math.random() * 22, margin * 0.44) : W < 768 ? 15 + Math.random() * 9 : 20 + Math.random() * 10;
      pads.push({ x: hx, y: H * ((i + 0.5) / n) + (Math.random() - 0.5) * 60, hx: hx, r: r, rot: Math.random() * 6.3,
        spin: (Math.random() - 0.5) * 0.06, notch: 0.26 + Math.random() * 0.14, vx: 0, vy: 0, seed: Math.random() * 50,
        lotus: (i === 0 && n > 3) || (i === 3 && n > 5) ? 1 : 0, fade: reduce ? 1 : 0 });
    }
    packPads();
  }
  function stepPads(dt) {
    for (var i = 0; i < pads.length; i++) {
      var q = pads[i];
      // a slow drift, and a pull back toward its own stretch of margin
      q.vx += (Math.sin(clock * 0.11 + q.seed) * 1.6 + (q.hx - q.x) * 0.05) * dt;
      q.vy += Math.cos(clock * 0.09 + q.seed * 1.7) * 1.8 * dt;
      // a fast cursor through the water shoves it
      if (canHover && m.on > 0.5 && pSpeed > 250) {
        var ex = q.x - m.x, ey = q.y - m.y, ed = Math.hypot(ex, ey);
        if (ed < q.r + 50 && ed > 1) { var k = Math.min(1, pSpeed / 2000) * 30 * dt; q.vx += ex / ed * k * 4; q.vy += ey / ed * k * 4; }
      }
      // a fish passing underneath bumps it
      for (var j = 0; j < koi.length; j++) {
        var f = koi[j], fx = q.x - f.x, fy = q.y - f.y, fd = Math.hypot(fx, fy);
        if (fd < q.r && fd > 1) { q.vx += Math.cos(f.a) * f.v * 0.02 * dt * 6; q.vy += Math.sin(f.a) * f.v * 0.02 * dt * 6; q.spin += (Math.random() - 0.5) * 0.02 * dt; }
      }
      var damp = Math.exp(-dt * 0.9);
      q.vx *= damp; q.vy *= damp; q.spin *= Math.exp(-dt * 0.05);
      q.x += q.vx * dt; q.y += q.vy * dt; q.rot += (q.spin + q.vx * 0.004) * dt;
      // off the top or bottom: it drifts back in from the other side
      if (q.y < -q.r - 30) q.y = H + q.r + 20; else if (q.y > H + q.r + 30) q.y = -q.r - 20;
      if (q.fade < 1) q.fade = Math.min(1, q.fade + dt / 2);
    }
  }
  function packPads() {
    padU.fill(0); padU2.fill(0);
    for (var i = 0; i < pads.length && i < PAD_MAX; i++) {
      var q = pads[i];
      padU[i * 4] = q.x; padU[i * 4 + 1] = q.y; padU[i * 4 + 2] = q.r; padU[i * 4 + 3] = q.rot;
      padU2[i * 4] = q.notch; padU2[i * 4 + 1] = q.lotus; padU2[i * 4 + 2] = q.fade * padSoft; padU2[i * 4 + 3] = clock;
    }
  }
  function pushPads(x, y, strength) {
    for (var i = 0; i < pads.length; i++) {
      var q = pads[i], ex = q.x - x, ey = q.y - y, ed = Math.hypot(ex, ey);
      if (ed < 220 && ed > 1) { var k = strength * 70 * (1 - ed / 220); q.vx += ex / ed * k; q.vy += ey / ed * k; q.spin += (Math.random() - 0.5) * strength * 0.4; }
    }
  }

  function scareKoi(x, y, r) {
    for (var i = 0; i < koi.length; i++) {
      var f = koi[i];
      if (Math.hypot(f.x - x, f.y - y) < r) { f.startle = 0.45; f.flee = Math.atan2(f.y - y, f.x - x); }
    }
  }
  function feed(x, y) {
    if (food.length >= FOOD_MAX) food.shift();
    food.push({ x: x, y: y, age: 0 });
  }
  function shiftKoi(dy) {
    for (var i = 0; i < koi.length; i++) {
      var f = koi[i];
      f.y += dy;
      for (var j = 0; j < KOI_CHAIN; j++) f.pts[j][1] += dy;
    }
    for (var q = 0; q < food.length; q++) food[q].y += dy;
  }

  /* ---- motion ------------------------------------------------------------ */
  function frame(now) {
    raf = 0;
    if (!running) return;
    var cap = 1000 / (small ? FPS_SMALL : FPS);
    if (now - last < cap - 2) { raf = requestAnimationFrame(frame); return; }
    var dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    // scroll stirs the floor's light a little faster; it settles back
    tSim += dt * (1 + Math.min(3, Math.abs(scrollVel) * 0.003));
    scrollVel *= Math.exp(-dt * 4);
    // the stick follows the pointer closely; its path this frame is a
    // segment, pushed into the water as hard as it moved
    var k = 1 - Math.exp(-dt * EASE);
    var px0 = m.x, py0 = m.y;
    m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k;
    m.on += (m.ton - m.on) * (1 - Math.exp(-dt * 6));
    var moved = Math.hypot(m.x - px0, m.y - py0);
    pSpeed = moved / dt;
    pStill = moved < 0.6 ? pStill + dt : 0;
    if (m.on > 0.05 && moved > 0.2 && moved < 400) {
      stick.ax = px0; stick.ay = py0; stick.bx = m.x; stick.by = m.y;
      stick.f = Math.min(0.9, moved * 0.045) * m.on;
    }
    // now and then a raindrop, so the water is never quite still
    rainClock -= dt;
    if (rainClock <= 0) {
      rainClock = (0.4 + Math.random() * 1.4) / RAIN;
      drop(Math.random() * W, Math.random() * H, 0.12 + Math.random() * 0.25, 6 + Math.random() * 5);
    }
    // where the cards are this frame (they move with the page as it scrolls);
    // the list of cards is looked up again every couple of seconds
    islandClock -= dt;
    if (islandClock <= 0) { islandClock = 2; islandEls = [].slice.call(document.querySelectorAll(ISLAND_SEL)); }
    islands.fill(0);
    for (var ii = 0, ni = 0; ii < islandEls.length && ni < ISLANDS; ii++) {
      var rc = islandEls[ii].getBoundingClientRect();
      if (rc.bottom < 0 || rc.top > H || rc.width < 8) continue;
      islands[ni * 4] = rc.left; islands[ni * 4 + 1] = rc.top; islands[ni * 4 + 2] = rc.right; islands[ni * 4 + 3] = rc.bottom;
      ni++;
    }
    // the water steps at a fixed rate, whatever the frame rate
    simAcc += dt * SIM_STEPS;
    var steps = Math.min(6, Math.floor(simAcc));
    simAcc -= steps;
    {
      stepKoi(dt, false);
      packKoi();
      stepPads(dt);
      packPads();
      for (var kq = 0; kq < 4; kq++) kWakeF[kq] *= Math.max(1, steps); // the wake goes in on the first step only
    }
    try { render(false, steps); } catch (e) { if (window.console) console.warn("currents:", e); fail(); return; }
    // the home page's readout
    frames++;
    if (hud && now - fpsClock > 1000) {
      fps = Math.round((frames * 1000) / (now - fpsClock));
      frames = 0; fpsClock = now;
      var rate = fps >= 30 ? " · " + fps + " fps" : ""; // a low number says more about the machine than the water
      hud.textContent = water
        ? "water · " + sw + "×" + sh + " wave grid · " + koi.length + " koi" + rate
        : "currents · " + (cols * rows).toLocaleString("en-US") + " cells" + rate;
    }
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (running || reduce || !gl) return;
    running = true;
    last = performance.now();
    fpsClock = last;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function onPointer(e) {
    if (!canHover || e.pointerType === "touch") return;
    m.tx = e.clientX; m.ty = e.clientY; m.ton = 1;
    if (m.on < 0.02) { m.x = m.tx; m.y = m.ty; }
  }
  function onLeave(e) { if (!e.relatedTarget) m.ton = 0; }
  function onScroll() {
    // The still frames (reduced motion, or the Canvas2D fallback, which never
    // uses scroll) stay put: no redraw per scroll event.
    if (reduce || !gl) return;
    var y = scrollY;
    shiftKoi(-(y - lastScrollY) * SCROLL_PARALLAX); // the fish are down on the floor with the light
    for (var pi = 0; pi < pads.length; pi++) pads[pi].y -= (y - lastScrollY) * PAD_PARALLAX; // the pads ride the surface, nearer
    scrollVel += y - lastScrollY;
    lastScrollY = y;
    scroll = y;
    if (!running) { try { render(true); } catch (e) { fail(); } }
  }
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { try { layout(); } catch (e) { fail(); } }, 150);
  }

  // a stone into the water at a viewport point
  function drop(x, y, strength, radius) {
    if (!gl || !water || reduce) return;
    var j = (nDrops < DROPS ? nDrops++ : DROPS - 1) * 4;
    drops[j] = x; drops[j + 1] = y; drops[j + 2] = radius || 12; drops[j + 3] = strength;
    pushPads(x, y, strength * 0.6); // the ring of waves nudges the pads
  }
  function ripple(x, y, strength) {
    var s = strength == null ? 1 : strength;
    drop(x, y, 1.2 * s, 10 + 10 * s);
    scareKoi(x, y, 160 * s);
  }
  function onDown(e) {
    // a click (or a tap) drops a stone where it lands
    drop(e.clientX, e.clientY, e.pointerType === "touch" ? 0.8 : 1.1, 14);
    if (!gl || reduce) return;
    scareKoi(e.clientX, e.clientY, 190);
    // on open water (not a link, a control or text you might be selecting
    // in code), the stone is a pellet of food
    var t = e.target;
    if (!(t && t.closest && t.closest("a, button, input, textarea, select, label, summary, [contenteditable], [role=button], pre, code, .panel, .island, .trace, .rule-grid"))) feed(e.clientX, e.clientY);
  }

  function init() {
    canvas = document.getElementById("universe");
    if (!canvas || !canvas.getContext) return;
    var mqReduce = matchMedia("(prefers-reduced-motion: reduce)");
    var mqHover = matchMedia("(hover: hover) and (pointer: fine)");
    reduce = mqReduce.matches;
    canHover = mqHover.matches && !reduce;
    hud = document.querySelector("[data-currents-hud]");
    if (!setupGL()) {
      ctx2d = canvas.getContext("2d");
      if (!ctx2d) return fail();
      if (hud) hud.textContent = "currents · still frame (canvas 2d)";
    }
    t0 = performance.now();
    tSim = reduce ? 42 : 0;
    scroll = lastScrollY = scrollY;
    layout();
    canvas.classList.add("on");
    if (reduce && hud) hud.textContent = "currents · still frame (reduced motion)";
    window.currents = { ripple: ripple };
    document.addEventListener("themechange", function () { try { applyTheme(); render(true); } catch (e) { fail(); } });
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("pointerout", onLeave, { passive: true });
    window.addEventListener("blur", function () { m.ton = 0; });
    document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else start(); });
    var onPref = function () {
      reduce = mqReduce.matches; canHover = mqHover.matches && !reduce;
      stop(); try { layout(); } catch (e) { fail(); return; } start();
    };
    if (mqReduce.addEventListener) { mqReduce.addEventListener("change", onPref); mqHover.addEventListener("change", onPref); }
    start();
  }

  function boot() {
    var run = function () { try { init(); } catch (e) { if (window.console) console.warn("currents:", e); fail(); } };
    var go = function () {
      var idle = function () { if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 900 }); else setTimeout(run, 120); };
      if (document.readyState === "complete") idle(); else window.addEventListener("load", idle, { once: true });
    };
    var fonts = document.fonts;
    if (!fonts || !fonts.load) return go();
    var done = false, once = function () { if (!done) { done = true; go(); } };
    setTimeout(once, 2000);
    fonts.load('400 11px "IBM Plex Mono"').then(function () { if (done && canvas) onResize(); else once(); }, once);
  }

  try { boot(); } catch (e) { fail(); }
})();
