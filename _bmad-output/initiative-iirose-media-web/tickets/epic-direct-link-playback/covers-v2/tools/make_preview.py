"""Write preview.html (T3 html_render page) for the five cover schemes."""

import os

import sys

OUT = os.path.abspath(sys.argv[1])  # folder that will hold preview.html
A = os.path.join(OUT, "preview")

SCHEMES = [
    ("s1-seal", "01", "朱印", "Seal", "#1C1916",
     "暖纸上一方蔷薇红印章，阴刻宋体单字「影 / 音 / 播」，右下一行小字题款。44px 下字仍认得出，中文气质最强。"),
    ("s2-bauhaus", "02", "构成", "Bauhaus", "#1C1916",
     "纸、墨、蔷薇红三色几何构成，形状出血到画面外，像一张唱片封套：胶片与播放三角 / 黑胶 / 发射塔。"),
    ("s3-objects", "03", "器物", "Still life", "#1C1916",
     "平面插画的实物：写着 DIRECT LINK 的场记板、抽出一半的黑胶（封套印着点歌台标）、亮着的 ON AIR 灯箱。最直观，也最有温度。"),
    ("s4-layers", "04", "纸雕", "Paper layers", "#6E1A29",
     "蔷薇红色阶的纸一层层叠进去，靠阴影出深度，中心是白色符号；直播把色阶反过来，像一盏亮着的灯。配深蔷薇卡片底色，和卡片融成一片。"),
    ("s5-night", "05", "夜幕", "Night lines", "#171412",
     "深暖底铺满细线，主体用蔷薇红粗线「织」出来：扫描线播放键 / 声波 / 广播信号。放进深色卡片后和卡片无缝衔接。"),
]
KINDS = [("video", "视频"), ("audio", "音频"), ("live", "直播")]
SAMPLE = {
    "video": ("夏夜祭典 · 4K 延时", "自定义 直链播放"),
    "audio": ("晚风 (Live)", "未知艺术家"),
    "live": ("城市夜景 24 小时直播", "直播"),
}

CSS = """
.pv{display:flex;flex-direction:column;gap:36px;font-size:14px;line-height:1.6}
.pv p{margin:0}
.lead{display:flex;flex-direction:column;gap:6px;color:var(--muted-foreground);font-size:13.5px}
.lead b{color:var(--foreground);font-weight:600}
.lead code{font-family:var(--font-mono);font-size:12px}
.sc{display:flex;flex-direction:column;gap:12px}
.hd{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.no{font:600 12px/1 var(--font-mono);color:var(--muted-foreground)}
.nm{font-size:19px;font-weight:650;letter-spacing:.02em}
.en{font:11px/1 var(--font-mono);letter-spacing:.14em;text-transform:uppercase;color:var(--muted-foreground)}
.ds{color:var(--muted-foreground);font-size:13.5px}
.cv{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.cv figure{margin:0}
.cv img{width:100%;aspect-ratio:1/1;display:block;border-radius:6px}
.cv figcaption{font-size:12px;color:var(--muted-foreground);margin-top:5px}
.lb{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted-foreground)}
.sw{display:inline-block;width:12px;height:12px;border-radius:3px;box-shadow:inset 0 0 0 1px rgba(127,127,127,.35)}
.lb code{font-family:var(--font-mono);font-size:11.5px}
.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.cards img{width:100%;display:block;border-radius:2px}
@media (max-width:520px){.cards{grid-template-columns:1fr}}
.ctx{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:12px 14px;border-radius:var(--radius)}
.ctx.host{background:#2A2A2A;color:#EDEDED}
.ctx.desk{background:#FBFAF7;color:#1C1916;box-shadow:inset 0 0 0 1px #E2DCD1}
.it{display:flex;align-items:center;gap:10px;min-width:0}
.it img{flex:none;display:block}
.host .it img{width:44px;height:44px;border-radius:2px;box-shadow:0 0 1px rgba(0,0,0,.12),0 1px 1px rgba(0,0,0,.24)}
.desk .it img{width:40px;height:40px;border-radius:8px}
.tx{min-width:0}
.t1{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t2{font-size:11.5px;opacity:.62;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (max-width:520px){.ctx{grid-template-columns:1fr}}
"""


def img(name):
    return os.path.join(A, name)


def scheme(s, no, nm, en, card, ds):
    cards = "".join(
        f'<img src="{img(f"card-{s}-{i}.webp")}" alt="{nm} {lab}在宿站聊天卡片里">'
        for i, (_, lab) in enumerate(KINDS)
    )
    covers = "".join(
        f'<figure><img src="{img(f"{s}-{k}.webp")}" alt="{nm} {lab}封面"><figcaption>{lab}</figcaption></figure>'
        for k, lab in KINDS
    )

    def items(cls):
        out = []
        for k, _ in KINDS:
            t1, t2 = SAMPLE[k]
            if cls == "desk":
                t2 = "由你点播"
            out.append(
                f'<div class="it"><img src="{img(f"{s}-{k}.webp")}" alt=""><div class="tx">'
                f'<div class="t1">{t1}</div><div class="t2">{t2}</div></div></div>'
            )
        return "".join(out)

    return f"""
<section class="sc">
  <div class="hd"><span class="no">{no}</span><span class="nm">{nm}</span><span class="en">{en}</span></div>
  <p class="ds">{ds}</p>
  <div class="cv">{covers}</div>
  <div class="lb">宿站聊天卡片（宿站函数本地渲染）· 卡片底色 <span class="sw" style="background:{card}"></span><code>{card}</code></div>
  <div class="cards">{cards}</div>
  <div class="lb">宿站侧栏 44px 示意（深色）</div>
  <div class="ctx host">{items("host")}</div>
  <div class="lb">点歌台底部条 40px 示意（浅色）</div>
  <div class="ctx desk">{items("desk")}</div>
</section>"""


html = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>{CSS}</style></head>
<body><div class="pv">
<div class="lead">
  <p><b>5 个方向，互不重样。</b>上一轮 A / B / C 都是「深色方块 + 居中线稿图标」，更像 App 图标而不是封面；这一轮每套各走一条路：文字、几何、实物、纸艺、线场。每套 3 张 512×512：视频 / 音频 / 直播。</p>
  <p>卡片图是用宿站自己的 <code>Mod.demandCard</code> 在本地渲染的真实聊天卡片（没有发出任何消息）。房间里卡片文字被宿站强制成白色，所以每套都配了深色卡片底色，封面左半边会渐隐进这个底色。</p>
</div>
{"".join(scheme(*x) for x in SCHEMES)}
</div></body></html>"""

with open(os.path.join(OUT, "preview.html"), "w", encoding="utf-8") as f:
    f.write(html)
print("preview.html", len(html))
