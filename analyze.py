# -*- coding: utf-8 -*-
"""動画分析(/analysis/)のデータ assets/analysis.json を作る。

動画の題名から「型」(国旗から色を消す、IT'S MY TURN、もしも○○だったら など)を機械的に分け、
年ごとに本数・再生数・月ごとの移り変わり・投稿時間などを集計する。題名で分けるので数は目安。
毎日の自動更新では fetch_bytype.py --daily が集めた動画をそのまま build() に渡す(APIの追加の消費なし)。
手元で作り直す時は  python analyze.py  (videos.list だけで 約650ユニット)。

型を足す・直す時は TYPES を編集する。上から順に当て、最初に当たった型にする。
"""
import os, re, json, sys, unicodedata, datetime, statistics, collections

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, "assets", "analysis.json")
JST = datetime.timezone(datetime.timedelta(hours=9))
FIRST_YEAR = 2026
MIN_BASE = 10     # 普段の再生数(中央値)を出すのに要る本数
MIN_RATIO = 5     # 「伸びやすさ」を出すのに要るチャンネル数

# 大分類。色は assets/analysis.js 側で、この順に固定
GROUPS = [
    ("flag", "国旗・地図"), ("list", "一覧・データ"), ("vs", "対決"), ("join", "参加・クイズ"),
    ("if", "もしも"), ("info", "解説・歴史"), ("talk", "会話・コント"), ("meme", "音・海外ミーム"),
    ("misc", "ゲーム・お知らせ"), ("none", "型が分からない"),
]

# 画面を見て確かめた「棒グラフの上にボール」の動画(題名では分からない)。見つけたら足す
BAR = ("list", "棒グラフの上にボール")
BAR_IDS = set("""
-bB0XiCNilI 3mbkvGkpHLM 3vmUVp07EwA 4RB2-3GPKVM 56_cZN-Oddo 76CK6us7G-k 7Jw4gHygXx4
96Gjq9iYDBA C0Fh2rD1-iw Cd2ELF-L5MM DmLC0LE0BDQ EVcL7Wd1oxU EazwnXvhbdM FO-IflpQJxY
FcD8Uq048AA JALkyXB2gL0 JnD133fag7E NWEK8ttNWj4 OMHj7vY9p4A PlSNrVBXnWM T2V8igLuiIs
TaEuQirjvZc TtY_UZIHISI UedGRgVc9wU XAt5UqZ3Zug dAOwoZDOEEE ejY4sxCVBWc g5VC41wAEhg
hS05NIw1JyQ hv_ZSneW10Q jRwW_BFTO24 js-0OUirwY0 ko9Sn0PqVAI mRPs7Ne6f3Q nzsW4xXdoyQ
o9C4ZqVOZWc qgSQrao0DHk qjgxKCK8qIQ rjBfrAeIciY rw339ybNBj0 tuo1fh5Hj1E ukBrMCY3IMY
we80k2sRnJI wwPSh1Hp8qk yEAXLLVA-aU
""".split())

TYPES = [
    ('flag', '大陸・島を消す・海面上昇', r"海面|sea level"),
    ('join', '○○した人の○○', r"(した|てくれた|押した|くれた)人(の|が|は|に|へ|を|と)|人の来世|来世生まれ|[○〇◯]+した人"),
    ('if', 'もしも○○だったら', r"^(【[^】]*】)? ?(もし|if |what if)"),
    ('join', 'どこに座る?', r"(どこ|どの席).{0,4}(座|がいい)|座る[??]|席.{0,3}(選|どこ)"),
    ('join', 'ボタンを押す?・究極の二択', r"ボタン|究極の(二択|選択|2択)|どっちか?(を|が)?(選|えら|いい|好き)|どちら.{0,3}選|二択|2択|貰うか|どっち[??派]"),
    ('join', 'タップ・スクショ・指を置く', r"タップ|タイミングよく|ピタどめ|指を置|スクショ|ぴったり止"),
    ('list', '数字バトル（人口・GDPの比べ合い）', r"(人口|GDP|面積)バトル|昔の(GDP|時価総額)|人口と面積とGDP|(面積|身長|人口|GDP).{0,8}(大きさ|比例|縦|横)"),
    ('vs', "IT'S MY TURN（順番バトル）", r"my ?turn|マイターン|俺のターン"),
    ('vs', 'カオスバトル（マス目バトル）', r"カ ?オ ?ス ?(バ ?ト ?ル|ボンバー)|chaos"),
    ('vs', 'ファイブボンバー（5つ答えろ）', r"ボンバー|[5五]つ(答|こた|言)"),
    ('vs', '一致ゲーム', r"一致(ゲーム|する)|一致!"),
    ('flag', '国旗から色を消す・変える', r"(国旗|色).{0,14}(消|変え|反転|削除|入れ替|除|抜|にする|にした|白く|共産化)|(赤|青|白|黒|黄|緑)色?(と.{1,3}色?)?(を|に|が).{0,8}(消|入れ替|変え|すると|したら|なくな)|(remov|delet|swap|revers|invert|without).{0,12}(red|blue|green|yellow|white|black|colou?r)|swap"),
    ('flag', '○○ is everywhere（全部○○になる）', r"is every|everything is|どこにでも|all indonesia"),
    ('flag', '国旗の合成・隠れた国旗・国旗の雑学', r"×.{0,3}[〇○]|[〇○]の?国旗|hidden flag|zooming flag|星の数|割合が|国旗の(比率|星|色の数|意味)|国旗に比率|aspect r|flags that|裏返しの国旗|国旗化|not true flag"),
    ('list', '仲の良さ表（○○との関係）', r"(と|との|の)関係|relation|好感度"),
    ('flag', '鏡合わせ・左右対称の国', r"鏡合わせ|左右対称|対称|mirror|symmetr"),
    ('flag', '大陸・島を消す・海面上昇', r"(大陸|島|本土|国土|首都|海).{0,8}(消し|消え|消す|沈|上昇|上がっ)|海面|delete.{0,16}(land|continent|ussr)|sea level|\d+m上"),
    ('flag', '全盛期・失った領土・今と昔', r"全盛期|最大(領土|版図)|失った領土|(今|現在)と(昔|過去)|昔と今|過去の姿|then (vs|and)|now (vs|and)|past|領土の(変化|推移)|greatest|二次大戦の国旗|biggest empire|largest (empire|territor)|後継国|former|old countr|reborn"),
    ('flag', '似ている国・似た国旗', r"似(た|て)"),
    ('meme', 'ui ui ui', r"\bui ui"),
    ('meme', 'Where is ○○?', r"where is|where.s my"),
    ('meme', "There's nothing we can do", r"nothing we can"),
    ('meme', 'GG EZ', r"\bgg\b.{0,8}ez|funkin"),
    ('meme', 'Pain scale・Cortisol', r"pain scale|cortisol"),
    ('meme', '○○ core・edit（かっこいい編集）', r"\bcore\b|\bedit\b|phonk|endless war|born a hero|覚醒"),
    ('meme', 'Best duo / trio', r"\b(duo|trio)s?\b"),
    ('meme', 'ビートに合わせて（Say the word）', r"say the word|ビートに|on beat"),
    ('meme', 'ヤラララ', r"ヤラララ|やららら"),
    ('meme', 'うそつきマカロンなどダンス曲', r"マカロン|crazy summer|ダンス|dance|踊"),
    ('meme', '国歌・空耳・替え歌・MV', r"国歌(?!クイズ)|空耳|替え歌|歌って|歌う|歌わせ|\bmv\b|\bpv\b|ボカロ|\bcover\b|音源|リズム天国|anthem|手描き|の曲"),
    ('join', '隙間から通る国を当てる', r"隙間"),
    ('join', 'クイズ・仲間外れ・共通点', r"クイズ|quiz|当て(よう|ろ|て|られ)|当てる|仲間(外|はず)れ|共通(点|する)|わかるかな|分かるかな|何のチーム|誰でしょう|どこ(の国)?でしょう|アキネーター|だーれ|間違い探し|この国は[??]|who is this"),
    ('join', 'おみくじ・占い・ルーレット', r"みくじ|占い|ルーレット|診断|ガチャ"),
    ('if', '○○と○○を混ぜたら・合体', r"混ぜ|合体|combine|足すと|足したら|融合"),
    ('if', 'もしも○○だったら', r"もし(?!か)|(?<!暇)だったら|what if|(したら|になったら|なったら|があったら|たら).{0,6}(どうなる|世界)|世界線|^if |たら[.…??!]*(\(|$|part)"),
    ('talk', '許せる国・許せない国', r"許せ"),
    ('talk', '○○に回します（たらい回し）', r"に回し"),
    ('join', '頭の体操（判じ絵・ウソホントなど）', r"判じ絵|絶対行動|ウソかホント|(違う答え|答えが違う)|短縮鉄道|略語を|しりとり|だるまさん"),
    ('talk', '入国審査・面接・病院などのコント', r"入国審査|持ち物検査|面接|診察|病院|裁判|取り調べ|職務質問|検問|コンビニ|レストラン|マック|寿司|学校|授業|教室"),
    ('talk', '日本語・漢字は難しい', r"日本語|漢字|読み方|一人称|数え方|ひらがな|カタカナ|言語|発音|ダジャレ|なぞなぞ|中国語|英語|呼び方"),
    ('talk', '各国の反応・反応の違い', r"反応|リアクション|\breactions?\b"),
    ('list', '○○の違い（国くらべ）', r"(?<![勘間])違い"),
    ('list', '○選', r"[0-9一二三四五六七八九十]+ ?選"),
    ('list', 'ランキング・TOP○', r"ランキング|top ?\d|トップ|ranking|ワースト|tier|ティア|best \d|\d位|most |最も|ナンバーワン|no\.?1|一位|世界一|日本一"),
    ('list', '世界各国の○○', r"各国|国別|国ごと|国々|by country|each country|都道府県"),
    ('vs', 'A vs B・強さ比べ', r"\bvs\b|対決|勝て(る|そう|ない)|who can (defeat|win|beat)|最強|大会|トーナメント|シャトルラン|頂上決戦|combat|力の差"),
    ('meme', '国を地図で並べる edit', r"^(the )?(oldest |top )?countries|countries (that|in|with|and|today|ranked)|territor|time flies|oldest"),
    ('info', '海外が驚いた・ヤバい系', r"ヤバ|やば(い|すぎ)|末路|(した|った|せた|いた)結果|おかし|勘違い|異次元|大爆笑|ブチギレ|ドン引き|真実|正体|\d+%が|日本だけ"),
    ('info', '歴史・戦争もの', r"歴史|戦争|大戦|histor|\bwar\b|革命|帝国.{0,6}(崩壊|滅亡|復活|誕生)|世紀|幕府|rise and fall|1[0-9]\d\d年|戦線|条約|冷戦|分割|旧国"),
    ('info', 'なぜ○○?（雑学の解説）', r"なぜ|何故|理由|本当の|実は|知らない|知られ|意外|雑学|とは[??]|意味|解説|由来|世界で唯一|唯一|の?謎|できない国|どこ(なの|まで|の国)|どこ[??]?$|何(な|番|個|人)"),
    ('join', 'Q.○○は好きですか?', r"^Q|好き(です|な国|か)|嫌いな|ですか[??]"),
    ('misc', 'マイクラ・ゲーム実況', r"マイクラ|minecraft|hoi ?4|hearts of iron|実況|桃鉄|桃太郎電鉄|roblox|スプラ|call of war|age of|ゲーム(実況|して|やっ)|やってみた|プレイ|ホラーゲーム|太鼓の達人|めざせモスクワ|エルデン|配信"),
    ('misc', 'コラボ・企画・記念・お知らせ', r"コラボ|collab|人(突破|記念|達成|あり)|ありがとう|雑談|お知らせ|報告|質問コーナー|質問来|募集|総集編|オープニング|エンディング|\bop\b|\bed\b|切り抜き|予告|引退|チャンネル登録|登録者|pber|ポーランドボーラー|自己紹介|リメイク|リクエスト|birthday|おめでとう|年賀|メイキング|描き方|作り方|雑編集|詰め合わせ|宣伝|お絵描き|絵チャ|立ち絵|イラスト"),
    ('talk', '連載・パート物', r"第\d+話|\d+話|#\d+|part ?\d|パート|日常|劇場|短編|アニメ|シリーズ|その\d|vol"),
]
_RX = [(g, n, re.compile(r, re.I)) for g, n, r in TYPES]


def clean(title):
    """#タグと余分な空白を落とした題名(表示用)。"""
    return re.sub(r"\s+", " ", re.sub(r"[#＃]\S*", "", title or "")).strip()


def classify(vid, title):
    if vid in BAR_IDS:
        return BAR
    t = clean(unicodedata.normalize("NFKC", title or ""))
    for g, n, r in _RX:
        if r.search(t):
            return (g, n)
    return ("none", "")


def listed():
    """サイトに載せているチャンネルだけ {id: 名前}(引退者は除く)。"""
    # gen_data.py は import すると全ページの作り直しが走るので、RETIRED の部分だけ文字として読む
    src = open(os.path.join(BASE, "gen_data.py"), encoding="utf-8").read()
    retired = set(re.findall(r'"(UC[\w-]{22})"', re.search(r"^RETIRED = \{(.*?)^\}", src, re.M | re.S).group(1)))
    ids = set()
    for fn in ("channels.txt", "channels_global.txt"):
        for line in open(os.path.join(BASE, fn), encoding="utf-8"):
            line = line.split("#", 1)[0].strip()
            if "/channel/" in line:
                ids.add(line.split("/channel/")[-1].strip("/"))
    nm = {}
    for fn in ("data_global.json", "data.json"):
        for d in json.load(open(os.path.join(BASE, fn), encoding="utf-8")):
            nm[d["id"]] = d.get("name") or d["id"]
    return {i: nm.get(i, "") for i in ids - retired}


def _year(rows):
    base = collections.defaultdict(list)
    for v in rows:
        base[(v["cid"], v["short"])].append(v["views"])
    base = {k: statistics.median(x) for k, x in base.items() if len(x) >= MIN_BASE}

    gi = {g: i for i, (g, _) in enumerate(GROUPS)}
    gn, gv = [0] * len(GROUPS), [0] * len(GROUPS)
    mn = [[0] * len(GROUPS) for _ in range(12)]
    mv = [[0] * len(GROUPS) for _ in range(12)]
    hours, wdays = [0] * 24, [0] * 7
    form = {"short": [0, 0], "long": [0, 0]}
    types = collections.defaultdict(list)
    for v in rows:
        g, n = v["type"]
        i, m = gi[g], v["at"].month - 1
        gn[i] += 1; gv[i] += v["views"]
        mn[m][i] += 1; mv[m][i] += v["views"]
        hours[v["at"].hour] += 1; wdays[v["at"].weekday()] += 1
        f = form["short" if v["short"] else "long"]
        f[0] += 1; f[1] += v["views"]
        if g != "none":
            types[(g, n)].append(v)

    out = []
    for (g, n), vs in types.items():
        # 伸びやすさ = そのチャンネルの普段(中央値)の何倍か。チャンネルごとの中央値の、さらに中央値
        per = collections.defaultdict(list)
        for v in vs:
            b = base.get((v["cid"], v["short"]))
            if b:
                per[v["cid"]].append(v["views"] / b)
        ratio = round(statistics.median([statistics.median(x) for x in per.values()]), 2) if len(per) >= MIN_RATIO else None
        # 見本は再生数の多い順に、なるべく別のチャンネルから3本
        top, used = [], set()
        for v in sorted(vs, key=lambda v: (v["cid"] in used, -v["views"])):
            if v["cid"] not in used:
                top.append(v); used.add(v["cid"])
        rest = [v for v in sorted(vs, key=lambda v: -v["views"]) if v not in top[:3]]
        top = sorted((top[:3] + rest)[:3], key=lambda v: -v["views"])
        out.append({"g": g, "name": n, "n": len(vs), "ch": len({v["cid"] for v in vs}),
                    "views": sum(v["views"] for v in vs), "ratio": ratio, "rc": len(per),
                    "top": [[v["id"], clean(v["title"]), v["name"], v["views"], 1 if v["short"] else 0] for v in top]})
    out.sort(key=lambda t: -t["views"])
    return {"n": len(rows), "views": sum(v["views"] for v in rows), "ch": len({v["cid"] for v in rows}),
            "gn": gn, "gv": gv, "mn": mn, "mv": mv, "hours": hours, "wdays": wdays, "form": form, "types": out}


def build(videos):
    """videos: [{id, cid, title, pub(ISO), views, short}] → assets/analysis.json"""
    names, rows = listed(), collections.defaultdict(list)
    for v in videos:
        if v["cid"] not in names or not v.get("pub"):
            continue
        at = datetime.datetime.fromisoformat(v["pub"].replace("Z", "+00:00")).astimezone(JST)
        if at.year < FIRST_YEAR:
            continue
        rows[at.year].append(dict(v, at=at, name=names[v["cid"]] or v.get("name") or "", type=classify(v["id"], v["title"])))
    if not rows:
        print("analysis.json は作りません(動画なし)")
        return
    data = {"updated": datetime.datetime.now(JST).strftime("%Y-%m-%d"), "groups": GROUPS,
            "years": {str(y): _year(r) for y, r in sorted(rows.items())}}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote assets/analysis.json (%s)" % " / ".join("%d年 %d本 %d型" % (y, len(r), len(data["years"][str(y)]["types"])) for y, r in sorted(rows.items())))


def main():
    """bytype_cache.json にある動画の題名と再生数を取り直して作る。"""
    import fetch_bytype as fb
    from concurrent.futures import ThreadPoolExecutor
    cache, names, jobs = json.load(open(fb.CACHE, encoding="utf-8")), listed(), []
    for cid, c in cache.items():
        if cid in names:
            for kind in ("s", "l"):
                ids = c[kind]
                jobs += [(cid, kind == "s", ids[i:i + 50]) for i in range(0, len(ids), 50)]

    def one(job):
        cid, short, ids = job
        d = fb.api("videos", part="snippet,statistics", id=",".join(ids))
        return [{"id": it["id"], "cid": cid, "short": short, "title": it["snippet"].get("title", ""), "name": it["snippet"].get("channelTitle", ""),
                 "pub": it["snippet"].get("publishedAt", ""), "views": int(it.get("statistics", {}).get("viewCount", 0) or 0)}
                for it in d.get("items", [])]
    with ThreadPoolExecutor(max_workers=8) as ex:
        videos = [v for part in ex.map(one, jobs) for v in part]
    build(videos)
    return videos


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    main()
