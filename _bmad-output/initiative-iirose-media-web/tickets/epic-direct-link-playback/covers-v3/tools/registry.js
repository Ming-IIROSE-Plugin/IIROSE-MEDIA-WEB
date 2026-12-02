"use strict";
const SCHEMES = { sky: sSky, ink: sInk, rose: sRose, silk: sSilk };
const CARD = { sky: SKY_PAL, ink: INK_PAL, rose: ROSE_PAL, silk: SILK_PAL };
window.JOBS = Object.keys(SCHEMES).flatMap((s) => ["video", "audio", "live"].map((k) => [s, k]));
window.renderJob = (s, k) => SCHEMES[s](k).toDataURL("image/png");
window.cardColor = (s, k) => CARD[s][k].card;
window.__ready = true;
