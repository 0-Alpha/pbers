# -*- coding: utf-8 -*-
"""チャンネルごとに「横動画/ショートの本数比率」と「種類別の再生数合計」を集計する。

方法B(YouTube Data API v3):
  1) channels.list        -> アップロード再生リストID＋チャンネル名
  2) playlistItems.list   -> 全動画ID(50件/ページ)
  3) videos.list          -> 各動画の再生数＋長さ(50件/ページ)
  4) 尺が短い動画(<=180秒)だけ /shorts/<id> で正確にショート判定
     (180秒超は確実にロング。ショートは最大3分=180秒なので確認不要)

使い方:
  - Google Cloud で「YouTube Data API v3」を有効化しAPIキーを作成
  - キーを同じフォルダの .yt_api_key に貼る(または環境変数 YT_API_KEY)
  - python fetch_bytype.py                # フヒフムだけ(お試し)
  - python fetch_bytype.py <ID> <ID> ...  # 任意のチャンネルID
  - python fetch_bytype.py --all          # channels.txt の全チャンネル
  - python fetch_bytype.py --daily        # 毎日用(GitHub Actions): 判定をキャッシュして再生数だけ取り直す
結果は bytype.json にも保存する。

--daily(毎日の自動更新):
  - 動画ごとのショート/ロング判定を bytype_cache.json に貯め、新しい動画だけ /shorts/ で判定する。
  - 再生数は毎回、全動画ぶん videos.list で取り直す(50本で1ユニット)。消えた/非公開の動画は返らないので自然に外れる。
  - 全チャンネル(国内・海外・召喚用)で1日 約1,300ユニット(無料枠 10,000 の約13%)。
  - 同じ動画の題名から「動画分析」のデータ(assets/analysis.json)も作る(analyze.py。追加の消費なし)。
  - 全動画の題名の一覧を video_titles.csv に上書きする(save_titles。これも追加の消費なし)。
  - 集計を bytype.json に上書きし、推移を history_bytype.csv に追記する(上書きしない。同じスロットは追記しない)。
  - 初回(キャッシュが空)は約3万本の判定が要るので、自分のPCで1回だけ回してからコミットする。
"""
import os, sys, json, re, time, urllib.request, urllib.parse, urllib.error
from concurrent.futures import ThreadPoolExecutor

# Windowsコンソール(cp932)は「Æ」等を表示できず print で落ちるため UTF-8 に固定
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

API = "https://www.googleapis.com/youtube/v3/"
BASE = os.path.dirname(os.path.abspath(__file__))
SAMPLE = "UCkjdTrE4hiJ4qNOV7NPGSSw"   # フヒフム
SHORT_MAX_SEC = 180                    # この尺以下だけ /shorts/ で確認

def api_key():
    k = os.environ.get("YT_API_KEY")
    if k:
        return k.strip()
    p = os.path.join(BASE, ".yt_api_key")
    if os.path.exists(p):
        return open(p, encoding="utf-8").read().strip()
    sys.exit("APIキーがありません。.yt_api_key に貼るか、環境変数 YT_API_KEY を設定してください。")

KEY = api_key()

class ApiError(Exception):
    def __init__(self, code, body):
        self.code = code
        self.body = body
        super().__init__("APIエラー %s: %s" % (code, body[:200]))

def api(path, **params):
    params["key"] = KEY
    url = API + path + "?" + urllib.parse.urlencode(params)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "ignore")
            raise ApiError(e.code, body)          # 呼び出し側で握って続行/停止を判断
        except Exception:
            if attempt == 2:
                raise
            time.sleep(2)

def uploads_playlist(cid):
    d = api("channels", part="contentDetails,snippet", id=cid)
    if not d.get("items"):
        return None, None
    it = d["items"][0]
    return it["contentDetails"]["relatedPlaylists"]["uploads"], it["snippet"]["title"]

def all_video_ids(playlist):
    ids, tok = [], None
    while True:
        kw = {"part": "contentDetails", "playlistId": playlist, "maxResults": 50}
        if tok:
            kw["pageToken"] = tok
        d = api("playlistItems", **kw)
        ids += [i["contentDetails"]["videoId"] for i in d.get("items", [])]
        print("\r  動画ID取得中... {}件".format(len(ids)), end="", flush=True)
        tok = d.get("nextPageToken")
        if not tok:
            break
    print("\r  動画ID取得: {}件".format(len(ids)))
    return ids

def iso_seconds(s):
    m = re.match(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", s or "")
    if not m:
        return 0
    h, mi, se = (int(x) if x else 0 for x in m.groups())
    return h * 3600 + mi * 60 + se

def video_stats(ids):
    out = {}
    for i in range(0, len(ids), 50):
        d = api("videos", part="snippet,statistics,contentDetails", id=",".join(ids[i:i + 50]))   # 題名も一緒に取る(消費は同じ)
        for it in d.get("items", []):
            sn = it.get("snippet", {})
            out[it["id"]] = {
                "title": sn.get("title", ""), "pub": sn.get("publishedAt", ""), "name": sn.get("channelTitle", ""),
                "views": int(it.get("statistics", {}).get("viewCount", 0) or 0),
                "sec": iso_seconds(it.get("contentDetails", {}).get("duration")),
            }
        print("\r  再生数・長さ取得中... {}/{}".format(min(i + 50, len(ids)), len(ids)), end="", flush=True)
    print("\r  再生数・長さ取得: {}件".format(len(out)))
    return out

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None

_OPENER = urllib.request.build_opener(_NoRedirect)

def short_check(vid):
    """/shorts/<id>: 200 ならショート(True)、/watch へのリダイレクトならロング(False)、
       それ以外(同意画面・回数制限・通信失敗)は分からない(None)。None はキャッシュせず次回に回す。"""
    req = urllib.request.Request(
        "https://www.youtube.com/shorts/" + vid, method="HEAD",
        headers={"User-Agent": "Mozilla/5.0", "Cookie": "SOCS=CAI; CONSENT=YES+",
                 "Accept-Language": "en-US,en;q=0.9"})
    for attempt in range(4):
        try:
            _OPENER.open(req, timeout=15)
            return True
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                loc = e.headers.get("Location") or ""
                return False if "/watch" in loc else None
            if e.code == 429 and attempt < 3:
                time.sleep(5 * (attempt + 1))
                continue
            return None
        except Exception:
            if attempt < 3:
                time.sleep(2)
                continue
            return None
    return None

def is_short(vid):
    """/shorts/<id> が 200 ならショート、リダイレクト(→/watch)ならロング。"""
    req = urllib.request.Request(
        "https://www.youtube.com/shorts/" + vid, method="HEAD",
        headers={"User-Agent": "Mozilla/5.0", "Cookie": "SOCS=CAI; CONSENT=YES+",
                 "Accept-Language": "en-US,en;q=0.9"})
    for attempt in range(5):
        try:
            _OPENER.open(req, timeout=15)
            return True                   # 200 = ショート
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < 4:   # 回数制限はロング扱いにせず、待って読み直す
                time.sleep(5 * (attempt + 1))
                continue
            return e.code == 200
        except Exception:
            return False                  # 取得失敗はロース扱い(安全側)
    return False

def analyze(cid):
    pl, title = uploads_playlist(cid)
    if not pl:
        print("!! チャンネルが見つかりません: %s" % cid)
        return None
    print("\n[{}] 集計開始...".format(title), flush=True)
    ids = all_video_ids(pl)
    stats = video_stats(ids)
    # 尺<=180秒だけ /shorts/ で判定(180秒超は確実にロング)。判定は並列で高速化。
    to_check = [vid for vid, s in stats.items() if s["sec"] <= SHORT_MAX_SEC]
    short_set = set()
    if to_check:
        done = [0]
        total_c = len(to_check)

        def work(vid):
            r = is_short(vid)
            done[0] += 1
            if done[0] % 20 == 0 or done[0] == total_c:
                print("\r  ショート判定中... {}/{}".format(done[0], total_c), end="", flush=True)
            return vid, r

        with ThreadPoolExecutor(max_workers=6) as ex:
            for vid, r in ex.map(work, to_check):
                if r:
                    short_set.add(vid)
        print("\r  ショート判定: {}本確認".format(total_c))
    longs = {"n": 0, "views": 0}
    shorts = {"n": 0, "views": 0}
    checked = len(to_check)
    for vid, s in stats.items():
        b = shorts if vid in short_set else longs
        b["n"] += 1
        b["views"] += s["views"]
    tot = longs["n"] + shorts["n"] or 1
    print("\n== {} ({}) ==".format(title, cid))
    print("総動画数: {}  (/shorts 確認 {}本)".format(longs["n"] + shorts["n"], checked))
    print("ロング : {:>4}本 ({:5.1f}%)  再生 {:,}".format(longs["n"], longs["n"] / tot * 100, longs["views"]))
    print("ショート: {:>4}本 ({:5.1f}%)  再生 {:,}".format(shorts["n"], shorts["n"] / tot * 100, shorts["views"]))
    return {"id": cid, "title": title, "total": longs["n"] + shorts["n"],
            "long": longs, "short": shorts}

def channels_from_txt():
    out = []
    with open(os.path.join(BASE, "channels.txt"), encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if "/channel/" in line:
                out.append(line.split("/channel/")[-1])
    summon = os.path.join(BASE, "summon_channels.txt")   # 召喚用のサブチャンネルも内訳を取る
    if os.path.exists(summon):
        with open(summon, encoding="utf-8") as f:
            for line in f:
                parts = line.split("#", 1)[0].split()
                if len(parts) >= 2 and parts[1] not in out:
                    out.append(parts[1])
    return out

# ---------------- 毎日用(--daily) ----------------
CACHE = os.path.join(BASE, "bytype_cache.json")        # {チャンネルID: {"s": [ショートID], "l": [ロングID]}}
HIST = os.path.join(BASE, "history_bytype.csv")         # 推移(追記のみ)
TITLES = os.path.join(BASE, "video_titles.csv")         # 全動画の題名の一覧(毎日上書き。前の版は git に残る)
JST = __import__("datetime").timezone(__import__("datetime").timedelta(hours=9))

def slot_ts():
    """record.py と同じ6時間スロット(JST 0/6/12/18時)。0時分を前日扱いにするのは表示側。"""
    import datetime
    n = datetime.datetime.now(JST)
    return n.replace(hour=(n.hour // 6) * 6, minute=0, second=0, microsecond=0).strftime("%Y-%m-%d %H:%M")

def all_targets():
    out = []
    for fn in ("channels.txt", "channels_global.txt"):
        p = os.path.join(BASE, fn)
        if os.path.exists(p):
            for line in open(p, encoding="utf-8"):
                line = line.split("#", 1)[0].strip()
                if "/channel/" in line:
                    cid = line.split("/channel/")[-1].strip("/")
                    if cid not in out:
                        out.append(cid)
    for cid in channels_from_txt():          # 召喚用サブチャンネル
        if cid not in out:
            out.append(cid)
    return out

def names():
    m = {}
    for fn in ("data_global.json", "data.json", "summon_data.json"):
        p = os.path.join(BASE, fn)
        if os.path.exists(p):
            try:
                for d in json.load(open(p, encoding="utf-8")):
                    if d.get("id") and d.get("name"):
                        m[d["id"]] = d["name"]
            except Exception:
                pass
    return m

TITLE_COLS = ["動画ID", "チャンネルID", "チャンネル", "投稿日時(JST)", "種類", "秒", "再生数(上3桁)", "題名"]

def round3(n):
    """再生数を上3桁に丸める(8,467→8,470)。そのままだと毎日ほぼ全行が変わり、リポジトリが膨らむため。"""
    return int(round(n, 3 - len(str(n)))) if n >= 1000 else n

def save_titles(videos, done, targets, nm):
    """全動画の題名の一覧を video_titles.csv に書く。1行=1動画、チャンネルID→投稿日時の順。
       done=今日取れたチャンネル。取れなかったチャンネルは前回の行を残し、名簿から外したチャンネルの行は消す。"""
    import csv, datetime
    one = lambda t: re.sub(r"\s+", " ", t or "").strip()      # 名前や題名の中の改行を消す(1動画=必ず1行)
    rows = []
    for v in videos:
        at = ""
        if v.get("pub"):
            at = datetime.datetime.fromisoformat(v["pub"].replace("Z", "+00:00")).astimezone(JST).strftime("%Y-%m-%d %H:%M:%S")
        rows.append([v["id"], v["cid"], one(nm.get(v["cid"]) or v.get("name")), at, "ショート" if v["short"] else "ロング",
                     str(v["sec"]), str(round3(v["views"])), one(v["title"])])
    if os.path.exists(TITLES):
        keep = set(targets) - set(done)
        with open(TITLES, encoding="utf-8-sig", newline="") as f:
            rows += [r for r in csv.reader(f) if len(r) == len(TITLE_COLS) and r[1] in keep]
    rows.sort(key=lambda r: (r[1], r[3], r[0]))
    with open(TITLES + ".tmp", "w", encoding="utf-8-sig", newline="") as f:      # BOM付き(Excelで開いても文字化けしない)
        w = csv.writer(f, lineterminator="\n")
        w.writerow(TITLE_COLS)
        w.writerows(rows)
    os.replace(TITLES + ".tmp", TITLES)          # 途中で落ちても前回の一覧は壊れない
    print("video_titles.csv に {}本 ({}ch)".format(len(rows), len({r[1] for r in rows})))

def daily():
    targets = all_targets()
    cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}
    old = {}
    if os.path.exists(os.path.join(BASE, "bytype.json")):
        try:
            old = {r["id"]: r for r in json.load(open(os.path.join(BASE, "bytype.json"), encoding="utf-8"))}
        except Exception:
            old = {}
    nm = names()
    results, t0, checked, unknown, quota_hit = {}, time.time(), 0, 0, False
    videos = []                                          # 動画分析(analyze.py)に渡す全動画
    for cid in targets:
        try:
            ids = all_video_ids("UU" + cid[2:])          # アップロード再生リストは UC→UU(channels.list を省く)
        except ApiError as e:
            if e.code == 403 and "quota" in e.body.lower():
                print("\n!! APIクォータ超過。ここまでで止めます。"); quota_hit = True; break
            print("\n-- スキップ {} (APIエラー {})".format(cid, e.code)); continue
        except Exception as ex:
            print("\n-- スキップ {} ({})".format(cid, ex)); continue
        try:
            stats = video_stats(ids)
        except ApiError as e:
            if e.code == 403 and "quota" in e.body.lower():
                print("\n!! APIクォータ超過。ここまでで止めます。"); quota_hit = True; break
            print("\n-- スキップ {} (APIエラー {})".format(cid, e.code)); continue
        c = cache.setdefault(cid, {"s": [], "l": []})
        known_s, known_l = set(c["s"]), set(c["l"])
        new = [v for v in stats if v not in known_s and v not in known_l]
        guess = set()                                    # 判定できなかった動画(今日は尺で仮判定・保存しない)
        to_check = [v for v in new if stats[v]["sec"] <= SHORT_MAX_SEC and stats[v]["sec"] > 0]
        for v in new:
            if v not in to_check:
                known_l.add(v)                           # 180秒超(または長さ不明の配信予定)はロング
        if to_check:
            with ThreadPoolExecutor(max_workers=6) as ex:
                for v, r in zip(to_check, ex.map(short_check, to_check)):
                    checked += 1
                    if r is True:
                        known_s.add(v)
                    elif r is False:
                        known_l.add(v)
                    else:
                        unknown += 1
                        guess.add(v)
        c["s"], c["l"] = sorted(known_s), sorted(known_l)
        L, S = {"n": 0, "views": 0}, {"n": 0, "views": 0}
        for v, st in stats.items():
            short = v in known_s or (v in guess and st["sec"] <= 60)
            b = S if short else L
            b["n"] += 1
            b["views"] += st["views"]
            videos.append({"id": v, "cid": cid, "short": short, "title": st["title"], "pub": st["pub"], "name": st["name"], "views": st["views"], "sec": st["sec"]})
        results[cid] = {"id": cid, "title": nm.get(cid) or (old.get(cid) or {}).get("title") or cid,
                        "total": L["n"] + S["n"], "long": L, "short": S}
        print("{:<28} ロング {:>4}本 {:>13,}回 / ショート {:>4}本 {:>13,}回 (新 {})".format(
            results[cid]["title"][:28], L["n"], L["views"], S["n"], S["views"], len(new)))
        if len(results) % 20 == 0:                       # 途中で落ちても判定は残す
            json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, indent=0, sort_keys=True)
    json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, indent=0, sort_keys=True)
    # 取れたチャンネルだけ新しくし、取れなかったものは前回の値を残す
    merged = dict(old)
    merged.update(results)
    json.dump(list(merged.values()), open(os.path.join(BASE, "bytype.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    # 題名の一覧。失敗しても他は止めない
    if results:
        try:
            save_titles(videos, results, targets, nm)
        except Exception as ex:
            print("-- 題名の一覧は前回のまま ({})".format(ex))
    # 動画分析。ほとんどのチャンネルが取れた日だけ作り直す(取れなかった日は前回のまま)。失敗しても他は止めない
    if not quota_hit and len(results) >= len(targets) * 0.95:
        try:
            import analyze
            analyze.build(videos)
        except Exception as ex:
            print("-- 動画分析は前回のまま ({})".format(ex))
    # 推移: 全チャンネル取れた時だけ記録(途中で止まった日は半端になるので残さない)
    ts = slot_ts()
    if quota_hit or not results:
        print("推移は記録しません(途中で停止)")
    else:
        import csv
        seen = set()
        if os.path.exists(HIST):
            for row in csv.reader(open(HIST, encoding="utf-8", newline="")):
                if row and row[0] != "date":
                    seen.add(row[0])
        if ts in seen:
            print("history_bytype.csv は {} 記録済み".format(ts))
        else:
            new_file = not os.path.exists(HIST)
            with open(HIST, "a", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                if new_file:
                    w.writerow(["date", "id", "long_n", "long_views", "short_n", "short_views"])
                for cid, r in results.items():
                    w.writerow([ts, cid, r["long"]["n"], r["long"]["views"], r["short"]["n"], r["short"]["views"]])
            print("history_bytype.csv に {} 件追記 ({})".format(len(results), ts))
    print("\n完了: {}ch / /shorts 判定 {}本(不明 {}) / {:.0f}秒".format(len(results), checked, unknown, time.time() - t0))

def main():
    args = sys.argv[1:]
    if args == ["--daily"]:
        return daily()
    if args == ["--all"]:
        targets = channels_from_txt()
    elif args:
        targets = args
    else:
        targets = [SAMPLE]
    out_path = os.path.join(BASE, "bytype.json")
    existing = {}
    if os.path.exists(out_path):
        try:
            existing = {r["id"]: r for r in json.load(open(out_path, encoding="utf-8"))}
        except Exception:
            existing = {}
    t0 = time.time()
    ok = skip = 0
    for cid in targets:
        try:
            r = analyze(cid)
        except ApiError as e:
            if e.code == 403 and "quota" in e.body.lower():
                print("\n!! APIクォータ超過。ここまでを保存して停止します。")
                break
            print("\n-- スキップ {} (APIエラー {}=削除/非公開の可能性)".format(cid, e.code))
            skip += 1
            continue
        except Exception as ex:
            print("\n-- スキップ {} ({})".format(cid, ex))
            skip += 1
            continue
        if r:
            existing[r["id"]] = r
            ok += 1
            with open(out_path, "w", encoding="utf-8") as f:   # 1chごとに逐次保存(途中で落ちても残る)
                json.dump(list(existing.values()), f, ensure_ascii=False, indent=2)
        else:
            skip += 1
    print("\n完了: {} 成功 / {} スキップ / {:.1f}秒 / bytype.json({}件)".format(
        ok, skip, time.time() - t0, len(existing)))

if __name__ == "__main__":
    main()
