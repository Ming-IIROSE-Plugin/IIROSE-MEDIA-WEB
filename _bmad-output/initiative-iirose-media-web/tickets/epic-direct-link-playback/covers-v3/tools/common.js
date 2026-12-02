"use strict";
// Round-3 default covers: full-bleed artwork, not icons. 1024×1024 canvas, downscaled to 512 afterwards.
const S = 1024, TAU = Math.PI * 2;
const mk = (w = S, h = S) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hex = (h) => { h = h.replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
const rgba = (h, a) => { const c = hex(h).map((v) => Math.round(v * 255)); return `rgba(${c[0]},${c[1]},${c[2]},${a})`; };
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mixHex = (h1, h2, t) => { const a = hex(h1), b = hex(h2); return "#" + a.map((v, i) => Math.round(lerp(v, b[i], t) * 255).toString(16).padStart(2, "0")).join(""); };

// ---------- WebGL full-screen pass ----------
const VS = "attribute vec2 p;varying vec2 uv;void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}";
const GLSL = `
precision highp float;
varying vec2 uv;
uniform vec2 res;
uniform float seed;
float hash(vec2 p){ p=fract(p*vec2(443.897,441.423)); p+=dot(p,p.yx+19.19); return fract((p.x+p.y)*p.x); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x), mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x), u.y); }
float fbm(vec2 p){ float v=0., a=.5; mat2 m=mat2(1.6,1.2,-1.2,1.6); for(int i=0;i<7;i++){ v+=a*noise(p); p=m*p+vec2(3.1,1.7); a*=.5; } return v; }
vec3 s2l(vec3 c){ return pow(max(c,0.), vec3(2.2)); }
vec3 l2s(vec3 c){ return pow(max(c,0.), vec3(1./2.2)); }
vec3 l2lab(vec3 c){
  float l=.4122214708*c.r+.5363325363*c.g+.0514459929*c.b;
  float m=.2119034982*c.r+.6806995451*c.g+.1073969566*c.b;
  float s=.0883024619*c.r+.2817188376*c.g+.6299787005*c.b;
  l=pow(max(l,0.),1./3.); m=pow(max(m,0.),1./3.); s=pow(max(s,0.),1./3.);
  return vec3(.2104542553*l+.7936177850*m-.0040720468*s, 1.9779984951*l-2.4285922050*m+.4505937099*s, .0259040371*l+.7827717662*m-.8086757660*s);
}
vec3 lab2l(vec3 c){
  float l=c.x+.3963377774*c.y+.2158037573*c.z;
  float m=c.x-.1055613458*c.y-.0638541728*c.z;
  float s=c.x-.0894841775*c.y-1.2914855480*c.z;
  l=l*l*l; m=m*m*m; s=s*s*s;
  return vec3(4.0767416621*l-3.3077115913*m+.2309699292*s, -1.2684380046*l+2.6097574011*m-.3413193965*s, -.0041960863*l-.7034186147*m+1.7076147010*s);
}
`;
function glPass(frag, uni = {}, w = S, h = S) {
  const c = mk(w, h);
  const g = c.getContext("webgl", { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false });
  if (!g) throw new Error("WebGL unavailable");
  const sh = (t, src) => { const o = g.createShader(t); g.shaderSource(o, src); g.compileShader(o); if (!g.getShaderParameter(o, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(o)); return o; };
  const pr = g.createProgram();
  g.attachShader(pr, sh(g.VERTEX_SHADER, VS));
  g.attachShader(pr, sh(g.FRAGMENT_SHADER, GLSL + frag));
  g.linkProgram(pr);
  if (!g.getProgramParameter(pr, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(pr));
  g.useProgram(pr);
  const b = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, b);
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
  const loc = g.getAttribLocation(pr, "p"); g.enableVertexAttribArray(loc); g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
  const set = (k, v) => { const l = g.getUniformLocation(pr, k); if (!l) return;
    if (typeof v === "number") g.uniform1f(l, v);
    else if (v.v2) g.uniform2fv(l, v.v2); else if (v.v3) g.uniform3fv(l, v.v3); else if (v.fv) g.uniform1fv(l, v.fv); };
  set("res", { v2: [w, h] });
  for (const [k, v] of Object.entries(uni)) set(k, v);
  g.viewport(0, 0, w, h); g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  return c;
}

// ---------- shared finishing ----------
function grain(x, amt = 0.08, seed = 7, cell = 2) {
  const n = mk(S / cell, S / cell), nx = n.getContext("2d"); const id = nx.createImageData(n.width, n.height); const r = rng(seed);
  for (let i = 0; i < id.data.length; i += 4) { const v = clamp(128 + (r() + r() + r() - 1.5) * 150, 0, 255); id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255; }
  nx.putImageData(id, 0, 0);
  x.save(); x.globalCompositeOperation = "overlay"; x.globalAlpha = amt; x.imageSmoothingEnabled = false; x.drawImage(n, 0, 0, S, S); x.restore();
}
function vignette(x, a = 0.4, cx = 0.5, cy = 0.5, r0 = 0.3, r1 = 0.8, col = "#000000") {
  const g = x.createRadialGradient(cx * S, cy * S, r0 * S, cx * S, cy * S, r1 * S);
  g.addColorStop(0, rgba(col, 0)); g.addColorStop(1, rgba(col, a)); x.fillStyle = g; x.fillRect(0, 0, S, S);
}
function glow(x, cx, cy, r, col, a, op = "screen") {
  x.save(); x.globalCompositeOperation = op; const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, rgba(col, a)); g.addColorStop(0.4, rgba(col, a * 0.45)); g.addColorStop(1, rgba(col, 0)); x.fillStyle = g; x.fillRect(0, 0, S, S); x.restore();
}
const poly = (pts) => { const p = new Path2D(); pts.forEach(([a, b], i) => (i ? p.lineTo(a, b) : p.moveTo(a, b))); p.closePath(); return p; };

// ---------- glyphs ----------
function pPlay(cx, cy, s, rr = 0.15) {
  const p = new Path2D(); const P = [[cx - 0.34 * s, cy - 0.5 * s], [cx + 0.52 * s, cy], [cx - 0.34 * s, cy + 0.5 * s]];
  p.moveTo((P[0][0] + P[2][0]) / 2, (P[0][1] + P[2][1]) / 2);
  for (let i = 0; i < 3; i++) { const a = P[i], b = P[(i + 1) % 3]; p.arcTo(a[0], a[1], b[0], b[1], rr * s); }
  p.closePath(); return p;
}
function pNote(cx, cy, s) { // filled beamed eighth notes
  const p = new Path2D(); const rx = 0.185 * s, ry = 0.135 * s, rot = -0.42, sw = 0.085 * s;
  const h1 = [cx - 0.29 * s, cy + 0.34 * s], h2 = [cx + 0.31 * s, cy + 0.24 * s];
  p.ellipse(h1[0], h1[1], rx, ry, rot, 0, TAU); p.ellipse(h2[0], h2[1], rx, ry, rot, 0, TAU);
  const x1 = h1[0] + 0.172 * s, x2 = h2[0] + 0.172 * s, b1 = cy - 0.46 * s, b2 = cy - 0.56 * s, bt = 0.165 * s;
  p.rect(x1 - sw, b1, sw, h1[1] - b1); p.rect(x2 - sw, b2, sw, h2[1] - b2);
  p.moveTo(x1 - sw, b1); p.lineTo(x2, b2); p.lineTo(x2, b2 + bt); p.lineTo(x1 - sw, b1 + bt); p.closePath();
  return p;
}
function pNoteLine(cx, cy, s) { // stroke version (neon)
  const p = new Path2D(); const rx = 0.16 * s, ry = 0.115 * s, rot = -0.42;
  const h1 = [cx - 0.29 * s, cy + 0.34 * s], h2 = [cx + 0.31 * s, cy + 0.24 * s];
  p.ellipse(h1[0], h1[1], rx, ry, rot, 0, TAU); p.moveTo(h2[0] + rx, h2[1]); p.ellipse(h2[0], h2[1], rx, ry, rot, 0, TAU);
  const x1 = h1[0] + 0.15 * s, x2 = h2[0] + 0.15 * s, b1 = cy - 0.44 * s, b2 = cy - 0.54 * s;
  p.moveTo(x1, h1[1] - 0.06 * s); p.lineTo(x1, b1); p.lineTo(x2, b2); p.lineTo(x2, h2[1] - 0.06 * s);
  return p;
}
function pLiveArcs(cx, cy, s, sp = 0.72) {
  const p = new Path2D();
  for (const r of [0.34 * s, 0.6 * s]) {
    p.moveTo(cx + r * Math.cos(-sp), cy + r * Math.sin(-sp)); p.arc(cx, cy, r, -sp, sp);
    p.moveTo(cx + r * Math.cos(Math.PI - sp), cy + r * Math.sin(Math.PI - sp)); p.arc(cx, cy, r, Math.PI - sp, Math.PI + sp);
  }
  return p;
}

