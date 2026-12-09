// The Lunar playground: an editor that compiles as you type (in a worker),
// underlines errors, shows types on hover, completes names, shows the Lua it
// produced line for line, and runs it on Lua 5.4 in WebAssembly.
const { highlightLines } = require("./lunar-highlight");

const BASE = "/static/lunar";
const WORKER = "/static/framework/lunar-worker.js";
const SANDBOX = "/static/sandbox.html"; // runs programs at an opaque origin (js/sandbox.js)
const HANDLER_TIMEOUT_MS = 1500;
const RUN_WATCHDOG_MS = 8000;
const MAX_CONSOLE_LINES = 500;
const COMPILE_DELAY_MS = 150;
const HOVER_DELAY_MS = 280;
const KEY = "lunar-pg:";

const EXAMPLES = [
  { id: "tour", group: "Lunar", label: "A tour of Lunar", src: `${BASE}/examples/tour.lunar` },
  { id: "generics", group: "Lunar", label: "Generics and enums", src: `${BASE}/examples/generics.lunar` },
  { id: "type-errors", group: "Lunar", label: "Caught at compile time", src: `${BASE}/examples/type-errors.lunar` },
  { id: "agent", group: "Systems", label: "Agent tool loop", src: `${BASE}/examples/agent.lunar` },
  { id: "ledger", group: "Systems", label: "Double-entry ledger", src: `${BASE}/examples/ledger.lunar` },
  { id: "counter", group: "UI (runs in Preview)", label: "Counter, from /counter", src: `${BASE}/pages/counter.lunar` },
  { id: "todos", group: "UI (runs in Preview)", label: "Todo list, from /todos", src: `${BASE}/pages/todolist.lunar` },
];
const byId = Object.fromEntries(EXAMPLES.map((e) => [e.id, e]));

const fetchText = (url) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.text();
  });

// localStorage can throw (private mode, blocked storage): every access is guarded.
const store = {
  get(k) {
    try {
      return localStorage.getItem(KEY + k);
    } catch (e) {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(KEY + k, v);
    } catch (e) {}
  },
  del(k) {
    try {
      localStorage.removeItem(KEY + k);
    } catch (e) {}
  },
};

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtMs = (ms) => (ms < 10 ? ms.toFixed(1) : String(Math.round(ms)));

// ---- share links: the source, deflated, in the URL hash -------------------------
const b64url = {
  enc(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  dec(text) {
    const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  },
};
const MAX_SHARE_BYTES = 256 * 1024; // decoded source; a crafted link can't balloon past this
async function pipe(bytes, stream, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) {
      reader.cancel().catch(() => {});
      throw new Error("the shared program is too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
async function encodeShare(src) {
  const raw = new TextEncoder().encode(src);
  if (typeof CompressionStream === "undefined") return `src/${b64url.enc(raw)}`;
  return `code/${b64url.enc(await pipe(raw, new CompressionStream("deflate-raw")))}`;
}
// Errors a reader can act on; anything else the browser throws becomes
// "it is damaged" rather than a raw DOMException message.
class ShareError extends Error {}
async function decodeShare(hash) {
  if (!/^#(code|src)\//.test(hash)) return null;
  // chat apps often glue punctuation onto a pasted link: drop it
  const m = /^#(code|src)\/([A-Za-z0-9_-]+)$/.exec(hash.replace(/[).,;:!?'"\]>}]+$/, ""));
  if (!m) throw new ShareError("it looks cut off or altered");
  if (m[1] === "code" && typeof DecompressionStream === "undefined")
    throw new ShareError("this browser can't open compressed share links");
  try {
    const bytes = b64url.dec(m[2]);
    const raw = m[1] === "code" ? await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_SHARE_BYTES) : bytes;
    if (raw.length > MAX_SHARE_BYTES) throw new ShareError("the shared program is too large");
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch (e) {
    if (e instanceof ShareError || /too large/.test(String(e && e.message))) throw new ShareError(e.message.includes("too large") ? "the shared program is too large" : e.message);
    throw new ShareError("it is damaged");
  }
}

// ---- the compiler, behind a worker -----------------------------------------------
function compilerClient(onStatus) {
  let worker;
  try {
    worker = new Worker(WORKER);
  } catch (e) {
    onStatus({ failed: "this browser cannot start a Web Worker" });
    return null;
  }
  let seq = 0;
  const pending = new Map();
  worker.onmessage = ({ data }) => {
    if (data.ready || data.failed) return onStatus(data);
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
  };
  worker.onerror = (e) => onStatus({ failed: e.message || "the compiler worker failed to start" });
  const call = (msg) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...msg });
    });
  return {
    compile: (src, opts) => call({ op: "compile", src, opts }),
    hover: (src, offset) => call({ op: "hover", src, offset }),
    complete: (src, offset) => call({ op: "complete", src, offset }),
    signature: (src, offset) => call({ op: "signature", src, offset }),
  };
}

// ---- geometry of a monospace textarea ---------------------------------------------
// Columns are UTF-16 indices; the screen column expands tabs (tab-size 2).
const TAB = 2;
function visualCol(line, index) {
  let v = 0;
  for (let i = 0; i < index && i < line.length; i++) v = line[i] === "\t" ? v + TAB - (v % TAB) : v + 1;
  return v;
}
function indexAtVisual(line, col) {
  let v = 0;
  for (let i = 0; i < line.length; i++) {
    const next = line[i] === "\t" ? v + TAB - (v % TAB) : v + 1;
    if (col < (v + next) / 2) return i;
    v = next;
  }
  return line.length;
}
function lineStarts(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

async function playground(pg) {
  const manifest = await fetch("/static/lua/manifest.json").then((r) => r.json());
  const $ = (sel) => pg.querySelector(sel);
  const editor = $("[data-pg-editor]");
  const gutter = $("[data-pg-gutter]");
  const hl = $("[data-pg-hl]");
  const marks = $("[data-pg-marks]");
  const band = $("[data-pg-band]");
  const errBand = $("[data-pg-errband]");
  const linkBand = $("[data-pg-linkband]");
  const tip = $("[data-pg-tip]");
  const menu = $("[data-pg-complete]");
  const sigBox = $("[data-pg-sig]");
  const sandbox = $("#sandbox");
  const out = $("[data-pg-console]");
  const status = $("[data-pg-status]");
  const compileStatus = $("[data-pg-compiled]");
  const saved = $("[data-pg-saved]");
  const select = $("[data-pg-example]");
  const luaView = $("[data-pg-lua]");
  const luaGutter = $("[data-pg-lua-gutter]");
  const problemsList = $("[data-pg-problems]");
  const problemCount = $("[data-pg-problem-count]");
  const tabs = [...pg.querySelectorAll("[data-pg-tab]")];
  const panels = [...pg.querySelectorAll("[data-pg-panel]")];
  const targetButtons = [...pg.querySelectorAll("[data-pg-target]")];
  const shareButton = $("[data-pg-share]");

  const originals = {};
  let current = store.get("example");
  if (!byId[current]) current = "tour";
  let shared = null; // source from a share link, until the reader picks an example
  let target = store.get("target") === "lua53" ? "lua53" : "lua54";
  let running = false;
  let notice = ""; // shown once, after the first run clears the console

  // -- the run frame: programs run in a sandboxed iframe (allow-scripts only,
  // so an opaque origin), never in this page. Shared links carry code from
  // anyone; there it can't touch the site's cookies, storage or DOM.
  // Every run gets a new frame: whatever a program leaves behind (timers,
  // listeners, a navigation away) is thrown out with its frame, and never
  // sees the next program.
  let frame = null;
  let frameReadyP = null;
  const emptyNote = document.createElement("p");
  emptyNote.className = "pg-empty";
  emptyNote.hidden = true;
  function freshFrame() {
    const old = frame;
    frame = document.createElement("iframe");
    frame.className = "pg-frame";
    frame.title = "Program output (sandboxed)";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    if (old) {
      frame.style.height = old.style.height; // no jump while the new one loads
      frame.hidden = old.hidden;
    }
    let resolve;
    frameReadyP = new Promise((r) => (resolve = r));
    frame._ready = resolve;
    frame.src = SANDBOX;
    if (old) old.replaceWith(frame);
    else sandbox.replaceChildren(frame, emptyNote);
    return frameReadyP;
  }
  freshFrame();
  let runSeq = 0;
  let runCtx = null; // { id, lineMap, resolve }
  const theme = () =>
    document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  window.addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow) return; // only our frame, and treat it as untrusted
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") return frame._ready(true);
    if (m.type === "failed") return frame._ready(false);
    if (m.type === "height") {
      const h = Math.max(0, Math.min(4000, Number(m.h) || 0));
      frame.style.height = h + "px";
      return;
    }
    if (!runCtx || m.id !== runCtx.id) return;
    if (m.type === "log") log(String(m.text));
    else if (m.type === "error") {
      log(m.timeout ? `stopped: event handler ran longer than ${HANDLER_TIMEOUT_MS / 1000} s (possible infinite loop)` : runCtx.toLunar(String(m.text)), "err");
      renderGutter();
    } else if (m.type === "done" && runCtx.resolve) {
      const r = runCtx.resolve;
      runCtx.resolve = null;
      r(m);
    }
  });
  document.addEventListener("themechange", () => frame.contentWindow && frame.contentWindow.postMessage({ type: "theme", theme: theme() }, "*"));
  function showEmpty(text) {
    sandbox.classList.toggle("pg-sandbox-empty", !!text);
    emptyNote.hidden = !text;
    emptyNote.textContent = text || "";
    frame.hidden = !!text;
  }
  let last = null; // the newest compile result, for the text in `lastSrc`
  let lastSrc = null;
  let diags = [];
  let compilerReady = false;
  let compilerVersion = "";

  // Modules the examples may import, and the bridge's declarations, so the
  // checker knows h(), signal() and dom.* exactly as the site's build does.
  const [declarations, ...moduleTexts] = await Promise.all([
    fetchText(`${BASE}/${manifest.declarations}`),
    ...manifest.modules.map((m) => fetchText(`${BASE}/${m}`)),
  ]);
  const modules = Object.fromEntries(manifest.modules.map((m, i) => [m, moduleTexts[i]]));
  const options = (t) => ({ target: t, declarations, modules });

  // -- tabs
  function showTab(name) {
    tabs.forEach((t) => {
      const on = t.dataset.pgTab === name;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
    });
    panels.forEach((p) => (p.hidden = p.dataset.pgPanel !== name));
    if (name === "lua") renderLua();
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => showTab(t.dataset.pgTab));
    t.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      const next = tabs[(i + d + tabs.length) % tabs.length];
      next.focus();
      showTab(next.dataset.pgTab);
    });
  });
  const activeTab = () => (tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0]).dataset.pgTab;

  // -- console
  let lineCount = 0;
  function log(text, kind = "out") {
    if (lineCount >= MAX_CONSOLE_LINES) {
      if (lineCount === MAX_CONSOLE_LINES) {
        const t = document.createElement("div");
        t.className = "pg-line pg-info";
        t.textContent = `output truncated at ${MAX_CONSOLE_LINES} lines`;
        out.appendChild(t);
        lineCount++;
      }
      return;
    }
    lineCount++;
    const line = document.createElement("div");
    line.className = `pg-line pg-${kind}`;
    if (kind === "err") {
      const tag = document.createElement("span");
      tag.className = "pg-err-tag";
      tag.textContent = "error";
      line.append(tag, document.createTextNode(text));
    } else {
      line.textContent = text;
    }
    out.appendChild(line);
    out.scrollTop = out.scrollHeight;
  }
  function clearConsole() {
    out.replaceChildren();
    lineCount = 0;
  }

  // -- editor geometry
  let lineH = 22;
  let padTop = 18;
  let padLeft = 16;
  let charW = 7.5;
  function measure() {
    const cs = getComputedStyle(editor);
    lineH = parseFloat(cs.lineHeight) || 22;
    padTop = parseFloat(cs.paddingTop) || 0;
    padLeft = parseFloat(cs.paddingLeft) || 0;
    const probe = document.createElement("span");
    probe.textContent = "0".repeat(64);
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    hl.appendChild(probe);
    charW = probe.getBoundingClientRect().width / 64 || charW;
    probe.remove();
    for (const b of [band, errBand, linkBand]) b.style.height = `${lineH}px`;
  }
  // a UTF-16 offset in the editor -> its box, relative to the text's origin
  function offsetToXY(text, offset) {
    const starts = lineStarts(text);
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= offset) line++;
    const lineText = text.slice(starts[line], starts[line + 1] ?? text.length).replace(/\n$/, "");
    return { line, x: padLeft + visualCol(lineText, offset - starts[line]) * charW, y: padTop + line * lineH };
  }
  // a pointer position over the textarea -> a UTF-16 offset, or -1 past the text
  function pointToOffset(clientX, clientY) {
    const r = editor.getBoundingClientRect();
    const x = clientX - r.left + editor.scrollLeft - padLeft;
    const y = clientY - r.top + editor.scrollTop - padTop;
    const text = editor.value;
    const starts = lineStarts(text);
    const line = Math.floor(y / lineH);
    if (line < 0 || line >= starts.length || x < 0) return -1;
    const lineText = text.slice(starts[line], starts[line + 1] ?? text.length).replace(/\n$/, "");
    const col = x / charW;
    if (col > visualCol(lineText, lineText.length) + 0.5) return -1;
    return starts[line] + Math.min(indexAtVisual(lineText, Math.floor(col) + 0.5), lineText.length);
  }

  // -- painting: one <div> per line; only changed lines are replaced
  let painted = [];
  const lineTpl = document.createElement("template");
  function paint() {
    const next = highlightLines(editor.value);
    const prev = painted;
    const max = Math.min(prev.length, next.length);
    let head = 0;
    while (head < max && prev[head] === next[head]) head++;
    let tail = 0;
    while (tail < max - head && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    for (let i = prev.length - tail - 1; i >= head; i--) hl.children[i].remove();
    const fresh = next.slice(head, next.length - tail);
    if (fresh.length) {
      lineTpl.innerHTML = fresh.map((l) => `<div>${l}</div>`).join("");
      hl.insertBefore(lineTpl.content, hl.children[head] || null);
    }
    painted = next;
  }
  function caretLine() {
    const v = editor.value;
    const at = editor.selectionDirection === "backward" ? editor.selectionStart : editor.selectionEnd;
    let n = 0;
    for (let i = v.indexOf("\n"); i !== -1 && i < at; i = v.indexOf("\n", i + 1)) n++;
    return n;
  }
  let runtimeErrorLine = 0; // a run's error, mapped back to a Lunar line
  let linkedLine = 0; // the Lunar line a hovered Lua line came from
  function placeBands() {
    const y = padTop - editor.scrollTop;
    band.style.transform = `translateY(${y + caretLine() * lineH}px)`;
    errBand.hidden = !runtimeErrorLine;
    if (runtimeErrorLine) errBand.style.transform = `translateY(${y + (runtimeErrorLine - 1) * lineH}px)`;
    linkBand.hidden = !linkedLine;
    if (linkedLine) linkBand.style.transform = `translateY(${y + (linkedLine - 1) * lineH}px)`;
  }
  let bandFrame = 0;
  function queueBands() {
    if (!bandFrame)
      bandFrame = requestAnimationFrame(() => {
        bandFrame = 0;
        placeBands();
        linkLuaToCaret();
      });
  }
  function syncScroll() {
    const t = `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`;
    hl.style.transform = t;
    marks.style.transform = t;
    gutter.scrollTop = editor.scrollTop;
    hideTip();
    placeBands();
  }
  let gutterKey = "";
  function renderGutter() {
    let n = 1;
    for (let i = editor.value.indexOf("\n"); i !== -1; i = editor.value.indexOf("\n", i + 1)) n++;
    const bad = new Set(diags.filter((d) => d.severity === "error").map((d) => d.line));
    if (runtimeErrorLine) bad.add(runtimeErrorLine);
    const key = `${n}:${[...bad].join(",")}`;
    if (key === gutterKey) return placeBands();
    gutterKey = key;
    let html = "";
    for (let i = 1; i <= n; i++) html += bad.has(i) ? `<span class="pg-gutter-err">${i}</span>\n` : `${i}\n`;
    gutter.innerHTML = html;
    gutter.scrollTop = editor.scrollTop;
    placeBands();
  }
  // squiggles under each diagnostic's range (first line of it)
  function renderMarks() {
    const text = editor.value;
    const starts = lineStarts(text);
    let html = "";
    for (const d of diags) {
      const li = d.line - 1;
      if (li < 0 || li >= starts.length) continue;
      const lineText = text.slice(starts[li], starts[li + 1] ?? text.length).replace(/\n$/, "");
      const from = Math.min(d.column - 1, lineText.length);
      let to = d.endLine === d.line ? d.endColumn - 1 : lineText.length;
      if (to <= from) to = from + 1;
      const x0 = visualCol(lineText, from);
      const x1 = Math.max(visualCol(lineText, to), x0 + 1);
      html += `<span class="pg-squig pg-squig-${d.severity === "error" ? "err" : "warn"}" style="left:${padLeft + x0 * charW}px;top:${padTop + li * lineH + lineH - 5}px;width:${(x1 - x0) * charW}px"></span>`;
    }
    marks.innerHTML = html;
  }
  function setSource(text) {
    editor.value = text;
    editor.setSelectionRange(0, 0);
    editor.scrollTop = 0;
    editor.scrollLeft = 0;
    autoClosed = 0;
    diags = [];
    runtimeErrorLine = 0;
    marks.replaceChildren();
    paint();
    renderGutter();
    syncScroll();
  }
  function renderSaved() {
    if (shared !== null) {
      saved.textContent = "From a share link";
      saved.classList.add("text-copper");
      return;
    }
    const edited = editor.value !== originals[current];
    saved.textContent = edited ? "Edited · saved in this browser" : "Unmodified";
    saved.classList.toggle("text-copper", edited);
  }

  // -- compile as you type
  let compileTimer = 0;
  let compileSeq = 0;
  function scheduleCompile(delay = COMPILE_DELAY_MS) {
    clearTimeout(compileTimer);
    compileTimer = setTimeout(compileNow, delay);
  }
  async function compileNow() {
    if (!compiler || !compilerReady) return null;
    const src = editor.value;
    const seq = ++compileSeq;
    let res;
    try {
      res = await compiler.compile(src, options(target));
    } catch (e) {
      compileStatus.textContent = `compiler error: ${e.message}`;
      return null;
    }
    if (seq !== compileSeq || src !== editor.value) return res; // stale: a newer edit is on its way
    last = res;
    lastSrc = src;
    diags = res.diagnostics || [];
    renderMarks();
    renderGutter();
    renderProblems();
    const errors = diags.filter((d) => d.severity === "error").length;
    const warnings = diags.length - errors;
    compileStatus.innerHTML =
      `Lunar ${escapeHtml(res.version)} · ${res.target === "lua53" ? "Lua 5.3" : "Lua 5.4"} · compiled in ${fmtMs(res.ms)} ms · ` +
      (errors
        ? `<span class="text-copper">${errors} error${errors === 1 ? "" : "s"}</span>`
        : warnings
          ? `${warnings} warning${warnings === 1 ? "" : "s"}`
          : `<span class="text-accent">no errors</span>`);
    if (activeTab() === "lua") renderLua();
    return res;
  }

  // -- problems
  function renderProblems() {
    problemCount.textContent = diags.length ? String(diags.length) : "";
    problemCount.hidden = !diags.length;
    if (!diags.length) {
      problemsList.innerHTML = `<li class="pg-problem-none">No problems. The types check.</li>`;
      return;
    }
    problemsList.innerHTML = diags
      .map(
        (d, i) =>
          `<li><button type="button" class="pg-problem" data-i="${i}">` +
          `<span class="pg-problem-sev pg-problem-${d.severity === "error" ? "err" : "warn"}">${escapeHtml(d.severity)}</span>` +
          `<span class="pg-problem-msg">${escapeHtml(d.message)}</span>` +
          `<span class="pg-problem-at">${d.line}:${d.column}${d.code ? ` · ${escapeHtml(d.code)}` : ""}</span></button></li>`,
      )
      .join("");
  }
  problemsList.addEventListener("click", (e) => {
    const b = e.target.closest(".pg-problem");
    if (!b) return;
    const d = diags[Number(b.dataset.i)];
    const starts = lineStarts(editor.value);
    const at = (starts[d.line - 1] ?? 0) + d.column - 1;
    editor.focus();
    editor.setSelectionRange(at, at);
    const y = padTop + (d.line - 1) * lineH;
    if (y < editor.scrollTop || y > editor.scrollTop + editor.clientHeight - lineH * 2) editor.scrollTop = y - editor.clientHeight / 3;
    queueBands();
  });

  // -- the Lua view, with line links both ways
  let luaKey = "";
  function renderLua() {
    if (!last) return;
    const key = `${lastSrc}\u0000${last.lua}\u0000${last.ok}`;
    if (key === luaKey) return;
    luaKey = key;
    if (!last.ok) {
      luaView.innerHTML = `<div class="pg-lua-none">No Lua yet: fix the problems first. Lunar does not emit code that does not type-check.</div>`;
      luaGutter.textContent = "";
      return;
    }
    const lines = highlightLines(last.lua.replace(/\n$/, ""));
    luaView.innerHTML = lines.map((l, i) => `<div data-l="${i + 1}">${l || " "}</div>`).join("");
    luaGutter.textContent = lines.map((_, i) => i + 1).join("\n");
    linkLuaToCaret(true);
  }
  luaView.addEventListener("pointermove", (e) => {
    const row = e.target.closest("[data-l]");
    const src = row && last && last.lineMap ? last.lineMap[Number(row.dataset.l) - 1] || 0 : 0;
    if (src !== linkedLine) {
      linkedLine = src;
      placeBands();
    }
  });
  luaView.addEventListener("pointerleave", () => {
    linkedLine = 0;
    placeBands();
  });
  let linkedFor = -1;
  function linkLuaToCaret(force) {
    if (!last || !last.ok || activeTab() !== "lua") return;
    const line = caretLine() + 1;
    if (line === linkedFor && !force) return;
    linkedFor = line;
    let first = null;
    luaView.querySelectorAll("[data-l]").forEach((row) => {
      const on = last.lineMap[Number(row.dataset.l) - 1] === line;
      row.classList.toggle("pg-lua-on", on);
      if (on && !first) first = row;
    });
    if (first && document.activeElement === editor) {
      const box = luaView.parentElement;
      const top = first.offsetTop;
      if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 40) box.scrollTop = top - box.clientHeight / 3;
    }
  }

  // -- hover: diagnostics under the pointer, then the type from the checker
  let hoverTimer = 0;
  let hoverSeq = 0;
  function hideTip() {
    clearTimeout(hoverTimer);
    hoverSeq++;
    tip.hidden = true;
  }
  function showTip(html, offset) {
    const p = offsetToXY(editor.value, offset);
    const wrap = editor.closest(".pg-editor").getBoundingClientRect();
    const r = editor.getBoundingClientRect();
    tip.innerHTML = html;
    tip.hidden = false;
    const left = Math.max(8, Math.min(r.left - wrap.left + p.x - editor.scrollLeft, wrap.width - tip.offsetWidth - 8));
    let top = r.top - wrap.top + p.y - editor.scrollTop + lineH + 4;
    if (top + tip.offsetHeight > wrap.height - 8) top = r.top - wrap.top + p.y - editor.scrollTop - tip.offsetHeight - 4;
    tip.style.transform = `translate(${left}px, ${Math.max(4, top)}px)`;
  }
  editor.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || !menu.hidden) return;
    clearTimeout(hoverTimer);
    const x = e.clientX;
    const y = e.clientY;
    hoverTimer = setTimeout(async () => {
      const offset = pointToOffset(x, y);
      if (offset < 0) return hideTip();
      const seq = ++hoverSeq;
      const src = editor.value;
      const starts = lineStarts(src);
      const here = diags.filter((d) => {
        const a = (starts[d.line - 1] ?? 0) + d.column - 1;
        const b = (starts[d.endLine - 1] ?? 0) + d.endColumn - 1;
        return offset >= a && offset <= Math.max(b, a + 1);
      });
      let info = null;
      if (compilerReady) {
        try {
          info = await compiler.hover(src, offset);
        } catch (err) {}
      }
      if (seq !== hoverSeq || src !== editor.value) return;
      if (!info && !here.length) return hideTip();
      let html = "";
      if (info) html += `<code class="pg-tip-code">${highlightLines(info.text).join("<br>")}</code>`;
      for (const d of here)
        html += `<div class="pg-tip-diag pg-tip-${d.severity === "error" ? "err" : "warn"}">${escapeHtml(d.message)}<span>${escapeHtml(d.code || d.severity)}</span></div>`;
      showTip(html, info ? info.start : offset);
    }, HOVER_DELAY_MS);
  });
  editor.addEventListener("pointerleave", (e) => {
    if (!tip.contains(e.relatedTarget)) hideTip();
  });

  // -- completion
  let items = [];
  let shown = [];
  let active = 0;
  let wordStart = 0;
  let completeSeq = 0;
  const KIND = { method: "m", function: "f", property: "p", field: "p", variable: "v", keyword: "k", class: "c", interface: "i", enum: "e", module: "M", type: "t" };
  const wordBefore = () => {
    const s = editor.selectionStart;
    const m = /[A-Za-z_][A-Za-z0-9_]*$/.exec(editor.value.slice(Math.max(0, s - 64), s));
    return m ? m[0] : "";
  };
  function closeMenu() {
    menu.hidden = true;
    items = [];
    shown = [];
    editor.removeAttribute("aria-activedescendant");
    editor.setAttribute("aria-expanded", "false");
  }
  function filterMenu() {
    const word = wordBefore().toLowerCase();
    const starts = items.filter((it) => it.label.toLowerCase().startsWith(word));
    const contains = word ? items.filter((it) => !it.label.toLowerCase().startsWith(word) && it.label.toLowerCase().includes(word)) : [];
    shown = starts.concat(contains).slice(0, 60);
    if (!shown.length || (shown.length === 1 && shown[0].label === wordBefore())) return closeMenu();
    active = Math.min(active, shown.length - 1);
    menu.innerHTML = shown
      .map(
        (it, i) =>
          `<li role="option" id="pg-opt-${i}" class="pg-opt" aria-selected="${i === active}" data-i="${i}">` +
          `<span class="pg-opt-kind pg-kind-${KIND[it.kind] || "v"}">${KIND[it.kind] || "·"}</span>` +
          `<span class="pg-opt-label">${escapeHtml(it.label)}</span>` +
          (it.detail ? `<span class="pg-opt-detail">${escapeHtml(it.detail)}</span>` : "") +
          `</li>`,
      )
      .join("");
    const p = offsetToXY(editor.value, wordStart);
    const wrap = editor.closest(".pg-editor").getBoundingClientRect();
    const r = editor.getBoundingClientRect();
    menu.hidden = false;
    editor.setAttribute("aria-expanded", "true");
    editor.setAttribute("aria-activedescendant", `pg-opt-${active}`);
    const left = Math.max(4, Math.min(r.left - wrap.left + p.x - editor.scrollLeft - 26, wrap.width - menu.offsetWidth - 4));
    let top = r.top - wrap.top + p.y - editor.scrollTop + lineH + 2;
    if (top + menu.offsetHeight > wrap.height - 4) top = Math.max(4, top - lineH - menu.offsetHeight - 4);
    menu.style.transform = `translate(${left}px, ${top}px)`;
    const el = menu.children[active];
    if (el) el.scrollIntoView({ block: "nearest" });
  }
  async function openMenu() {
    if (!compilerReady) return;
    hideTip();
    const src = editor.value;
    const offset = editor.selectionStart;
    const seq = ++completeSeq;
    let list = [];
    try {
      list = await compiler.complete(src, offset);
    } catch (e) {
      return;
    }
    if (seq !== completeSeq || src !== editor.value || offset !== editor.selectionStart) return;
    items = list || [];
    wordStart = offset - wordBefore().length;
    active = 0;
    filterMenu();
  }
  function accept(i) {
    const it = shown[i];
    if (!it) return closeMenu();
    const end = editor.selectionStart;
    editor.setSelectionRange(end - wordBefore().length, end);
    closeMenu();
    insert(it.label);
  }
  menu.addEventListener("pointerdown", (e) => {
    const li = e.target.closest(".pg-opt");
    if (!li) return;
    e.preventDefault();
    accept(Number(li.dataset.i));
  });

  // -- parameter hints: inside a call's parentheses, the callee's signature
  // with the argument being typed picked out. Opened by "(" and ",", kept up
  // to date as the caret moves, closed when the caret leaves the call.
  let sigSeq = 0;
  let sigTimer = 0;
  function hideSig() {
    sigSeq++;
    clearTimeout(sigTimer);
    sigBox.hidden = true;
  }
  function sigHtml(sig) {
    const label = sig.label;
    const open = label.indexOf("(");
    let from = open < 0 ? 0 : open + 1;
    let html = "";
    let at = 0;
    sig.params.forEach((p, i) => {
      const k = label.indexOf(p, from);
      if (k < 0) return;
      if (i === sig.active) {
        html += escapeHtml(label.slice(at, k)) + `<b class="pg-sig-on">${escapeHtml(p)}</b>`;
        at = k + p.length;
      }
      from = k + p.length;
    });
    html += escapeHtml(label.slice(at));
    const n = sig.params.length;
    const count = n > 1 ? `<span class="pg-sig-n">${sig.active + 1}/${n}</span>` : "";
    return `<code class="pg-sig-code">${html}</code>${count}`;
  }
  async function updateSig() {
    if (!compilerReady) return;
    const src = editor.value;
    const offset = editor.selectionStart;
    if (offset !== editor.selectionEnd) return hideSig();
    const seq = ++sigSeq;
    let sig = null;
    try {
      sig = await compiler.signature(src, offset);
    } catch (e) {}
    if (seq !== sigSeq || src !== editor.value || offset !== editor.selectionStart) return;
    if (!sig || document.activeElement !== editor) return hideSig();
    sigBox.innerHTML = sigHtml(sig);
    sigBox.hidden = false;
    // above the caret's line, so the completion menu below stays clear
    const p = offsetToXY(src, offset);
    const wrap = editor.closest(".pg-editor").getBoundingClientRect();
    const r = editor.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left - wrap.left + p.x - editor.scrollLeft - 24, wrap.width - sigBox.offsetWidth - 8));
    let top = r.top - wrap.top + p.y - editor.scrollTop - sigBox.offsetHeight - 4;
    if (top < 4) top = r.top - wrap.top + p.y - editor.scrollTop + lineH + 4 + (menu.hidden ? 0 : menu.offsetHeight + 4);
    sigBox.style.transform = `translate(${left}px, ${top}px)`;
  }
  const queueSig = (ms = 40) => {
    clearTimeout(sigTimer);
    sigTimer = setTimeout(updateSig, ms);
  };

  // -- typing
  let saveTimer = 0;
  editor.addEventListener("input", (e) => {
    if (runtimeErrorLine) runtimeErrorLine = 0;
    hideTip();
    paint();
    renderGutter();
    scheduleCompile();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (shared !== null) return renderSaved();
      if (editor.value === originals[current]) store.del(`src:${current}`);
      else store.set(`src:${current}`, editor.value);
      renderSaved();
    }, 250);
    // parameter hints: "(" or "," opens them; while open, any edit updates them
    const ch = e.data;
    // (an auto-closed "(" arrives as "()")
    if ((e.inputType === "insertText" && ch && (ch[0] === "(" || ch === ",")) || !sigBox.hidden) queueSig();
    // completion: after "." or ":" or while a name grows; refilter if open
    if (e.inputType === "insertText" && ch && (ch === "." || ch === ":")) openMenu();
    else if (!menu.hidden && wordBefore()) filterMenu();
    else if (e.inputType === "insertText" && ch && /[A-Za-z_]/.test(ch) && wordBefore().length >= 2) openMenu();
    else closeMenu();
  });
  editor.addEventListener("scroll", syncScroll);
  document.addEventListener("selectionchange", () => {
    if (document.activeElement !== editor) return;
    queueBands();
    if (!sigBox.hidden) queueSig(60);
  });
  editor.addEventListener("keydown", queueBands);
  editor.addEventListener("pointerup", queueBands);
  editor.addEventListener("focus", queueBands);
  editor.addEventListener("blur", () => setTimeout(() => {
    closeMenu();
    if (document.activeElement !== editor) hideSig();
  }, 120));
  editor.addEventListener("scroll", () => {
    if (!sigBox.hidden) queueSig(0);
  });
  window.addEventListener("resize", () => {
    measure();
    renderMarks();
    syncScroll();
  });

  // Tab inserts four spaces; Esc then Tab leaves the editor; Enter keeps indent.
  // Brackets and quotes auto-close; typing the closer steps over one we added.
  const PAIRS = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };
  const CLOSERS = new Set([")", "]", "}", '"', "'", "`"]);
  let autoClosed = 0;
  let escaped = false;
  function insert(text) {
    editor.focus();
    if (!document.execCommand || !document.execCommand("insertText", false, text)) {
      editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
      editor.dispatchEvent(new Event("input"));
    }
  }
  editor.addEventListener("pointerdown", () => {
    autoClosed = 0;
    closeMenu();
  });
  editor.addEventListener("blur", () => (autoClosed = 0));
  editor.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return; // IME: leave every key alone
    // the completion menu owns these keys while it is open
    if (!menu.hidden) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
        return filterMenu();
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        return accept(active);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        return closeMenu();
      }
    }
    if (e.key === " " && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault();
      return updateSig();
    }
    if (e.key === " " && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      return openMenu();
    }
    if (e.key === "Escape" && !sigBox.hidden) {
      e.preventDefault();
      return hideSig();
    }
    if (e.key === "Escape") {
      hideTip();
      escaped = true;
      return;
    }
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const s = editor.selectionStart;
    const collapsed = s === editor.selectionEnd;
    const v = editor.value;
    if (/^(Arrow|Home|End|Page)/.test(e.key)) {
      autoClosed = 0;
      closeMenu();
    }
    if (plain && collapsed && autoClosed > 0 && CLOSERS.has(e.key) && v[s] === e.key && v[s - 1] !== "\\") {
      e.preventDefault();
      editor.setSelectionRange(s + 1, s + 1);
      autoClosed--;
    } else if (
      plain &&
      collapsed &&
      e.key in PAIRS &&
      /^[\s)\]},;]?$/.test(v[s] || "") &&
      !((e.key === '"' || e.key === "'" || e.key === "`") && /[\w\\"'`\]]/.test(v[s - 1] || ""))
    ) {
      e.preventDefault();
      insert(e.key + PAIRS[e.key]);
      editor.setSelectionRange(s + 1, s + 1);
      autoClosed++;
    } else if (e.key === "Backspace" && plain && collapsed && autoClosed > 0 && s > 0 && PAIRS[v[s - 1]] === v[s]) {
      e.preventDefault();
      editor.setSelectionRange(s - 1, s + 1);
      if (!document.execCommand || !document.execCommand("delete")) {
        editor.setRangeText("", s - 1, s + 1, "end");
        editor.dispatchEvent(new Event("input"));
      }
      autoClosed--;
    } else if (e.key === "Tab" && !escaped && !e.shiftKey && plain) {
      e.preventDefault();
      insert("    ");
    } else if (e.key === "Enter" && !e.shiftKey && plain) {
      const before = v.slice(0, s);
      const lineText = before.slice(before.lastIndexOf("\n") + 1);
      let indent = /^[ \t]*/.exec(lineText)[0];
      // a line that opens a block indents the next one
      if (/(\bthen|\bdo|\belse|\brepeat|\bfunction\b.*\)|=>|^\s*(class|interface|enum|namespace)\b.*|\{|\()\s*$/.test(lineText.replace(/--.*$/, "")))
        indent += "    ";
      if (indent) {
        e.preventDefault();
        insert("\n" + indent);
      }
    }
    escaped = false;
  });

  // -- run: compile for Lua 5.4, then hand the Lua to a fresh engine
  async function run() {
    if (running) return;
    if (!compilerReady) {
      status.textContent = "Waiting for the compiler…";
      return;
    }
    running = true;
    const src = editor.value;
    clearConsole();
    if (notice) {
      log(notice, "err");
      notice = "";
    }
    runtimeErrorLine = 0;
    renderGutter();
    status.textContent = "Compiling…";
    showTab("run");

    let res;
    try {
      res = await compiler.compile(src, options("lua54"));
    } catch (e) {
      log(e.message, "err");
      running = false;
      return;
    }
    if (target === "lua54" && src === editor.value) {
      last = res;
      lastSrc = src;
    }
    if (!res.ok) {
      const errors = res.diagnostics.filter((d) => d.severity === "error");
      for (const d of errors.slice(0, 8)) log(`${d.line}:${d.column}  ${d.message}`, "err");
      log(`${errors.length} type error${errors.length === 1 ? "" : "s"}: nothing ran. Lunar stops here, before any Lua exists.`, "info");
      status.textContent = "Did not compile";
      running = false;
      showEmpty("Fix the problems to run this.");
      return;
    }

    const toLunar = (msg) =>
      String(msg).replace(/main\.lua:(\d+):/g, (_, n) => {
        const line = res.lineMap[Number(n) - 1];
        if (line && !runtimeErrorLine) runtimeErrorLine = line;
        return line ? `line ${line}:` : `main.lua:${n}:`;
      });

    status.textContent = "Running…";
    if (runSeq > 0) freshFrame(); // the first run uses the frame loaded with the page
    if (!(await frameReadyP)) {
      log("The Lua engine could not load in the run frame.", "err");
      status.textContent = "Engine error";
      running = false;
      return;
    }
    const id = ++runSeq;
    // A watchdog: a program that never reports back (a promise that never
    // settles, a JS busy loop) loses its frame instead of hanging the page.
    let watchdog = 0;
    const done = await new Promise((resolve) => {
      runCtx = { id, toLunar, resolve };
      watchdog = setTimeout(() => {
        if (runCtx && runCtx.id === id && runCtx.resolve) {
          runCtx.resolve = null;
          freshFrame();
          resolve({ error: `stopped: the program did not finish within ${RUN_WATCHDOG_MS / 1000} s`, version: "Lua", ms: RUN_WATCHDOG_MS });
        }
      }, RUN_WATCHDOG_MS);
      frame.contentWindow.postMessage({ type: "run", id, lua: res.lua, timeout: HANDLER_TIMEOUT_MS, theme: theme() }, "*");
    });
    clearTimeout(watchdog);
    const version = String(done.version || "Lua");
    const ms = Number(done.ms) || 0;
    if (done.error != null) {
      log(toLunar(String(done.error)), "err");
      status.textContent = done.engine ? "Engine error" : `${version} · stopped with an error after ${fmtMs(ms)} ms`;
    } else {
      status.textContent = `${version} · ran in ${fmtMs(ms)} ms`;
    }
    running = false;
    renderGutter();
    showEmpty(done.mounted ? "" : "Nothing mounted: this program prints to the console below.");
    if (!lineCount) log("(no output)", "info");
  }

  // -- examples, target, share
  async function load(id, { reset = false, run: andRun = true } = {}) {
    shared = null;
    current = id;
    store.set("example", id);
    select.value = id;
    if (!(id in originals)) originals[id] = await fetchText(byId[id].src);
    if (reset) store.del(`src:${id}`);
    setSource(store.get(`src:${id}`) ?? originals[id]);
    renderSaved();
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    await compileNow();
    if (andRun) await run();
  }
  select.innerHTML = [...new Set(EXAMPLES.map((e) => e.group))]
    .map(
      (g) =>
        `<optgroup label="${escapeHtml(g)}">` +
        EXAMPLES.filter((e) => e.group === g)
          .map((e) => `<option value="${e.id}">${escapeHtml(e.label)}</option>`)
          .join("") +
        `</optgroup>`,
    )
    .join("");
  select.addEventListener("change", () => load(select.value));

  function renderTarget() {
    targetButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pgTarget === target)));
  }
  targetButtons.forEach((b) =>
    b.addEventListener("click", () => {
      target = b.dataset.pgTarget;
      store.set("target", target);
      renderTarget();
      luaKey = "";
      compileNow();
    }),
  );
  renderTarget();

  shareButton.addEventListener("click", async () => {
    const label = shareButton.textContent;
    try {
      const hash = await encodeShare(editor.value);
      const url = `${location.origin}${location.pathname}#${hash}`;
      history.replaceState(null, "", `#${hash}`);
      try {
        await navigator.clipboard.writeText(url);
        shareButton.textContent = "Link copied";
      } catch (e) {
        shareButton.textContent = "Link in the address bar";
      }
    } catch (e) {
      shareButton.textContent = "Could not make a link";
    }
    setTimeout(() => (shareButton.textContent = label), 1800);
  });

  $("[data-pg-run]").addEventListener("click", run);
  $("[data-pg-reset]").addEventListener("click", () => load(current, { reset: true }));
  $("[data-pg-clear]").addEventListener("click", clearConsole);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      run();
    }
  });

  // -- start: the editor works at once; the compiler arrives when it arrives
  const compiler = compilerClient(async (msg) => {
    if (msg.failed) {
      compileStatus.textContent = `The compiler could not load: ${msg.failed}`;
      status.textContent = "No compiler";
      return;
    }
    compilerReady = true;
    compilerVersion = msg.ready;
    compileStatus.textContent = `Lunar ${compilerVersion} loaded in ${fmtMs(msg.ms)} ms`;
    pg.dataset.compiler = "ready";
    await compileNow();
    await run();
  });

  hl.replaceChildren();
  measure();
  editor.disabled = false;
  let shareError = "";
  const fromLink = await decodeShare(location.hash).catch((e) => {
    shareError = `Couldn't open this share link (${String(e.message || "it is damaged").replace(/\.+$/, "")}). Showing an example instead.`;
    return null;
  });
  if (fromLink !== null) {
    if (!(current in originals)) originals[current] = await fetchText(byId[current].src).catch(() => "");
    select.value = current;
    setSource(fromLink);
    shared = fromLink;
    renderSaved();
  } else {
    notice = shareError;
    await load(current, { run: false });
    // the compiler may have loaded (and run once) while the example loaded
    if (notice && compilerReady && !running) {
      log(notice, "err");
      notice = "";
    }
  }
  // a share link pasted into a tab that already has the playground open
  window.addEventListener("hashchange", async () => {
    if (!/^#(code|src)\//.test(location.hash)) return;
    let src = null;
    try {
      src = await decodeShare(location.hash);
    } catch (e) {
      clearConsole();
      log(`Couldn't open this share link (${e.message}).`, "err");
      return;
    }
    if (src === null) return;
    setSource(src);
    shared = src;
    renderSaved();
    if (compilerReady) {
      await compileNow();
      await run();
    }
  });
  if (!compilerReady) {
    compileStatus.textContent = "Loading the Lunar compiler (WebAssembly, about 2 MB)…";
    status.textContent = "Waiting for the compiler…";
  }
}

module.exports = { playground };
