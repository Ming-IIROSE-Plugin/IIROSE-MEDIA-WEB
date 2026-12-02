"use strict";
// Round-3 schemes: 蔷薇 Rose, 天幕 Sky, 流光 Silk (山水 Ink lives in ink.js). Depends on common.js (S, TAU, mk, rng, hex, rgba, lerp, clamp, mixHex,
// glPass, GLSL, grain, vignette, glow, poly, pPlay, pNote, pNoteLine, pLiveArcs).
const GLSL_EXTRA = `
float fbm5(vec2 p){ float v=0., a=.5; mat2 m=mat2(1.6,1.2,-1.2,1.6); for(int i=0;i<5;i++){ v+=a*noise(p); p=m*p+vec2(3.1,1.7); a*=.5; } return v; }
vec3 mixLab(vec3 a, vec3 b, float t){ return l2s(lab2l(mix(l2lab(s2l(a)), l2lab(s2l(b)), t))); }
`;
const shade = (h, f) => { const c = hex(h); const o = f >= 1 ? c.map((v) => v + (1 - v) * (f - 1)) : c.map((v) => v * f); return "#" + o.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0")).join(""); };

// =====================================================================
// 3 蔷薇 Rose — a rose bloom (the site is "Rose Garden"); the type is whispered by the background
// =====================================================================
const ROSE_PAL = {
  video: { seed: 101, card: "1E0710", bg: ["#3A0D17", "#110409"], deep: "#3A0510", mid: "#9E1430", light: "#DB4256", rim: "#FFB0B8" },
  audio: { seed: 202, card: "1C0812", bg: ["#331022", "#10050B"], deep: "#41071C", mid: "#A71F48", light: "#E25C7E", rim: "#FFC0CF" },
  live: { seed: 303, card: "22060C", bg: ["#430A12", "#130306"], deep: "#3F040F", mid: "#B8102D", light: "#EE3E4C", rim: "#FFB8B0" },
};
const LIGHT_ANG = -2.2;
const lightF = (a) => 0.8 + 0.32 * Math.max(0, Math.cos(a - LIGHT_ANG)) - 0.1 * Math.max(0, -Math.cos(a - LIGHT_ANG));
function petalPts(cx, cy, p) {
  const pts = [], N = 56;
  for (let i = 0; i <= N; i++) { const u = (i / N) * 2 - 1; const a = p.ang + u * p.hw; const rr = p.rad * (0.84 + 0.16 * Math.pow(Math.cos((u * Math.PI) / 2), 0.6)) * (1 + 0.015 * Math.sin(u * 9 + p.ang * 3)); pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
  for (let i = 0; i <= N; i++) { const u = 1 - (i / N) * 2; const a = p.ang + u * p.hw * 0.92; const rr = lerp(p.base, p.rad * 0.84, Math.pow(Math.abs(u), 0.5)); pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
  return pts;
}
function crescentPts(cx, cy, p) {
  const pts = [], N = 48;
  for (let i = 0; i <= N; i++) { const u = (i / N) * 2 - 1; const a = p.ang + u * p.hw; const rr = p.rad * (1 - 0.05 * u * u); pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
  for (let i = N; i >= 0; i--) { const u = (i / N) * 2 - 1; const a = p.ang + u * p.hw; const th = p.th * Math.pow(1 - u * u, 0.55); const rr = p.rad * (1 - 0.05 * u * u) - th; pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
  return pts;
}
function rimPath(cx, cy, p, crescent, inset) {
  const path = new Path2D(), N = 48;
  for (let i = 0; i <= N; i++) { const u = (i / N) * 2 - 1; const a = p.ang + u * p.hw * 0.95;
    const rr = crescent ? p.rad * (1 - 0.05 * u * u) : p.rad * (0.84 + 0.16 * Math.pow(Math.cos((u * Math.PI) / 2), 0.6)) * (1 + 0.015 * Math.sin(u * 9 + p.ang * 3));
    const q = [cx + (rr - inset) * Math.cos(a), cy + (rr - inset) * Math.sin(a)]; i ? path.lineTo(q[0], q[1]) : path.moveTo(q[0], q[1]); }
  return path;
}
function drawLeaf(x, bx, by, ang, len, wid) {
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const P = (u, v) => [bx + ca * u - sa * v, by + sa * u + ca * v];
  const path = new Path2D(); path.moveTo(bx, by);
  path.bezierCurveTo(...P(len * 0.15, wid * 1.1), ...P(len * 0.7, wid * 0.8), ...P(len, 0));
  path.bezierCurveTo(...P(len * 0.7, -wid * 0.7), ...P(len * 0.15, -wid * 0.9), bx, by);
  const g = x.createLinearGradient(...P(0, wid), ...P(0, -wid)); g.addColorStop(0, "#417F5E"); g.addColorStop(0.5, "#25513B"); g.addColorStop(1, "#143223");
  x.save(); x.shadowColor = "rgba(0,0,0,0.5)"; x.shadowBlur = 30; x.shadowOffsetY = 10; x.fillStyle = g; x.fill(path); x.restore();
  x.save(); x.strokeStyle = "rgba(150,195,165,0.32)"; x.lineWidth = 2.5; x.beginPath(); x.moveTo(bx, by); x.quadraticCurveTo(...P(len * 0.5, wid * 0.08), ...P(len * 0.95, 0)); x.stroke();
  x.lineWidth = 1.4; x.strokeStyle = "rgba(150,195,165,0.18)";
  for (let k = 1; k <= 5; k++) { const u = (len * k) / 6.5; for (const s of [1, -1]) { x.beginPath(); x.moveTo(...P(u, 0)); x.quadraticCurveTo(...P(u + len * 0.06, s * wid * 0.35), ...P(u + len * 0.12, s * wid * 0.6 * (1 - k / 7))); x.stroke(); } }
  x.restore();
}
function drawRose(x, cx, cy, R, P) {
  const r = rng(P.seed);
  const outer = [];
  const rings = [{ n: 5, rad: 1.0, hw: 0.82, base: 0.2, off: -0.25 }, { n: 5, rad: 0.85, hw: 0.74, base: 0.16, off: -0.25 + TAU / 10 }, { n: 5, rad: 0.76, hw: 0.72, base: 0.14, off: 0.35 }, { n: 4, rad: 0.68, hw: 0.8, base: 0.12, off: 0.55 }];
  for (const ring of rings) for (let i = 0; i < ring.n; i++) outer.push({ rad: ring.rad * R * (0.94 + r() * 0.1), ang: ring.off + (i * TAU) / ring.n + (r() - 0.5) * 0.3, hw: ring.hw * (0.88 + r() * 0.24), base: ring.base * R });
  for (const p of outer) {
    const f = lightF(p.ang), pts = petalPts(cx, cy, p);
    x.save(); x.shadowColor = "rgba(18,0,6,0.6)"; x.shadowBlur = R * 0.1; x.shadowOffsetX = R * 0.015; x.shadowOffsetY = R * 0.035;
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, p.rad * 1.01);
    g.addColorStop(0, shade(P.deep, f)); g.addColorStop(0.45, shade(P.deep, f)); g.addColorStop(0.8, shade(P.mid, f)); g.addColorStop(0.94, shade(P.light, f)); g.addColorStop(1, shade(P.light, f));
    x.fillStyle = g; x.fill(poly(pts)); x.restore();
    x.save(); x.lineCap = "round";
    x.filter = "blur(3px)"; x.strokeStyle = rgba(P.deep, 0.4); x.lineWidth = R * 0.03; x.stroke(rimPath(cx, cy, p, false, R * 0.04));
    x.filter = "blur(1px)"; x.strokeStyle = rgba(P.rim, 0.5 * f); x.lineWidth = R * 0.014; x.stroke(rimPath(cx, cy, p, false, 3));
    x.restore();
  }
  const N = 11;
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1), rad = R * lerp(0.56, 0.1, Math.pow(t, 0.8)), ang = 0.4 + i * 2.32, off = rad * 0.2;
    const pcx = cx - Math.cos(ang) * off, pcy = cy - Math.sin(ang) * off;
    const p = { rad, ang, hw: lerp(1.25, 1.75, t), th: rad * lerp(0.38, 0.55, t) };
    const f = lightF(ang), pts = crescentPts(pcx, pcy, p);
    x.save(); x.shadowColor = "rgba(18,0,6,0.65)"; x.shadowBlur = R * 0.06; x.shadowOffsetY = R * 0.02;
    const g = x.createRadialGradient(pcx, pcy, Math.max(0, rad - p.th), pcx, pcy, rad);
    g.addColorStop(0, shade(P.deep, f * 0.9)); g.addColorStop(0.6, shade(P.mid, f)); g.addColorStop(1, shade(P.light, f));
    x.fillStyle = g; x.fill(poly(pts)); x.restore();
    x.save(); x.lineCap = "round"; x.filter = "blur(0.8px)"; x.strokeStyle = rgba(P.rim, 0.55 * f); x.lineWidth = R * 0.011; x.stroke(rimPath(pcx, pcy, p, true, 2)); x.restore();
  }
  const cg = x.createRadialGradient(cx, cy, 0, cx, cy, R * 0.09); cg.addColorStop(0, "rgba(18,0,6,0.9)"); cg.addColorStop(1, "rgba(18,0,6,0)");
  x.fillStyle = cg; x.beginPath(); x.arc(cx, cy, R * 0.09, 0, TAU); x.fill();
}
function sRose(kind) {
  const P = ROSE_PAL[kind], r = rng(P.seed + 1);
  const c = mk(), x = c.getContext("2d");
  const cx = 0.56 * S, cy = 0.5 * S, R = 0.345 * S;
  const g = x.createRadialGradient(cx, cy, 0, cx, cy, 0.85 * S); g.addColorStop(0, P.bg[0]); g.addColorStop(1, P.bg[1]); x.fillStyle = g; x.fillRect(0, 0, S, S);
  if (kind === "audio") {
    x.save(); for (let rr = R * 1.12, k = 0; rr < S; rr += 6, k++) { x.strokeStyle = `rgba(255,214,226,${k % 5 === 0 ? 0.09 : 0.045})`; x.lineWidth = 1.3; x.beginPath(); x.arc(cx, cy, rr, 0, TAU); x.stroke(); } x.restore();
    x.save(); x.globalCompositeOperation = "screen"; const cg = x.createConicGradient(-0.7, cx, cy);
    for (const [a, b] of [[0, 0], [0.05, 0.2], [0.11, 0], [0.5, 0], [0.55, 0.14], [0.61, 0], [1, 0]]) cg.addColorStop(a, `rgba(255,205,220,${b})`);
    x.fillStyle = cg; x.beginPath(); x.arc(cx, cy, S, 0, TAU); x.arc(cx, cy, R * 1.1, 0, TAU, true); x.fill(); x.restore();
  } else if (kind === "video") {
    x.save(); x.globalCompositeOperation = "screen"; x.filter = "blur(22px)";
    const bm = x.createLinearGradient(S * 1.02, -S * 0.04, cx, cy); bm.addColorStop(0, "rgba(255,238,224,0.55)"); bm.addColorStop(1, "rgba(255,200,190,0.04)");
    x.fillStyle = bm; x.beginPath(); x.moveTo(S * 1.04, -S * 0.08); x.lineTo(cx - R * 1.25, cy - R * 0.1); x.lineTo(cx + R * 0.2, cy + R * 1.3); x.closePath(); x.fill(); x.restore();
    x.save(); x.globalCompositeOperation = "screen";
    for (let i = 0; i < 140; i++) { const u = r(), v = r(); const px = lerp(S * 1.0, cx - R * 0.5, u) + (v - 0.5) * lerp(40, R * 1.3, u); const py = lerp(-S * 0.04, cy + R * 0.5, u) + (v - 0.5) * lerp(40, R * 1.1, u);
      x.fillStyle = `rgba(255,236,222,${lerp(0.15, 0.6, r())})`; x.beginPath(); x.arc(px, py, lerp(1, 3.4, r()), 0, TAU); x.fill(); }
    x.restore();
  } else {
    x.save(); x.globalCompositeOperation = "screen"; x.filter = "blur(1px)";
    [[1.18, 0.42, 6], [1.45, 0.26, 5], [1.76, 0.14, 4]].forEach(([k, a, w]) => { x.strokeStyle = `rgba(255,110,120,${a})`; x.lineWidth = w; x.beginPath(); x.arc(cx, cy, R * k, 0, TAU); x.stroke(); });
    x.restore();
  }
  glow(x, cx, cy, R * 1.3, P.light, 0.2, "screen");
  drawLeaf(x, cx - R * 0.55, cy + R * 0.55, 2.45, R * 0.95, R * 0.3);
  drawLeaf(x, cx + R * 0.7, cy + R * 0.35, 0.45, R * 0.8, R * 0.26);
  drawRose(x, cx, cy, R, P);
  if (kind === "live") { glow(x, 0.87 * S, 0.12 * S, 0.1 * S, "#FF3B47", 0.9, "screen"); x.fillStyle = "#FFE7E4"; x.beginPath(); x.arc(0.87 * S, 0.12 * S, 0.02 * S, 0, TAU); x.fill(); }
  vignette(x, 0.5, cx / S, cy / S, 0.34, 0.88);
  grain(x, 0.08, 37);
  return c;
}

// =====================================================================
// 4 天幕 Sky — anime-style skies: dusk + power lines (video) / moonlit night (audio) / city night + mast (live)
// =====================================================================
const SKY2 = GLSL_EXTRA + `
uniform vec3 cTop, cMid, cHor, cGlow, cHi, cMd, cLo;
uniform vec2 sun; uniform float hor, glowAmt, cloudAmt, cy0, cy1, stars, cs, th, milky, sunDisc;
float cloudN(vec2 st){ vec2 q=vec2(st.x*cs, st.y*cs*2.3)+seed; vec2 w=vec2(fbm5(q*.5+1.7), fbm5(q*.5+9.2)); return fbm5(q+w*1.25); }
float starLayer(vec2 st, float scale, float thr, float size, float sd){
  vec2 g=st*scale; vec2 id=floor(g); vec2 f=fract(g)-.5; float h=hash(id+sd);
  vec2 o=vec2(hash(id+3.7+sd),hash(id+9.1+sd))-.5;
  float d=length(f-o*.7); float b=hash(id+5.5+sd);
  return step(thr,h)*smoothstep(size*(.5+b),0.,d)*(.45+.55*b);
}
void main(){
  vec2 st=vec2(uv.x,1.-uv.y);
  float y=clamp(st.y/hor,0.,1.);
  vec3 sky=mixLab(cTop,cMid,smoothstep(0.,.72,y));
  sky=mixLab(sky,cHor,smoothstep(.5,1.,y));
  vec2 dv=(st-sun)*vec2(1.,1.2); float sd=length(dv);
  sky+=cGlow*glowAmt*(exp(-sd*sd/.003)*.5+exp(-sd*sd/.03)*.38+exp(-sd*sd/.22)*.22);
  float mw=0.;
  if(milky>0.){ float k=st.y-(0.98-0.95*st.x); mw=exp(-k*k/.018)*(.35+.9*fbm5(st*7.+seed)); sky+=vec3(.6,.55,.85)*mw*milky*.2; }
  float s=starLayer(st,90.,.94,.11,seed)+starLayer(st,230.,.9,.09,seed+4.)*.55+starLayer(st,300.,.55,.07,seed+9.)*mw*milky*.8;
  sky+=vec3(1.,.96,.9)*s*stars*(1.-smoothstep(.5,.92,y));
  float band=smoothstep(cy0,cy0+.12,st.y)*(1.-smoothstep(cy1-.12,cy1,st.y));
  float n=cloudN(st)*mix(.72,1.,band);
  float dens=smoothstep(th,th+.05,n)*band;
  vec2 L=normalize(sun-st);
  float n2=cloudN(st+L*.03)*mix(.72,1.,band);
  float lit=clamp((n-n2)*7.+.5,0.,1.);
  float t1=smoothstep(.43,.51,lit), t2=smoothstep(.6,.68,lit);
  vec3 cc=mix(cLo,cMd,t1); cc=mix(cc,cHi,t2);
  float thin=1.-smoothstep(th,th+.09,n);
  cc+=cGlow*thin*.5*exp(-sd*sd/.12);
  cc=mixLab(cc,cHor,smoothstep(.55,1.,y)*.3);
  vec3 col=mix(sky,cc,dens*cloudAmt);
  if(sunDisc>0.){ float disc=smoothstep(sunDisc*1.05,sunDisc*.75,sd); col=mix(col,vec3(1.,.995,.96),disc*(1.-dens*cloudAmt*.85)); }
  col+=(hash(st*res+seed)-.5)/255.*1.5;
  gl_FragColor=vec4(col,1.);
}`;
const SKY_PAL = {
  video: { seed: 4.2, card: "2A1833", cTop: "#26296A", cMid: "#B0507E", cHor: "#FFB57E", cGlow: "#FFD8A0", cHi: "#FFE2BE", cMd: "#E79A9A", cLo: "#7E4A86", sun: [0.66, 0.79], hor: 0.84, glowAmt: 1.0, cloudAmt: 1.0, cy0: 0.04, cy1: 0.66, stars: 0, cs: 2.6, th: 0.52, milky: 0, sunDisc: 0.045, sil: "#2A1833" },
  audio: { seed: 9.6, card: "0B0D1E", cTop: "#060920", cMid: "#152257", cHor: "#4A3E7A", cGlow: "#CFD8FF", cHi: "#A8B6E8", cMd: "#5A68A8", cLo: "#1E2656", sun: [0.72, 0.22], hor: 0.86, glowAmt: 0.5, cloudAmt: 0.75, cy0: 0.36, cy1: 0.78, stars: 1.0, cs: 2.2, th: 0.56, milky: 1.0, sunDisc: 0, sil: "#0B0D1E" },
  live: { seed: 13.1, card: "0E0A16", cTop: "#0A0818", cMid: "#2A1744", cHor: "#C04B62", cGlow: "#FF9C7E", cHi: "#E58AA0", cMd: "#8A4A74", cLo: "#2E1B40", sun: [0.5, 1.1], hor: 0.8, glowAmt: 0.85, cloudAmt: 0.45, cy0: 0.2, cy1: 0.6, stars: 0.6, cs: 2.0, th: 0.6, milky: 0, sunDisc: 0, sil: "#0E0A16" },
};
function catenary(x, a, b, sag, w, col) {
  x.save(); x.strokeStyle = col; x.lineWidth = w; x.lineCap = "round"; x.beginPath();
  const N = 48; for (let i = 0; i <= N; i++) { const t = i / N; const px = lerp(a[0], b[0], t), py = lerp(a[1], b[1], t) + sag * 4 * t * (1 - t); i ? x.lineTo(px, py) : x.moveTo(px, py); }
  x.stroke(); x.restore();
}
function utilityPole(x, px, top, bottom, k, col) {
  x.save(); x.fillStyle = col;
  x.beginPath(); x.moveTo(px - 5 * k, top); x.lineTo(px + 5 * k, top); x.lineTo(px + 8 * k, bottom); x.lineTo(px - 8 * k, bottom); x.closePath(); x.fill();
  const hooks = [];
  for (const [dy, aw] of [[22, 150], [62, 112]]) { const y = top + dy * k, w = aw * k; x.fillRect(px - w / 2, y, w, 7 * k);
    for (const f of [-0.45, -0.17, 0.17, 0.45]) { const hx = px + f * w; x.fillRect(hx - 3 * k, y - 11 * k, 6 * k, 11 * k); hooks.push([hx, y - 10 * k]); } }
  x.beginPath(); x.roundRect(px - 24 * k, top + 98 * k, 30 * k, 46 * k, 6 * k); x.fill();
  for (let i = 0, yy = top + 170 * k; yy < bottom - 40; i++, yy += 34 * k) x.fillRect(i % 2 ? px + 6 * k : px - 16 * k, yy, 10 * k, 3 * k);
  x.restore();
  return hooks;
}
function suburb(x, r, col, base, opts = {}) {
  x.save(); x.fillStyle = col;
  let px = -40; const lit = [];
  while (px < S + 40) {
    if (r() < 0.2) {
      const tr = lerp(30, 58, r()), tx = px + tr, ty = base - lerp(42, 96, r());
      x.beginPath();
      for (let k = 0; k < 16; k++) { const a = r() * TAU, d = Math.sqrt(r()) * tr * 0.62, ox = tx + Math.cos(a) * d, oy = ty + Math.sin(a) * d * 0.8, rr = tr * lerp(0.28, 0.48, r()); x.moveTo(ox + rr, oy); x.arc(ox, oy, rr, 0, TAU); }
      x.fill(); x.fillRect(tx - 3, ty + tr * 0.3, 6, base - ty + 60); px += tr * 1.8;
    } else {
      const w = lerp(80, 150, r()), h = lerp(34, 70, r()), top = base - h;
      x.fillRect(px, top, w, h + 80);
      if (r() < 0.72) {
        const rh = lerp(18, 32, r()), peak = px + w * lerp(0.4, 0.6, r());
        x.beginPath(); x.moveTo(px - 10, top + 4); x.lineTo(peak - w * 0.12, top - rh); x.lineTo(peak + w * 0.12, top - rh); x.lineTo(px + w + 10, top + 4); x.closePath(); x.fill();
        if (r() < 0.4) { const w2 = w * lerp(0.4, 0.58, r()), x2 = px + w * lerp(0.12, 0.42, r()), h2 = lerp(26, 38, r()), t2 = top - rh - h2 + 12;
          x.fillRect(x2, t2, w2, h2); x.beginPath(); x.moveTo(x2 - 8, t2 + 2); x.lineTo(x2 + w2 / 2, t2 - 20); x.lineTo(x2 + w2 + 8, t2 + 2); x.closePath(); x.fill(); }
      } else {
        x.fillRect(px - 3, top - 6, w + 6, 6);
        if (r() < 0.6) { x.fillRect(px + w * 0.6, top - 26, 24, 20); x.fillRect(px + w * 0.6 + 4, top - 33, 3, 7); x.fillRect(px + w * 0.6 + 17, top - 33, 3, 7); }
      }
      if (r() < 0.3) { const ax = px + w * lerp(0.2, 0.8, r()); x.fillRect(ax - 1.5, top - 62, 3, 62); x.fillRect(ax - 15, top - 56, 30, 2.5); x.fillRect(ax - 10, top - 48, 20, 2.5); x.fillRect(ax - 6, top - 41, 12, 2.5); }
      if (opts.windows && r() < 0.5) lit.push([px + w * lerp(0.2, 0.7, r()), top + h * lerp(0.3, 0.6, r())]);
      px += w + lerp(-12, -2, r());
    }
  }
  x.restore();
  return lit;
}
function skyline(x, r, col, base, minH, maxH, winProb) {
  const wins = [];
  let px = -30;
  while (px < S + 30) {
    const w = lerp(46, 118, r()), h = (Math.pow(r(), 1.5) * (maxH - minH) + minH) * S, top = base - h;
    x.fillStyle = col; x.fillRect(px, top, w, S - top);
    if (r() < 0.4) x.fillRect(px + w * 0.18, top - 14, w * 0.28, 14);
    if (r() < 0.3) x.fillRect(px + w * 0.72, top - 44, 3, 44);
    if (winProb > 0) {
      const cols = Math.floor((w - 12) / 12), rows = Math.floor((S - top - 14) / 14), p0 = lerp(0.08, 0.4, r());
      for (let ry = 0; ry < rows; ry++) { const hot = r() < 0.14; for (let k = 0; k < cols; k++) if (r() < (hot ? 0.85 : p0 * winProb)) wins.push([px + 7 + k * 12, top + 12 + ry * 14, r()]); }
    }
    px += w + lerp(2, 10, r());
  }
  return wins;
}
function sSky(kind) {
  const P = SKY_PAL[kind], r = rng(Math.round(P.seed * 100));
  const U = { seed: P.seed, sun: { v2: P.sun }, hor: P.hor, glowAmt: P.glowAmt, cloudAmt: P.cloudAmt, cy0: P.cy0, cy1: P.cy1, stars: P.stars, cs: P.cs, th: P.th, milky: P.milky, sunDisc: P.sunDisc };
  for (const k of ["cTop", "cMid", "cHor", "cGlow", "cHi", "cMd", "cLo"]) U[k] = { v3: hex(P[k]) };
  const c = mk(), x = c.getContext("2d"); x.drawImage(glPass(SKY2, U), 0, 0);
  if (kind === "audio") {
    const mx = P.sun[0] * S, my = P.sun[1] * S, mr = 0.05 * S;
    glow(x, mx, my, mr * 5.5, "#C4D2FF", 0.22, "screen");
    const m = mk(), mm = m.getContext("2d"); mm.fillStyle = "#FFF4DC"; mm.shadowColor = "rgba(255,244,220,0.9)"; mm.shadowBlur = 22;
    mm.beginPath(); mm.arc(mx, my, mr, 0, TAU); mm.fill(); mm.globalCompositeOperation = "destination-out"; mm.shadowBlur = 0; mm.beginPath(); mm.arc(mx + mr * 0.45, my - mr * 0.28, mr * 0.9, 0, TAU); mm.fill();
    x.drawImage(m, 0, 0);
  }
  if (kind === "live") {
    // haze + far skyline + near skyline with lit windows + lattice mast
    const far = mk(), fx = far.getContext("2d"); skyline(fx, r, "#3A2240", S * 0.84, 0.08, 0.22, 0);
    x.save(); x.globalAlpha = 0.85; x.drawImage(far, 0, 0); x.restore();
    glow(x, 0.5 * S, 0.9 * S, 0.6 * S, "#FF8A7A", 0.22, "screen");
    const near = mk(), nx = near.getContext("2d"); const wins = skyline(nx, r, P.sil, S * 0.9, 0.06, 0.3, 1);
    x.drawImage(near, 0, 0);
    for (const [wx, wy, k] of wins) { x.fillStyle = k < 0.72 ? `rgba(255,208,150,${lerp(0.4, 0.85, k)})` : `rgba(255,150,175,${lerp(0.45, 0.85, k)})`; x.fillRect(wx, wy, 6, 8); }
    const mx = 0.68 * S, top = 0.13 * S, bot = 0.92 * S, half = (y) => lerp(4, 58, Math.pow((y - top) / (bot - top), 1.25));
    x.save(); x.strokeStyle = P.sil; x.fillStyle = P.sil; x.lineWidth = 6;
    x.beginPath(); x.moveTo(mx - half(top), top); for (let y = top; y <= bot; y += 8) x.lineTo(mx - half(y), y); x.moveTo(mx + half(top), top); for (let y = top; y <= bot; y += 8) x.lineTo(mx + half(y), y); x.stroke();
    x.lineWidth = 2.6; for (let y = top + 16; y < bot - 10; y += 30) { const y2 = y + 30; x.beginPath(); x.moveTo(mx - half(y), y); x.lineTo(mx + half(y2), y2); x.moveTo(mx + half(y), y); x.lineTo(mx - half(y2), y2); x.moveTo(mx - half(y), y); x.lineTo(mx + half(y), y); x.stroke(); }
    x.fillRect(mx - 2.5, top - 0.085 * S, 5, 0.085 * S);
    const p1 = top + 0.2 * S, p2 = top + 0.44 * S;
    x.fillRect(mx - half(p1) - 16, p1, half(p1) * 2 + 32, 11); x.fillRect(mx - half(p2) - 20, p2, half(p2) * 2 + 40, 12);
    x.restore();
    for (const [lx, ly, k] of [[mx, top - 0.085 * S, 1], [mx - half(p1) - 12, p1, 0.6], [mx + half(p1) + 12, p1, 0.6], [mx - half(p2) - 16, p2, 0.5], [mx + half(p2) + 16, p2, 0.5]]) {
      glow(x, lx, ly, 80 * k, "#FF2D3D", 0.95 * k, "screen"); x.fillStyle = "#FFDAD6"; x.beginPath(); x.arc(lx, ly, 5.5 * k + 2, 0, TAU); x.fill(); }
  } else {
    const near = utilityPole(x, 0.83 * S, 0.15 * S, S * 1.02, 1, P.sil);
    const far = utilityPole(x, 0.13 * S, 0.5 * S, S * 0.95, 0.42, P.sil);
    near.forEach((h, i) => catenary(x, far[i], h, 0.05 * S + (i % 4) * 4, 2.4, P.sil));
    far.forEach((h, i) => catenary(x, [-0.06 * S, h[1] + 0.035 * S], h, 0.012 * S, 1.6, P.sil));
    near.slice(0, 4).forEach((h, i) => catenary(x, h, [1.06 * S, h[1] + 0.05 * S + i * 8], 0.02 * S, 2.4, P.sil));
    const lit = suburb(x, r, P.sil, S * 0.94, { windows: kind === "audio" });
    for (const [wx, wy] of lit) { glow(x, wx + 5, wy + 6, 26, "#FFC98A", 0.55, "screen"); x.fillStyle = "#FFD9A0"; x.fillRect(wx, wy, 10, 12); }
    if (kind === "video") { x.save(); x.strokeStyle = P.sil; x.lineWidth = 3; x.lineCap = "round";
      for (const [bx, by, bs] of [[0.46, 0.3, 14], [0.52, 0.26, 10], [0.4, 0.34, 9]]) { x.beginPath(); x.moveTo(bx * S - bs, by * S - bs * 0.3); x.quadraticCurveTo(bx * S - bs * 0.4, by * S - bs * 0.6, bx * S, by * S); x.quadraticCurveTo(bx * S + bs * 0.4, by * S - bs * 0.6, bx * S + bs, by * S - bs * 0.3); x.stroke(); }
      x.restore(); }
  }
  grain(x, 0.06, 41);
  return c;
}

// =====================================================================
// 5 流光 Silk — luminous twisted ribbons: play loop / sound wave / broadcast arcs
// =====================================================================
const SILK_PAL = {
  video: { card: "140A10", cols: ["#FF4D6D", "#FF8C66", "#FFC46B"], bg: "#1A0E14" },
  audio: { card: "110B18", cols: ["#9D6BFF", "#FF4D8D", "#FF9A6B"], bg: "#150E1E" },
  live: { card: "17080C", cols: ["#FF3048", "#FF5A5A", "#FF9B70"], bg: "#1E0B10" },
};
function gradCol(cols, u) { const k = clamp(u, 0, 1) * (cols.length - 1); const i = Math.min(Math.floor(k), cols.length - 2); return mixHex(cols[i], cols[i + 1], k - i); }
function resample(pts, n, closed) {
  const seg = []; let tot = 0; const m = pts.length;
  for (let i = 0; i < (closed ? m : m - 1); i++) { const a = pts[i], b = pts[(i + 1) % m]; const l = Math.hypot(b[0] - a[0], b[1] - a[1]); seg.push([a, b, l]); tot += l; }
  const out = []; let si = 0, acc = 0;
  for (let k = 0; k <= n; k++) { const d = (k / n) * tot; while (si < seg.length - 1 && acc + seg[si][2] < d) { acc += seg[si][2]; si++; } const [a, b, l] = seg[si]; const t = l ? (d - acc) / l : 0; out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t)]); }
  return out;
}
function roundTriPts(cx, cy, s, rr) {
  const P = [[cx - 0.34 * s, cy - 0.5 * s], [cx + 0.52 * s, cy], [cx - 0.34 * s, cy + 0.5 * s]];
  const out = [];
  for (let i = 0; i < 3; i++) {
    const a = P[(i + 2) % 3], b = P[i], c = P[(i + 1) % 3];
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]]; const l1 = Math.hypot(...v1), l2 = Math.hypot(...v2);
    const u1 = [v1[0] / l1, v1[1] / l1], u2 = [v2[0] / l2, v2[1] / l2];
    const ang = Math.acos(u1[0] * u2[0] + u1[1] * u2[1]); const d = (rr * s) / Math.tan(ang / 2);
    const p1 = [b[0] + u1[0] * d, b[1] + u1[1] * d], p2 = [b[0] + u2[0] * d, b[1] + u2[1] * d];
    for (let k = 0; k <= 16; k++) { const t = k / 16; out.push([lerp(lerp(p1[0], b[0], t), lerp(b[0], p2[0], t), t), lerp(lerp(p1[1], b[1], t), lerp(b[1], p2[1], t), t)]); }
  }
  return out;
}
function catmull(pts, seg) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < seg; k++) { const t = k / seg, t2 = t * t, t3 = t2 * t; out.push([0, 1].map((d) => 0.5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3))); }
  }
  out.push(pts[pts.length - 1]); return out;
}
function ribbon(lx, center, width, twists, cols, opts = {}) {
  const K = opts.K ?? 70, n = center.length, alpha = opts.alpha ?? 0.22, lw = opts.lw ?? 1.6;
  const nrm = center.map((p, i) => { const a = center[Math.max(0, i - 1)], b = center[Math.min(n - 1, i + 1)]; const dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l]; });
  lx.lineWidth = lw; lx.lineCap = "round";
  for (let j = 0; j < K; j++) {
    const t = j / (K - 1); let prev = null;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), th = (opts.phase ?? 0) + twists * TAU * u + Math.PI * t, off = width(u) * Math.cos(th);
      const q = [center[i][0] + nrm[i][0] * off, center[i][1] + nrm[i][1] * off];
      if (prev) { const face = 0.35 + 0.65 * Math.pow(Math.abs(Math.sin(th)), 0.5); lx.strokeStyle = rgba(gradCol(cols, opts.colAlong ? opts.colAlong(u, t) : u), alpha * face * (opts.fade ? opts.fade(u) : 1)); lx.beginPath(); lx.moveTo(prev[0], prev[1]); lx.lineTo(q[0], q[1]); lx.stroke(); }
      prev = q;
    }
  }
}
function sSilk(kind) {
  const P = SILK_PAL[kind];
  const c = mk(), x = c.getContext("2d");
  const g = x.createRadialGradient(0.58 * S, 0.46 * S, 0, 0.55 * S, 0.5 * S, 0.85 * S); g.addColorStop(0, P.bg); g.addColorStop(1, "#070507"); x.fillStyle = g; x.fillRect(0, 0, S, S);
  const L = mk(), lx = L.getContext("2d"); lx.globalCompositeOperation = "lighter";
  const cx = 0.53 * S, cy = 0.5 * S;
  if (kind === "audio") {
    const center = []; for (let i = 0; i <= 420; i++) { const u = i / 420; center.push([lerp(-0.06, 1.06, u) * S, (0.5 + 0.07 * Math.sin(TAU * 0.85 * u + 0.5)) * S]); }
    ribbon(lx, center, (u) => (0.035 + 0.16 * Math.pow(Math.sin(Math.PI * u), 1.6)) * S, 1.75, P.cols, { K: 100, alpha: 0.2 });
    ribbon(lx, center.map(([a, b]) => [a, b + 0.015 * S]), (u) => (0.02 + 0.09 * Math.pow(Math.sin(Math.PI * u), 2)) * S, 2.6, P.cols, { K: 44, alpha: 0.12, phase: 1.3 });
  } else if (kind === "video") {
    // a beam of light thrown across the frame, widening like a projector cone
    const ctrl = [[-0.12, 0.9], [0.22, 0.72], [0.52, 0.5], [0.8, 0.3], [1.14, 0.12]].map(([a, b]) => [a * S, b * S]);
    const center = resample(catmull(ctrl, 60), 700, false);
    ribbon(lx, center, (u) => (0.018 + 0.15 * Math.pow(u, 1.4)) * S, 1.3, P.cols, { K: 100, alpha: 0.18 });
    ribbon(lx, center.map(([a, b]) => [a, b + 0.02 * S]), (u) => (0.01 + 0.07 * Math.pow(u, 1.6)) * S, 2.2, P.cols, { K: 40, alpha: 0.1, phase: 1.1 });
  } else {
    // a red carrier wave with a bright dot riding on it: on air
    const center = []; for (let i = 0; i <= 420; i++) { const u = i / 420; center.push([lerp(-0.06, 1.06, u) * S, (0.54 + 0.06 * Math.sin(TAU * 1.1 * u + 1.9)) * S]); }
    ribbon(lx, center, (u) => (0.03 + 0.1 * Math.pow(Math.sin(Math.PI * u), 1.4)) * S, 2.4, P.cols, { K: 90, alpha: 0.2 });
  }
  x.save(); x.globalCompositeOperation = "lighter"; x.filter = "blur(16px)"; x.globalAlpha = 0.9; x.drawImage(L, 0, 0); x.filter = "blur(4px)"; x.globalAlpha = 0.6; x.drawImage(L, 0, 0); x.filter = "none"; x.globalAlpha = 1; x.drawImage(L, 0, 0); x.restore();
  if (kind === "live") { const dx = 0.66 * S, dy = (0.54 + 0.06 * Math.sin(TAU * 1.1 * ((0.66 + 0.06) / 1.12) + 1.9)) * S; glow(x, dx, dy, 0.17 * S, "#FF4050", 0.95, "lighter"); x.fillStyle = "#FFEDEA"; x.beginPath(); x.arc(dx, dy, 0.03 * S, 0, TAU); x.fill(); }
  vignette(x, 0.45, 0.55, 0.5, 0.3, 0.85);
  grain(x, 0.07, 53);
  return c;
}

