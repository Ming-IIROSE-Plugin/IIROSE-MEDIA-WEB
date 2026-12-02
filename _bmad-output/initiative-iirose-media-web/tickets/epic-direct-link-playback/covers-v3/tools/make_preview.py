"""Write preview.html (T3 html_render page) for the round-3 cover schemes.

Usage: python3 -I make_preview.py <covers-v3 dir>
Expects <dir>/preview/{scheme}-{kind}.webp and <dir>/preview/card-{scheme}-{0,1,2}.webp.
"""

import os
import sys

OUT = os.path.abspath(sys.argv[1])
A = os.path.join(OUT, "preview")

KINDS = [("video", "视频"), ("audio", "音频"), ("live", "直播")]
SCHEMES = [
    ("sky", "01", "天幕", "Sky",
     {"video": "#2A1833", "audio": "#0B0D1E", "live": "#0E0A16"},
     "番剧里那种空镜：视频是傍晚的电线杆和晚霞，音频是月夜、星空和亮着灯的屋子，直播是城市夜景和一座闪着红灯的电视塔。深色画面，放进卡片最自然。"),
    ("ink", "02", "山水", "Ink",
     {"video": "#1C1916", "audio": "#1C1916", "live": "#1C1916"},
     "把点歌台的「纸 / 墨 / 蔷薇红」画成一幅水墨：层层远山，一轮红日。视频是江上一叶孤舟，音频是一行归雁，直播是红日向外扩散的波纹。纸色画面，在深色卡片里像一张浅色专辑封面。"),
    ("rose", "03", "蔷薇", "Rose",
     {"video": "#1E0710", "audio": "#1C0812", "live": "#22060C"},
     "「蔷薇花园」的蔷薇：一朵层层叠叠的红蔷薇，类型由背景轻轻点出来。视频是放映机打下的一束光，音频是唱片纹路（花就是唱片中间的标签），直播是向外扩散的波纹和一盏亮着的灯。"),
    ("silk", "04", "流光", "Silk",
     {"video": "#140A10", "audio": "#110B18", "live": "#17080C"},
     "发光的丝带：视频是一道放映光束，音频是一条声波，直播是一条红色的波，波上有一个亮点。四套里最抽象，也最现代。"),
]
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
.lb{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--muted-foreground)}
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


def scheme(s, no, nm, en, cards, ds):
    card_imgs = "".join(
        f'<img src="{img(f"card-{s}-{i}.webp")}" alt="{nm} {lab}在宿站聊天卡片里">'
        for i, (_, lab) in enumerate(KINDS)
    )
    covers = "".join(
        f'<figure><img src="{img(f"{s}-{k}.webp")}" alt="{nm} {lab}封面"><figcaption>{lab}</figcaption></figure>'
        for k, lab in KINDS
    )
    swatches = " ".join(
        f'{lab} <span class="sw" style="background:{cards[k]}"></span><code>{cards[k][1:]}</code>'
        for k, lab in KINDS
    ) if len(set(cards.values())) > 1 else f'<span class="sw" style="background:{cards["video"]}"></span><code>{cards["video"][1:]}</code>'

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
  <div class="lb">宿站聊天卡片（宿站函数本地渲染）· 卡片底色 {swatches}</div>
  <div class="cards">{card_imgs}</div>
  <div class="lb">宿站侧栏 44px（深色，示意）</div>
  <div class="ctx host">{items("host")}</div>
  <div class="lb">点歌台底部条 40px（浅色，示意）</div>
  <div class="ctx desk">{items("desk")}</div>
</section>"""


html = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>直链默认封面 · 第三轮</title><style>{CSS}</style></head>
<body><div class="pv">
<div class="lead">
  <p><b>这一轮不画图标，画「封面」。</b>前两轮在卡片里的问题：浅底封面像一块贴上去的白板，深底封面只剩一个暗淡的图标。这一轮四套都是满幅的画，类型只在画面里点到为止（卡片第三行本来就写着「视频 / 音乐」）。</p>
  <p>卡片图是用宿站自己的 <code>Mod.demandCard</code> 在本地渲染的（没有发出任何消息），卡片底色按每张图的暗部配好。侧栏和底部条两行是示意。</p>
</div>
{"".join(scheme(*x) for x in SCHEMES)}
</div></body></html>"""

with open(os.path.join(OUT, "preview.html"), "w", encoding="utf-8") as f:
    f.write(html)
print("preview.html", len(html))
