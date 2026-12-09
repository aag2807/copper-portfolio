// The Lunar compiler (Go, built to WebAssembly) on its own thread, so typing
// never waits on a compile. Copied to /static/framework by build-lunar.mjs.
//
// in:  { id, op: "compile" | "hover" | "complete" | "signature", src, offset?, opts? }
// out: { id, result } | { id, error }   and once, { ready: version, ms }
/* global Go */
self.importScripts("/static/framework/wasm_exec.js");

const loaded = (async () => {
  const t0 = performance.now();
  const go = new Go();
  const ready = new Promise((resolve) => (self.__lunarReady = resolve));
  const url = "/static/framework/lunar.wasm";
  let instance;
  try {
    ({ instance } = await WebAssembly.instantiateStreaming(fetch(url), go.importObject));
  } catch (e) {
    // a server that sends another Content-Type: compile from bytes instead
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    ({ instance } = await WebAssembly.instantiate(await res.arrayBuffer(), go.importObject));
  }
  go.run(instance);
  const lunar = await ready;
  self.postMessage({ ready: lunar.version, ms: performance.now() - t0 });
  return lunar;
})();
loaded.catch((e) => self.postMessage({ failed: String((e && e.message) || e) }));

self.onmessage = async ({ data }) => {
  const { id, op, src, offset, opts } = data;
  try {
    const lunar = await loaded;
    let result;
    if (op === "compile") result = lunar.compile(src, opts || {});
    else if (op === "hover") result = lunar.hover(src, offset);
    else if (op === "complete") result = lunar.complete(src, offset);
    else if (op === "signature") result = typeof lunar.signature === "function" ? lunar.signature(src, offset) : null;
    else throw new Error(`unknown op ${op}`);
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
