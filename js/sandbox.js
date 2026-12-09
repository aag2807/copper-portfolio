// Runs playground programs inside public/sandbox.html, an iframe with
// sandbox="allow-scripts" and no allow-same-origin: an opaque origin with no
// access to the site's cookies, storage or DOM. Code from a share link is
// untrusted, and the dom bridge (plus wasmoon's JS interop) can do anything a
// script can, so it only ever runs here.
//
// Protocol (postMessage, both sides check event.source):
//   parent -> frame  { type: "run", id, lua, timeout, theme } | { type: "theme", theme }
//   frame -> parent  { type: "ready" } | { type: "log", id, text } | { type: "error", id, text, timeout }
//                    { type: "done", id, error, ms, version, mounted } | { type: "height", h }
const { LuaFactory } = require("wasmoon");
const { makeBridge } = require("./bridge");
const { guardBridge } = require("./membrane");

const BASE = "/static/lua";
const WASM = "/static/framework/glue.wasm";
const RUNNER = "pages/playground.lua";

const root = document.getElementById("app");
const parentWin = window.parent;
const post = (m) => parentWin.postMessage(m, "*"); // nothing secret crosses: logs and sizes

let engine = null;
let queue = Promise.resolve();

const fetchText = (url) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.text();
  });

const factoryReady = (async () => {
  const manifest = await fetch(`${BASE}/manifest.json`).then((r) => r.json());
  const factory = new LuaFactory(WASM);
  const files = await Promise.all(
    [...manifest.library, RUNNER].map(async (p) => [p, await fetchText(`${BASE}/${p}`)]),
  );
  for (const [p, src] of files) await factory.mountFile(p, src);
  return factory;
})();

function setTheme(theme) {
  if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
}

async function run({ id, lua, timeout }) {
  const factory = await factoryReady;
  if (engine) {
    root.replaceChildren();
    try {
      engine.global.close();
    } catch (e) {}
    engine = null;
  }
  root.replaceChildren();
  const isTimeout = (err) => /timeout exceeded/.test(String(err && err.message));
  try {
    const l = await factory.createEngine({ functionTimeout: timeout });
    engine = l;
    const onError = (err) =>
      post({ type: "error", id, text: String((err && err.message) || err), timeout: isTimeout(err) });
    // behind the membrane: no path from an element to the window (js/membrane.js)
    l.global.set("dom", guardBridge(makeBridge({ root, onError }), window));
    l.global.set("__out", (s) => post({ type: "log", id, text: String(s) }));
    await l.doString(`package.path = "./?.lua;./?/init.lua"`);
    await l.doFile(RUNNER);
    l.global.set("__src", String(lua));
    const t0 = performance.now();
    const error = await l.doString("return playground.run()");
    const ms = performance.now() - t0;
    post({ type: "done", id, error: error == null ? null : String(error), ms, version: String(l.global.get("_VERSION")), mounted: root.childNodes.length > 0 });
  } catch (e) {
    post({ type: "done", id, error: String((e && e.message) || e), engine: true, ms: 0, version: "", mounted: root.childNodes.length > 0 });
  }
}

window.addEventListener("message", (e) => {
  if (e.source !== parentWin) return;
  const m = e.data;
  if (!m || typeof m !== "object") return;
  if (m.theme) setTheme(m.theme);
  if (m.type === "run" && typeof m.lua === "string") {
    queue = queue.then(() => run({ id: m.id, lua: m.lua, timeout: Number(m.timeout) || 1500 }));
  }
});

if ("ResizeObserver" in window) {
  let lastH = 0;
  new ResizeObserver(() => {
    const h = Math.ceil(document.documentElement.scrollHeight);
    if (h !== lastH) post({ type: "height", h: (lastH = h) });
  }).observe(document.body);
}

factoryReady.then(
  () => post({ type: "ready" }),
  (e) => post({ type: "failed", text: String((e && e.message) || e) }),
);
