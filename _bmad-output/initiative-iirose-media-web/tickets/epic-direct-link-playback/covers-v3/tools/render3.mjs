// node render3.mjs <gen3.html> <outDir> [filterRegex]
// Loads the generator page in headless Chromium (WebGL via SwiftShader) and writes one
// 1024×1024 PNG per scheme × kind (deterministic: same code, same pixels). The hosted covers
// (../final) are these renders at full size, exported with
// magick in.png -strip -interlace Plane -quality 90 -sampling-factor 4:2:0 out.jpg
// ../png only keeps 512×512 previews (Lanczos downscales): render afresh for in.png.
import { createRequire } from "module";
import { writeFileSync, mkdirSync } from "fs";
import { pathToFileURL } from "url";
const require = createRequire(import.meta.url);
const { chromium } = require("/usr/local/lib/node_modules/playwright");
const [htmlPath, outDir, filter] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: "/root/.cache/ms-playwright/chromium-1247/chrome-linux64/chrome",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
try {
  const page = await browser.newPage();
  page.on("console", (m) => console.log("[page]", m.text()));
  page.on("pageerror", (e) => console.log("[err]", e.message));
  await page.goto(pathToFileURL(htmlPath).href);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
  const jobs = await page.evaluate(() => window.JOBS);
  for (const [scheme, kind] of jobs) {
    const name = `${scheme}-${kind}`;
    if (filter && !new RegExp(filter).test(name)) continue;
    const t0 = Date.now();
    const data = await page.evaluate(([s, k]) => window.renderJob(s, k), [scheme, kind]);
    writeFileSync(`${outDir}/${name}.png`, Buffer.from(data.split(",")[1], "base64"));
    console.log("wrote", name, Date.now() - t0, "ms");
  }
} finally {
  await browser.close();
}
