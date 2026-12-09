/* illuminate.js: the first letter of an article as an illuminated initial.
   The letter is set in IBM Plex Serif on a hidden canvas, sampled into a
   grid of glyphs, and drawn the way a scribe would: ink for the body of the
   letter, copper leaf on the edges that face the light, a vine climbing the
   ground behind it, and a ruled frame with a rosette at each corner. It
   writes itself in when it scrolls into view, and a band of light runs
   across the leaf when the pointer passes over it.

   The real letter stays in the paragraph (hidden visually), so screen
   readers, copy and search see ordinary text. Reduced motion: drawn once,
   finished. Any error: the initial is removed and the paragraph is plain. */
(function () {
  "use strict";
  var COLS = 32, ROWS = 16;          // glyph grid (a cell is 1 wide by 2 tall)
  var LINES = 4, LINES_SMALL = 3;    // how many lines of text it spans
  var DECODE_MS = 1100, GLINT_MS = 1300;
  var NOISE = "#%*+=-:~/\\|@&";
  var root = document.documentElement;
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function color(name, fb) { return getComputedStyle(root).getPropertyValue(name).trim() || fb; }
  function hash(i) { var x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

  function init() {
    var prose = document.querySelector(".prose-article");
    if (!prose) return;
    var p = null;
    for (var i = 0; i < prose.children.length; i++) if (prose.children[i].tagName === "P") { p = prose.children[i]; break; }
    if (!p) return;
    var tn = p.firstChild;
    while (tn && tn.nodeType === 3 && !/\S/.test(tn.nodeValue)) tn = tn.nextSibling;
    if (!tn || tn.nodeType !== 3) return; // the paragraph opens with a link or code: leave it
    var m = /^(\s*)([A-Za-z])/.exec(tn.nodeValue);
    if (!m) return;
    var letter = m[2].toUpperCase();

    // the letter itself stays in the text, hidden from sight
    var rest = tn.splitText(m[1].length + 1);
    var sr = document.createElement("span");
    sr.className = "ill-sr";
    sr.textContent = tn.nodeValue.slice(m[1].length);
    tn.nodeValue = m[1];
    p.insertBefore(sr, rest);
    var box = document.createElement("span");
    box.className = "ill";
    box.setAttribute("aria-hidden", "true");
    var cv = document.createElement("canvas");
    box.appendChild(cv);
    p.insertBefore(box, p.firstChild);
    p.classList.add("ill-p");

    var ctx = cv.getContext("2d");
    var size = 0, cw = 0, ch = 0, dpr = 1, lowres = false, cells = [], ink, copper, leaf, moss, shadow, start = 0, glint = -1, raf = 0, shown = false;

    function measure() {
      var cs = getComputedStyle(p), lh = parseFloat(cs.lineHeight) || 30;
      var lines = innerWidth < 640 ? LINES_SMALL : LINES;
      size = Math.round(lh * lines - 8);
      dpr = Math.min(devicePixelRatio || 1, 2);
      // a standard-density screen can't draw 6px glyphs, so it gets a coarser
      // grid and the letter itself, faint, under the glyphs
      lowres = dpr < 1.5;
      COLS = lowres ? 24 : 32; ROWS = lowres ? 12 : 16;
      cw = size / COLS; ch = size / ROWS;
      cv.width = Math.round(size * dpr); cv.height = Math.round(size * dpr);
      box.style.width = size + "px"; box.style.height = size + "px";
      ink = color("--color-ink", "#14181c"); copper = color("--color-copper", "#8c5230"); moss = color("--color-accent", "#3f6b52");
      var night = /^#?0|^#1/.test(color("--color-paper", "#e9ecef"));
      leaf = night ? "#f0b98c" : "#b8692f";
      shadow = night ? "#6e4128" : ink; // the shadow side of the leaf
    }

    // what each cell holds: a glyph, a colour role and how strong it is
    function compose() {
      var S = 8, W = COLS * S, H = ROWS * S * 2;
      var off = document.createElement("canvas"); off.width = W; off.height = H;
      var o = off.getContext("2d", { willReadFrequently: true });
      // the letter, in the inner field
      o.fillStyle = "#000"; o.textAlign = "center"; o.textBaseline = "alphabetic";
      var fs = H * 0.98;
      o.font = '400 ' + fs + 'px "IBM Plex Serif", Georgia, serif';
      o.lineWidth = fs * 0.06; o.strokeStyle = "#000"; // a little weight, like a broad nib
      var mw = o.measureText(letter), bl = H * 0.5 + (mw.actualBoundingBoxAscent - mw.actualBoundingBoxDescent) / 2;
      o.fillText(letter, W * 0.5, bl); o.strokeText(letter, W * 0.5, bl);
      var L = o.getImageData(0, 0, W, H).data;
      // the vine: two tendrils that curl round the field, with leaves
      o.clearRect(0, 0, W, H);
      o.strokeStyle = "#000"; o.lineWidth = S * 0.7; o.lineCap = "round";
      function tendril(x0, y0, dir, turns, r0) {
        o.beginPath();
        for (var t = 0; t <= 1; t += 0.01) {
          var a = dir * t * turns * Math.PI * 2, r = r0 * (1 - t * 0.78);
          var x = x0 + Math.cos(a) * r, y = y0 + Math.sin(a) * r * 1.0;
          if (t === 0) o.moveTo(x, y); else o.lineTo(x, y);
        }
        o.stroke();
      }
      tendril(W * 0.22, H * 0.3, 1, 1.25, W * 0.17);
      tendril(W * 0.8, H * 0.72, -1, 1.25, W * 0.17);
      o.beginPath(); o.moveTo(W * 0.1, H * 0.92); o.bezierCurveTo(W * 0.35, H * 0.6, W * 0.65, H * 0.4, W * 0.9, H * 0.08); o.stroke();
      o.fillStyle = "#000";
      [[0.33, 0.62], [0.52, 0.47], [0.7, 0.27], [0.12, 0.18], [0.9, 0.85]].forEach(function (q, k) {
        o.save(); o.translate(W * q[0], H * q[1]); o.rotate(k * 1.3 + 0.4);
        o.beginPath(); o.ellipse(0, 0, S * 1.6, S * 0.8 * 2, 0, 0, Math.PI * 2); o.fill(); o.restore();
      });
      var V = o.getImageData(0, 0, W, H).data;
      function cov(D, cx, cy) { // mean coverage of one cell
        var s = 0, n = 0;
        for (var y = cy * S * 2; y < (cy + 1) * S * 2; y += 2) for (var x = cx * S; x < (cx + 1) * S; x += 2) { s += D[(y * W + x) * 4 + 3]; n++; }
        return s / n / 255;
      }
      var lc = [], vc = [];
      for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) { lc.push(cov(L, c, r)); vc.push(cov(V, c, r)); }
      function at(A, c, r) { return c < 0 || r < 0 || c >= COLS || r >= ROWS ? 0 : A[r * COLS + c]; }
      function stroke(gx, gy) { // a glyph running across the gradient
        var a = Math.atan2(gx, -gy); if (a < 0) a += Math.PI;
        return a < 0.39 || a > 2.75 ? "-" : a < 1.18 ? "\\" : a < 1.96 ? "|" : "/";
      }
      cells = [];
      for (var rr = 0; rr < ROWS; rr++) for (var cc = 0; cc < COLS; cc++) {
        var g = "", role = 0, a = 0, k = rr * COLS + cc;
        var edgeR = rr === 0 || rr === ROWS - 1, edgeC = cc === 0 || cc === COLS - 1;
        if (edgeR && edgeC) { g = "*"; role = 2; a = 1; }                        // rosettes
        else if (edgeR) { g = "-"; role = 2; a = 0.8; }                          // the ruled frame
        else if (edgeC) { g = "|"; role = 2; a = 0.8; }
        else {
          var l = lc[k];
          if (l > 0.12) {
            // light from the upper left: an edge facing it takes the leaf
            var gx = at(lc, cc + 1, rr) - at(lc, cc - 1, rr), gy = at(lc, cc, rr + 1) - at(lc, cc, rr - 1);
            var lit = gx * 0.7 + gy * 0.7; // coverage rising toward the lower right: the edge faces up-left
            // the letter is leaf; its shadow side (lower right) is ink
            if (l > 0.5) { g = l > 0.8 ? "@" : "%"; role = lit < -0.55 ? 4 : 2; a = 1; }
            else { g = l > 0.3 ? "#" : "+"; role = lit < -0.35 ? 4 : 2; a = 0.95; }
            if (lit > 0.42) role = 3; // the edge facing the light catches it
          } else if (vc[k] > 0.18) {
            var vx = at(vc, cc + 1, rr) - at(vc, cc - 1, rr), vy = at(vc, cc, rr + 1) - at(vc, cc, rr - 1);
            if (lc[k] > 0.02 || at(lc, cc - 1, rr) > 0.3 || at(lc, cc + 1, rr) > 0.3) { cells.push({ g: "", t: 0 }); continue; } // a clear margin round the letter
            g = vc[k] > 0.7 ? "&" : Math.abs(vx) + Math.abs(vy) < 0.15 ? "~" : stroke(vx, vy); role = 1; a = 0.5;
          } else if (hash(k) > 0.84 && at(lc, cc - 1, rr) < 0.1 && at(lc, cc + 1, rr) < 0.1) { g = "·"; role = 2; a = 0.35; } // the gilded ground, worn
        }
        cells.push({ g: g, role: role, a: a, t: (cc + rr * 2) / (COLS + ROWS * 2) * 0.7 + hash(k + 7) * 0.3 });
      }
    }

    function draw(now) {
      var el = shown ? now - start : 0, busy = false;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.font = "400 " + (ch * 0.86).toFixed(2) + 'px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      if (lowres) { // the faint letter underneath
        var fz = size * 0.98;
        ctx.font = '400 ' + fz.toFixed(1) + 'px "IBM Plex Serif", Georgia, serif';
        var m = ctx.measureText(letter);
        ctx.textBaseline = "alphabetic";
        ctx.globalAlpha = 0.2 * (reduce ? 1 : Math.min(1, el / DECODE_MS));
        ctx.fillStyle = copper;
        ctx.fillText(letter, size / 2, size / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
        ctx.globalAlpha = 1; ctx.textBaseline = "middle";
        ctx.font = "400 " + (ch * 0.86).toFixed(2) + 'px "IBM Plex Mono", ui-monospace, monospace';
      }
      var gp = glint >= 0 ? (now - glint) / GLINT_MS : -1;
      if (gp > 1) { glint = -1; gp = -1; }
      for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) {
        var cell = cells[r * COLS + c];
        if (!cell.g) continue;
        var g = cell.g, a = cell.a, col = cell.role === 4 ? shadow : cell.role === 3 ? leaf : cell.role === 2 ? copper : cell.role === 1 ? moss : ink;
        if (!reduce) {
          var p0 = el / DECODE_MS - cell.t * 0.75;
          if (p0 < 0) continue;                                 // not written yet
          if (p0 < 0.25) { g = NOISE[(Math.random() * NOISE.length) | 0]; a *= 0.6; busy = true; }
        }
        if (gp >= 0) { // the band of light across the leaf
          var band = (c / COLS + r / ROWS) * 0.5 - (gp * 1.6 - 0.3);
          if (Math.abs(band) < 0.09 && cell.role !== 1) { col = leaf; a = 1; if (cell.role === 0 && g !== "@") g = "%"; }
          busy = true;
        }
        ctx.globalAlpha = a;
        ctx.fillStyle = col;
        ctx.fillText(g, c * cw + cw / 2, r * ch + ch / 2 + 0.5);
      }
      ctx.globalAlpha = 1;
      if (!reduce && (busy || el < DECODE_MS * 1.1)) raf = requestAnimationFrame(draw); else raf = 0;
    }
    function kick() { if (!raf) raf = requestAnimationFrame(draw); }
    function redraw() { measure(); compose(); kick(); }

    redraw();
    if (reduce || !("IntersectionObserver" in window)) { shown = true; start = -1e9; kick(); }
    else {
      var io = new IntersectionObserver(function (es) {
        if (!es[0].isIntersecting) return;
        io.disconnect(); shown = true; start = performance.now();
        setTimeout(function () { glint = performance.now(); kick(); }, DECODE_MS + 150);
        kick();
      }, { threshold: 0.6 });
      io.observe(box);
    }
    box.addEventListener("pointerenter", function () { if (!reduce && glint < 0 && shown) { glint = performance.now(); kick(); } });
    document.addEventListener("themechange", function () { try { redraw(); } catch (e) { fail(); } });
    var rt = 0;
    addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { try { redraw(); } catch (e) { fail(); } }, 150); }, { passive: true });

    function fail() {
      if (box.parentNode) box.parentNode.removeChild(box);
      sr.className = ""; p.classList.remove("ill-p");
    }
  }

  function boot() {
    var go = function () { try { init(); } catch (e) { if (window.console) console.warn("illuminate:", e); } };
    var f = document.fonts;
    if (f && f.load) Promise.all([f.load('400 100px "IBM Plex Serif"'), f.load('400 11px "IBM Plex Mono"')]).then(go, go);
    else go();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
