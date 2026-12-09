// Builds the browser-side runtime from Lunar sources.
//
//   js/lunar/**/*.lunar  --lunar build-->  public/lua/**/*.lua   (what wasmoon runs)
//   js/lunar/**/*.lunar  --copied------->  public/lunar/**       (source panels, playground modules)
//   js/lunar-examples/*.lunar  --------->  public/lunar/examples (playground examples)
//   lunar.wasm + wasm_exec.js  --------->  public/framework/     (the compiler, for /playground,
//   js/lunar-worker.js                                             run in a worker)
//
// Run after webpack (webpack cleans public/framework). The compiler comes from
// LUNAR_BIN, else $LUNAR_DIR/dist/lunar (LUNAR_DIR defaults to ../lunar), else
// `lunar` on the PATH; the wasm from LUNAR_WASM_DIR, else $LUNAR_DIR/dist.
// LUNAR_SKIP_WASM=1 skips the wasm (the playground then says it is missing).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, constants } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "js", "lunar");
const lunarDir = resolve(root, process.env.LUNAR_DIR || "../lunar");
const exe = process.platform === "win32" ? ".exe" : "";

function findCompiler() {
  const candidates = [process.env.LUNAR_BIN, join(lunarDir, "dist", "lunar" + exe)].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  try {
    execFileSync("lunar", ["--version"], { stdio: "ignore" });
    return "lunar";
  } catch {
    throw new Error(
      `build-lunar: no Lunar compiler. Set LUNAR_BIN, or LUNAR_DIR to a lunar checkout with dist/lunar ` +
        `(make build), or put lunar on the PATH. Looked in: ${candidates.join(", ")}`,
    );
  }
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// 1. compile
const lunar = findCompiler();
const version = execFileSync(lunar, ["--version"], { encoding: "utf8" }).trim();
execFileSync(lunar, ["build", "--project", join(src, "lunar.config.json")], { stdio: "inherit" });

// 2. sources, for the panels that show the code that is running
const sources = walk(src).filter((f) => f.endsWith(".lunar") || f.endsWith(".lua"));
for (const f of sources) {
  const out = join(root, "public", "lunar", relative(src, f));
  mkdirSync(dirname(out), { recursive: true });
  copyFileSync(f, out);
}

// The playground's examples: shown and compiled in the browser, not built here
// (one of them does not compile, on purpose).
const examples = walk(join(root, "js", "lunar-examples")).filter((f) => f.endsWith(".lunar"));
for (const f of examples) {
  const out = join(root, "public", "lunar", "examples", relative(join(root, "js", "lunar-examples"), f));
  mkdirSync(dirname(out), { recursive: true });
  copyFileSync(f, out);
}

// 3. manifest: the library every engine mounts, and the modules the playground
// may import (their Lunar source, so the compiler can check imports)
const library = ["h.lua", "reactive.lua"];
const modules = ["h.lunar", "reactive.lunar"];
for (const f of library) {
  if (!existsSync(join(root, "public", "lua", f))) throw new Error(`build-lunar: ${f} was not generated`);
}
writeFileSync(
  join(root, "public", "lua", "manifest.json"),
  JSON.stringify({ compiler: version, library, modules, declarations: "types/dom.d.lunar" }, null, 2) + "\n",
);

// 4. the compiler as WebAssembly, precompressed: the C server sends the .gz
// sibling to clients that accept gzip instead of compressing 9 MB per instance
if (process.env.LUNAR_SKIP_WASM === "1") {
  console.log("build-lunar: LUNAR_SKIP_WASM=1, wasm skipped");
} else {
  const wasmDir = resolve(root, process.env.LUNAR_WASM_DIR || join(lunarDir, "dist"));
  const wasm = join(wasmDir, "lunar.wasm");
  const glue = join(wasmDir, "wasm_exec.js");
  if (!existsSync(wasm) || !existsSync(glue)) {
    throw new Error(`build-lunar: ${wasm} or wasm_exec.js missing; run \`make wasm\` in ${lunarDir} (or set LUNAR_SKIP_WASM=1)`);
  }
  const fw = join(root, "public", "framework");
  mkdirSync(fw, { recursive: true });
  copyFileSync(wasm, join(fw, "lunar.wasm"));
  copyFileSync(glue, join(fw, "wasm_exec.js"));
  copyFileSync(join(root, "js", "lunar-worker.js"), join(fw, "lunar-worker.js"));
  writeFileSync(join(fw, "lunar.wasm.gz"), gzipSync(readFileSync(wasm), { level: constants.Z_BEST_COMPRESSION }));
  const kb = (p) => Math.round(statSync(p).size / 1024);
  console.log(`build-lunar: lunar.wasm ${kb(join(fw, "lunar.wasm"))} KiB, gzip ${kb(join(fw, "lunar.wasm.gz"))} KiB`);
}

console.log(`build-lunar: ${version}, ${sources.length} source files, ${examples.length} examples`);
