# -*- coding: utf-8 -*-
"""data.json -> assets/data.js（登録者数・総再生数・投稿数・固有色つき）
   history.csv -> assets/news.js（直近7日のマイルストーン突破ニュース）"""
import json, colorsys, re, os, csv, datetime, urllib.parse, statistics
import icon_color   # FIXED に無いチャンネルの色をアイコンの主成分から決める

BASE = os.path.dirname(os.path.abspath(__file__))   # works on Windows and on CI (Linux)
JST = datetime.timezone(datetime.timedelta(hours=9))

def day_of(ts):
    """記録スロット(YYYY-MM-DD HH:MM)が属する「日」を返す。
       0時分は前日(=前日24時)として扱う。旧形式(日付のみ)はその日。"""
    ts = str(ts)
    if len(ts) <= 10:            # 旧形式(日付のみ) = その日
        return ts
    d, t = ts[:10], ts[11:16]
    if t == "00:00":
        return (datetime.date.fromisoformat(d) - datetime.timedelta(days=1)).isoformat()
    return d

def daily_reps(ts_iterable):
    """スロット群を「日 -> その日の最終スロット」に集約する(グラフ表示を1日1点にするため)。"""
    rep = {}
    for t in sorted(ts_iterable):     # 昇順なので各日は最後(=最新)のスロットで上書きされる
        rep[day_of(t)] = t
    return rep

# データの基準日 = 直近スロットが属する日(JST 0時取得は前日分とみなす)
_now = datetime.datetime.now(JST)
ASOF = (_now.date() - datetime.timedelta(days=1)) if (_now.hour // 6) * 6 == 0 else _now.date()
UPDATED = ASOF.strftime("%Y-%m-%d")   # main() で実データの最新日に更新
SITE = "https://pbers.com"   # 独自ドメイン(2026-09 移行)。pages.dev も引き続き配信される

# ---- エディション: 通常サイト(ルート) と 海外向けサイト(/global/) ----
# 各エディションは自分の channels/data/history を持ち、自分のサブパス配下に出力する。
# コード(style.css, app.js, channel.js)は /assets/ を共有する。
EDITIONS = [
    {"sub": "",       "channels": "channels.txt",        "data": "data.json",        "history": "history.csv",        "label": "PBers"},
    {"sub": "global", "channels": "channels_global.txt", "data": "data_global.json", "history": "history_global.csv", "label": "PBers Global"},
]
ED = EDITIONS[0]   # ビルド中のエディション(build_all で切替)

def ed_root():   # 出力ルート(BASE または BASE/global)
    return BASE if not ED["sub"] else os.path.join(BASE, ED["sub"])
def ed_out(*parts):
    return os.path.join(ed_root(), *parts)
def ed_base():   # ページ内のベースパス("/" または "/global/")
    return "/" if not ED["sub"] else "/" + ED["sub"] + "/"
def ed_site():   # 絶対URL(sitemap/canonical用)
    return SITE if not ED["sub"] else SITE + "/" + ED["sub"]
def ed_data_path():
    return os.path.join(BASE, ED["data"])

# マイルストーンの刻み: 登録者=1万, 総再生=1000万, 投稿=100
STEPS = {
    "subs":   (10000,    "登録者"),
    "views":  (10000000, "総再生数"),
    "videos": (100,      "投稿数"),
}
METRICWORD = {"subs": "登録者数", "views": "総再生数", "videos": "投稿数"}

# ジャンル分け。未指定は通常のポーランドボーラー。
DEFAULT_GENRE = "ポーランドボーラー"
GENRE = {
    "UCnZNY63Txhu4ot3l2lbicOA": "PBerer",
}
# 設定パネルの並び順と初期表示（通常のみ表示、その他は非表示）
GENRES = [
    {"label": DEFAULT_GENRE,                 "on": True},
    {"label": "PBerer",                      "on": False},
]
# 同一人物の別チャンネル。カードバトルで片方が倒れるともう片方が現れる
SAME_PERSON = [("UCXMh0KjIEU40gXaaR0vtdVQ", "UCnZNY63Txhu4ot3l2lbicOA")]   # あすえいボール / ばかわたし

# カードバトルのネタ。田中MID は自分のターンに IT'S MY TURN! と流れ、撃破するともう1回攻撃できる。
# video は本人の動画で、YouTube の埋め込みプレーヤーの turn / more の区間(秒)を流す
CARD_MEME = {"UC6BwO1hK3hHd-Hr43jokcyg": {"video": "sYNW7Wm0xo4", "turn": [0, 1], "more": [1, 2.5]}}

def genre_of(cid):
    return GENRE.get(cid, DEFAULT_GENRE)
WD = ["月", "火", "水", "木", "金", "土", "日"]  # date.weekday(): Mon=0

def milestone_label(metric, v):
    if metric == "subs":
        return "登録者 %d万人 突破" % (v // 10000)
    if metric == "views":
        if v >= 100000000:
            return "総再生数 %g億回 突破" % (v / 100000000)
        return "総再生数 %d万回 突破" % (v // 10000)
    return "投稿数 %d本 突破" % v

def view_milestone(cur):
    # 1億以上=5000万毎 / 1000万以上=1000万毎 / 100万以上=100万毎 / 100万未満=対象外
    if cur >= 100000000:
        step = 50000000
    elif cur >= 10000000:
        step = 10000000
    elif cur >= 1000000:
        step = 1000000
    else:
        return None
    return (cur // step) * step

def milestone_reached(metric, pv, cur):
    """前回値 pv から当日値 cur で新たに到達した最上位のキリ番。無ければ None。"""
    if pv is None or cur is None:
        return None
    if metric == "subs":
        s = 10000
        return (cur // s) * s if cur // s > pv // s else None
    if metric == "videos":
        s = 100
        return (cur // s) * s if cur // s > pv // s else None
    if metric == "views":
        m = view_milestone(cur)
        return m if (m is not None and m > pv) else None
    return None

# 引退者: データ取得・記録は続けるが、グラフ・一覧・ニュースには載せない
# 公開の登録者数(上3桁に丸められる)が同じ時に上に置くチャンネル。丸めで差が見えない時だけ効く。
# 2026-12-06: フヒフムとみかんぼーるが共に43.3万。ライブ配信でみかんぼーるが上と確認済み → みかんを1位に。
# 公開値に差がつけば自然に並ぶので、そのうち外してよい
TIE_FIRST = {"UCRCQ3G1d0DM2krO-Fx5LOuQ"}   # Æž!みかんぼーる🍊

RETIRED = {
    "UCxtGe9mRTjabQjwvmhqc5nw",  # 引退募集
    "UCH3w-77t9kRWVNqKwQPIq_A",  # リアイオ
    "UCkAgeT1zuPieZCmlCl47htA",  # 緑玉
    "UCSmj0fs41NTFbDZYyEZsoQw",  # すこるある
    "UCJgwnMYDdnyskJ7zsSXuVfw",  # スターボール
    "UC96ekumgW3ymYIz1T_3ZmVw",  # 引退
    "UCksVp34yDXswzafRM_HfO0w",  # 引退
    "UCSzLt1x0-MwXF35nP23nsVA",  # 引退
    "UCvf-UiLQzKEGKYoMvwCGYbA",  # 引退
    "UCPpw3ZMnEraWpMPSrwCzOog",  # 引退済み
    "UC8BA486HqgHSLO82YlPNFfw",  # はなひに (2026-08-26 YouTube側で削除/利用不可)
    "UCPgo3vhueVGcmxye8KXomag",  # 削除済み (name=ID・取得不可。2026-08 確認)
    "UCxo0gJCLvrgRdAGuPlpz4Pw",  # 英仏マン (引退済み)
    "UC0dwNfKKsU48BC_jlVzJdig",  # ノキア (引退済み)
    "UCvOfNL3MjhbjxAU8U9Fi9uQ",  # 田所浩二 (引退済み)
    "UCdrDC3QVzRjxHcS7m3EDPxg",  # 吉田彩音の世界情勢解説チャンネル (引退済み)
}

# 2色グラデーション(チャンネルID -> [始点, 終点])。棒・凡例・ドーナツ・アイコン枠に使う。
# 文字や線など単色が必要な所は FIXED の中間色を使う。暗背景で沈まないよう元色を少し明るく調整。
GRAD = {
}

# 指定の固定カラー(チャンネルID -> hex)
FIXED = {
    "UCkjdTrE4hiJ4qNOV7NPGSSw": "#9b51e0",  # フヒフム
    "UCRCQ3G1d0DM2krO-Fx5LOuQ": "#eba864",  # みかんぼーる
    "UCXMh0KjIEU40gXaaR0vtdVQ": "#3b6cff",  # あすえいぼーる (青。アイコンの青 #042dd2 は暗い背景で読みにくいので明るめ)
    "UC6BwO1hK3hHd-Hr43jokcyg": "#2f80ed",  # 田中MID
    "UC_qD8VahU0Fr3q1SKg6kYtg": "#e01e26",  # さとボール (b00008 の見やすい赤)
    "UCnaMFejTyu396-R4GYhXD_Q": "#7a62d2",  # エッバ (紫)
    "UC8BA486HqgHSLO82YlPNFfw": "#c62f2f",  # はなひに (さとに近い赤)
    "UCxKNMaOOdi32HNUFTOCw-8w": "#e35d52",  # ナユ (赤系・コーラル)
    "UCGo_IzKD2-TooYrTGFt2fDA": "#ecc233",  # ゆずボール (黄)
    "UC9SB9xRrmdZ9Jt0aXkWuCOg": "#46b6e0",  # BALL420 (水色)
    "UCajUGvWXtYUcTHD3E3y138w": "#40a86a",  # かにたる (緑)
    "UC-fbc__tWFtZSnyBSvTP7vg": "#8f2f2f",  # Yukkuri ball (赤系・暗)
    "UC0kY7Nwjt8qkErtdxl3iuIw": "#b5382f",  # 日本ボール (赤系・レンガ)
    "UCVxwV9hTI2DVS0exkZ-Mqww": "#3a72d6",  # 作 (青)
    "UCVYMXYU6j0M5Gj1xwywKDyg": "#db4f57",  # 新規 (赤系・ローズ)
    "UCvYaUyxK_wqez1bJYyFslRg": "#e3e5ea",  # ボウコムボール (白め)
    "UCpOhdzl-CTUQ8xHonbVWsZw": "#4ec3e6",  # うずまき (水色)
}

# 手書きの独自説明文(任意)。チャンネルID -> 文章。空行(\n\n)で段落分け。
# ここに書いた文章はチャンネルページ冒頭に「独自解説」として表示される(SEO/独自性向上・AdSense対策)。
# 追加は "チャンネルID": "説明文" を足すだけ。
CHANNEL_DESC = {
    # フヒフム
    "UCkjdTrE4hiJ4qNOV7NPGSSw":
        "フヒフムは、日本のポーランドボール系YouTuber（ポーランドボーラー）のなかでも屈指の人気を誇るチャンネル。"
        "ロング動画・ショート動画のどちらも高い再生数を記録しており、特に定期的なロング動画の投稿が魅力です。"
        "一方で近年は作風の変化をめぐり、Xなどで賛否の声も見られます。",
    # みかんぼーる
    "UCRCQ3G1d0DM2krO-Fx5LOuQ":
        "みかんぼーるは特にショートで人気な登録者30万人以上のPBerです。"
        "ショート動画の再生数は最高で1000万再生以上であり、横動画の総再生数が300万ほどであることを考えると"
        "ショートをメインとした投稿者であることがよく分かります。"
        "最近の動画スタイルはPBから外れたようなものが多いと賛否両論な模様です。",
    # 田中MID
    "UC6BwO1hK3hHd-Hr43jokcyg":
        "田中MIDは特にショートで人気な登録者30万人以上のPBerです。"
        "彼は元から国内向けで人気がありましたが、IT’S MY TURNミームに手を伸ばしてから"
        "最高視聴回数2000万以上を叩き出したことにより急成長しました。"
        "ただ海外向けを主軸としたミームであるため、果たして国内向けと分類するべきなのかは賛否両論です。",
    # なるほど地理
    "UCmzj8pO1YtKLmcmaMPf9wbQ":
        "なるほど地理はショートで人気なPBerです。"
        "しかしこのチャンネルの過去の動画はもともと別ジャンルの動画を投稿しており"
        "途中からポーランドボールに切り替えたことが分かります。特に日本に関わる動画が多くあります。"
        "ただ最近は伸び悩んでいる様子です。",
    # こうちゃ(ポーランドボール)
    "UCScWUYsYXgrDN8AVIRJLtLw":
        "こうちゃぼーるはポーランドボールとカントリーヒューマンズを兼ねているPBerです。"
        "ロング動画ではポーランドボールを、ショート動画ではカントリーヒューマンズを、というようになっています。"
        "ロング動画では多くのコメントと安定した再生数があるため多くのファンがいると考えられます。",
    # さとボール
    "UC_qD8VahU0Fr3q1SKg6kYtg":
        "さとボールはロング動画で人気なPBerです。サムネは放射状に伸びる旭日旗のようなものが特徴的です。"
        "またショート動画では「チャンネル登録した〇〇」のような過去の投稿も見られます。"
        "ロング動画は主にもしもシリーズを投稿している様子です。",
    # フラルランドBALL
    "UCyFwf6UZ3uhUq1Kheyz_uWw":
        "フラルランドBALLはロング動画でもショート動画でも人気のPBerです。"
        "最近はAIに描かせたポーランドボールというものが独創的な発想の動画で多くの再生数を伸ばしている様子です。",
    # Neille / ナユ
    "UCxKNMaOOdi32HNUFTOCw-8w":
        "Neille / ナユはショート動画で人気なPBerです。"
        "「押してダメなら？」などといった動画を多く投稿しておりテンポの速い動画で視聴者をつかんでいます。",
}

def hsl(h, s, l):
    r, g, b = colorsys.hls_to_rgb(h / 360, l, s)
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))

def vids(label):
    if not label:
        return None
    m = re.search(r"([\d,\.]+)", label)
    return int(float(m.group(1).replace(",", ""))) if m else None

def slugify(name, cid):
    """チャンネル名から URL 用スラッグを作る（日本語はそのまま、絵文字/記号は除去）。"""
    s = name.replace("Æž!", "").strip()
    s = re.sub(r"\s+", "-", s)                 # 空白 -> ハイフン
    s = re.sub(r"[^\w\-]", "", s, flags=re.UNICODE)  # 絵文字・記号を除去（日本語/英数字/_/-は残す）
    s = re.sub(r"[-_]{2,}", "-", s).strip("-_").lower()
    return s or cid.lower()

def assign_slugs(order):
    used = {}
    for d in order:
        base = slugify(d["name"], d["id"])
        slug, n = base, 2
        while slug in used:
            slug = base + "-" + str(n); n += 1
        used[slug] = True
        d["_slug"] = slug

def build_edition_index():
    """海外向けエディションの index.html を通常版から生成。
       データ系スクリプトだけ /global/assets/ を指し、コード(app.js/style.css)は共有。
       window.PBERS_BASE でSPAのリンク/ルーティングの基点を /global/ に切り替える。"""
    with open(os.path.join(BASE, "index.html"), encoding="utf-8") as f:
        html = f.read()
    base = ed_base()   # "/global/"
    for name in ("data.js", "news.js", "growth.js", "race.js"):
        html = html.replace("/assets/" + name, base + "assets/" + name)
    html = html.replace('<script src="/assets/app.js',
                        '<script>window.PBERS_BASE="%s";</script>\n<script src="/assets/app.js' % base)
    # 海外向けは別Worker未設定なので最新動画APIは無効化(タブは「準備中」表示になる)
    html = html.replace('window.PBERS_VIDEOS_API = "https://pbers-cron.myray0629.workers.dev/videos"',
                        'window.PBERS_VIDEOS_API = ""')
    html = html.replace("ポーランドボーラー登録者・再生数まとめ分析｜PBers",
                        "海外向けポーランドボーラー まとめ分析｜PBers Global")
    os.makedirs(ed_root(), exist_ok=True)
    with open(ed_out("index.html"), "w", encoding="utf-8") as f:
        f.write(html)

def main():
    """全エディション(通常 + 海外向け)をビルド。"""
    global ED
    for ed in EDITIONS:
        ED = ed
        print("=== build edition: %s (%s) ===" % (ed["label"], ed["sub"] or "root"))
        build_edition()
    ED = EDITIONS[0]
    build_ninki()   # 日本版と海外版の両方の色が揃ってから作る
    build_yt_owners()

def build_yt_owners():
    """掲示板で動画をサイト内再生してよいチャンネル(日本版・海外版の登録チャンネルと召喚用サブチャンネル)の
       ID・@ハンドル・名前。Worker(/api/board/ytok)が動画の投稿者と照らし合わせる。
       それ以外のチャンネルの動画は「YouTubeで開く」リンクだけにする(学校などのフィルタ回避の踏み台にしない)。"""
    ids, handles, names = set(), set(), set()
    for fn in ("data.json", "data_global.json", "summon_data.json"):
        p = os.path.join(BASE, fn)
        if not os.path.exists(p):
            continue
        for d in json.load(open(p, encoding="utf-8")):
            ids.add(d["id"])
            if d.get("handle"):
                handles.add(d["handle"].lower())
            n = (d.get("name") or "").strip()
            if n and n != d["id"]:
                names.add(n)
    with open(os.path.join(BASE, "yt_owners.json"), "w", encoding="utf-8") as f:
        json.dump({"ids": sorted(ids), "handles": sorted(handles), "names": sorted(names)}, f, ensure_ascii=False)
    print("wrote yt_owners.json (%d ids, %d handles)" % (len(ids), len(handles)))

GROWTH_DAYS = 21   # カードバトルのパリイ率の元になる登録者伸び率の期間

def growth_rate(hist, days=GROWTH_DAYS):
    """直近の登録者が days 日前から何%伸びたか。記録が days 日分無いチャンネルは None。"""
    rep = daily_reps(hist.keys())
    pts = [(day, hist[rep[day]]["subs"]) for day in sorted(rep) if hist[rep[day]]["subs"] is not None]
    if not pts:
        return None
    limit = (datetime.date.fromisoformat(pts[-1][0]) - datetime.timedelta(days=days)).isoformat()
    past = [v for day, v in pts if day <= limit]
    if not past or not past[-1]:
        return None
    return round((pts[-1][1] - past[-1]) / past[-1] * 100, 2)

def build_edition():
    global UPDATED
    os.makedirs(ed_out("assets"), exist_ok=True)
    if ED["sub"]:
        build_edition_index()   # /global/index.html を先に用意(view pages の元になる)
    # 実データの最新スロットが属する日を「更新日」にする
    _series, _ = load_history()
    _all_ts = sorted({t for m in _series.values() for t in m})
    UPDATED = day_of(_all_ts[-1]) if _all_ts else ASOF.strftime("%Y-%m-%d")

    data = json.load(open(ed_data_path(), encoding="utf-8")) if os.path.exists(ed_data_path()) else []
    shown = [d for d in data if d["id"] not in RETIRED]   # 引退者はサイトに載せない
    order = sorted(shown, key=lambda x: ((x.get("subs") or 0), x["id"] in TIE_FIRST), reverse=True)
    assign_slugs(order)   # d["_slug"] を付与
    bt_map = load_bytype()   # 横/ショート別の再生数(bytype.json)。ダッシュボードの再生数内訳に使う
    x_map = load_x()         # X(Twitter)アカウント(x_accounts.txt + x_data.json)
    summons = load_summons(bt_map)   # カードバトルの召喚用サブチャンネル

    colors, pi = {}, 0
    for d in order:
        if d["id"] in FIXED:
            colors[d["id"]] = FIXED[d["id"]]
            continue
        ic = icon_color.color_for(d["id"], d.get("avatar"))   # アイコンでいちばん多い色(白黒は80%以上の時だけ)
        if ic:
            colors[d["id"]] = ic
            continue
        colors[d["id"]] = hsl((pi * 53) % 360, 0.58, 0.60 if pi % 2 == 0 else 0.52)
        pi += 1
    icon_color.save()
    for cid, col in colors.items():
        NINKI_COLORS.setdefault(cid, col)

    _slugs = {d["id"]: d["_slug"] for d in order}
    twins = {}
    for a, b in SAME_PERSON:
        if a in _slugs and b in _slugs:
            twins[a], twins[b] = _slugs[b], _slugs[a]

    def _tv(cid, kind, key="views"):   # bytype から横/ショートの再生数・本数(無ければ None)
        e = bt_map.get(cid)
        return (e.get(kind) or {}).get(key) if e else None
    out = [{
        "name": d["name"], "subs": d.get("subs"), "views": d.get("views"),
        "subsLabel": d.get("subsLabel"), "viewsLabel": d.get("viewsLabel"),
        "videos": vids(d.get("videosLabel")), "url": d["url"],
        "avatar": d["avatar"], "color": colors[d["id"]], "genre": genre_of(d["id"]),
        "slug": d["_slug"], **({"grad": GRAD[d["id"]]} if d["id"] in GRAD else {}),
        **({"twin": twins[d["id"]]} if d["id"] in twins else {}),
        **({"backup": summons[d["id"]]} if d["id"] in summons else {}),
        **({"meme": CARD_MEME[d["id"]]} if d["id"] in CARD_MEME else {}),
        "vShort": _tv(d["id"], "short"), "vLong": _tv(d["id"], "long"),
        "nShort": _tv(d["id"], "short", "n"), "nLong": _tv(d["id"], "long", "n"),
        "g21": growth_rate(_series.get(d["id"], {})),
    } for d in order]

    # ダッシュボードの「X フォロワー」円グラフ用。このエディションに載っているチャンネルのXだけ
    x_list = sorted([{
        "name": d["name"], "slug": d["_slug"], "color": colors[d["id"]], "genre": genre_of(d["id"]),
        "avatar": d["avatar"], **({"grad": GRAD[d["id"]]} if d["id"] in GRAD else {}),
        **x_map[d["id"]],
    } for d in order if (x_map.get(d["id"]) or {}).get("followers")] + ([] if ED["sub"] else load_x_only()),
        key=lambda x: -x["followers"])

    with open(ed_out("assets", "data.js"), "w", encoding="utf-8") as f:
        f.write("window.PBERS_DATA = " + json.dumps(out, ensure_ascii=False, indent=2) + ";\n")
        f.write("window.PBERS_GENRES = " + json.dumps(GENRES, ensure_ascii=False) + ";\n")
        f.write('window.PBERS_UPDATED = "%s";\n' % UPDATED)
        f.write("window.PBERS_PREDICT = " + json.dumps(compute_predict(colors), ensure_ascii=False) + ";\n")
        f.write("window.PBERS_X = " + json.dumps(x_list, ensure_ascii=False) + ";\n")
        f.write("window.PBERS_FEATURED = " + json.dumps(featured_long() or None, ensure_ascii=False) + ";\n")
        f.write("window.PBERS_PROMO = " + json.dumps(promo_videos(), ensure_ascii=False) + ";\n")
    print("wrote assets/data.js (%d channels, %d X accounts)" % (len(out), len(x_list)))

    build_news(colors, order)
    build_growth(colors)
    build_race(colors)
    build_barrace(colors, order)
    if not ED["sub"]:
        build_senkyo()
    build_channel_pages(order, colors)
    # 記事(/articles/)は D1 + Pages Functions(SSR)へ移行済み。ここでは静的生成しない。
    build_view_pages()
    if not ED["sub"]:
        build_market_stats()  # 予測市場の統計(/market/stats/)
        build_board_stats()   # 掲示板の統計(/board/stats/)。掲示板は日本版と共通なので日本版だけ
    build_sitemap(order)

    # WebSub(新着動画通知)用: 監視対象チャンネルIDの一覧
    with open(ed_out("channels.json"), "w", encoding="utf-8") as f:
        json.dump([d["id"] for d in order], f, ensure_ascii=False)
    print("wrote channels.json (%d ids)" % len(order))

def build_race(colors):
    """登録者が接戦(隣接との差が1%以内)のチャンネルを2〜3件ずつグループ化し、
       各メンバーの登録者推移とともに race.js に出力。"""
    series, names = load_history()
    series = with_latest(series)
    by_id = {}
    amap = {}
    try:
        for d in json.load(open(ed_data_path(), encoding="utf-8")):
            by_id[d["id"]] = d; amap[d["id"]] = d.get("avatar", "")
    except Exception:
        pass
    items = [(cid, (by_id[cid].get("subs") or 0)) for cid in colors
             if genre_of(cid) == DEFAULT_GENRE and cid in by_id and (by_id[cid].get("subs"))]
    items.sort(key=lambda x: (-x[1], x[0] not in TIE_FIRST))

    groups, i = [], 0
    while i < len(items):
        j = i
        while j + 1 < len(items) and (j - i + 1) < 3:
            hi = items[j][1]
            if hi > 0 and (hi - items[j + 1][1]) <= hi / 100.0:
                j += 1
            else:
                break
        if j > i:
            groups.append([items[k][0] for k in range(i, j + 1)])
            i = j + 1
        else:
            i += 1

    def member(cid):
        hist = series.get(cid, {})
        rep = daily_reps(hist.keys())    # 1日1点(その日の最終値)に集約
        pts = [{"d": d, "s": hist[rep[d]]["subs"]} for d in sorted(rep) if hist[rep[d]]["subs"] is not None]
        return {"name": names.get(cid, ""), "color": colors[cid], "avatar": amap.get(cid, ""),
                "subs": by_id[cid].get("subs"), "history": pts}

    out = []
    # 特別枠: 上位3チャンネルの首位争い(差に関係なく必ず表示)
    top = [cid for cid, _ in items[:3]]
    if len(top) >= 2:
        out.append({"special": True, "title": "首位争い TOP3", "members": [member(cid) for cid in top]})

    for g in groups:
        out.append({"members": [member(cid) for cid in g]})

    with open(ed_out("assets", "race.js"), "w", encoding="utf-8") as f:
        f.write("window.PBERS_RACE = " + json.dumps(out, ensure_ascii=False, indent=2) + ";\n")
    print("wrote assets/race.js (%d races incl. TOP3)" % len(out))

BARRACE_TOP = 115   # 1日でもこの順位以内に入ったチャンネルだけ収録(表示は最大100本+上位除外ぶん)
BARRACE_EXCLUDE = set()   # バーチャートレースに出さないチャンネル(手動)。消えたチャンネルは下の gone_ids で自動除外
GONE_DAYS = 3   # この日数より長く登録者が取れていないチャンネルは「削除/停止されたっぽい」とみなす

def gone_ids(series, order):
    """今回も取得に失敗していて(登録者なし)、最後に取れた日から GONE_DAYS 日より経ったチャンネル。
       一時的な取得失敗では外さない。"""
    lim = (ASOF - datetime.timedelta(days=GONE_DAYS)).isoformat()
    out = set()
    for d in order:
        if d.get("subs") is not None:
            continue
        ok = [t for t, v in series.get(d["id"], {}).items() if v["subs"] is not None]
        if not ok or day_of(max(ok)) < lim:
            out.add(d["id"])
    return out
# バーチャートレースの予測。過去の記録で30〜60日先を答え合わせして、誤差が小さかった組み合わせを使う。
# 指標ごとに (傾きを測る日数(0は全期間), 1日ごとの減衰)。今後の伸び = 傾き × Σ 減衰^t
FC_DAYS = 91
FC_MODEL = {"subs": (14, 0.98), "views": (0, 0.995), "videos": (14, 0.99)}
# 急な伸び(バズ): 直近 SURGE_DAYS 日の1日あたりの伸びが傾きの2倍を超えたら、超えた分を「急な伸び」として足す。
# 急な伸びはすぐ落ち着くので、1日ごとに SURGE_PHI 倍ずつ弱まる(0.85 なら約4日で半分、合計は今の超過分の約5.7日分)
SURGE_DAYS, SURGE_PHI = 3, 0.85
FC_BASE_WIN = 28   # 登録者の「いつもの伸び」は 14日と28日の中央値の平均
SURGE_METRICS = ("subs", "views")

def fc_slope(arr, window):
    """1日あたりの伸び。3日以上離れた全ての2点の傾きの中央値なので、一時的な増減に振られにくい。"""
    xs = [(i, v) for i, v in enumerate(arr) if v is not None]
    if window:
        xs = xs[-window:]
    sl = [(xs[j][1] - xs[i][1]) / (xs[j][0] - xs[i][0]) for i in range(len(xs)) for j in range(i + 1, len(xs)) if xs[j][0] - xs[i][0] >= 3]
    return statistics.median(sl) if sl else 0


def build_barrace(colors, order):
    """レースタブの「バーチャートレース」用。1日1点(その日の最終スロット)の
       登録者/総再生数/投稿数を全日付ぶん assets/barrace.json に出力(レースタブを開いた時だけ読み込む)。
       記録の途中で欠けた日は直前の値で埋める。記録開始前は null(バーを出さない)。"""
    series, _names = load_history()
    series = with_latest(series)
    gone = gone_ids(series, order)
    shown = [d for d in order if d["id"] in colors and d["id"] not in BARRACE_EXCLUDE and d["id"] not in gone]
    reps = {d["id"]: daily_reps(series.get(d["id"], {}).keys()) for d in shown}
    days = sorted({day for r in reps.values() for day in r})
    if not days:
        return
    metrics = ("subs", "views", "videos")
    vals = {}
    for d in shown:
        cid, hist, r = d["id"], series.get(d["id"], {}), reps[d["id"]]
        vals[cid] = {}
        for m in metrics:
            last, arr = None, []
            for day in days:
                v = hist[r[day]][m] if day in r else None
                if v is not None:
                    last = v
                arr.append(last)
            vals[cid][m] = arr

    # 記録初日は数チャンネルしか取れていない。半数未満の日を先頭から落とす
    # (でないと2日目に大型チャンネルが一斉に湧いて見える)
    present = [sum(1 for c in vals if vals[c]["subs"][i] is not None) for i in range(len(days))]
    st = next((i for i, n in enumerate(present) if n >= max(present) / 2), 0)
    days = days[st:]
    for c in vals:
        for m in metrics:
            vals[c][m] = vals[c][m][st:]

    # 収録対象: 各ジャンル内で、どれかの指標・どれかの日に BARRACE_TOP 位以内
    keep = set()
    for g in {genre_of(d["id"]) for d in shown}:
        ids = [d["id"] for d in shown if genre_of(d["id"]) == g]
        for m in metrics:
            for i in range(len(days)):
                ranked = sorted((c for c in ids if vals[c][m][i] is not None), key=lambda c: -vals[c][m][i])
                keep.update(ranked[:BARRACE_TOP])
    sel = [d for d in shown if d["id"] in keep]

    out = {
        "dates": days,
        "ch": [{"name": d["name"], "color": colors[d["id"]], "genre": genre_of(d["id"]), "slug": d["_slug"],
                "avatar": d["avatar"], **({"grad": GRAD[d["id"]]} if d["id"] in GRAD else {})} for d in sel],
        "subs": [vals[d["id"]]["subs"] for d in sel],
        "views": [vals[d["id"]]["views"] for d in sel],
        "videos": [vals[d["id"]]["videos"] for d in sel],
    }
    # 登録者は減ることもあるが、再生数と投稿数は減らない前提にする
    def rate(arr, m):
        r = fc_slope(arr, FC_MODEL[m][0])
        if m == "subs":
            # 14日の半分以上がバズだと中央値までバズの伸びになる。28日の中央値と平均して和らげる
            # (小さい方だと伸びが本当に速くなったチャンネルまで弱くなりすぎた。バズの分は下の「急な伸び」で足す)
            r = (r + fc_slope(arr, FC_BASE_WIN)) / 2
            return r or fc_slope(arr, 0)   # 登録者は丸められているので、28日間動かなくても全期間では伸びていることがある
        return max(r, 0)
    def surge(arr, slope):
        xs = [v for v in arr if v is not None]
        if len(xs) <= SURGE_DAYS:
            return 0
        recent = (xs[-1] - xs[-1 - SURGE_DAYS]) / SURGE_DAYS
        if recent <= 0 or recent <= 2 * slope:
            return 0
        return recent - max(slope, 0)
    slopes = {m: [rate(vals[d["id"]][m], m) for d in sel] for m in metrics}
    out["fc"] = {"days": FC_DAYS, "phi": {m: FC_MODEL[m][1] for m in metrics},
                 "slope": {m: [round(x, 3) for x in slopes[m]] for m in metrics},
                 "phi2": SURGE_PHI,
                 "surge": {m: [round(surge(vals[d["id"]][m], slopes[m][i]), 3) for i, d in enumerate(sel)] for m in SURGE_METRICS}}
    with open(ed_out("assets", "barrace.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote assets/barrace.json (%d channels x %d days, %d gone excluded)" % (len(sel), len(days), len(gone)))
    if ED is EDITIONS[0]:
        build_pm_auto(shown, vals, days, rate, surge)


# 予測市場の自動の問い「AはBを1か月以内に追い越す？」の候補と、判定用の毎日の登録者数。
# Worker(pbers-cron)が6時間ごとに assets/pm_auto.json を読んで、市場を作り・判定する。
PM_AUTO_MIN = 20000   # 登録者2万人以上の同士だけ
# 問いの期限は30日(Worker の PM_AUTO.days)。予測で追い越すのが14〜49日後の組 = 期限に間に合うかギリギリの組だけを候補にする
PM_AUTO_T = (14, 49)
PM_AUTO_DEADLINE = 30
PM_AUTO_HIST = 45     # 判定用に残す日数

def build_pm_auto(shown, vals, days, rate, surge):
    phi = FC_MODEL["subs"][1]
    cur, proj = {}, {}
    for d in shown:
        arr = vals[d["id"]]["subs"]
        if not arr or arr[-1] is None:
            continue
        cur[d["id"]] = arr[-1]
        sl = rate(arr, "subs"); sg = surge(arr, sl)
        p, s1, p2, s2, ys = 1, 0, 1, 0, []
        for _ in range(PM_AUTO_T[1]):   # 予測は barrace と同じ式(傾き × Σ減衰^t + 急な伸び × Σ速い減衰^t)
            p *= phi; s1 += p; p2 *= SURGE_PHI; s2 += p2
            ys.append(max(arr[-1] + sl * s1 + sg * s2, 0))
        proj[d["id"]] = (ys, sl + sg)
    info = {d["id"]: d for d in shown}
    pool = sorted((c for c in cur if cur[c] >= PM_AUTO_MIN), key=lambda c: -cur[c])
    cands = []
    for c in pool:
        # 上にいるチャンネルを近い順に見て、追い越す予測が14〜49日後になる最初の相手(1人につき1問)
        for b in sorted((x for x in pool if cur[x] > cur[c]), key=lambda x: cur[x]):
            t = next((i + 1 for i in range(PM_AUTO_T[1]) if proj[c][0][i] > proj[b][0][i]), None)
            if t is not None and PM_AUTO_T[0] <= t <= PM_AUTO_T[1]:
                cands.append({"a": c, "b": b, "days": t, "gap": cur[b] - cur[c],
                              "ra": round(proj[c][1], 1), "rb": round(proj[b][1], 1)})
                break
    cands.sort(key=lambda x: abs(x["days"] - PM_AUTO_DEADLINE))   # 期限(30日)に近いほどギリギリ
    ids = {x for c in cands for x in (c["a"], c["b"])} | {c for c in cur if cur[c] >= PM_AUTO_MIN * 0.75}
    out = {
        "asof": days[-1],
        "days": days[-PM_AUTO_HIST:],
        "ch": {c: {"name": info[c]["name"], "subs": vals[c]["subs"][-PM_AUTO_HIST:]} for c in sorted(ids)},
        "cands": cands,
    }
    with open(ed_out("assets", "pm_auto.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote assets/pm_auto.json (%d candidates, %d channels)" % (len(cands), len(ids)))

CH_TPL = '''<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>if(location.hostname==="pbers.pages.dev")location.replace("https://pbers.com"+location.pathname+location.search+location.hash);</script>
<script>(function(){try{var q=new URLSearchParams(location.search).get('theme');if(q==='light'||q==='dark'){localStorage.setItem('pbers_theme',q);}var t=localStorage.getItem('pbers_theme');if(t==='light')document.documentElement.setAttribute('data-theme','light');}catch(e){}})();</script>
<title>{{TITLE}} の登録者数・再生数・投稿数｜PBers</title>
<meta name="description" content="{{TITLE}}（ポーランドボーラー）の登録者数・総再生数・投稿数の推移とデータ。PBers調べ、毎日更新。">
<meta name="robots" content="index,follow">
<link rel="canonical" href="{{SITE}}/c/{{SLUG}}/">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#151515">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="PBers">
<script>if('serviceWorker' in navigator){addEventListener('load',function(){navigator.serviceWorker.register('/sw.js').catch(function(){});});}</script>
<script>window.PBERS_VIEWS_API = "https://pbers-cron.myray0629.workers.dev/api/views";
(function(){var API=window.PBERS_VIEWS_API;if(!API)return;window.pbersTrackView=function(path){path=path||location.pathname;var hit=0;try{var k='vc:'+path+':'+new Date().toISOString().slice(0,10);if(!localStorage.getItem(k)){hit=1;localStorage.setItem(k,'1');}}catch(e){}fetch(API+'?page='+encodeURIComponent(path)+'&hit='+hit).then(function(r){return r.json();}).then(function(d){var el=document.getElementById('view-count'),n=document.getElementById('view-count-n');if(el&&n&&d&&typeof d.count==='number'){n.textContent=d.count.toLocaleString('en-US');el.hidden=false;}}).catch(function(){});};addEventListener('load',function(){window.pbersTrackView(location.pathname);});})();</script>
<meta property="og:type" content="profile">
<meta property="og:site_name" content="PBers">
<meta property="og:title" content="{{TITLE}}｜登録者数・再生数まとめ｜PBers">
<meta property="og:description" content="{{TITLE}}の登録者数・総再生数・投稿数の推移。">
<meta property="og:url" content="{{SITE}}/c/{{SLUG}}/">
<meta property="og:image" content="{{AVATAR}}">
<meta name="twitter:card" content="summary">
<script>
(function(){var u="https://pbers.com"+location.pathname;var c=document.querySelector('link[rel=canonical]');if(c)c.href=u;var o=document.querySelector('meta[property="og:url"]');if(o)o.setAttribute('content',u);})();
</script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="/assets/style.css?v=270103a">
<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-RJS843Z72S"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-RJS843Z72S');</script>
</head>
<body>
<header class="topbar"><div class="wrap">
  <a class="brand" href="../../"><span class="dot"></span><span>PB<b>ers</b></span></a>
  <button class="theme-tg" id="theme-tg" type="button" aria-label="テーマ切替">☀</button>
</div></header>
<script>(function(){var b=document.getElementById('theme-tg');if(!b)return;function cur(){try{return localStorage.getItem('pbers_theme')==='light'?'light':'dark';}catch(e){return'dark';}}function ref(){var t=cur();b.textContent=t==='light'?'🌙':'☀';b.title=t==='light'?'ブラックモードに切替':'ホワイトモードに切替';b.setAttribute('aria-label',b.title);}ref();b.addEventListener('click',function(){var t=cur()==='light'?'dark':'light';try{localStorage.setItem('pbers_theme',t);}catch(e){}if(t==='light')document.documentElement.setAttribute('data-theme','light');else document.documentElement.removeAttribute('data-theme');ref();});})();</script>
<main class="ch-page"><div class="wrap">
  <a class="ch-back" href="../../">← 一覧へ戻る</a>
  <div id="ch-root" style="--accent:{{COLOR}}">{{HEADER}}</div>
</div></main>
<footer><div class="wrap">
  <a class="brand" href="../../"><span class="dot"></span><span>PB<b>ers</b></span></a>
  <div>データ出典: YouTube 各チャンネル公開情報 ・ <a class="foot-link" href="/privacy/">プライバシーポリシー</a> ・ <a class="foot-link" href="https://discord.gg/qpE6TYEwZk" target="_blank" rel="noopener">Discord</a></div>
  <div class="foot-note">チャンネル名・アイコン・サムネイル等の権利は各制作者に帰属します。当サイトは識別・参照目的で表示しています。掲載の削除をご希望の場合は <a href="mailto:contact@pbers.com">contact@pbers.com</a> までご連絡ください。</div>
  <div class="view-count" id="view-count" hidden>👁 このページの表示回数 <span class="num" id="view-count-n">—</span></div>
</div></footer>
<script>window.CH = {{CH}};</script>
<script>window.CH_HISTORY = {{HIST}};</script>
<script src="/assets/channel.js?v=270103a"></script>
</body>
</html>
'''

def _sig3(x):
    d = 2 if x < 10 else (1 if x < 100 else 0)
    s = "%.*f" % (d, x)
    # 末尾ゼロの除去は「小数点以下」だけに限定する。小数点が無い整数(例 2010, 690)に
    # rstrip('0') を掛けると桁が落ちて 1/10 表示になるため(例 2010万→201万)。
    return (s.rstrip("0").rstrip(".") if "." in s else s)

def _jp(n):
    if n is None:
        return "—"
    if n >= 1e8:
        return _sig3(n / 1e8) + "億"
    if n >= 1e4:
        return _sig3(n / 1e4) + "万"
    return "{:,}".format(n)

def _stat_tile(label, v, unit):
    if v is None:
        return '<div class="ch-tile"><div class="k">%s</div><div class="v num">非公開</div><div class="sub"></div></div>' % label
    return ('<div class="ch-tile"><div class="k">%s</div>'
            '<div class="v num">%s<small>%s</small></div>'
            '<div class="sub">%s%s</div></div>') % (label, "{:,}".format(v), unit, _jp(v), unit)

def ch_auto_desc(d, rank, total, vcount, growth7, bt):
    """データから独自の解説文を組み立てる(数字の羅列でなく“読める文章”にして付加価値を出す)。"""
    name = d["name"]; subs = d.get("subs"); views = d.get("views")
    parts = [name + " は、国や地域を丸いキャラクターに擬人化する「ポーランドボール」系のYouTubeチャンネル（ポーランドボーラー）です。"]
    facts = []
    if subs is not None:
        facts.append("登録者数は約%s人（PBers掲載%d局中%d位）" % (_jp(subs), total, rank))
    if views is not None:
        facts.append("総再生数は約%s回" % _jp(views))
    if vcount is not None:
        facts.append("投稿数は%d本" % vcount)
    if facts:
        parts.append("、".join(facts) + "です。")
    if growth7 is not None and subs:
        prev = subs - growth7
        if growth7 > 0:
            pct = (growth7 / prev * 100) if prev > 0 else 0
            parts.append("直近7日間で登録者が約+%s人（約+%.1f%%）と伸びています。" % ("{:,}".format(growth7), pct))
        elif growth7 < 0:
            parts.append("直近7日間の登録者数はやや減少しています。")
        else:
            parts.append("直近7日間の登録者数はほぼ横ばいです。")
    if bt:
        sv = (bt.get("short") or {}).get("views") or 0
        lv = (bt.get("long") or {}).get("views") or 0
        if sv + lv > 0:
            sp = round(sv / (sv + lv) * 100)
            if sp >= 60:
                parts.append("動画はショート中心で、総再生数の約%d%%がショートによるものです。" % sp)
            elif sp <= 40:
                parts.append("横動画（ロング）中心で、総再生数の約%d%%が横動画によるものです。" % (100 - sp))
            else:
                parts.append("ショートと横動画をバランスよく投稿しています。")
    parts.append("数値はYouTubeの公開情報をもとにPBersが毎日自動集計しており、推移グラフや日本・海外ランキングでの順位も確認できます。")
    return " ".join(parts)

def ch_header_html(d, videos, rank, total, esc, bytype_html="", growth7=None, bt=None, color=None, x=None):
    """チャンネル個別ページのヘッダを静的HTMLで生成(SEO用に名前・数値・説明文を本文に載せる)。"""
    name = esc(d["name"])
    man = CHANNEL_DESC.get(d["id"], "").strip()
    man_html = ""
    if man:
        man_html = "".join('<p class="ch-desc-man">' + esc(par.strip()) + '</p>' for par in man.split("\n\n") if par.strip())
    auto_html = '<p class="ch-desc">' + esc(ch_auto_desc(d, rank, total, videos, growth7, bt)) + '</p>'
    # アイコン枠をチャンネルのテーマカラーに(GRADがあれば2色グラデ)。未指定はCSS既定(赤)
    g = GRAD.get(d["id"])
    ring = (' style="border-color:transparent;background:linear-gradient(135deg,%s,%s) border-box"' % (g[0], g[1]) if g
            else (' style="border-color:%s"' % color if color else ''))
    return (
        '<div class="ch-head">'
          '<img class="ch-av"' + ring + ' src="' + esc(d["avatar"]) + '" alt="' + name + ' のアイコン" onerror="this.style.visibility=\'hidden\'">'
          '<div class="ch-meta">'
            '<div class="ch-genre">' + esc(genre_of(d["id"])) + ' ・ 総合 ' + str(rank) + '位 / ' + str(total) + '</div>'
            '<h1 class="ch-name">' + name + '</h1>'
            '<p class="ch-lead">' + name + '（ポーランドボーラー）の登録者数・総再生数・投稿数と、その推移をまとめたページです。PBers調べ・毎日更新。</p>'
            '<div class="ch-actions">'
              '<a class="yt-btn" href="' + esc(d["url"]) + '" target="_blank" rel="noopener">YouTube ↗</a>'
              + ('<a class="sh nk-ch" href="' + ed_base() + 'vote/?c=' + esc(d["id"]) + '">人気投票で選ぶ</a>' if datetime.datetime.now(datetime.timezone.utc) < datetime.datetime.fromisoformat(NINKI_CLOSES) else '')
              + ('<a class="x-btn" href="https://x.com/' + esc(x["handle"]) + '" target="_blank" rel="noopener">𝕏 @' + esc(x["handle"])
                 + ('<span class="x-fol">' + format(x["followers"], ",") + ' フォロワー</span>' if x.get("followers") else '')
                 + '</a>' if x else '') +
              '<button class="sh sh-x" id="sh-x">𝕏 シェア</button>'
              '<button class="sh sh-copy" id="sh-copy">リンクをコピー</button>'
            '</div>'
          '</div>'
        '</div>'
        '<div class="ch-stats">' +
          _stat_tile("登録者数", d.get("subs"), "人") +
          _stat_tile("総再生数", d.get("views"), "回") +
          _stat_tile("投稿数", videos, "本") +
        '</div>'
        + bytype_html +
        '<div class="ch-about"><div class="sec-head"><h2>このチャンネルについて <span class="en">About</span></h2></div>'
          + man_html + auto_html +
        '</div>'
        '<div class="sec-head" style="margin-top:34px"><h2>推移 <span class="en">History</span></h2>'
          '<span class="note" id="ch-note"></span></div>'
        '<div class="controls" style="justify-content:flex-start"><div class="toggle" id="ch-toggle">'
          '<button class="tg on" data-gm="subs">登録者</button>'
          '<button class="tg" data-gm="views">総再生数</button>'
          '<button class="tg" data-gm="videos">投稿数</button>'
          '<span class="tg-ind" id="ch-tind"></span></div>'
          '<div class="ch-range" id="ch-range">'
            '<button class="rg" data-days="7">1週間</button>'
            '<button class="rg" data-days="30">1ヶ月</button>'
            '<button class="rg on" data-days="all">全期間</button>'
          '</div></div>'
        '<div class="trend" id="ch-chart"></div>'
        '<div class="ch-nums-wrap"><button type="button" class="ch-nums-btn" id="ch-nums-btn">数値で見る ▾</button>'
          '<div class="ch-nums" id="ch-nums" hidden></div></div>'
    )

def load_x():
    """x_accounts.txt(ハンドル⇔チャンネルID)と fetch_x.py の x_data.json から {cid: X情報} を作る。
    数値が未取得でもハンドルだけは返す(チャンネルページのリンク用)。"""
    acc_path, data_path = os.path.join(BASE, "x_accounts.txt"), os.path.join(BASE, "x_data.json")
    if not os.path.exists(acc_path):
        return {}
    stats = {}
    if os.path.exists(data_path):
        try:
            stats = {d["handle"].lower(): d for d in json.load(open(data_path, encoding="utf-8"))}
        except Exception:
            stats = {}
    out = {}
    with open(acc_path, encoding="utf-8") as f:
        for line in f:
            parts = line.split("#", 1)[0].split()
            if len(parts) < 2:
                continue
            st = stats.get(parts[0].lstrip("@").lower(), {})
            out[parts[1]] = {"handle": st.get("handle") or parts[0].lstrip("@"),
                             "followers": st.get("followers"), "posts30": st.get("posts30"),
                             "medViews": st.get("med_views"), "eng": st.get("eng")}
    return out

X_ONLY_COLOR = "#8a8f98"   # YouTubeチャンネルの無いXアカウントの色(チャンネル色が無いので共通の灰色)

def load_x_only():
    """x_accounts.txt でチャンネルIDの無い行(Xだけで活動している人)を、X円グラフ用に返す。日本版だけで使う。
    名前とアイコンは X のプロフィール(x_data.json)から。チャンネルページは無いので slug は持たない。"""
    acc_path, data_path = os.path.join(BASE, "x_accounts.txt"), os.path.join(BASE, "x_data.json")
    if not os.path.exists(acc_path) or not os.path.exists(data_path):
        return []
    try:
        stats = {d["handle"].lower(): d for d in json.load(open(data_path, encoding="utf-8"))}
    except Exception:
        return []
    out = []
    with open(acc_path, encoding="utf-8") as f:
        for line in f:
            parts = line.split("#", 1)[0].split()
            if len(parts) != 1:
                continue
            st = stats.get(parts[0].lstrip("@").lower())
            if not st or not st.get("followers"):
                continue
            out.append({"name": st.get("name") or st["handle"], "color": X_ONLY_COLOR, "avatar": st.get("avatar") or "",
                        "xOnly": True, "handle": st["handle"], "followers": st["followers"], "posts30": st.get("posts30"),
                        "medViews": st.get("med_views"), "eng": st.get("eng")})
    return out

def load_summons(bt_map):
    """summon_channels.txt と fetch.py の summon_data.json から {本人のID: [サブチャンネル...]} を作る。
    カードバトルの召喚だけに使い、チャンネルページやランキングには載せない。"""
    acc_path, data_path = os.path.join(BASE, "summon_channels.txt"), os.path.join(BASE, "summon_data.json")
    if not os.path.exists(acc_path) or not os.path.exists(data_path):
        return {}
    stats = {d["id"]: d for d in json.load(open(data_path, encoding="utf-8"))}
    out = {}
    with open(acc_path, encoding="utf-8") as f:
        for line in f:
            parts = line.split("#", 1)[0].split()
            d = stats.get(parts[1]) if len(parts) >= 2 else None
            if not d or not d.get("subs"):
                continue
            bt = bt_map.get(parts[1]) or {}
            out.setdefault(parts[0], []).append({
                "name": d["name"], "subs": d["subs"], "views": d.get("views"), "videos": d.get("videos"), "avatar": d["avatar"],
                "vShort": (bt.get("short") or {}).get("views"), "vLong": (bt.get("long") or {}).get("views"),
                "nShort": (bt.get("short") or {}).get("n"), "nLong": (bt.get("long") or {}).get("n"),
            })
    return out

def load_bytype():
    """fetch_bytype.py が出力した bytype.json を {id: data} で読む。無ければ空。"""
    p = os.path.join(BASE, "bytype.json")
    if not os.path.exists(p):
        return {}
    try:
        return {r["id"]: r for r in json.load(open(p, encoding="utf-8"))}
    except Exception:
        return {}

_BT_HIST = None
def bytype_trend(cid):
    """history_bytype.csv から直近(最大7日)のロング/ショート別の伸びを返す。2日分そろうまでは None。"""
    global _BT_HIST
    if _BT_HIST is None:
        _BT_HIST = {}
        p = os.path.join(BASE, "history_bytype.csv")
        if os.path.exists(p):
            with open(p, encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f):
                    try:
                        _BT_HIST.setdefault(row["id"], {})[day_of(row["date"])] = (
                            int(row["long_views"]), int(row["short_views"]), int(row["long_n"]), int(row["short_n"]))
                    except (KeyError, ValueError):
                        pass
    h = _BT_HIST.get(cid)
    if not h or len(h) < 2:
        return None
    days = sorted(h)
    last = days[-1]
    want = (datetime.date.fromisoformat(last) - datetime.timedelta(days=7)).isoformat()
    base = next((d for d in days if d >= want), days[0])
    if base == last:
        base = days[-2]
    span = (datetime.date.fromisoformat(last) - datetime.date.fromisoformat(base)).days
    a, b = h[base], h[last]
    return {"days": span, "lv": b[0] - a[0], "sv": b[1] - a[1], "ln": b[2] - a[2], "sn": b[3] - a[3]}

def ch_bytype_trend_html(tr):
    if not tr or tr["days"] < 1:
        return ""
    lv, sv = max(tr["lv"], 0), max(tr["sv"], 0)
    tot = lv + sv
    sp = (sv / tot * 100) if tot else 0
    def nn(n):
        return ('<small> ・ 新作 ' + str(n) + '本</small>') if n > 0 else ''
    return ('<div class="bt-trend">'
              '<div class="bt-tr-k">直近' + str(tr["days"]) + '日の再生の伸び</div>'
              '<div class="bt-tr-rows">'
                '<span><i class="bt-dot bt-dl"></i>ロング <b>+' + _jp(lv) + '</b>回' + nn(tr["ln"]) + '</span>'
                '<span><i class="bt-dot bt-ds"></i>ショート <b>+' + _jp(sv) + '</b>回' + nn(tr["sn"]) + '</span>'
              '</div>'
              + ('<div class="bt-bar bt-tr-bar"><div class="bt-seg bt-long" style="width:%.1f%%"></div>'
                 '<div class="bt-seg bt-short" style="width:%.1f%%"></div></div>'
                 '<div class="bt-tr-note">伸びのうちショートが %.0f%%</div>' % (100 - sp, sp, sp) if tot else '') +
            '</div>')

def ch_bytype_html(bt):
    """ロング/ショートの「投稿数」「総再生数」の比率バーを2本並べ、境目を点線で結ぶ。
       実数はカードに必ず載せ、バーは幅に余裕がある時だけ実数を添える(押し潰れ防止)。"""
    if not bt:
        return ""
    L, S = bt.get("long", {}), bt.get("short", {})
    ln, sn = L.get("n", 0), S.get("n", 0)
    lv, sv = L.get("views", 0), S.get("views", 0)
    tot, totv = ln + sn, lv + sv
    if tot == 0:
        return ""
    lp, sp = ln / tot * 100, sn / tot * 100                 # 投稿数の比率
    lvp = (lv / totv * 100) if totv else 0                  # 総再生数の比率(ロング/ショート)
    svp = (sv / totv * 100) if totv else 0
    la = lv // ln if ln else 0                              # ロング1本あたり平均再生
    sa = sv // sn if sn else 0                              # ショート1本あたり平均再生
    mx = max(la, sa) or 1
    p1 = lambda x: "%.1f" % x
    p0 = lambda x: "%.0f" % x

    def seg(cls, pct, raw):
        inner = '<b>' + p0(pct) + '%</b>'
        if pct >= 22:                                       # 幅に余裕がある時だけ実数を添える
            inner += '<i class="bt-raw">' + raw + '</i>'
        return ('<div class="bt-seg ' + cls + '" style="width:' + p1(pct) + '%">'
                '<span>' + inner + '</span></div>')

    def bar(lw, sw, lraw, sraw):
        return '<div class="bt-bar">' + seg("bt-long", lw, lraw) + seg("bt-short", sw, sraw) + '</div>'

    def card(cls, dot, label, n, vv, avg):
        return ('<div class="bt-card">'
                  '<div class="bt-k"><i class="bt-dot ' + dot + '"></i>' + label + '</div>'
                  '<div class="bt-rows">'
                    '<div class="bt-row"><span>投稿</span><b>' + "{:,}".format(n) + '<small>本</small></b></div>'
                    '<div class="bt-row"><span>再生</span><b>' + _jp(vv) + '<small>回</small></b></div>'
                  '</div>'
                  '<div class="bt-avgwrap">'
                    '<div class="bt-avglab">1本あたり <b>' + _jp(avg) + '</b> 回</div>'
                    '<div class="bt-avgbar"><span class="bt-fill ' + cls + '" style="width:'
                      + p1(avg / mx * 100) + '%"></span></div>'
                  '</div>'
                '</div>')

    # 上バー(投稿)の境目 lp% と 下バー(再生)の境目 lvp% を点線で結ぶ
    link = ('<div class="bt2-link"><span class="bt2-lab"></span>'
            '<svg class="bt-linksvg" viewBox="0 0 100 18" preserveAspectRatio="none" aria-hidden="true">'
              '<line x1="' + p1(lp) + '" y1="0" x2="' + p1(lvp) + '" y2="18"/>'
            '</svg></div>')

    return (
        '<div class="sec-head" style="margin-top:34px"><h2>動画タイプ別 <span class="en">By type</span></h2>'
          '<span class="note">全' + str(tot) + '本</span></div>'
        '<div class="bt bt2">'
          '<div class="bt-legend">'
            '<span class="bt-lg"><i class="bt-dot bt-dl"></i>ロング</span>'
            '<span class="bt-lg"><i class="bt-dot bt-ds"></i>ショート</span></div>'
          '<div class="bt2-row"><span class="bt2-lab">投稿数</span>'
            + bar(lp, sp, "{:,}本".format(ln), "{:,}本".format(sn)) + '</div>'
          + link +
          '<div class="bt2-row"><span class="bt2-lab">総再生数</span>'
            + bar(lvp, svp, _jp(lv) + "回", _jp(sv) + "回") + '</div>'
          '<div class="bt-cards">'
            + card("bt-fl", "bt-dl", "ロング", ln, lv, la)
            + card("bt-fs", "bt-ds", "ショート", sn, sv, sa) +
          '</div>'
          + ch_bytype_trend_html(bytype_trend(bt.get("id"))) +
        '</div>'
    )

def _rc_chip(d, esc):
    return ('<a class="rc-chip" href="../' + urllib.parse.quote(d["_slug"]) + '/">'
            '<img class="rc-av" loading="lazy" src="' + esc(d["avatar"]) + '" alt="" '
            'onerror="this.style.visibility=\'hidden\'">'
            '<span class="rc-nm">' + esc(d["name"]) + '</span>'
            '<span class="rc-sub">' + _jp(d.get("subs")) + '人</span></a>')

def ch_footer_html(order, i, growth_map, esc):
    """個別ページ下部: 前後ナビ + 関連チャンネル(近い規模 / 急上昇)。回遊導線。"""
    total = len(order)
    cur = order[i]
    # 前後ナビ(登録者ランキング順)
    nav = '<nav class="ch-nav" aria-label="前後のチャンネル">'
    if i > 0:
        p = order[i - 1]
        nav += ('<a class="cnav cn-prev" href="../' + urllib.parse.quote(p["_slug"]) + '/">'
                '<span class="cn-dir">◀ ' + str(i) + '位</span>'
                '<span class="cn-nm">' + esc(p["name"]) + '</span></a>')
    else:
        nav += '<span class="cnav cn-off"></span>'
    if i < total - 1:
        nx = order[i + 1]
        nav += ('<a class="cnav cn-next" href="../' + urllib.parse.quote(nx["_slug"]) + '/">'
                '<span class="cn-dir">' + str(i + 2) + '位 ▶</span>'
                '<span class="cn-nm">' + esc(nx["name"]) + '</span></a>')
    else:
        nav += '<span class="cnav cn-off"></span>'
    nav += '</nav>'
    # 近い規模(ランキング前後 ±4 から自分を除いて最大6)
    lo = max(0, i - 4); hi = min(total, i + 5)
    near = [order[j] for j in range(lo, hi) if j != i][:6]
    # 急上昇(直近7日の登録者増、自分を除く)
    rising = sorted((d for d in order if d["id"] != cur["id"]),
                    key=lambda d: growth_map.get(d["id"], 0), reverse=True)
    rising = [d for d in rising if growth_map.get(d["id"], 0) > 0][:6]
    out = nav
    if near:
        out += ('<div class="rc-block"><div class="rc-h">近い規模のチャンネル</div>'
                '<div class="rc-row">' + "".join(_rc_chip(d, esc) for d in near) + '</div></div>')
    if rising:
        out += ('<div class="rc-block"><div class="rc-h">急上昇中 <span class="rc-en">Rising</span></div>'
                '<div class="rc-row">' + "".join(_rc_chip(d, esc) for d in rising) + '</div></div>')
    # 版(日本/海外)クロス導線: 反対側の版トップへ。回遊の出口を作る。
    if ED["sub"]:   # 海外版 → 日本版へ
        out += ('<a class="ch-ed-cross" href="/">'
                '<span class="xed-lead">日本国内のPBerは</span>'
                '<span class="xed-cta">日本版ランキングを見る <b>→</b></span></a>')
    else:           # 日本版 → 海外版へ
        out += ('<a class="ch-ed-cross" href="/global/">'
                '<span class="xed-lead">海外向けに発信しているPBerは</span>'
                '<span class="xed-cta">海外版ランキングを見る <b>→</b></span></a>')
    return '<div class="ch-more">' + out + '</div>'

def build_channel_pages(order, colors):
    x_map = load_x()
    import shutil, html as _html
    series, _ = load_history()
    cdir = ed_out("c")
    if os.path.isdir(cdir):
        shutil.rmtree(cdir)
    os.makedirs(cdir, exist_ok=True)
    total = len(order)
    # 関連チャンネル「急上昇」用: 直近7日の登録者増(cid -> delta)
    _glo = (ASOF - datetime.timedelta(days=6)).isoformat()
    _ghi = ASOF.isoformat()
    growth_map = {}
    for cid, m in series.items():
        pts = [t for t in sorted(m) if _glo <= day_of(t) <= _ghi and m[t]["subs"] is not None]
        if len(pts) >= 2:
            growth_map[cid] = m[pts[-1]]["subs"] - m[pts[0]]["subs"]
    bt_map = load_bytype()   # 横/ショート内訳(bytype.json)。無いチャンネルはセクション非表示
    for i, d in enumerate(order):
        cid = d["id"]; slug = d["_slug"]
        hist = series.get(cid, {})
        rep = daily_reps(hist.keys())          # 1日1点(その日の最終値)に集約
        hd = sorted(rep.keys())
        HH = {"dates": hd,
              "subs": [hist[rep[x]]["subs"] for x in hd],
              "views": [hist[rep[x]]["views"] for x in hd],
              "videos": [hist[rep[x]]["videos"] for x in hd]}
        vcount = d.get("videos") if d.get("videos") is not None else vids(d.get("videosLabel"))
        ch = {"id": cid, "name": d["name"], "subs": d.get("subs"), "views": d.get("views"),
              "videos": vcount,
              "url": d["url"], "avatar": d["avatar"], "color": colors[cid],
              "genre": genre_of(cid), "rank": i + 1, "total": total}
        header = (ch_header_html(d, vcount, i + 1, total, _html.escape, ch_bytype_html(bt_map.get(cid)),
                                 growth7=growth_map.get(cid), bt=bt_map.get(cid), color=colors.get(cid),
                                 x=x_map.get(cid))
                  + ch_footer_html(order, i, growth_map, _html.escape))
        page = (CH_TPL
                .replace("{{TITLE}}", _html.escape(d["name"]))
                .replace("{{SLUG}}", urllib.parse.quote(slug))
                .replace("{{AVATAR}}", _html.escape(d["avatar"]))
                .replace("{{SITE}}", ed_site())
                .replace("{{COLOR}}", colors[cid])
                .replace("{{HEADER}}", header)
                .replace("{{CH}}", json.dumps(ch, ensure_ascii=False))
                .replace("{{HIST}}", json.dumps(HH, ensure_ascii=False))
                .replace('name="robots" content="index,follow"', 'name="robots" content="noindex,follow"'))   # 薄い自動ページはnoindexで逃がす(AdSense/品質対策)
        os.makedirs(os.path.join(cdir, slug), exist_ok=True)
        with open(os.path.join(cdir, slug, "index.html"), "w", encoding="utf-8") as f:
            f.write(page)
    print("wrote %d channel pages" % total)

VIEW_ROUTES = ("growth", "rising", "news", "paper", "race", "game", "videos", "channels", "board", "zatsudan", "senkyo", "vote", "market", "analysis")

# PBers参院選。候補者は全員、本人が出身を公表している(運営確認済み)。チャンネルID, 都道府県, 選挙区, 表示名(省略可)。
# 締切と候補者は cron-worker/worker.js の SENKYO と揃えること(締切は assets/app.js の入口の表示期限も)
SENKYO_ON = False   # 一旦取り下げ中(2026-11-04)。戻すときは assets/app.js と cron-worker/worker.js の SENKYO_ON も true にする
SENKYO_CLOSES = "2026-11-14T00:00:00+09:00"   # 11月13日いっぱいまで
SENKYO_PROPORTIONAL = 4
SENKYO_BLOCKS = [
    {"id": "e", "name": "東日本", "area": "北海道・東北・関東", "seats": 2, "x": 505, "y": 292},
    {"id": "c", "name": "中日本", "area": "中部", "seats": 1, "x": 388, "y": 424},
    {"id": "w", "name": "西日本", "area": "近畿・中国・四国・九州・沖縄", "seats": 3, "x": 262, "y": 470},
]
SENKYO_PARTIES = {
    "s": {"name": "ショート党", "color": "#c2452d", "rule": "ショートの再生が95%以上"},
    "m": {"name": "両刀党", "color": "#6d5bc4", "rule": "ショートの再生が50〜95%"},
    "l": {"name": "長尺党", "color": "#1f7fb8", "rule": "ショートの再生が50%未満"},
}
SENKYO_CANDIDATES = [
    ("UC2fMWFGgy-ENfkqlK0CUwrg", "北海道", "e"),   # にこちPB
    ("UCXCVbJCSF4FLP_TfojbkvUA", "宮城", "e"),   # アフガンボール
    # ("UCfJp9c3kSkIjYFevd2G1RKg", "東京", "e"),   # くろまめ 一旦外した(2026-11-04)
    ("UCXn5jlX_q9OtdFqDgC7fj8Q", "東京", "e"),   # 練乳=ソビエト共和国ぼーる
    # ("UCRCQ3G1d0DM2krO-Fx5LOuQ", "静岡", "c"),   # Æž!みかんぼーる🍊 一旦外した(2026-11-04)
    # ("UCGo_IzKD2-TooYrTGFt2fDA", "静岡", "c"),   # ゆずボール🎣 一旦外した(2026-11-04)
    # ("UCa-Pej_sn8Uw_mwXLKZiuIg", "愛知", "c"),   # MOON-BALL 一旦外した(2026-11-04)
    ("UCkjdTrE4hiJ4qNOV7NPGSSw", "滋賀", "w"),   # Æž!フヒフム
    ("UC_qD8VahU0Fr3q1SKg6kYtg", "滋賀", "w"),   # さとボール
    ("UCnZNY63Txhu4ot3l2lbicOA", "京都", "w", "ばかわたし・あすえい"),   # ばかわたし
    ("UC1swbrz9S2VKVABS673ACgQ", "奈良", "w"),   # áíš!aispoaporu
    ("UC3N1ZsVd8KkOmSryri0AesA", "奈良", "w"),   # lemon_Ball
    # ("UCxKNMaOOdi32HNUFTOCw-8w", "兵庫", "w"),   # Neille / ナユ 一旦外した(2026-11-04)
    ("UCZ-zUkkdNTYAYDgkDyeb_hA", "兵庫", "w"),   # JP-BALL
    ("UC6BwO1hK3hHd-Hr43jokcyg", "高知", "w"),   # 田中MID
    # ("UCYmJ2rqzqNtXBm-gn438zGw", "大分", "w"),   # みすい 一旦外した(2026-11-04)
]

def build_senkyo():
    """投票ページ用の assets/senkyo.json を作る。日本版と海外版のどちらのチャンネルも候補者になれる。"""
    if not SENKYO_ON:
        return
    rows = {}
    for f in ("data.json", "data_global.json"):
        p = os.path.join(BASE, f)
        if os.path.exists(p):
            for d in json.load(open(p, encoding="utf-8")):
                rows[d["id"]] = d
    bt = load_bytype()
    def party(cid):
        e = bt.get(cid)
        if not e:
            return "m"
        a, b = (e.get("short") or {}).get("views") or 0, (e.get("long") or {}).get("views") or 0
        if a + b <= 0:
            return "m"
        r = a / (a + b)
        return "s" if r >= 0.95 else "l" if r < 0.5 else "m"
    cands = []
    for row in SENKYO_CANDIDATES:
        cid, pref, blk = row[0], row[1], row[2]
        d = rows.get(cid)
        if not d:
            continue
        cands.append({"id": cid, "name": row[3] if len(row) > 3 else d["name"], "pref": pref, "block": blk, "party": party(cid),
                      "avatar": re.sub(r"=s\d+", "=s96", d.get("avatar") or ""), "url": d["url"]})
    closes = int(datetime.datetime.fromisoformat(SENKYO_CLOSES).timestamp() * 1000)
    out = {"closes": closes, "proportional": SENKYO_PROPORTIONAL, "blocks": SENKYO_BLOCKS, "parties": SENKYO_PARTIES, "candidates": cands}
    with open(os.path.join(BASE, "assets", "senkyo.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote assets/senkyo.json (%d candidates)" % len(cands))

# PBers人気投票。候補は日本版と海外版の全チャンネル(引退者と掲載削除依頼の人を除く)で、出身は使わない。
# 締切と票数は cron-worker/worker.js の NINKI と揃えること(締切は assets/app.js の入口の表示期限も)
NINKI_CLOSES = "2026-11-14T00:00:00+09:00"   # 11月13日いっぱいまで
NINKI_MAX = 3
NINKI_TOP = 10   # 開票速報で最初に見せる順位
NINKI_COLORS = {}   # 各チャンネルの色。日本版と海外版のビルドで集める
# 人気投票で本体のチャンネルにまとめる別チャンネル(別チャンネル: 本体)。表示は本体の名前で、別チャンネルの名前でも探せる
NINKI_MERGE = {
    "UC6-_HH3SrsURgeeKQCXdsEQ": "UCRCQ3G1d0DM2krO-Fx5LOuQ",   # Uow_cb -> みかん
    "UCybaEoEUwo4NCMfVqg1TFxw": "UC_qD8VahU0Fr3q1SKg6kYtg",   # SATTOA-BALL -> さとボール
    "UCYs_v0vuLKeCI--nTS1a5Dw": "UCkjdTrE4hiJ4qNOV7NPGSSw",   # Dezinicht -> フヒフム
}

def build_ninki():
    """投票ページ用の assets/ninki.json を作る。同じ人の複数チャンネルは1組にまとめる。"""
    seen, alias = {}, {}
    for f, ed in (("data.json", "jp"), ("data_global.json", "global")):
        p = os.path.join(BASE, f)
        if not os.path.exists(p):
            continue
        for d in json.load(open(p, encoding="utf-8")):
            if d["id"] in RETIRED or d["id"] in seen or not d.get("name") or d["name"] == d["id"]:   # 名前が取れていないものは出さない
                continue
            seen[d["id"]] = {"id": d["id"], "name": d["name"], "ed": ed, "subs": int(d.get("subs") or 0), "color": NINKI_COLORS.get(d["id"], ""),
                             "avatar": re.sub(r"=s\d+", "=s88", d.get("avatar") or "")}
    for a, b in SAME_PERSON:
        if a in seen and b in seen:
            big, small = (a, b) if seen[a]["subs"] >= seen[b]["subs"] else (b, a)
            seen[big]["alt"] = seen[small]["name"]
            seen[big]["name"] = seen[big]["name"] + "・" + seen[small]["name"]
            seen[big]["subs"] = max(seen[a]["subs"], seen[b]["subs"])
            alias[small] = big
            del seen[small]
    for sub, main in NINKI_MERGE.items():
        if sub in seen and main in seen:
            seen[main]["alt"] = (seen[main].get("alt", "") + " " + seen[sub]["name"]).strip()
            alias[sub] = main
            del seen[sub]
    cands = list(seen.values())
    closes = int(datetime.datetime.fromisoformat(NINKI_CLOSES).timestamp() * 1000)
    with open(os.path.join(BASE, "assets", "ninki.json"), "w", encoding="utf-8") as f:
        json.dump({"closes": closes, "max": NINKI_MAX, "top": NINKI_TOP, "alias": alias, "candidates": cands}, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote assets/ninki.json (%d candidates)" % len(cands))

def build_view_pages():
    """SPAタブの実URL(/growth/ 等)への直アクセス・リロード用に index.html の複製を置く。
       pushStateのクリーンURLをCloudflare Pagesで成立させる。中身は同一シェルなので
       重複コンテンツ回避のため noindex にする(検索対象はトップ / のまま)。"""
    src = ed_out("index.html")
    if not os.path.exists(src):
        return
    with open(src, encoding="utf-8") as f:
        html_src = f.read()
    html_src = html_src.replace('name="robots" content="index,follow"',
                                'name="robots" content="noindex,follow"')
    for v in VIEW_ROUTES:
        if v == "senkyo" and (ED["sub"] or not SENKYO_ON):   # 参院選は日本版だけ
            continue
        d = ed_out(v)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
            f.write(html_src)
    print("wrote view pages (%s)" % "/".join(VIEW_ROUTES))

# ============================================================================
#  記事(読み物/特集) システム
#  articles/*.md を静的HTMLページ(/articles/<slug>/)+ 一覧(/articles/)に変換。
#  掲示板と違い本文がHTMLなのでクローラーが全文読める= SEO/AdSenseの資産になる。
#  依存を増やさないため Markdown は pure-python の簡易レンダラで処理する。
# ============================================================================
ARTICLES_META = []   # build_articles() が (slug, date, title) を積む。sitemap で使用。
# True の間は記事セクションを「管理者のみ閲覧」にする(掲示板の管理キー localStorage
# 'pbers_board_key' 保持者だけ本文表示。非管理者は準備中。noindex + sitemap除外)。
# 一般公開する準備ができたら False にするだけでよい。
ARTICLES_ADMIN_ONLY = True

_ART_GATE = ('<div id="art-gate" class="art-gate"><div class="doc-page">'
             '<a class="doc-back" href="/">← トップへ戻る</a>'
             '<h1>準備中</h1>'
             '<p>このセクションは現在、管理者のみ閲覧できます。公開までもうしばらくお待ちください。</p>'
             '</div></div>')
_ART_GATE_SCRIPT = ('<script>(function(){var ok=false;try{ok=!!localStorage.getItem("pbers_board_key");}'
                    'catch(e){}var m=document.getElementById("art-main"),g=document.getElementById("art-gate");'
                    'if(ok){if(m)m.hidden=false;if(g&&g.parentNode)g.parentNode.removeChild(g);}'
                    'else{if(g)g.hidden=false;}})();</script>')

def _md_inline(s):
    """行内Markdown → HTML。先にエスケープしてから記法を適用(安全)。"""
    import html as _h
    s = _h.escape(s, quote=False)
    # 画像 ![alt](url)
    s = re.sub(r'!\[([^\]]*)\]\(([^)\s]+)\)',
               lambda m: '<img src="%s" alt="%s" loading="lazy">' % (m.group(2), m.group(1)), s)
    # リンク [text](url) — 外部は別タブ
    def _lnk(m):
        url, txt = m.group(2), m.group(1)
        ext = ' target="_blank" rel="noopener"' if url.startswith('http') else ''
        return '<a href="%s"%s>%s</a>' % (url, ext, txt)
    s = re.sub(r'\[([^\]]+)\]\(([^)\s]+)\)', _lnk, s)
    s = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', s)         # **太字**
    s = re.sub(r'(?<!\*)\*([^*]+)\*(?!\*)', r'<em>\1</em>', s)         # *斜体*
    s = re.sub(r'`([^`]+)`', r'<code>\1</code>', s)                   # `コード`
    return s

def md_to_html(md):
    """ブロックMarkdown → HTML。見出し/段落/リスト/引用/区切り/画像に対応。"""
    lines = md.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    out, para, i, n = [], [], 0, len(lines)
    def flush():
        if para:
            txt = ' '.join(para).strip()
            if txt:
                out.append('<p>' + _md_inline(txt) + '</p>')
            para.clear()
    while i < n:
        st = lines[i].strip()
        if not st:
            flush(); i += 1; continue
        if re.match(r'^-{3,}$', st):                                  # --- 区切り線
            flush(); out.append('<hr>'); i += 1; continue
        m = re.match(r'^(#{1,6})\s+(.*)$', st)                        # 見出し(#はh2始まりに寄せる)
        if m:
            flush()
            lv = len(m.group(1))
            tag = 'h2' if lv <= 2 else ('h3' if lv == 3 else 'h4')
            out.append('<%s>%s</%s>' % (tag, _md_inline(m.group(2).strip()), tag))
            i += 1; continue
        if st.startswith('>'):                                       # > 引用(連続行)
            flush(); buf = []
            while i < n and lines[i].strip().startswith('>'):
                buf.append(re.sub(r'^\s*>\s?', '', lines[i])); i += 1
            out.append('<blockquote>' + _md_inline(' '.join(x.strip() for x in buf)) + '</blockquote>')
            continue
        if re.match(r'^[-*]\s+', st):                                 # - 箇条書き
            flush(); items = []
            while i < n and re.match(r'^[-*]\s+', lines[i].strip()):
                items.append(re.sub(r'^[-*]\s+', '', lines[i].strip())); i += 1
            out.append('<ul>' + ''.join('<li>%s</li>' % _md_inline(x) for x in items) + '</ul>')
            continue
        if re.match(r'^\d+\.\s+', st):                                # 1. 番号付き
            flush(); items = []
            while i < n and re.match(r'^\d+\.\s+', lines[i].strip()):
                items.append(re.sub(r'^\d+\.\s+', '', lines[i].strip())); i += 1
            out.append('<ol>' + ''.join('<li>%s</li>' % _md_inline(x) for x in items) + '</ol>')
            continue
        para.append(st); i += 1
    flush()
    return '\n'.join(out)

def parse_article(path):
    """front matter( --- で囲む ) + 本文Markdown を読む。"""
    raw = open(path, encoding='utf-8').read().replace('\r\n', '\n')
    meta, body = {}, raw
    if raw.startswith('---'):
        end = raw.find('\n---', 3)
        if end != -1:
            for ln in raw[3:end].strip('\n').split('\n'):
                if ':' in ln:
                    k, v = ln.split(':', 1)
                    meta[k.strip()] = v.strip()
            body = raw[end + 4:].lstrip('\n')
    return meta, body

def _art_head(title, desc, canonical, jsonld="", robots="index,follow"):
    """記事系ページ共通の<head>。about/operatorと同じ構成(テーマ/閲覧数/AdSense)。"""
    import html as _h
    t = _h.escape(title); d = _h.escape(desc)
    ld = ('\n<script type="application/ld+json">%s</script>' % jsonld) if jsonld else ""
    return ('''<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>if(location.hostname==="pbers.pages.dev")location.replace("https://pbers.com"+location.pathname+location.search+location.hash);</script>
<script>(function(){try{var q=new URLSearchParams(location.search).get('theme');if(q==='light'||q==='dark'){localStorage.setItem('pbers_theme',q);}var t=localStorage.getItem('pbers_theme');if(t==='light')document.documentElement.setAttribute('data-theme','light');}catch(e){}})();</script>
<title>''' + t + '''｜PBers</title>
<meta name="description" content="''' + d + '''">
<meta name="robots" content="''' + robots + '''">
<link rel="canonical" href="''' + canonical + '''">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#151515">
<meta property="og:type" content="article">
<meta property="og:site_name" content="PBers">
<meta property="og:title" content="''' + t + '''｜PBers">
<meta property="og:description" content="''' + d + '''">
<meta property="og:url" content="''' + canonical + '''">
<meta property="og:image" content="https://pbers.com/favicon.png">
<meta name="twitter:card" content="summary">
<script>if('serviceWorker' in navigator){addEventListener('load',function(){navigator.serviceWorker.register('/sw.js').catch(function(){});});}</script>
<script>window.PBERS_VIEWS_API = "https://pbers-cron.myray0629.workers.dev/api/views";
(function(){var API=window.PBERS_VIEWS_API;if(!API)return;window.pbersTrackView=function(path){path=path||location.pathname;var hit=0;try{var k='vc:'+path+':'+new Date().toISOString().slice(0,10);if(!localStorage.getItem(k)){hit=1;localStorage.setItem(k,'1');}}catch(e){}fetch(API+'?page='+encodeURIComponent(path)+'&hit='+hit).then(function(r){return r.json();}).then(function(d){var el=document.getElementById('view-count'),n=document.getElementById('view-count-n');if(el&&n&&d&&typeof d.count==='number'){n.textContent=d.count.toLocaleString('en-US');el.hidden=false;}}).catch(function(){});};addEventListener('load',function(){window.pbersTrackView(location.pathname);});})();</script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="/assets/style.css?v=270103a">
<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-RJS843Z72S"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-RJS843Z72S');</script>''' + ld + '''
</head>
<body>
<header class="topbar"><div class="wrap">
  <a class="brand" href="/"><span class="dot"></span><span>PB<b>ers</b></span></a>
  <button class="theme-tg" id="theme-tg" type="button" aria-label="テーマ切替">☀</button>
</div></header>
<script>(function(){var b=document.getElementById('theme-tg');if(!b)return;function cur(){try{return localStorage.getItem('pbers_theme')==='light'?'light':'dark';}catch(e){return'dark';}}function ref(){var t=cur();b.textContent=t==='light'?'🌙':'☀';b.title=t==='light'?'ブラックモードに切替':'ホワイトモードに切替';b.setAttribute('aria-label',b.title);}ref();b.addEventListener('click',function(){var t=cur()==='light'?'dark':'light';try{localStorage.setItem('pbers_theme',t);}catch(e){}if(t==='light')document.documentElement.setAttribute('data-theme','light');else document.documentElement.removeAttribute('data-theme');ref();});})();</script>
''')

_ART_FOOTER = '''<footer><div class="wrap">
  <a class="brand" href="/"><span class="dot"></span><span>PB<b>ers</b></span></a>
  <div>データ出典: YouTube 各チャンネル公開情報 ・ <a class="foot-link" href="/articles/">記事</a> ・ <a class="foot-link" href="/about/">PBersとは</a> ・ <a class="foot-link" href="/privacy/">プライバシーポリシー</a> ・ <a class="foot-link" href="https://discord.gg/qpE6TYEwZk" target="_blank" rel="noopener">Discord</a></div>
  <div class="view-count" id="view-count" hidden>👁 このページの表示回数 <span class="num" id="view-count-n">—</span></div>
</div></footer>
</body>
</html>'''

def _fmt_date(s):
    """YYYY-MM-DD → 日本語表記。パースできなければそのまま。"""
    try:
        y, m, d = s.split('-')
        return "%s年%s月%s日" % (int(y), int(m), int(d))
    except Exception:
        return s

def build_board_stats():
    """掲示板の統計ページ /board/stats/。中身は assets/boardstats.js が Worker の /api/board/activity から描く。"""
    head = _art_head("掲示板の統計", "PBers掲示板の毎日のレス数・文字数と、レス・文字の累計をグラフで見られます。",
                     SITE + "/board/stats/", robots="noindex,follow")
    body = (
        '<main><div class="bst-page">'
        '<a class="doc-back" href="/board/">← 掲示板へ</a>'
        '<h1>掲示板の統計</h1>'
        '<p class="bst-lead">毎日のレス数・文字数と、これまでの累計。<span id="bst-upd"></span></p>'
        '<div class="bst-load" id="bst-load">読み込み中…</div>'
        '<div id="bst-body" hidden>'
        '<div class="bst-range" id="bst-range" role="group" aria-label="表示する期間"></div>'
        '<div class="bst-tiles" id="bst-tiles"></div>'
        '<div class="bst-charts" id="bst-charts"></div>'
        '<section class="bst-card bst-wide" id="bst-top" hidden></section>'
        '<details class="bst-tbl-wrap" id="bst-tbl-wrap"><summary>日別の表</summary><div class="bst-tblbox" id="bst-table"></div></details>'
        '<p class="bst-foot">日付は日本時間。雑談も含めた掲示板全体の数です。管理人が非表示にしたレスは数えません。'
        '書き込んだ本人が削除したレスはレス数に入り、文字数は0として数えます。添付画像のURLは文字数に入れません。</p>'
        '</div>'
        '</div></main>'
        '<script>window.PBERS_BOARD_API = "https://pbers-cron.myray0629.workers.dev/api/board";</script>'
        '<script src="/assets/boardstats.js?v=270103a"></script>'
    )
    d = ed_out("board", "stats")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
        f.write(head + body + _ART_FOOTER)
    print("wrote board/stats/index.html")

def build_market_stats():
    """予測市場の統計ページ /market/stats/。中身は掲示板と同じ assets/boardstats.js が Worker の /api/pm/stats から描く。"""
    head = _art_head("PB予測の統計", "PB予測の PBC の流通量・毎日の出来高・取引回数・手数料をグラフで見られます。",
                     SITE + "/market/stats/", robots="noindex,follow")
    body = (
        '<main><div class="bst-page" data-stats="market">'
        '<a class="doc-back" href="/market/">← 予測へ</a>'
        '<h1>PB予測の統計</h1>'
        '<p class="bst-lead">PBC の流通量と、毎日の取引。<span id="bst-upd"></span></p>'
        '<div class="bst-load" id="bst-load">読み込み中…</div>'
        '<div id="bst-body" hidden>'
        '<div class="bst-range" id="bst-range" role="group" aria-label="表示する期間"></div>'
        '<div class="bst-tiles" id="bst-tiles"></div>'
        '<div class="bst-charts" id="bst-charts"></div>'
        '<section class="bst-card bst-wide" id="bst-layers" hidden></section>'
        '<section class="bst-card bst-wide" id="bst-leaders" hidden></section>'
        '<section class="bst-card bst-wide" id="bst-flows" hidden></section>'
        '<section class="bst-card bst-wide" id="bst-markets" hidden></section>'
        '<details class="bst-tbl-wrap" id="bst-tbl-wrap"><summary>日別の表</summary><div class="bst-tblbox" id="bst-table"></div></details>'
        '<p class="bst-foot">日付は日本時間。流通量は、みんなの財布にある PBC と、株を買って市場に入っている PBC の合計です。'
        '配った分だけ増え、手数料の分だけ減ります。予想が判定されると、払い戻しの額との差でも動きます。PBC は遊び用のコインで、お金や景品には交換できません。</p>'
        '</div>'
        '</div></main>'
        '<script>window.PBERS_BOARD_API = "https://pbers-cron.myray0629.workers.dev/api/board";</script>'
        '<script src="/assets/boardstats.js?v=270103a"></script>'
    )
    d = ed_out("market", "stats")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
        f.write(head + body + _ART_FOOTER)
    print("wrote market/stats/index.html")

def build_articles():
    """articles/*.md を /articles/<slug>/ と /articles/ 一覧に変換(通常サイト側のみ)。"""
    import html as _h
    src_dir = os.path.join(BASE, "articles")
    metas = []
    if os.path.isdir(src_dir):
        for fn in os.listdir(src_dir):
            if not fn.endswith(".md") or fn.startswith("_") or fn.startswith("."):
                continue   # _下書き.md / _template.md 等は非公開(スキップ)
            meta, body = parse_article(os.path.join(src_dir, fn))
            slug = meta.get("slug") or os.path.splitext(fn)[0]
            title = meta.get("title") or slug
            date = meta.get("date") or UPDATED
            desc = meta.get("description") or ""
            tags = [t.strip() for t in (meta.get("tags") or "").split(",") if t.strip()]
            metas.append({"slug": slug, "title": title, "date": date,
                          "desc": desc, "tags": tags, "body": body})
    metas.sort(key=lambda x: x["date"], reverse=True)   # 新着順

    admin_only = ARTICLES_ADMIN_ONLY
    robots   = "noindex,follow" if admin_only else "index,follow"
    main_open = '<main id="art-main" hidden>' if admin_only else '<main>'
    gate      = _ART_GATE if admin_only else ''
    gate_js   = _ART_GATE_SCRIPT if admin_only else ''

    for a in metas:
        canonical = "%s/articles/%s/" % (SITE, urllib.parse.quote(a["slug"]))
        jsonld = json.dumps({
            "@context": "https://schema.org", "@type": "Article",
            "headline": a["title"], "description": a["desc"],
            "datePublished": a["date"], "dateModified": a["date"],
            "inLanguage": "ja",
            "author": {"@type": "Organization", "name": "PBers 運営"},
            "publisher": {"@type": "Organization", "name": "PBers",
                          "logo": {"@type": "ImageObject", "url": "https://pbers.com/favicon.png"}},
            "image": "https://pbers.com/favicon.png",
            "mainEntityOfPage": canonical,
        }, ensure_ascii=False)
        tags_html = "".join('<span class="art-tag">%s</span>' % _h.escape(t) for t in a["tags"])
        head = _art_head(a["title"], a["desc"], canonical, jsonld, robots)
        html_out = head + gate + (
            main_open + '<div class="doc-page article">'
            '<a class="doc-back" href="/articles/">← 記事一覧へ</a>'
            '<h1>' + _h.escape(a["title"]) + '</h1>'
            '<div class="art-meta"><time datetime="' + a["date"] + '">' + _fmt_date(a["date"]) + '</time>'
            + (('<span class="art-tags">' + tags_html + '</span>') if tags_html else '') +
            '</div>'
            + md_to_html(a["body"]) +
            '<hr><p class="art-foot-note">この記事は PBers 運営による解説記事です。ご指摘・ご要望は '
            '<a href="mailto:contact@pbers.com">contact@pbers.com</a> まで。</p>'
            '<p><a class="doc-back" href="/articles/">← 記事一覧へ戻る</a></p>'
            '</div></main>' + gate_js + _ART_FOOTER)
        d = ed_out("articles", a["slug"])
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
            f.write(html_out)

    # 一覧ページ /articles/
    cards = []
    for a in metas:
        href = "/articles/%s/" % urllib.parse.quote(a["slug"])
        tags_html = "".join('<span class="art-tag">%s</span>' % _h.escape(t) for t in a["tags"])
        cards.append(
            '<a class="art-card" href="' + href + '">'
            '<div class="art-date">' + _fmt_date(a["date"]) + '</div>'
            '<h2>' + _h.escape(a["title"]) + '</h2>'
            + (('<p>' + _h.escape(a["desc"]) + '</p>') if a["desc"] else '')
            + (('<div class="art-tags">' + tags_html + '</div>') if tags_html else '')
            + '</a>')
    empty = '<p class="art-empty">記事は準備中です。もうしばらくお待ちください。</p>'
    idx_canonical = SITE + "/articles/"
    idx_head = _art_head(
        "記事・特集｜ポーランドボール解説",
        "ポーランドボール(Polandball)やポーランドボーラー(PBer)についての解説・特集記事。歴史・文化・注目チャンネルなどをまとめています。",
        idx_canonical,
        json.dumps({"@context": "https://schema.org", "@type": "CollectionPage",
                    "name": "記事・特集｜PBers", "url": idx_canonical, "inLanguage": "ja"},
                   ensure_ascii=False),
        robots)
    idx_html = idx_head + gate + (
        main_open + '<div class="doc-page">'
        '<a class="doc-back" href="/">← トップへ戻る</a>'
        '<h1>記事・特集</h1>'
        '<div class="doc-sub">ポーランドボールとPBer文化についての解説・読み物。</div>'
        '<div class="art-list">' + ("".join(cards) if cards else empty) + '</div>'
        '</div></main>' + gate_js + _ART_FOOTER)
    os.makedirs(ed_out("articles"), exist_ok=True)
    with open(ed_out("articles", "index.html"), "w", encoding="utf-8") as f:
        f.write(idx_html)

    # 管理者限定の間は sitemap から除外(検索に出さない)
    ARTICLES_META[:] = [] if admin_only else [(a["slug"], a["date"]) for a in metas]
    print("wrote %d article page(s) + /articles/ index%s"
          % (len(metas), " [admin-only]" if admin_only else ""))


ARTICLES_API = "https://pbers-cron.myray0629.workers.dev/api/articles/list"

# 掲示板タブに埋め込む「運営(レイアルファ)の最新の横動画」。
# チャンネルのRSS(新しい順15本)から、/shorts/<id> がリダイレクトされる動画(=横動画)の最初の1本を選ぶ。
# 最新動画タブと同じ判定。取れなかったときは featured.json の前回分をそのまま使う。
FEATURED_CID = "UCVYMXYU6j0M5Gj1xwywKDyg"
FEATURED_CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "featured.json")
_FEATURED = None

def _is_short_video(vid):
    import urllib.request, urllib.error
    class _NoRedir(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    req = urllib.request.Request("https://www.youtube.com/shorts/" + vid, method="HEAD",
                                 headers={"User-Agent": "Mozilla/5.0", "Cookie": "SOCS=CAI; CONSENT=YES+",
                                          "Accept-Language": "en-US,en;q=0.9"})
    try:
        urllib.request.build_opener(_NoRedir).open(req, timeout=10)
        return True                     # 200 = ショート
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            return False                # /watch へ飛ばされる = 横動画
        raise                           # 429 などは判定できないので、このビルドでは前回分を使う

def featured_long():
    global _FEATURED
    if _FEATURED is not None:
        return _FEATURED
    try:
        prev = json.load(open(FEATURED_CACHE, encoding="utf-8"))
    except Exception:
        prev = {}
    try:
        import urllib.request, html as _html
        req = urllib.request.Request("https://www.youtube.com/feeds/videos.xml?channel_id=" + FEATURED_CID,
                                     headers={"User-Agent": "pbers-build/1.0"})
        with urllib.request.urlopen(req, timeout=10) as r:
            xml = r.read().decode("utf-8")
        found = None
        for ent in re.findall(r"<entry>(.*?)</entry>", xml, re.S)[:15]:
            vid = re.search(r"<yt:videoId>([\w-]{11})</yt:videoId>", ent)
            if not vid:
                continue
            vid = vid.group(1)
            if vid == prev.get("vid"):   # 前回の横動画より新しいものに横動画がなかった
                found = prev
                break
            if not _is_short_video(vid):
                title = re.search(r"<title>(.*?)</title>", ent, re.S)
                pub = re.search(r"<published>(.*?)</published>", ent)
                found = {"vid": vid, "title": _html.unescape(title.group(1)) if title else "",
                         "published": pub.group(1) if pub else "", "cid": FEATURED_CID}
                break
        if found and found != prev:
            with open(FEATURED_CACHE, "w", encoding="utf-8") as f:
                json.dump(found, f, ensure_ascii=False, indent=1)
        _FEATURED = found or prev
    except Exception as e:
        print("featured fetch skipped:", e)
        _FEATURED = prev
    return _FEATURED

# 掲示板の動画枠で、新作がない時に順番に出す動画。再生数の多い横動画から選ぶ。
# 20分を超えるもの(配信アーカイブなど)は、通りすがりの人には長すぎるので出さない。
PROMO_MAX, PROMO_SEC = 8, 1200

def promo_videos():
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "video_titles.csv"), encoding="utf-8-sig") as f:
            rows = [r for r in csv.DictReader(f)
                    if r["チャンネルID"] == FEATURED_CID and r["種類"] == "ロング" and 0 < int(r["秒"] or 0) <= PROMO_SEC]
        rows.sort(key=lambda r: -int(r["再生数(上3桁)"] or 0))
        return [{"vid": r["動画ID"], "title": r["題名"]} for r in rows[:PROMO_MAX]]
    except Exception as e:
        print("promo videos skipped:", e)
        return []

def fetch_published_articles():
    """一般公開ONのとき、published 記事の (slug,date) を Worker から取得。
       非公開(gated)や失敗時は空。sitemapに載せる用(SSR本体はPages Functions)。"""
    try:
        import urllib.request
        req = urllib.request.Request(ARTICLES_API, headers={"User-Agent": "pbers-build/1.0"})
        with urllib.request.urlopen(req, timeout=8) as r:
            d = json.loads(r.read().decode("utf-8"))
    except Exception as e:
        print("articles fetch skipped:", e)
        return []
    out = []
    for a in (d.get("items") or []):
        if a.get("status") != "published":
            continue
        ms = a.get("updated") or a.get("created") or 0
        try:
            date = datetime.datetime.utcfromtimestamp(ms / 1000 + 9 * 3600).strftime("%Y-%m-%d")
        except Exception:
            date = UPDATED
        out.append({"slug": a.get("slug"), "date": date})
    return out

def build_sitemap(order):
    # (URL, changefreq) の順で列挙。lastmod は実データの最終更新日(UPDATED)を付与しクロール優先度を上げる。
    urls = [(ed_site() + "/", "daily")]   # チャンネルページはnoindexにしたためsitemapから除外
    art_dates = {}                          # 記事URL→公開日(個別lastmod)
    if not ED["sub"]:                       # 解説・運営者・プライバシー・記事は通常サイト側のみ
        urls.append((ed_site() + "/about/", "monthly"))
        urls.append((ed_site() + "/operator/", "monthly"))
        urls.append((ed_site() + "/privacy/", "monthly"))
        arts = fetch_published_articles()    # 一般公開ON時のみ published 記事が返る(D1/Worker)
        if arts:
            urls.append((ed_site() + "/articles/", "weekly"))
            for a in arts:
                u = ed_site() + "/articles/" + urllib.parse.quote(a["slug"]) + "/"
                urls.append((u, "monthly")); art_dates[u] = a.get("date") or UPDATED
    body = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    for u, cf in urls:
        lm = art_dates.get(u, UPDATED)
        body += '  <url><loc>%s</loc><lastmod>%s</lastmod><changefreq>%s</changefreq></url>\n' % (u, lm, cf)
    body += '</urlset>\n'
    with open(ed_out("sitemap-pbers.xml"), "w", encoding="utf-8") as f:
        f.write(body)
    print("wrote sitemap-pbers.xml (%d urls)" % len(urls))

def ts_to_ms(s):
    """記録スロット文字列(JSTの壁時計)を絶対時刻(epoch ms)にする。"""
    s = str(s)
    y, mo, da = int(s[:4]), int(s[5:7]), int(s[8:10])
    hh = int(s[11:13]) if len(s) > 10 else 0
    mm = int(s[14:16]) if len(s) > 10 else 0
    return int(datetime.datetime(y, mo, da, hh, mm, tzinfo=JST).timestamp() * 1000)

def compute_predict(colors):
    """「リアル予測」用モデル: 各チャンネルの過去7日の推移から増加率を出して合算。
       - チャンネル単位で算出するので、集計対象チャンネルの増減(名簿変更)が偽の増加にならない。
       - 直近ほど重い加重平均(半減期2日)。総再生数の減少区間は無視する。
       返り値: {asOfMs, subs:{base,rate}, views:{base,rate}}  rateは1msあたり。"""
    series, _ = load_history()
    try:
        cur = {d["id"]: d for d in json.load(open(ed_data_path(), encoding="utf-8"))}
    except Exception:
        cur = {}
    main_ids = [cid for cid in colors if cid not in RETIRED and genre_of(cid) == DEFAULT_GENRE]
    all_ts = sorted({t for cid in main_ids for t in series.get(cid, {})})
    as_of_ms = ts_to_ms(all_ts[-1]) if all_ts else int(datetime.datetime.now(JST).timestamp() * 1000)

    DAY = 86400000.0
    HALF = 2.0
    WEEK = 7 * DAY

    def ch_rate(cid, metric, exclude_neg):
        h = series.get(cid, {})
        ts = sorted(h)
        if not ts:
            return 0.0
        latest = ts_to_ms(ts[-1])
        pts = [(ts_to_ms(x), h[x][metric]) for x in ts
               if h[x][metric] is not None and (latest - ts_to_ms(x)) <= WEEK]
        if len(pts) < 2:
            return 0.0
        num = den = 0.0
        for i in range(1, len(pts)):
            dt = pts[i][0] - pts[i - 1][0]
            if dt <= 0:
                continue
            dv = pts[i][1] - pts[i - 1][1]
            if exclude_neg and dv < 0:      # 総再生数の減少は含めない
                continue
            r = dv / dt
            age = (latest - (pts[i][0] + pts[i - 1][0]) / 2) / DAY
            w = 0.5 ** (age / HALF)         # 直近ほど重い
            num += w * r
            den += w
        rate = (num / den) if den else 0.0
        return rate if rate > 0 else 0.0    # ライブ表示は下がらない

    sb = vb = 0
    sr = vr = 0.0
    for cid in main_ids:
        c = cur.get(cid, {})
        if c.get("subs"):
            sb += c["subs"]
        if c.get("views"):
            vb += c["views"]
        sr += ch_rate(cid, "subs", False)
        vr += ch_rate(cid, "views", True)
    return {"asOfMs": as_of_ms,
            "subs":  {"base": sb, "rate": sr},
            "views": {"base": vb, "rate": vr}}

def _rate_vol(pts, exclude_neg):
    """(t_ms, value) の並びから、1日あたりの増加率(加重平均, 半減期2日)と
       日次増加率のばらつき(標準偏差)を返す。exclude_negなら減少区間は無視。"""
    DAY = 86400000.0
    if len(pts) < 2:
        return 0.0, 0.0
    latest = pts[-1][0]
    num = den = 0.0
    day_rates = []
    for i in range(1, len(pts)):
        dt = pts[i][0] - pts[i - 1][0]
        if dt <= 0:
            continue
        dv = pts[i][1] - pts[i - 1][1]
        if exclude_neg and dv < 0:
            continue
        rday = dv / dt * DAY                      # 1日あたり
        age = (latest - (pts[i][0] + pts[i - 1][0]) / 2) / DAY
        w = 0.5 ** (age / 2.0)
        num += w * rday
        den += w
        day_rates.append(rday)
    rate = (num / den) if den else 0.0
    if rate < 0:
        rate = 0.0
    if len(day_rates) >= 2:
        m = sum(day_rates) / len(day_rates)
        vol = (sum((x - m) ** 2 for x in day_rates) / len(day_rates)) ** 0.5
    else:
        vol = abs(rate) * 0.5                     # データが少ないときの目安
    return rate, vol

def channel_models(colors):
    """主要ジャンル各チャンネルの現在値・1日あたり増加率・ばらつきを返す。"""
    series, names = load_history()
    try:
        cur = {d["id"]: d for d in json.load(open(ed_data_path(), encoding="utf-8"))}
    except Exception:
        cur = {}
    main_ids = [cid for cid in colors if cid not in RETIRED and genre_of(cid) == DEFAULT_GENRE]
    all_ts = sorted({t for cid in main_ids for t in series.get(cid, {})})
    as_of_ms = ts_to_ms(all_ts[-1]) if all_ts else int(datetime.datetime.now(JST).timestamp() * 1000)
    WEEK = 7 * 86400000.0
    models = {}
    for cid in main_ids:
        c = cur.get(cid, {})
        if not (c.get("subs")):
            continue
        h = series.get(cid, {})
        ts = sorted(h)
        latest = ts_to_ms(ts[-1]) if ts else as_of_ms
        def pts(metric):
            return [(ts_to_ms(x), h[x][metric]) for x in ts
                    if h[x][metric] is not None and (latest - ts_to_ms(x)) <= WEEK]
        sr, sv = _rate_vol(pts("subs"), False)
        vr, vv = _rate_vol(pts("views"), True)
        models[cid] = {
            "name": names.get(cid, c.get("name", "")), "color": colors[cid],
            "avatar": c.get("avatar", ""),
            "subs": c.get("subs") or 0, "views": c.get("views") or 0,
            "subs_rate": sr, "subs_vol": sv, "views_rate": vr, "views_vol": vv,
        }
    return models, as_of_ms

def compute_oligopoly(colors):
    """寡占予測: トップ3の占有率が1ヶ月後どう変わるか＋順位変動の可能性(加重平均予測)。"""
    import math
    models, as_of = channel_models(colors)
    ids = sorted(models.keys(), key=lambda c: (-models[c]["subs"], c not in TIE_FIRST))
    H = 30  # 日
    if len(ids) < 3:
        return {"asOfMs": as_of, "horizonDays": H, "enough": False}

    def proj(cid, metric):
        m = models[cid]
        return m[metric] + m[metric + "_rate"] * H

    out = {"asOfMs": as_of, "horizonDays": H, "enough": True,
           "top3": [{"name": models[c]["name"], "color": models[c]["color"], "avatar": models[c]["avatar"]} for c in ids[:3]]}

    for metric in ("subs", "views"):
        tot_n = sum(models[c][metric] for c in ids)
        t3_n = sum(models[c][metric] for c in ids[:3])
        tot_f = sum(proj(c, metric) for c in ids)
        t3_f = sum(proj(c, metric) for c in ids[:3])
        out[metric] = {
            "shareNow": (t3_n / tot_n) if tot_n else 0,
            "shareFuture": (t3_f / tot_f) if tot_f else 0,
            "top3Now": round(t3_n), "totalNow": round(tot_n),
            "top3Future": round(t3_f), "totalFuture": round(tot_f),
        }

    def ncdf(x):
        return 0.5 * (1 + math.erf(x / math.sqrt(2)))

    def rank_pairs(metric):
        by = sorted(models.keys(), key=lambda c: -models[c][metric])
        topN = by[:4]
        pairs = []
        for i in range(1, len(topN)):
            A, B = topN[i - 1], topN[i]          # A=上位, B=下位
            a, b = models[A], models[B]
            gap_now = a[metric] - b[metric]
            mean_lead = gap_now + (a[metric + "_rate"] - b[metric + "_rate"]) * H   # 1ヶ月後のAのリード
            var = (a[metric + "_vol"] ** 2 + b[metric + "_vol"] ** 2) * H
            sigma = math.sqrt(var) if var > 0 else max(1.0, abs(mean_lead) * 0.25)
            prob = ncdf(-mean_lead / sigma) if sigma > 0 else (1.0 if mean_lead < 0 else 0.0)
            close = b[metric + "_rate"] - a[metric + "_rate"]                        # Bの追い上げ速度/日
            days = (gap_now / close) if close > 1e-9 else None
            pairs.append({
                "higher": {"name": a["name"], "color": a["color"]},
                "lower":  {"name": b["name"], "color": b["color"]},
                "gapNow": round(gap_now), "gapFuture": round(mean_lead),
                "prob": max(0.0, min(1.0, prob)),
                "days": (round(days) if (days and 0 < days) else None),
            })
        return pairs

    out["ranks"] = {"subs": rank_pairs("subs"), "views": rank_pairs("views")}
    return out

def load_history():
    path = os.path.join(BASE, ED["history"])
    series, names = {}, {}
    if os.path.exists(path):
        with open(path, encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                def num(x):
                    x = (x or "").strip()
                    return int(x) if x.lstrip("-").isdigit() else None
                cid, d = row["id"], row["date"]
                series.setdefault(cid, {})[d] = {
                    "subs": num(row["subs"]), "views": num(row["views"]), "videos": num(row["videos"])
                }
                names[cid] = row["name"]
    return series, names

def with_latest(series):
    """レース用: 最新の取得値(data.json)を「今のスロット」の点としてメモリ上で重ねる。
       history.csv は6時間スロットごとに1回しか記録しないので、スロット内で取り直した値がレースに出ないのを防ぐ。
       ファイルには書かない(履歴は追記のみのまま)。スロットの決め方は record.py と同じ(0/6/12/18時)。"""
    slot = _now.replace(hour=(_now.hour // 6) * 6, minute=0).strftime("%Y-%m-%d %H:%M")
    try:
        cur = json.load(open(ed_data_path(), encoding="utf-8"))
    except Exception:
        return series
    for d in cur:
        if d.get("subs") is None:
            continue
        hist = series.setdefault(d["id"], {})
        if hist and max(hist) > slot:
            continue
        prev = hist[max(hist)] if hist else {}
        hist[slot] = {m: (d.get(m) if d.get(m) is not None else prev.get(m)) for m in ("subs", "views", "videos")}
    return series

def build_growth(colors):
    """直近7日（貯まっていなければある範囲）の増加数ランキングを growth.js に出力。"""
    series, names = load_history()
    shown = set(colors.keys())
    all_ts = sorted({t for m in series.values() for t in m})
    lo = (ASOF - datetime.timedelta(days=6)).isoformat()
    hi = ASOF.isoformat()
    win = [t for t in all_ts if lo <= day_of(t) <= hi]

    result = {"span": {"from": None, "to": None, "days": 0}, "subs": [], "views": [], "videos": []}
    if win:
        earliest, latest = win[0], win[-1]
        span = (datetime.date.fromisoformat(day_of(latest)) - datetime.date.fromisoformat(day_of(earliest))).days
        result["span"] = {"from": day_of(earliest), "to": day_of(latest), "days": span}
        win_set = set(win)

        for metric in ("subs", "views", "videos"):
            arr = []
            for cid in shown:
                # 各チャンネル自身の「ウィンドウ内の最古〜最新」で増減を出す
                # (集計対象に後から加わったチャンネルも、値が2点以上あれば必ず載る)
                pts = [t for t in sorted(series.get(cid, {}))
                       if t in win_set and series[cid][t][metric] is not None]
                if len(pts) < 2:
                    continue
                a = series[cid][pts[0]][metric]
                b = series[cid][pts[-1]][metric]
                arr.append({"name": names[cid], "color": colors[cid], "delta": b - a, "latest": b, "genre": genre_of(cid)})
            arr.sort(key=lambda x: -x["delta"])
            result[metric] = arr

    # スライダー用: 全履歴の日別代表(1日1点)＋各チャンネルの日別値。
    # クライアントが任意ウィンドウ(1日〜最長)の増減を計算できるようにする。
    rep_all = daily_reps(all_ts)                    # 日 -> その日の最終スロット(全チャンネル共通)
    days_all = sorted(rep_all.keys())
    result["days"] = days_all
    chlist = []
    for cid in shown:
        if cid not in names:          # 履歴がまだ無いチャンネルは日別データ無しなのでスキップ
            continue
        m = series.get(cid, {})
        entry = {"name": names[cid], "color": colors[cid], "genre": genre_of(cid),
                 "subs": [], "views": [], "videos": []}
        for d in days_all:
            rec = m.get(rep_all[d])
            for metric in ("subs", "views", "videos"):
                entry[metric].append(rec[metric] if rec and rec.get(metric) is not None else None)
        chlist.append(entry)
    result["channels"] = chlist

    # 界隈全体の推移: 通常ジャンル(引退除く)の日別合計(グラフは1日1点=その日の最終スロット)
    main_ids = [cid for cid in series if cid not in RETIRED and genre_of(cid) == DEFAULT_GENRE]
    all_ts = sorted({t for cid in main_ids for t in series[cid]})
    rep = daily_reps(all_ts)                       # 日 -> その日の最終スロット
    tdays = sorted(rep.keys())
    totals = {"dates": tdays, "subs": [], "views": [], "videos": []}
    for d in tdays:
        t = rep[d]
        for m in ("subs", "views", "videos"):
            s = 0
            for cid in main_ids:
                rec = series.get(cid, {}).get(t)
                if rec and rec[m] is not None:
                    s += rec[m]
            totals[m].append(s)
    result["totals"] = totals

    with open(ed_out("assets", "growth.js"), "w", encoding="utf-8") as f:
        f.write("window.PBERS_GROWTH = " + json.dumps(result, ensure_ascii=False, indent=2) + ";\n")
    print("wrote assets/growth.js (span %s days, %d trend points)" % (result["span"]["days"], len(tdays)))

def build_news(colors, order=None):
    """history.csv から直近7日（当日含む）のマイルストーン突破を検出して news.js を出力。
       各チャンネル・各指標について、前回記録日→当日で刻みを跨いだら「突破」ニュースにする。
       あわせて外部連携用に news.json(素のJSON) と feed.xml(RSS2.0) も出力する。"""
    path = os.path.join(BASE, ED["history"])
    series, names = {}, {}
    if os.path.exists(path):
        with open(path, encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                def num(x):
                    x = (x or "").strip()
                    return int(x) if x.lstrip("-").isdigit() else None
                cid, d = row["id"], row["date"]
                series.setdefault(cid, {})[d] = {
                    "subs": num(row["subs"]), "views": num(row["views"]), "videos": num(row["videos"])
                }
                names[cid] = row["name"]

    window = [ASOF - datetime.timedelta(days=i) for i in range(7)]   # 基準日〜6日前
    by_date = {d.isoformat(): [] for d in window}

    shown = set(colors.keys())                          # 引退者以外
    all_ts = sorted({t for m in series.values() for t in m})   # 6時間ごとのスロット
    prev_of = {all_ts[i]: all_ts[i - 1] for i in range(1, len(all_ts))}

    amap = {}   # id -> avatar
    try:
        for d in json.load(open(ed_data_path(), encoding="utf-8")):
            amap[d["id"]] = d.get("avatar", "")
    except Exception:
        pass

    def gv(cid, d, metric):
        rec = series.get(cid, {}).get(d)
        return rec[metric] if rec else None

    for T in all_ts:                                    # 各スロットを直前スロットと比較
        if T not in prev_of:                            # 直前がなければ比較不可
            continue
        D = day_of(T)                                   # この記録が属する「日」
        if D not in by_date:                            # 直近7日の枠外はスキップ
            continue
        P = prev_of[T]
        for metric in STEPS:
            # マイルストーン突破（段階式）。※追い越しニュースは廃止した
            for cid in shown:
                reached = milestone_reached(metric, gv(cid, P, metric), gv(cid, T, metric))
                if reached is not None:
                    by_date[D].append({
                        "type": "milestone", "kind": metric, "name": names[cid],
                        "color": colors[cid], "avatar": amap.get(cid, ""), "icon": "🎉",
                        "genre": genre_of(cid), "label": milestone_label(metric, reached),
                        "value": reached,
                    })

    korder = {"subs": 0, "views": 1, "videos": 2}
    torder = {"milestone": 0, "multi_overtake": 1, "overtake": 2}
    ZMAI = {2: "二枚抜き", 3: "三枚抜き", 4: "四枚抜き", 5: "五枚抜き", 6: "六枚抜き",
            7: "七枚抜き", 8: "八枚抜き", 9: "九枚抜き", 10: "十枚抜き"}
    def maisuki(n):
        return ZMAI.get(n, "%d枚抜き" % n)

    def dedup(items):
        # 同じ日に6時間ごとで重複しうる同一ニュースを1件にまとめる
        seen, out = {}, []
        for it in items:
            if it["type"] == "milestone":
                key = ("milestone", it["kind"], it["name"], it["value"])
            else:
                key = ("overtake", it["kind"], it["name"], it["opp"]["name"])
            if key in seen:
                if it["value"] > seen[key]["value"]:
                    seen[key].update(value=it["value"])
                continue
            seen[key] = it
            out.append(it)
        return out

    def consolidate(items):
        """同じ日に同一チャンネルが同一指標で複数を追い越したら『N枚抜き』1件にまとめる。
           1件だけの追い越しはそのまま。マイルストーンは触らない。"""
        ms = [it for it in items if it["type"] == "milestone"]
        groups, order = {}, []
        for it in items:
            if it["type"] != "overtake":
                continue
            key = (it["kind"], it["name"])
            if key not in groups:
                groups[key] = []; order.append(key)
            groups[key].append(it)
        out = list(ms)
        for key in order:
            g = groups[key]
            if len(g) == 1:
                out.append(g[0]); continue
            g = sorted(g, key=lambda x: -(x.get("opp_value") or 0))   # 大きい相手から並べる
            opps = [x["opp"] for x in g]
            subj = g[0]; n = len(opps)
            out.append({
                "type": "multi_overtake", "kind": subj["kind"], "name": subj["name"],
                "color": subj["color"], "avatar": subj["avatar"], "icon": "⚡",
                "genre": subj["genre"], "count": n, "opps": opps,
                "label": "%sで %s（%s を追い越し）" % (
                    METRICWORD[subj["kind"]], maisuki(n), "・".join(o["name"] for o in opps)),
                "value": max(x["value"] for x in g),
            })
        return out

    news = []
    for d in sorted(by_date.keys(), reverse=True):     # 新しい日が上
        items = sorted(consolidate(dedup(by_date[d])), key=lambda x: (torder[x["type"]], korder[x["kind"]], -x["value"]))
        dd = datetime.date.fromisoformat(d)
        news.append({"date": d, "label": "%d月%d日(%s)" % (dd.month, dd.day, WD[dd.weekday()]), "items": items})

    with open(ed_out("assets", "news.js"), "w", encoding="utf-8") as f:
        f.write("window.PBERS_NEWS = " + json.dumps(news, ensure_ascii=False, indent=2) + ";\n")
    total = sum(len(n["items"]) for n in news)
    print("wrote assets/news.js (%d days, %d news items)" % (len(news), total))

    # ---- 外部連携用フィード: news.json (素のJSON) と feed.xml (RSS2.0) ----
    # 通知ボット向け。各項目に安定した id(guid) を振り、ボット側は未見の id だけ通知すればよい。
    slug_by_name = {d["name"]: d.get("_slug", "") for d in (order or [])}
    site = ed_site()
    def item_url(name):
        s = slug_by_name.get(name, "")
        return (site + "/c/" + urllib.parse.quote(s) + "/") if s else (site + "/news/")
    flat = []
    for day in news:                                   # news は新しい日が先頭・日内もソート済み
        for it in day["items"]:
            slug = slug_by_name.get(it["name"], "")
            uid = "%s/%s/%s/%s" % (day["date"], it.get("kind", ""), slug or it["name"], it.get("value", ""))
            flat.append({
                "id": uid, "date": day["date"], "channel": it["name"], "slug": slug,
                "metric": it.get("kind", ""), "type": it.get("type", "milestone"),
                "label": it.get("label", ""), "value": it.get("value"),
                "genre": it.get("genre", ""), "url": item_url(it["name"]),
            })
    payload = {"site": ED["label"], "updated": UPDATED,
               "generated": datetime.datetime.now(JST).isoformat(timespec="seconds"),
               "count": len(flat), "items": flat}
    with open(ed_out("news.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    def xesc(s):
        return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace('"', "&quot;").replace("'", "&apos;"))
    def rfc822(dstr):                                  # 日付(JST正午)を RFC822 に。RSSの pubDate 用
        try:
            dt = datetime.datetime.fromisoformat(dstr).replace(hour=12, minute=0, second=0, tzinfo=JST)
        except Exception:
            dt = datetime.datetime.now(JST)
        return dt.strftime("%a, %d %b %Y %H:%M:%S %z")
    feed_title = ED["label"] + " ニュース"
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>',
             "<title>%s</title>" % xesc(feed_title),
             '<link>%s/news/</link>' % site,
             '<atom:link href="%s/feed.xml" rel="self" type="application/rss+xml"/>' % site,
             "<description>ポーランドボーラー(YouTube)の登録者・総再生・投稿数のマイルストーン突破ニュース</description>",
             "<language>ja</language>",
             "<lastBuildDate>%s</lastBuildDate>" % rfc822(UPDATED)]
    for it in flat:
        title = "%s — %s" % (it["channel"], it["label"])
        lines += ["<item>",
                  "<title>%s</title>" % xesc(title),
                  "<link>%s</link>" % xesc(it["url"]),
                  '<guid isPermaLink="false">%s</guid>' % xesc(it["id"]),
                  "<pubDate>%s</pubDate>" % rfc822(it["date"]),
                  "<description>%s</description>" % xesc(title),
                  "</item>"]
    lines += ["</channel></rss>"]
    with open(ed_out("feed.xml"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("wrote news.json + feed.xml (%d items)" % len(flat))

main()
