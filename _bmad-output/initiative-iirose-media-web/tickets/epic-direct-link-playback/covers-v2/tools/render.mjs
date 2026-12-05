// node render.mjs <svgDir> <pngDir> [filter]
import { createRequire } from "module";
import { readdirSync, readFileSync, mkdirSync } from "fs";
import { join } from "path";
const require = createRequire(import.meta.url);
const { chromium } = require("/usr/local/lib/node_modules/playwright");
const [svgDir, pngDir, filter = ""] = process.argv.slice(2);
mkdirSync(pngDir, { recursive: true });
const browser = await chromium.launch({ executablePath: "/root/.cache/ms-playwright/chromium-1247/chrome-linux64/chrome" });
const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 });
for (const f of readdirSync(svgDir).filter((f) => f.endsWith(".svg") && f.includes(filter)).sort()) {
  const svg = readFileSync(join(svgDir, f), "utf8");
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff">${svg}</body></html>`);
  await page.screenshot({ path: join(pngDir, f.replace(/\.svg$/, ".png")), clip: { x: 0, y: 0, width: 512, height: 512 } });
}
await browser.close();
console.log("rendered");
