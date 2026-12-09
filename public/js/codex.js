/* codex.js: the agent loop as a page from a Renaissance notebook.
   An SVG drawn in code so every line can wobble like a pen stroke: a
   compass-drawn loop with its construction lines, eight stations around
   it, two meshed gears at the centre (the model and its tools), notes in
   the margin with leader lines, and one note in mirror script, as
   Leonardo wrote his, that turns round when you point at it.

   A copper token walks the loop. It follows the agent trace beside it
   step by step (the trace announces each step with a "tracestep" event);
   when the trace is idle it walks the same run on its own. Reduced
   motion: the drawing is finished, nothing moves. */
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var STATIONS = [
    { k: "user", label: "request", num: "i" },
    { k: "plan", label: "plan", num: "ii" },
    { k: "call", label: "tool call", num: "iii" },
    { k: "bad", label: "schema check", num: "iv" },
    { k: "hold", label: "guardrail", num: "v" },
    { k: "human", label: "approval", num: "vi" },
    { k: "ok", label: "result", num: "vii" },
    { k: "eval", label: "eval", num: "viii" }
  ];
  // the replayed run, as station indices, with how long each step holds;
  // mirrors the trace: a read goes straight to its result, a malformed
  // call is sent back, the write waits at the guardrail for a person
  var RUN = [[0, 520], [1, 520], [2, 520], [6, 520], [2, 520], [3, 900], [2, 520], [3, 400], [4, 1500], [5, 520], [6, 520], [7, 1400]];
  // margin notes, for the stations on the right-hand side of the loop
  var NOTES = [
    { at: 2, text: ["the same call twice", "has one effect"] },
    { at: 3, text: ["a malformed call goes back", "to the model, as an error"] },
    { at: 4, text: ["every write stops here", "and waits for a person"] },
    { at: 5, text: ["every step lands in", "a trace you can replay"] }
  ];
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var seed = 11;
  function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  function el(name, attrs, parent) {
    var e = document.createElementNS(NS, name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  // a pen line through points: a little tremor, never quite straight
  function penPath(pts, wob) {
    var d = "";
    for (var i = 0; i < pts.length; i++) {
      var x = pts[i][0] + (rnd() - 0.5) * wob, y = pts[i][1] + (rnd() - 0.5) * wob;
      d += (i ? "L" : "M") + x.toFixed(1) + "," + y.toFixed(1);
    }
    return d;
  }
  function circlePts(cx, cy, r, a0, a1, n) {
    var p = [];
    for (var i = 0; i <= n; i++) { var a = a0 + (a1 - a0) * i / n; p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
    return p;
  }
  function stroke(g, pts, cls, wob, twice) {
    var p = el("path", { d: penPath(pts, wob), class: cls, pathLength: 1 }, g);
    if (twice) el("path", { d: penPath(pts, wob * 1.6), class: cls + " cx-ghost", pathLength: 1 }, g); // the pen went over it again
    return p;
  }
  // each gear is its own small SVG laid over the plate (same coordinates,
  // via its viewBox), so turning it is a compositor transform, not a
  // repaint of the whole drawing
  function gear(host, cx, cy, r, teeth, cls) {
    var pad = r * 1.3, box = el("svg", { viewBox: (cx - pad) + " " + (cy - pad) + " " + pad * 2 + " " + pad * 2, width: pad * 2, height: pad * 2, "aria-hidden": "true", class: "cx-svg cx-layer " + cls }, host);
    box.style.left = (cx - pad) + "px"; box.style.top = (cy - pad) + "px";
    var g = el("g", {}, box);
    var pts = [], n = teeth * 4;
    for (var i = 0; i <= n; i++) {
      var a = (i / n) * Math.PI * 2, q = i % 4, rr = q === 1 || q === 2 ? r + r * 0.16 : r;
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    var grp = el("g", { class: "cx-gear" }, g);
    stroke(grp, pts, "cx-ink", 0.5, true);
    stroke(grp, circlePts(cx, cy, r * 0.3, 0, Math.PI * 2.05, 24), "cx-ink", 0.4, false);
    for (var s = 0; s < 4; s++) { // spokes
      var a2 = s * Math.PI / 2 + 0.3;
      stroke(grp, [[cx + Math.cos(a2) * r * 0.3, cy + Math.sin(a2) * r * 0.3], [cx + Math.cos(a2) * r * 0.82, cy + Math.sin(a2) * r * 0.82]], "cx-ink cx-thin cx-fade", 0.5, false);
    }
    return box;
  }
  function text(g, x, y, str, cls, anchor) {
    var t = el("text", { x: x.toFixed(1), y: y.toFixed(1), class: cls, "text-anchor": anchor || "start" }, g);
    t.textContent = str;
    return t;
  }

  function build(fig) {
    var host = fig.querySelector("[data-codex-canvas]");
    var W = host.clientWidth, wide = W >= 760;
    var H = wide ? 440 : Math.round(W * 0.92 + 40);
    seed = 11;
    host.innerHTML = "";
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, "aria-hidden": "true", class: "cx-svg" }, host);
    var g = el("g", {}, svg);
    // the loop's geometry
    var R = wide ? 150 : Math.min(W * 0.24, 110), cx = wide ? Math.max(R + 120, (W - (120 + 2 * R + 96 + 280)) / 2 + 120 + R) : W / 2, cy = wide ? H / 2 + 6 : R + 50;
    if (!wide) H = cy + R + 60, svg.setAttribute("viewBox", "0 0 " + W + " " + H), svg.setAttribute("height", H);

    // plate title
    text(g, 0, 18, wide ? "Plate I. The agent loop" : "Plate I", "cx-title");
    text(g, W, 18, "fig. 1", "cx-fig", "end");

    // construction: the compass circle beyond the loop, the cross through
    // its centre, ticks every fifteen degrees
    var con = el("g", { class: "cx-con" }, g);
    stroke(con, circlePts(cx, cy, R + 22, -0.2, Math.PI * 2 - 0.5, 72), "cx-construct", 0.6, false);
    stroke(con, [[cx - R - 44, cy], [cx + R + 44, cy]], "cx-construct", 0.4, false);
    stroke(con, [[cx, cy - R - 40], [cx, cy + R + 40]], "cx-construct", 0.4, false);
    for (var t = 0; t < 24; t++) {
      var ta = t * Math.PI / 12, l = t % 6 === 0 ? 9 : 5;
      stroke(con, [[cx + Math.cos(ta) * (R + 22), cy + Math.sin(ta) * (R + 22)], [cx + Math.cos(ta) * (R + 22 + l), cy + Math.sin(ta) * (R + 22 + l)]], "cx-construct cx-fade", 0.3, false);
    }
    el("circle", { cx: cx, cy: cy, r: 2, class: "cx-pin" }, con);

    // the loop itself, drawn in one sweep, with arrows along it
    var loop = el("g", { class: "cx-loop" }, g);
    stroke(loop, circlePts(cx, cy, R, -Math.PI + 0.06, Math.PI + 0.02, 120), "cx-ink cx-heavy", 0.9, true);
    // the run starts on the left and climbs clockwise, so the stations the
    // notes talk about (call, schema, guardrail, approval) face the notes
    var stA = function (i) { return -Math.PI + i * (Math.PI * 2 / STATIONS.length); };
    for (var ai = 0; ai < STATIONS.length; ai++) {
      var am = stA(ai) + Math.PI / STATIONS.length, ax = cx + Math.cos(am) * R, ay = cy + Math.sin(am) * R;
      var tx = -Math.sin(am), ty = Math.cos(am), nx = Math.cos(am), ny = Math.sin(am);
      stroke(loop, [[ax - tx * 6 + nx * 4.5, ay - ty * 6 + ny * 4.5], [ax, ay], [ax - tx * 6 - nx * 4.5, ay - ty * 6 - ny * 4.5]], "cx-ink cx-fade", 0.4, false);
    }
    // the schema check sends a bad call back: a small return arc inside the loop
    var a2 = stA(2), a3 = stA(3);
    stroke(loop, circlePts(cx, cy, R - 20, a3 - 0.05, a2 + 0.12, 16), "cx-ink cx-thin cx-dash", 0.5, false);

    // the gears at the heart of it: the model, and the tools it turns
    var gr = R * 0.34, gs = R * 0.2;
    var gBig = gear(host, cx - gs * 0.55, cy + 2, gr, 14, "cx-gear-a");
    var gSmall = gear(host, cx - gs * 0.55 + gr + gs * 1.05, cy - gs * 0.5, gs, 9, "cx-gear-b");
    text(g, cx - gs * 0.55, cy + gr + 24, "model", "cx-note-sm", "middle");
    text(g, cx - gs * 0.55 + gr + gs * 1.05, wide ? cy - gs * 1.75 - 6 : cy + gs * 0.9 + 16, "tools", "cx-note-sm", "middle");

    // stations
    var nodes = [];
    STATIONS.forEach(function (s, i) {
      var a = stA(i), x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R;
      var grp = el("g", { class: "cx-node" }, g);
      stroke(grp, circlePts(x, y, 7.5, a, a + Math.PI * 2.1, 20), "cx-ink", 0.6, false);
      var dot = el("circle", { cx: x, cy: y, r: 3.4, class: "cx-dot" }, grp);
      var lx = x + Math.cos(a) * 18, ly = y + Math.sin(a) * 18 + 4;
      var anchor = Math.abs(Math.cos(a)) < 0.3 ? "middle" : Math.cos(a) > 0 ? "start" : "end";
      if (Math.abs(Math.cos(a)) < 0.3) ly += Math.sin(a) > 0 ? 10 : -4;
      var lab = text(grp, lx, ly, s.label, "cx-label", anchor);
      text(grp, x - Math.cos(a) * 20, y - Math.sin(a) * 20 + 3.5, s.num, "cx-num", "middle");
      nodes.push({ g: grp, dot: dot, lab: lab, x: x, y: y, a: a });
    });

    // margin notes with leader lines (wide layout only)
    if (wide) {
      var nx0 = cx + R + 96, colW = W - nx0, prevY = 20;
      NOTES.forEach(function (n, i) {
        // level with its station where there is room, never crowding the one above
        var y = Math.min(H - 120, Math.max(prevY + 64, nodes[n.at].y - 6)), x = nx0 + (i % 2) * Math.min(28, colW * 0.06);
        prevY = y;
        var grp = el("g", { class: "cx-anno" }, g);
        text(grp, x, y, n.text[0], "cx-note");
        text(grp, x, y + 20, n.text[1], "cx-note");
        var st = nodes[n.at], ex = st.x + Math.cos(st.a) * 11, ey = st.y + Math.sin(st.a) * 11;
        var mx = (x - 10 + ex) / 2, my = (y + 4 + ey) / 2 - 18;
        var pts = [];
        for (var q = 0; q <= 16; q++) { var u = q / 16, v = 1 - u; pts.push([v * v * (x - 10) + 2 * v * u * mx + u * u * ex, v * v * (y + 4) + 2 * v * u * my + u * u * ey]); }
        stroke(grp, pts, "cx-ink cx-thin", 0.5, false);
        el("circle", { cx: ex, cy: ey, r: 1.8, class: "cx-pin" }, grp);
      });
      // the mirror note: Leonardo wrote his notes backwards
      var mg = el("g", { class: "cx-mirror", tabindex: "0" }, g);
      var mt = text(mg, nx0, H - 34, "a retry can charge someone twice", "cx-note cx-note-m");
      mg.style.transformOrigin = (nx0 + 110) + "px " + (H - 38) + "px";
      text(g, nx0, H - 12, "(written backwards, as he did; point at it)", "cx-cap");
      mt.setAttribute("textLength", Math.min(232, colW - 10)); mt.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }

    // the token
    // the token is an HTML element moved by transform, for the same reason
    var token = document.createElement("span"); token.className = "cx-tok"; token.setAttribute("aria-hidden", "true");
    var halo = document.createElement("span"); halo.className = "cx-halo"; token.appendChild(halo);
    host.appendChild(token);
    return { svg: svg, nodes: nodes, token: token, halo: halo, cx: cx, cy: cy, R: R, gears: [gBig, gSmall], stA: stA };
  }

  function init() {
    var fig = document.querySelector("[data-codex]");
    if (!fig) return;
    var D = build(fig), shown = false, cur = 0, ang = D.stA(0), target = ang, raf = 0, last = 0, idle = 0, step = 0, hold = 0, waiting = false;

    function move(x, y) { D.token.style.transform = "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px)"; }
    function setStation(i, isHold) {
      D.nodes.forEach(function (n, j) { n.g.classList.toggle("on", j === i); });
      waiting = !!isHold;
      D.halo.classList.toggle("wait", waiting);
      var t = D.stA(i);
      // forward round the loop, except a rejected call, which goes back
      if (i === 2 && cur === 3) target = ang - ((ang - t) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      else target = ang + ((t - ang) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      cur = i;
    }
    function frame(now) {
      raf = 0;
      var dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now;
      ang += (target - ang) * (1 - Math.exp(-dt * 7));
      var x = D.cx + Math.cos(ang) * D.R, y = D.cy + Math.sin(ang) * D.R;
      move(x, y);
      // on its own when the trace is quiet
      idle += dt;
      if (idle > 3) {
        hold -= dt * 1000;
        if (hold <= 0) { var s = RUN[step % RUN.length]; setStation(s[0], s[0] === 4); hold = s[1] * 1.15; step++; if (step % RUN.length === 0) hold += 1800; }
      }
      if (shown) raf = requestAnimationFrame(frame);
    }
    // the trace beside it drives the token while it plays
    var kindTo = { user: 0, plan: 1, call: 2, bad: 3, hold: 4, eval: 7 };
    document.addEventListener("tracestep", function (e) {
      if (reduce) return;
      var k = e.detail, i = kindTo[k];
      idle = 0; step = 0; hold = 0;
      if (k === "ok") { if (cur === 4) i = 5; else i = 6; }
      if (i != null) setStation(i, k === "hold");
    });

    // the escapement: every tick both gears advance one tooth (14 and 9
    // teeth, so they stay meshed); between ticks nothing moves
    var tick = 0;
    setInterval(function () {
      if (reduce || !shown || document.hidden || !fig.classList.contains("drawn")) return;
      tick++;
      D.gears[0].style.transform = "rotate(" + (tick * 360 / 14).toFixed(2) + "deg)";
      D.gears[1].style.transform = "rotate(" + (-tick * 360 / 9).toFixed(2) + "deg)";
    }, 1800);
    function reveal() {
      fig.classList.add("drawn", "live");
      shown = true; idle = 3; // start walking right away
      if (!reduce) { last = performance.now(); raf = requestAnimationFrame(frame); }
    }
    if (reduce || !("IntersectionObserver" in window)) { fig.classList.add("drawn", "still"); setStation(4, false); move(D.nodes[4].x, D.nodes[4].y); }
    else {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (en) {
          if (en.isIntersecting && !fig.classList.contains("drawn")) reveal();
          else if (en.isIntersecting && !shown) { shown = true; last = performance.now(); if (!raf) raf = requestAnimationFrame(frame); }
          else if (!en.isIntersecting) shown = false;
          fig.classList.toggle("live", en.isIntersecting);
        });
      }, { threshold: 0.35 });
      io.observe(fig);
    }
    var rt = 0, lastW = fig.clientWidth;
    addEventListener("resize", function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        if (Math.abs(fig.clientWidth - lastW) < 8) return;
        lastW = fig.clientWidth; D = build(fig); setStation(cur, waiting); ang = target; tick = 0;
      }, 200);
    }, { passive: true });
  }

  try { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init(); }
  catch (e) { if (window.console) console.warn("codex:", e); }
})();
