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
  var GLYPHS = " .·:-=+*#%@|/\\~"; // 0 blank, 1-10 intensity ramp, 11 | 12 / 13 \ 14 ~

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
    // the cards on the page are islands: the water is held still inside them,
    // so waves reflect off their edges and wrap around them
    "  for (int i = 0; i < " + ISLANDS + "; i++) {",
    "    vec4 b = uIsland[i]; if (b.z <= b.x) continue;",
    "    if (p.x > b.x && p.x < b.z && p.y > b.y && p.y < b.w) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }",
    "  }",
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
    "out vec4 o;",
    "float hash2(vec2 v){ return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453); }",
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
    // the floor, seen through the surface: refraction moves it
    "  vec2 q = p + nrm.xy * uRefract * 0.06 + vec2(0.0, uScroll);",
    // two layers, the second turned and scaled, so the pattern never tiles
    "  vec2 q2 = mat2(0.8, -0.6, 0.6, 0.8) * q * 1.41 + vec2(173.0, 61.0);",
    "  float floorLit = max(caustic(q), caustic(q2) * 0.8);",
    // waves focus light where the surface curves up, and spread it where it
    // curves down
    "  float focus = clamp(-lap * 3.0, -0.6, 1.0);",
    "  float I = floorLit * 0.85 * (1.0 + focus) + max(focus, 0.0) * 0.5;",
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
    "}"
  ].join("\n");

  // Pass 2, per pixel: the cell's glyph from the atlas, in its colour.
  var FS_BLIT = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D uField, uAtlas;",
    "uniform vec2 uCellPx; uniform float uRows, uAlpha, uNight;",
    "uniform vec3 uInk, uCopper, uMoss; uniform float uH;",
    "out vec4 o;",
    "void main(){",
    "  vec2 px = vec2(gl_FragCoord.x, uH - gl_FragCoord.y);",
    "  vec2 cell = floor(px / uCellPx);",
    "  vec4 f = texelFetch(uField, ivec2(cell.x, uRows - 1.0 - cell.y), 0);",
    "  float g = floor(f.r * 255.0 + 0.5);",
    "  if (g < 0.5 || f.g < 0.01) { o = vec4(0.0); return; }",
    "  vec2 inCell = px - cell * uCellPx;",
    "  float a = texelFetch(uAtlas, ivec2(int(g) * int(uCellPx.x) + int(inCell.x), int(inCell.y)), 0).a;",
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
    progField = program(FS_FIELD, ["uGrid", "uCell", "uView", "uTime", "uScroll", "uCalm", "uWater", "uPx", "uCaustic", "uRefract", "uSim", "uSimSize"]);
    // the water needs float render targets; without them, caustics only
    water = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    if (water) progSim = program(FS_SIM, ["uState", "uSize", "uPx", "uDamp", "uStick", "uStickF", "uDrop", "uIsland"]);
    for (var k = 0; k < 2; k++) { simTex[k] = gl.createTexture(); simFbo[k] = gl.createFramebuffer(); }
    progBlit = program(FS_BLIT, ["uField", "uAtlas", "uCellPx", "uRows", "uAlpha", "uNight", "uInk", "uCopper", "uMoss", "uH"]);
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
    try { render(false, steps); } catch (e) { if (window.console) console.warn("currents:", e); fail(); return; }
    // the home page's readout
    frames++;
    if (hud && now - fpsClock > 1000) {
      fps = Math.round((frames * 1000) / (now - fpsClock));
      frames = 0; fpsClock = now;
      hud.textContent = water
        ? "water · " + sw + "×" + sh + " wave grid · " + fps + " fps"
        : "currents · " + (cols * rows).toLocaleString("en-US") + " cells · " + fps + " fps";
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
  }
  function ripple(x, y, strength) {
    var s = strength == null ? 1 : strength;
    drop(x, y, 1.2 * s, 10 + 10 * s);
  }
  function onDown(e) {
    // a click (or a tap) drops a stone where it lands
    drop(e.clientX, e.clientY, e.pointerType === "touch" ? 0.8 : 1.1, 14);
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
