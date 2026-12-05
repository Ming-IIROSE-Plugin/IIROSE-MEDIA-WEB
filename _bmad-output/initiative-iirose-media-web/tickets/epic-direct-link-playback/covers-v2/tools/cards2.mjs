// node cards2.mjs <pngDir> <outDir> <specJson>
// Renders the host's own media-share card (Mod.demandCard) locally inside a neutralised
// .room_chat_content (so the host's forced-white text rule applies). Nothing is sent.
import { createRequire } from "module";
import { readFileSync, mkdirSync } from "fs";
const require = createRequire(import.meta.url);
const { chromium } = require("/usr/local/lib/node_modules/playwright");
const [pngDir, outDir, specFile] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const spec = JSON.parse(readFileSync(specFile, "utf8"));
for (const row of spec.rows) for (const c of row.cards)
  c.data = c.url ? c.url : "data:image/png;base64," + readFileSync(`${pngDir}/${c.cover}.png`).toString("base64");
const ctx = await chromium.launchPersistentContext("/root/.cache/iirose-verify-profile", {
  headless: true, executablePath: "/root/.cache/ms-playwright/chromium-1247/chrome-linux64/chrome",
  viewport: { width: spec.width, height: 1000 }, locale: "zh-CN", deviceScaleFactor: 2,
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
try {
  await page.goto("https://iirose.com/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(6000);
  const frame = page.frames().find((f) => f.url().includes("messages.html"));
  for (const [ri, row] of spec.rows.entries()) {
    await frame.evaluate(({ spec, row }) => {
      document.getElementById("__coverPreview")?.remove();
      window.immersionChat = row.immersion ?? false;
      const wrap = document.createElement("div");
      wrap.id = "__coverPreview";
      wrap.style.cssText = `position:fixed;left:0;top:0;z-index:2147483647;background:${row.bg || spec.bg};padding:12px;box-sizing:border-box;display:flex;gap:12px;`;
      for (const c of row.cards) {
        const bubble = document.createElement("div");
        bubble.className = "room_chat_content";
        bubble.style.cssText = "float:none;margin:0;padding:0;min-height:0;min-width:0;";
        const box = document.createElement("div");
        box.style.cssText = "position:relative;width:376px;height:121px;border-radius:2px;overflow:hidden;";
        box.innerHTML = window.Mod.demandCard(0, 1, [c.isVideo ? 1 : 0, c.title, c.author, c.data, c.color], 0, 0);
        bubble.appendChild(box);
        wrap.appendChild(bubble);
      }
      document.body.appendChild(wrap);
    }, { spec, row });
    await page.waitForTimeout(900);
    const boxes = await frame.$$("#__coverPreview > .room_chat_content > div");
    for (const [i, b] of boxes.entries()) await b.screenshot({ path: `${outDir}/${row.name}-${i}.png` });
  }
  console.log("ok");
} catch (e) { console.log("FATAL", e.stack); process.exitCode = 1; }
finally { await ctx.close(); }
