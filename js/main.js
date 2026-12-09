const { LuaFactory } = require("wasmoon");
const { highlightLines } = require("./lunar-highlight");
const { playground } = require("./playground");
const { makeBridge } = require("./bridge");

const BASE = "/static/lua"; // compiled by build-lunar.mjs from js/lunar
const SOURCES = "/static/lunar"; // the Lunar sources themselves
// Self-hosted: without an argument wasmoon fetches glue.wasm from unpkg.com.
const WASM = "/static/framework/glue.wasm";

const fetchText = (url) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.text();
  });

async function boot() {
  const mod = document.body.dataset.luaModule;
  if (!mod) return;

  // The playground runs programs in a sandboxed frame (js/sandbox.js), never
  // in this page, so it needs no engine here.
  const pg = document.querySelector("[data-lunar-playground]");
  if (pg) return playground(pg);

  const manifest = await fetch(`${BASE}/manifest.json`).then((r) => r.json());

  const factory = new LuaFactory(WASM);

  const library = await Promise.all(
    manifest.library.map(async (path) => [path, await fetchText(`${BASE}/${path}`)]),
  );

  for (const [path, content] of library) {
    await factory.mountFile(path, content);
  }

  const pagePath = `${mod}.lua`;
  const pageSrc = await fetchText(`${BASE}/${pagePath}`);
  await factory.mountFile(pagePath, pageSrc);

  showSources().catch(console.error);

  const lua = await factory.createEngine();
  window.__lua = lua;
  lua.global.set("dom", makeBridge());

  await lua.doString(`package.path = "./?.lua;./?/init.lua"`);
  await lua.doFile(pagePath);
}

// ---- source panels -----------------------------------------------------------
// <pre data-lunar-source="pages/x.lunar" data-region="name"> shows the Lunar
// source the running page was compiled from (the lines between
// "-- @region name" and "-- @endregion", if given), highlighted.

async function showSources() {
  const panels = [...document.querySelectorAll("[data-lunar-source]")];
  const files = [...new Set(panels.map((el) => el.dataset.lunarSource))];
  await Promise.all(
    files.map(async (path) => {
      let src;
      try {
        src = await fetchText(`${SOURCES}/${path}`);
      } catch (e) {
        return;
      }
      document.querySelectorAll(`[data-lunar-source="${path}"]`).forEach((el) => {
        const lines = src.replace(/\n$/, "").split("\n");
        let from = 0;
        let to = lines.length;
        const region = el.dataset.region;
        if (region) {
          const start = lines.findIndex((l) => l.trim() === `-- @region ${region}`);
          const end = lines.findIndex((l, i) => i > start && l.trim() === "-- @endregion");
          if (start >= 0 && end > start) [from, to] = [start + 1, end];
        }
        el.innerHTML = highlightLines(lines.slice(from, to).join("\n")).join("\n");
        const range = document.querySelector(`[data-lunar-source-range="${path}"]`);
        if (range) range.textContent = region ? `lines ${from + 1}–${to} of ${lines.length}` : `${lines.length} lines`;
      });
    }),
  );
}

boot().catch(console.error);
