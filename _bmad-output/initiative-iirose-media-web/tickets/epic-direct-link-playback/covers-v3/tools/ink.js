"use strict";
// 1 山水 Ink landscape — paper / ink / rose-red, the desk's own palette, as a painting rather than an icon.
// Same red sun and layered ink mountains in all three; the small story element changes:
// video = a lone boat on the water, audio = a skein of geese, live = rings radiating from the sun.
const INK_PAL = {
  video: { seed: 7, card: "1C1916", sun: [0.68, 0.33, 0.085] },
  audio: { seed: 19, card: "1C1916", sun: [0.71, 0.29, 0.07] },
  live: { seed: 29, card: "1C1916", sun: [0.66, 0.32, 0.075] },
};
const INKMASK = `
uniform float sc;
void main(){ vec2 st=vec2(uv.x,1.-uv.y); float n=fbm(st*sc+seed); float m=fbm(vec2(st.x*sc*3.,st.y*sc*1.6)+seed*3.); float a=clamp((n*.6+m*.4-.5)*3.,0.,1.); gl_FragColor=vec4(1.,1.,1.,a); }`;
function ridgeLine(r, peaks, detail) {
  const vals = Array.from({ length: 256 }, () => r());
  const vn = (t) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return lerp(vals[((i % 256) + 256) % 256], vals[(((i + 1) % 256) + 256) % 256], u); };
  return (xx) => {
    let env = 0; for (const [px, pw, ph] of peaks) env = Math.max(env, ph * Math.exp(-((xx - px) ** 2) / (pw * pw)));
    let v = 0, a = 0.5, fs = 0; for (let o = 0; o < 6; o++) { v += a * (1 - Math.abs(vn(xx * 5 * (1 << o) + o * 13.7) * 2 - 1)); fs += a; a *= 0.5; }
    const d = v / fs; return env * (1 - detail + detail * d * 1.15) + d * 0.1;
  };
}
function inkLayer(x, h, base, amp, col, alpha, mist, blur, seed) {
  const L = mk(), lx = L.getContext("2d");
  const ridge = (xx) => base - amp * h(xx);
  const path = new Path2D(); path.moveTo(-10, S + 10);
  for (let i = 0; i <= 512; i++) { const xx = i / 512; path.lineTo(xx * S, ridge(xx)); }
  path.lineTo(S + 10, S + 10); path.closePath();
  const g = lx.createLinearGradient(0, base - amp, 0, base + mist);
  g.addColorStop(0, rgba(col, alpha)); g.addColorStop(0.5, rgba(col, alpha * 0.72)); g.addColorStop(1, rgba(col, 0));
  lx.fillStyle = g; lx.filter = blur ? `blur(${blur}px)` : "none"; lx.fill(path); lx.filter = "none";
  lx.save(); lx.strokeStyle = rgba(col, Math.min(1, alpha * (blur > 2 ? 0.6 : 1.05))); lx.lineWidth = 2.2; lx.lineJoin = "round"; lx.filter = `blur(${0.5 + blur * 0.5}px)`;
  const rp = new Path2D(); for (let i = 0; i <= 512; i++) { const xx = i / 512; i ? rp.lineTo(xx * S, ridge(xx)) : rp.moveTo(xx * S, ridge(xx)); } lx.stroke(rp); lx.restore();
  const tex = glPass(INKMASK, { seed, sc: 4.5 });
  lx.save(); lx.globalCompositeOperation = "destination-out"; lx.globalAlpha = 0.36; lx.drawImage(tex, 0, 0); lx.restore();
  x.drawImage(L, 0, 0);
}
function sInk(kind) {
  const P = INK_PAL[kind], r = rng(P.seed);
  const c = mk(), x = c.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, S); g.addColorStop(0, "#D8CDBB"); g.addColorStop(0.55, "#ECE5D8"); g.addColorStop(1, "#F3EEE5"); x.fillStyle = g; x.fillRect(0, 0, S, S);
  // paper fibres
  x.save(); x.lineCap = "round"; for (let i = 0; i < 900; i++) { const px = r() * S, py = r() * S, a = r() * TAU, l = lerp(6, 22, r()); x.strokeStyle = `rgba(110,90,66,${lerp(0.03, 0.08, r())})`; x.lineWidth = lerp(0.6, 1.3, r()); x.beginPath(); x.moveTo(px, py); x.quadraticCurveTo(px + Math.cos(a + 0.6) * l * 0.5, py + Math.sin(a + 0.6) * l * 0.5, px + Math.cos(a) * l, py + Math.sin(a) * l); x.stroke(); } x.restore();
  const [sx, sy, sr] = [P.sun[0] * S, P.sun[1] * S, P.sun[2] * S];
  if (kind === "live") { x.save(); x.globalCompositeOperation = "multiply"; x.filter = "blur(0.8px)"; [[1.45, 0.5, 3.2], [1.9, 0.32, 2.6], [2.4, 0.18, 2.2]].forEach(([k, a, w]) => { x.strokeStyle = `rgba(180,47,62,${a})`; x.lineWidth = w; x.beginPath(); x.arc(sx, sy, sr * k, 0, TAU); x.stroke(); }); x.restore(); }
  x.save(); x.globalCompositeOperation = "multiply"; x.filter = "blur(1.2px)";
  const sg = x.createRadialGradient(sx - sr * 0.35, sy - sr * 0.35, 0, sx, sy, sr); sg.addColorStop(0, "#CC4B58"); sg.addColorStop(1, "#A82738");
  x.fillStyle = sg; x.beginPath(); x.arc(sx, sy, sr, 0, TAU); x.fill(); x.restore();
  inkLayer(x, ridgeLine(r, [[0.74, 0.15, 1], [0.36, 0.2, 0.62]], 0.5), 0.64 * S, 0.3 * S, "#7C8086", 0.3, 0.2 * S, 3, P.seed + 1);
  inkLayer(x, ridgeLine(r, [[0.56, 0.11, 0.92], [0.92, 0.13, 0.78], [0.14, 0.15, 0.62]], 0.45), 0.75 * S, 0.3 * S, "#4E5256", 0.5, 0.2 * S, 1.6, P.seed + 2);
  inkLayer(x, ridgeLine(r, [[0.84, 0.1, 1], [0.28, 0.12, 0.55]], 0.4), 0.87 * S, 0.27 * S, "#2C2A28", 0.74, 0.16 * S, 0.8, P.seed + 3);
  inkLayer(x, ridgeLine(r, [[0.02, 0.11, 1], [1.0, 0.08, 0.95]], 0.35), 1.03 * S, 0.24 * S, "#1C1916", 0.9, 0.1 * S, 0.4, P.seed + 4);
  x.save(); x.strokeStyle = "rgba(28,25,22,0.85)"; x.fillStyle = "rgba(28,25,22,0.9)"; x.lineCap = "round"; x.lineJoin = "round";
  if (kind === "video") {
    const bx = 0.6 * S, by = 0.9 * S; x.translate(bx, by); x.scale(1.55, 1.55); x.translate(-bx, -by);
    x.beginPath(); x.moveTo(bx - 46, by - 6); x.quadraticCurveTo(bx, by + 14, bx + 50, by - 9); x.quadraticCurveTo(bx + 4, by + 2, bx - 46, by - 6); x.fill();
    x.lineWidth = 3.2; x.beginPath(); x.moveTo(bx - 6, by - 4); x.lineTo(bx - 2, by - 24); x.stroke(); x.beginPath(); x.arc(bx - 1, by - 29, 5.5, 0, TAU); x.fill();
    x.lineWidth = 1.6; x.beginPath(); x.moveTo(bx - 2, by - 18); x.quadraticCurveTo(bx + 40, by - 70, bx + 92, by - 62); x.stroke();
    x.strokeStyle = "rgba(28,25,22,0.35)"; x.lineWidth = 1.4; x.beginPath(); x.moveTo(bx + 92, by - 62); x.lineTo(bx + 92, by + 4); x.stroke();
    x.strokeStyle = "rgba(28,25,22,0.3)"; x.lineWidth = 2; for (const [dx, dy, w] of [[-80, 14, 60], [40, 18, 80], [-20, 26, 46], [110, 8, 40]]) { x.beginPath(); x.moveTo(bx + dx, by + dy); x.lineTo(bx + dx + w, by + dy); x.stroke(); }
  } else if (kind === "audio") {
    const gx = 0.5 * S, gy = 0.16 * S; x.translate(gx, gy); x.scale(1.7, 1.7); x.translate(-gx, -gy); x.lineWidth = 2.6;
    for (const [dx, dy, s] of [[0, 0, 12], [-26, 15, 10], [-50, 30, 9], [24, 16, 10], [46, 30, 9], [-74, 44, 8], [70, 45, 8]]) { const px = gx + dx, py = gy + dy; x.beginPath(); x.moveTo(px - s, py - s * 0.25); x.quadraticCurveTo(px - s * 0.45, py - s * 0.6, px, py); x.quadraticCurveTo(px + s * 0.45, py - s * 0.6, px + s, py - s * 0.25); x.stroke(); }
  }
  x.restore();
  grain(x, 0.05, 77);
  vignette(x, 0.2, 0.5, 0.45, 0.4, 0.98, "#5A4A36");
  return c;
}
