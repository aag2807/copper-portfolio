// Prints cv/resume.html to public/cv/alvaro-guzman-cv.pdf (A4) with headless
// Chromium. Run through `make cv`, which provides Playwright in a container.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";

const require = createRequire(path.join(process.env.PW_PREFIX || process.cwd(), "noop.js"));
const { chromium } = require("playwright-core");

const src = pathToFileURL(path.resolve("cv/resume.html")).href;
const out = path.resolve("public/cv/alvaro-guzman-cv.pdf");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(src, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.pdf({ path: out, format: "A4", printBackground: true, preferCSSPageSize: true });
await browser.close();
console.log("wrote", path.relative(process.cwd(), out));
