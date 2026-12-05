"""Generate 5 direct-link default cover schemes (video / audio / live), 512x512 SVG.

Usage: python3 -I gen.py <fonts_dir> <out_dir>
Text is converted to outlines so every SVG is self-contained.
"""

import math
import os
import sys

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont

FONTS, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)

# ---- palette (DESIGN.md) -------------------------------------------------
PAPER = "#F5F2EC"
RAIL = "#EDE8DF"
SHEET = "#FBFAF7"
THUMB = "#E6E0D6"
RULE = "#E2DCD1"
INK = "#1C1916"
INK2 = "#5F5850"
INK3 = "#6B655D"
ROSE = "#B42F3E"
ROSE_D = "#E3606C"
INK_D = "#EDE7DD"


# ---- text to outlines ----------------------------------------------------
class Face:
    def __init__(self, file):
        self.font = TTFont(os.path.join(FONTS, file))
        self.gs = self.font.getGlyphSet()
        self.cmap = self.font.getBestCmap()
        self.upm = self.font["head"].unitsPerEm

    def glyph(self, ch):
        name = self.cmap[ord(ch)]
        pen = SVGPathPen(self.gs)
        self.gs[name].draw(pen)
        bp = BoundsPen(self.gs)
        self.gs[name].draw(bp)
        return pen.getCommands(), self.gs[name].width, bp.bounds


SERIF = Face("NotoSerifSC-900-subset.ttf")
SERIF6 = Face("NotoSerifSC-600-subset.ttf")
OSWALD = Face("Oswald-600.ttf")
MONO = Face("JetBrainsMono-700.ttf")


def glyph_centered(face, ch, cx, cy, size, fill, extra=""):
    """One glyph, its ink box centred on (cx, cy), em = size px."""
    d, _, (x0, y0, x1, y1) = face.glyph(ch)
    s = size / face.upm
    gx = cx - (x0 + x1) / 2 * s
    gy = cy + (y0 + y1) / 2 * s
    return (
        f'<path d="{d}" fill="{fill}" {extra} '
        f'transform="translate({gx:.2f} {gy:.2f}) scale({s:.5f} {-s:.5f})"/>'
    )


def text_line(face, text, cx, baseline, size, fill, tracking=0.0, extra=""):
    """A line of text centred on cx (advance-based), tracking in px."""
    s = size / face.upm
    parts, widths = [], []
    for ch in text:
        if ch == " ":
            widths.append(face.gs[face.cmap[32]].width * s)
            parts.append(None)
            continue
        d, adv, _ = face.glyph(ch)
        parts.append(d)
        widths.append(adv * s)
    total = sum(widths) + tracking * (len(text) - 1)
    x = cx - total / 2
    out = []
    for d, w in zip(parts, widths):
        if d:
            out.append(
                f'<path d="{d}" transform="translate({x:.2f} {baseline:.2f}) '
                f'scale({s:.5f} {-s:.5f})"/>'
            )
        x += w + tracking
    return f'<g fill="{fill}" {extra}>{"".join(out)}</g>'


def svg(body, defs=""):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" '
        f'viewBox="0 0 512 512"><defs>{defs}</defs>{body}</svg>'
    )


def arc(cx, cy, r, a0, a1):
    """SVG arc path from angle a0 to a1 (degrees, clockwise, 0 = +x)."""
    p0 = (cx + r * math.cos(math.radians(a0)), cy + r * math.sin(math.radians(a0)))
    p1 = (cx + r * math.cos(math.radians(a1)), cy + r * math.sin(math.radians(a1)))
    large = 1 if (a1 - a0) % 360 > 180 else 0
    return f"M{p0[0]:.2f} {p0[1]:.2f}A{r} {r} 0 {large} 1 {p1[0]:.2f} {p1[1]:.2f}"


def write(name, content):
    with open(os.path.join(OUT, name + ".svg"), "w", encoding="utf-8") as f:
        f.write(content)


# =========================================================================
# 1 · 朱印 Seal — paper, one rose seal, carved Song character
# =========================================================================
def seal(kind):
    char = {"video": "影", "audio": "音", "live": "播"}[kind]
    note = {"video": "视频", "audio": "音频", "live": "直播"}[kind]
    defs = (
        '<radialGradient id="pp" cx="50%" cy="46%" r="72%">'
        '<stop offset="0" stop-color="#F8F4ED"/><stop offset="1" stop-color="#EAE3D7"/>'
        "</radialGradient>"
        # stamp impression: organic edge + soft density mottling + rare specks
        '<filter id="imp" x="-6%" y="-6%" width="112%" height="112%">'
        '<feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" seed="11" result="wob"/>'
        '<feDisplacementMap in="SourceGraphic" in2="wob" scale="6" xChannelSelector="R" yChannelSelector="G" result="d"/>'
        '<feTurbulence type="fractalNoise" baseFrequency="0.012" numOctaves="2" seed="4" result="lo"/>'
        '<feColorMatrix in="lo" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -0.9 0 0 0 1.32" result="mott"/>'
        '<feTurbulence type="fractalNoise" baseFrequency="0.42" numOctaves="1" seed="9" result="hi"/>'
        '<feColorMatrix in="hi" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -42 0 0 0 33" result="speck"/>'
        '<feComposite in="mott" in2="speck" operator="in" result="mask"/>'
        '<feComposite in="d" in2="mask" operator="in"/>'
        "</filter>"
    )
    s = 340
    x = (512 - s) / 2 - 10
    y = (512 - s) / 2 - 14
    cx, cy = x + s / 2, y + s / 2
    body = (
        '<rect width="512" height="512" fill="url(#pp)"/>'
        f'<g filter="url(#imp)" transform="rotate(-1.8 {cx} {cy})">'
        f'<rect x="{x}" y="{y}" width="{s}" height="{s}" rx="26" fill="{ROSE}"/>'
        f'<rect x="{x + 15}" y="{y + 15}" width="{s - 30}" height="{s - 30}" rx="15" '
        f'fill="none" stroke="#F6EEE6" stroke-width="5"/>'
        + glyph_centered(SERIF, char, cx, cy, 226, "#F8F0E8")
        + "</g>"
        # inscription column (款): small vertical caption beside the seal
        + glyph_centered(SERIF6, note[0], 458, y + s - 70, 28, INK2)
        + glyph_centered(SERIF6, note[1], 458, y + s - 37, 28, INK2)
        + f'<rect x="452" y="{y + s - 14}" width="12" height="12" rx="2" fill="{ROSE}"/>'
    )
    return svg(body, defs)


# =========================================================================
# 2 · 构成 Bauhaus — paper, ink and rose shapes bleeding off the edge
# =========================================================================
B_BG = "#EEE8DE"
B_MID = "#D6CBBA"


def bauhaus(kind):
    if kind == "video":
        perf = "".join(
            f'<rect x="22" y="{y}" width="26" height="18" rx="4" fill="{B_BG}"/>'
            for y in range(188, 512, 40)
        )
        body = (
            f'<rect width="512" height="512" fill="{B_BG}"/>'
            f'<circle cx="408" cy="112" r="64" fill="{B_MID}"/>'
            f'<rect x="0" y="160" width="344" height="352" fill="{INK}"/>' + perf +
            f'<path d="M196 236 L196 436 L376 336 Z" fill="{ROSE}" stroke="{ROSE}" '
            'stroke-width="18" stroke-linejoin="round"/>'
        )
    elif kind == "audio":
        grooves = "".join(
            f'<circle cx="320" cy="324" r="{r}" fill="none" stroke="#3A342E" stroke-width="2.5"/>'
            for r in (196, 176, 156, 136, 116)
        )
        body = (
            f'<rect width="512" height="512" fill="{B_BG}"/>'
            f'<path d="M0 0 H196 A196 196 0 0 1 0 196 Z" fill="{B_MID}"/>'
            f'<circle cx="320" cy="324" r="220" fill="{INK}"/>' + grooves +
            f'<path d="{arc(320, 324, 186, 200, 250)}" fill="none" stroke="#5A524A" stroke-width="5" stroke-linecap="round"/>'
            f'<circle cx="320" cy="324" r="76" fill="{ROSE}"/>'
            f'<circle cx="320" cy="324" r="10" fill="{B_BG}"/>'
        )
    else:  # live
        ax, ay = 236, 214
        arcs = "".join(
            f'<path d="{arc(ax, ay, r, a0, a1)}" fill="none" stroke="{INK}" '
            f'stroke-width="26" stroke-linecap="butt"/>'
            for r in (96, 150)
            for a0, a1 in ((-42, 42), (138, 222))
        )
        body = (
            f'<rect width="512" height="512" fill="{B_BG}"/>'
            f'<circle cx="470" cy="470" r="150" fill="{B_MID}"/>'
            f'<path d="M{ax} {ay} L{ax + 74} 512 H{ax - 74} Z" fill="{INK}"/>'
            f'<path d="M{ax - 40} 360 H{ax + 40} M{ax - 58} 432 H{ax + 58}" stroke="{B_BG}" stroke-width="10"/>'
            + arcs +
            f'<circle cx="{ax}" cy="{ay}" r="50" fill="{ROSE}"/>'
        )
    return svg(body)


# =========================================================================
# 3 · 器物 Still life — clapperboard / vinyl in sleeve / ON AIR lightbox
# =========================================================================
O_BG = "#ECE5DA"
O_FLOOR = "#E1D8C9"
CHALK = "#EFE8DC"


def objects(kind):
    defs = (
        '<filter id="soft" x="-30%" y="-60%" width="160%" height="220%">'
        '<feGaussianBlur stdDeviation="8"/></filter>'
        '<linearGradient id="wall" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="#F3EEE6"/><stop offset="1" stop-color="{O_BG}"/>'
        "</linearGradient>"
    )
    floor_y = 420
    base = (
        '<rect width="512" height="512" fill="url(#wall)"/>'
        f'<rect x="0" y="{floor_y}" width="512" height="{512 - floor_y}" fill="{O_FLOOR}"/>'
    )
    if kind == "video":
        bx, by, bw, bh, sh = 92, 214, 328, 206, 40
        stripe = lambda i, y0: f'<path d="M{i * 52 - 6} {y0} h30 l-24 {sh} h-30 z" fill="{ROSE}"/>'
        defs += (
            f'<clipPath id="lo"><rect x="0" y="0" width="{bw}" height="{sh}" rx="5"/></clipPath>'
        )
        stick = (
            f'<rect x="0" y="0" width="{bw}" height="{sh}" rx="5" fill="{SHEET}"/>'
            f'<g clip-path="url(#lo)">' + "".join(stripe(i, 0) for i in range(0, 8)) + "</g>"
        )
        lab = lambda t, x, y: text_line(MONO, t, x, y, 13, CHALK, tracking=2.2, extra='fill-opacity=".5"')
        val = lambda t, x, y, s=34: text_line(MONO, t, x, y, s, CHALK, tracking=1, extra='fill-opacity=".82"')
        body = (
            base
            + f'<ellipse cx="256" cy="{floor_y + 2}" rx="190" ry="12" fill="#3A2A20" opacity=".22" filter="url(#soft)"/>'
            + f'<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="14" fill="{INK}"/>'
            + f'<path d="M{bx + 20} {by + 76} H{bx + bw - 20} M{bx + 20} {by + 144} H{bx + bw - 20} M{bx + 172} {by + 76} V{by + 190}" stroke="{CHALK}" stroke-opacity=".3" stroke-width="2.5" stroke-linecap="round"/>'
            + lab("PROD.", bx + 52, by + 30)
            + val("DIRECT LINK", bx + 164, by + 60, 30)
            + lab("SCENE", bx + 56, by + 98)
            + val("01", bx + 96, by + 132)
            + lab("TAKE", bx + 214, by + 98)
            + val("1", bx + 250, by + 132)
            + lab("ROLL", bx + 52, by + 166)
            + val("A", bx + 96, by + 194, 26)
            + f'<circle cx="{bx + bw - 44}" cy="{by + 176}" r="10" fill="{ROSE}"/>'
            + f'<g transform="translate({bx} {by - sh})">{stick}</g>'
            + f'<g transform="translate({bx} {by - sh - 6}) rotate(-15 8 {sh}) translate(0 {-sh + 2})">{stick}</g>'
            + f'<circle cx="{bx + 12}" cy="{by - sh - 2}" r="8" fill="{INK2}"/>'
        )
    elif kind == "audio":
        rcx, rcy, rr = 366, 276, 128
        grooves = "".join(
            f'<circle cx="{rcx}" cy="{rcy}" r="{r}" fill="none" stroke="#39332D" stroke-width="2"/>'
            for r in range(60, 124, 8)
        )
        sx, sy, ss = 84, 140, 280
        mx, my = sx + ss / 2, sy + 118
        body = (
            base
            + f'<ellipse cx="282" cy="{floor_y + 2}" rx="206" ry="12" fill="#3A2A20" opacity=".22" filter="url(#soft)"/>'
            + f'<circle cx="{rcx}" cy="{rcy}" r="{rr}" fill="{INK}"/>' + grooves
            + f'<path d="{arc(rcx, rcy, 108, -72, -18)}" fill="none" stroke="#75695E" stroke-width="5" stroke-linecap="round"/>'
            + f'<circle cx="{rcx}" cy="{rcy}" r="46" fill="#EADCC2"/>'
            + f'<circle cx="{rcx}" cy="{rcy}" r="46" fill="none" stroke="{ROSE}" stroke-width="6"/>'
            + f'<circle cx="{rcx}" cy="{rcy}" r="7" fill="{INK}"/>'
            # sleeve with the desk brand mark printed on it
            + f'<rect x="{sx}" y="{sy}" width="{ss}" height="{ss}" rx="6" fill="{ROSE}"/>'
            + f'<circle cx="{mx}" cy="{my}" r="74" fill="none" stroke="#F6E6E2" stroke-width="13"/>'
            + f'<circle cx="{mx}" cy="{my}" r="20" fill="none" stroke="#F6E6E2" stroke-width="11"/>'
            + f'<path d="{arc(mx, my, 47, -72, -2)}" fill="none" stroke="#F6E6E2" stroke-width="10" stroke-linecap="round"/>'
            + f'<rect x="{sx + 26}" y="{sy + ss - 58}" width="96" height="9" rx="4.5" fill="#F6E6E2" fill-opacity=".92"/>'
            + f'<rect x="{sx + 26}" y="{sy + ss - 40}" width="58" height="7" rx="3.5" fill="#F6E6E2" fill-opacity=".6"/>'
            + f'<path d="M{sx + ss + 1.5} {sy + 2} V{sy + ss - 2}" stroke="#000" stroke-opacity=".2" stroke-width="3"/>'
        )
    else:  # live
        defs += (
            '<radialGradient id="glow" cx="50%" cy="50%" r="50%">'
            '<stop offset="0" stop-color="#F0505C" stop-opacity=".5"/>'
            '<stop offset=".6" stop-color="#F0505C" stop-opacity=".12"/>'
            '<stop offset="1" stop-color="#F0505C" stop-opacity="0"/></radialGradient>'
            '<linearGradient id="face" x1="0" y1="0" x2="0" y2="1">'
            '<stop offset="0" stop-color="#EA5562"/><stop offset="1" stop-color="#C23443"/></linearGradient>'
            '<linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">'
            '<stop offset="0" stop-color="#fff" stop-opacity=".14"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></linearGradient>'
            '<filter id="tg" x="-20%" y="-40%" width="140%" height="180%">'
            '<feGaussianBlur stdDeviation="3.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
        )
        sx, sy, sw, sh = 66, 176, 380, 156
        body = (
            base
            + '<ellipse cx="256" cy="254" rx="300" ry="190" fill="url(#glow)"/>'
            + f'<path d="M172 0 V{sy + 4} M340 0 V{sy + 4}" stroke="{INK2}" stroke-width="5"/>'
            + f'<rect x="{sx}" y="{sy}" width="{sw}" height="{sh}" rx="24" fill="#2A2521"/>'
            + f'<rect x="{sx + 16}" y="{sy + 16}" width="{sw - 32}" height="{sh - 32}" rx="12" fill="url(#face)"/>'
            + f'<rect x="{sx + 16}" y="{sy + 16}" width="{sw - 32}" height="{sh - 32}" rx="12" fill="url(#sheen)"/>'
            + text_line(OSWALD, "ON AIR", 256, sy + sh / 2 + 33, 94, "#FFF4F2", tracking=10, extra='filter="url(#tg)"')
        )
    return svg(body, defs)


# =========================================================================
# 4 · 纸雕 Paper layers — stacked rose paper, the glyph sits in the deepest layer
# =========================================================================
RAMP = ["#F8E8E3", "#F1CDC6", "#E7AAA5", "#DA8083", "#C8565F", "#AD3845", "#8C2535", "#6E1A29"]


def layers(kind):
    defs = (
        '<filter id="ls" x="-20%" y="-20%" width="140%" height="150%">'
        '<feDropShadow dx="0" dy="8" stdDeviation="8" flood-color="#4A0E1A" flood-opacity=".30"/></filter>'
        '<filter id="gs" x="-30%" y="-30%" width="160%" height="170%">'
        '<feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#3A0A14" flood-opacity=".32"/></filter>'
    )
    core = "#FFF8F3"
    parts = []
    if kind == "video":
        parts.append(f'<rect width="512" height="512" fill="{RAMP[0]}"/>')
        cx, cy = 246, 256

        def tri(k, fill, flt):
            h = 404 * k
            w = h * 0.866
            x0 = cx - w / 3
            pts = f"M{x0:.1f} {cy - h / 2:.1f} L{x0:.1f} {cy + h / 2:.1f} L{x0 + w:.1f} {cy:.1f} Z"
            sw = 44 * k
            return (f'<path d="{pts}" fill="{fill}" stroke="{fill}" stroke-width="{sw:.1f}" '
                    f'stroke-linejoin="round" filter="url(#{flt})"/>')

        for i, k in enumerate((0.92, 0.74, 0.57, 0.41)):
            parts.append(tri(k, RAMP[i + 2], "ls"))
        parts.append(tri(0.25, core, "gs"))
    elif kind == "audio":
        parts.append(f'<rect width="512" height="512" fill="{RAMP[0]}"/>')
        for i, r in enumerate((232, 192, 152, 114)):
            parts.append(f'<circle cx="256" cy="256" r="{r}" fill="{RAMP[i + 2]}" filter="url(#ls)"/>')
        parts.append(
            f'<g fill="{core}" filter="url(#gs)">'
            '<path d="M226 196 L304 180 V289 h-15 V215 L241 225 V306 h-15 Z"/>'
            '<ellipse cx="211" cy="307" rx="24" ry="19" transform="rotate(-18 211 307)"/>'
            '<ellipse cx="289" cy="290" rx="24" ry="19" transform="rotate(-18 289 290)"/>'
            "</g>"
        )
    else:  # live: the ramp runs the other way — a lamp glowing from the centre
        rev = RAMP[::-1]
        parts.append(f'<rect width="512" height="512" fill="{rev[0]}"/>')
        for i, r in enumerate((232, 192, 152, 114)):
            parts.append(f'<circle cx="256" cy="256" r="{r}" fill="{rev[i + 2]}" filter="url(#ls)"/>')
        parts.append(
            f'<g fill="none" stroke="{core}" stroke-width="13" stroke-linecap="round" filter="url(#gs)">'
            f'<path d="{arc(256, 256, 44, 140, 220)}"/><path d="{arc(256, 256, 44, -40, 40)}"/>'
            f'<path d="{arc(256, 256, 76, 138, 222)}"/><path d="{arc(256, 256, 76, -42, 42)}"/>'
            f'</g><circle cx="256" cy="256" r="17" fill="{core}" filter="url(#gs)"/>'
        )
    return svg("".join(parts), defs)


# =========================================================================
# 5 · 夜幕线场 Night lines — dark warm field of lines, rose motif inside
# =========================================================================
N_BG0, N_BG1 = "#1D1A17", "#141210"
PITCH = 16


def night(kind):
    defs = (
        f'<linearGradient id="nb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{N_BG0}"/><stop offset="1" stop-color="{N_BG1}"/></linearGradient>'
        '<radialGradient id="ng" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#E3606C" stop-opacity=".22"/><stop offset="1" stop-color="#E3606C" stop-opacity="0"/></radialGradient>'
    )
    bg = '<rect width="512" height="512" fill="url(#nb)"/>'
    if kind == "video":
        tri = "M184 148 L184 364 L372 256 Z"
        defs += f'<clipPath id="tri"><path d="{tri}"/></clipPath>'
        lines = "".join(
            f'<line x1="0" y1="{y}" x2="512" y2="{y}"/>' for y in range(8, 512, PITCH)
        )
        body = (
            bg
            + '<ellipse cx="270" cy="256" rx="230" ry="200" fill="url(#ng)"/>'
            + f'<g stroke="{INK_D}" stroke-opacity=".09" stroke-width="3">{lines}</g>'
            + f'<g clip-path="url(#tri)" stroke="{ROSE_D}" stroke-width="9">{lines}</g>'
        )
    elif kind == "audio":
        n = 29
        bars = []
        for i in range(n):
            x = 32 + i * PITCH
            t = i / (n - 1)
            env = (
                0.32
                + 0.55 * math.exp(-((t - 0.42) ** 2) / 0.05)
                + 0.18 * math.sin(t * 19.0) * math.sin(t * 7.3)
                + 0.08 * math.cos(t * 31)
            )
            h = max(16, min(330, env * 300))
            on = t <= 0.46
            col = ROSE_D if on else INK_D
            op = 1 if on else 0.34
            bars.append(
                f'<line x1="{x}" y1="{256 - h / 2:.1f}" x2="{x}" y2="{256 + h / 2:.1f}" '
                f'stroke="{col}" stroke-opacity="{op}" stroke-width="9" stroke-linecap="round"/>'
            )
        body = (
            bg
            + '<ellipse cx="200" cy="256" rx="220" ry="200" fill="url(#ng)"/>'
            + "".join(bars)
            + f'<line x1="{32 + 13 * PITCH + 8}" y1="88" x2="{32 + 13 * PITCH + 8}" y2="424" stroke="{INK_D}" stroke-opacity=".75" stroke-width="3" stroke-linecap="round"/>'
        )
    else:
        lines = "".join(
            f'<line x1="0" y1="{y}" x2="512" y2="{y}"/>' for y in range(8, 512, PITCH)
        )
        sig = (
            f'<path d="{arc(256, 256, 84, -44, 44)}"/><path d="{arc(256, 256, 84, 136, 224)}"/>'
            f'<path d="{arc(256, 256, 150, -40, 40)}"/><path d="{arc(256, 256, 150, 140, 220)}"/>'
        )
        defs += (
            '<mask id="sig"><rect width="512" height="512" fill="#000"/>'
            f'<g fill="none" stroke="#fff" stroke-width="34" stroke-linecap="round">{sig}</g>'
            '<circle cx="256" cy="256" r="40" fill="#fff"/></mask>'
        )
        body = (
            bg
            + '<ellipse cx="256" cy="256" rx="240" ry="210" fill="url(#ng)"/>'
            + f'<g stroke="{INK_D}" stroke-opacity=".09" stroke-width="3">{lines}</g>'
            + f'<g mask="url(#sig)" stroke="{ROSE_D}" stroke-width="9">{lines}</g>'
            + f'<circle cx="256" cy="256" r="26" fill="{ROSE_D}"/>'
        )
    return svg(body, defs)


SCHEMES = {
    "s1-seal": seal,
    "s2-bauhaus": bauhaus,
    "s3-objects": objects,
    "s4-layers": layers,
    "s5-night": night,
}

for sname, fn in SCHEMES.items():
    for kind in ("video", "audio", "live"):
        write(f"{sname}-{kind}", fn(kind))
print("ok", len(SCHEMES) * 3)
