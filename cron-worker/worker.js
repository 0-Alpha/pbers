/* PBers Cloudflare Worker
 * - 6時間ごとの統計取得トリガー(GitHub workflow_dispatch)
 * - WebSub(PubSubHubbub)で YouTube 新着動画をリアルタイム受信
 *
 * 必要な設定(Cloudflareダッシュボード):
 *   KV binding : PBERS_KV
 *   R2 binding : BOARD_IMG (任意。掲示板の画像アップロード用。無ければ添付ボタンを出さない)
 *   Variable   : IMG_BASE  (任意。R2バケットのカスタムドメイン例 https://img.pbers.com 。未設定ならこのWorker経由で配信)
 *   Secrets    : GH_TOKEN, RUN_KEY, HUB_SECRET
 *   Variable   : CALLBACK_URL = https://<このworker>.workers.dev/yt
 *   Cron       : 0 3,9,15,21 * * *  (= JST 12/18/0/6時。購読更新など。JST0時の回だけ統計取得も起動)
 */

const HUB = "https://pubsubhubbub.appspot.com/";
const SITE = "https://pbers.com";
const TOPIC = (id) => `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${id}`;
const BATCH = 30;          // 1回で購読する数(無料プランの50サブリクエスト上限に収める)
const REFRESH_BATCH = 15;  // 1回でRSS取り込みするチャンネル数(1chにつきRSS+判定で最大3fetch)
const RECENT_PER_CH = 2;   // 初期シードで1chあたり取り込む最新本数
const FEED_MAX = 100;      // feedに保持する最大件数(投稿順タイムライン)

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "* * * * *") { ctx.waitUntil(dcPoll(env).catch(() => {})); return; }   // 1分ごと: Discord → 掲示板
    ctx.waitUntil((async () => {
      // 統計取得(daily.yml)は1日1回、JST 0時(UTC 15時)の回だけここから起動する。
      // GitHub の schedule は数時間〜半日遅れたり抜けたりするため。daily.yml の schedule は遅れて来ても
      // その日の分が済んでいれば何もしない予備。手動は /run?key=RUN_KEY で可。
      if (new Date(event.scheduledTime).getUTCHours() === 15) { try { await dispatch(env); } catch (e) {} }
      try { await subscribeBatch(env); } catch (e) {}   // 購読のリース更新(1回30件ずつ、cursorで巡回)
      try { await backupBoard(env); } catch (e) {}      // 掲示板の日次バックアップ(その日未実施なら1回)
      try { await purgeOldIps(env); } catch (e) {}      // 保管期間を過ぎたIP/UAを削除
      try { await imgSweep(env); } catch (e) {}         // 投稿に使われなかったアップロード画像を削除
      try { await pmAutoTick(env); } catch (e) {}       // 予測市場: 追い越しの問いを作る・判定する
    })());
  },

  async fetch(req, env, ctx) {
   try {
    const url = new URL(req.url);

    // CORS プリフライト(最優先・空ボディの204で返す。204にボディを付けるとWorkerが例外になる)
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    // WebSub 購読確認: Hub が hub.challenge を付けて GET してくる → そのまま返す
    if (req.method === "GET" && url.pathname === "/yt") {
      const ch = url.searchParams.get("hub.challenge");
      return ch ? new Response(ch, { status: 200 }) : new Response("bad", { status: 400 });
    }

    // WebSub 新着通知: Hub が Atom XML を POST してくる
    if (req.method === "POST" && url.pathname === "/yt") {
      const body = await req.text();
      if (env.HUB_SECRET) {
        const ok = await verifySig(env.HUB_SECRET, body, req.headers.get("X-Hub-Signature") || "");
        if (!ok) return new Response("", { status: 204 });   // 2xxで返して再送ループを避ける
      }
      await handleNotification(body, env);
      return new Response("", { status: 204 });
    }

    // サイト用: 最新動画 JSON(新着30件)
    if (req.method === "GET" && url.pathname === "/videos") {
      if (!_feedMem || Date.now() - _feedMem.t > 60000) _feedMem = { t: Date.now(), v: (await env.PBERS_KV.get("feed", "json")) || [] };
      return json(_feedMem.v);
    }

    // ---- 掲示板(board): スレッド + レス形式 ----
    // 公開状態は env.BOARD_PUBLIC("1"で公開)。非公開の間は管理キー(X-Board-Key=env.BOARD_KEY)所持者のみ閲覧/投稿可。
    // PB予測市場(PBC)
    if (url.pathname === "/api/pm/market" && req.method === "GET") return pmMarket(url, req, env);
    if (url.pathname === "/api/pm/claim" && req.method === "POST") return pmClaim(req, env);
    if (url.pathname === "/api/pm/list" && req.method === "GET") return pmList(env);
    if (url.pathname === "/api/pm/rank" && req.method === "GET") return pmRank(req, env);
    if (url.pathname === "/api/pm/name" && req.method === "POST") return pmName(req, env);
    if (url.pathname === "/api/pm/auto" && req.method === "POST") {   // 管理者: 自動の問いを今すぐ作る・判定する
      if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
      return json(await pmAutoTick(env));
    }
    if (url.pathname === "/api/pm/trade" && req.method === "POST") return pmTrade(req, env);
    if (url.pathname === "/api/pm/stats" && req.method === "GET") return pmStats(env);
    if (url.pathname === "/api/pm/resolve" && req.method === "POST") return pmResolve(req, env);
    if (url.pathname === "/api/drop/start" && req.method === "POST") return dropStart(req, env);
    if (url.pathname === "/api/drop/score" && req.method === "POST") return dropScore(req, env);
    if (url.pathname === "/api/drop/rank" && req.method === "GET") return dropRank(url, req, env);
    if (url.pathname === "/api/drop/delete" && req.method === "POST") return dropDelete(req, env);
    if (url.pathname === "/api/ninki/status" && req.method === "GET") return ninkiStatus(req, env);
    if (url.pathname === "/api/ninki/results" && req.method === "GET") return ninkiResults(env);
    if (url.pathname === "/api/ninki/vote" && req.method === "POST") return ninkiVote(req, env);
    if (url.pathname === "/api/senkyo/status" && req.method === "GET") return senkyoStatus(req, env);
    if (url.pathname === "/api/senkyo/vote" && req.method === "POST") return senkyoVote(req, env);
    if (url.pathname === "/api/board/config") {
      return json({ public: env.BOARD_PUBLIC === "1", img: !!env.BOARD_IMG, trip: true, lock: true, report: true, names: true });
    }
    if (url.pathname === "/api/board/upload" && req.method === "POST") return imgUpload(req, env);
    if (url.pathname === "/api/board/img/delete" && req.method === "POST") return imgDelete(req, env);
    if (url.pathname.startsWith("/api/board/img/") && req.method === "GET") return imgServe(url, env);
    if (url.pathname === "/api/board/chans"   && req.method === "GET")  return chanActivity(req, env);
    if (url.pathname === "/api/board/threads" && req.method === "GET")  return threadList(url, req, env);
    if (url.pathname === "/api/board/threads" && req.method === "POST") return threadCreate(req, env, ctx);
    if (url.pathname === "/api/board/thread"  && req.method === "GET")  return threadShow(url, req, env);
    if (url.pathname === "/api/board/new"     && req.method === "GET")  return threadNew(url, req, env);
    if (url.pathname === "/api/board/search"  && req.method === "GET")  return boardSearch(url, req, env);
    if (url.pathname === "/api/board/posts"   && req.method === "POST") return postCreate(req, env, ctx);
    if (url.pathname === "/api/board/poll/vote" && req.method === "POST") return pollVote(req, env);
    if (url.pathname === "/api/board/delete"    && req.method === "POST") return postDelete(req, env, ctx);
    if (url.pathname === "/api/board/edit"      && req.method === "POST") return postEdit(req, env);
    if (url.pathname === "/api/board/edits"     && req.method === "GET")  return editsShow(url, req, env);
    if (url.pathname === "/api/board/tag"       && req.method === "POST") return threadTag(req, env);
    if (url.pathname === "/api/board/lock"      && req.method === "POST") return threadLock(req, env);
    if (url.pathname === "/api/board/report"    && req.method === "POST") return reportCreate(req, env);
    if (url.pathname === "/api/board/names"     && req.method === "GET")  return namesList(req, env);
    if (url.pathname === "/api/board/names"     && req.method === "POST") return namesEdit(req, env);
    if (url.pathname === "/api/board/reports"   && req.method === "GET")  return reportList(req, env);
    if (url.pathname === "/api/board/reports/resolve" && req.method === "POST") return reportResolve(req, env);
    if (url.pathname === "/api/board/stats"     && req.method === "GET")  return boardStats(url, req, env);
    if (url.pathname === "/api/board/activity"  && req.method === "GET")  return boardActivity(req, env);
    if (url.pathname === "/api/board/hide"    && req.method === "POST") return boardHide(req, env, ctx);
    if (url.pathname === "/api/board/purge"   && req.method === "POST") return boardPurge(req, env, ctx);
    if (url.pathname === "/api/board/ban"     && req.method === "POST") return boardBan(req, env);
    if (url.pathname === "/api/board/bans"    && req.method === "GET")  return boardBans(req, env);
    if (url.pathname === "/api/board/imgur"   && req.method === "GET")  return imgurResolve(url, env);
    if (url.pathname === "/api/board/ytok"    && req.method === "GET")  return ytOk(url, env);

    // ---- 記事(articles): note風エディタで直打ち保存 / Pages FunctionsがSSRで読む ----
    if (url.pathname === "/api/articles/list"   && req.method === "GET")  return artList(url, req, env);
    if (url.pathname === "/api/articles/page"   && req.method === "GET")  return artPage(url, req, env);
    if (url.pathname === "/api/articles/raw"    && req.method === "GET")  return artRaw(url, req, env);
    if (url.pathname === "/api/articles/save"   && req.method === "POST") return artSave(req, env);
    if (url.pathname === "/api/articles/delete" && req.method === "POST") return artDelete(req, env);
    if (url.pathname === "/api/articles/public" && req.method === "GET")  return json({ public: await articlesPublic(env), admin: isAdmin(req, env) });
    if (url.pathname === "/api/articles/public" && req.method === "POST") return artPublicSet(req, env);
    if (url.pathname === "/api/articles/me"      && req.method === "GET")  return artMe(req, env);
    if (url.pathname === "/api/articles/writers" && req.method === "GET")  return artWriters(req, env);
    if (url.pathname === "/api/articles/writers" && req.method === "POST") return artWriterAdd(req, env);
    if (url.pathname === "/api/articles/writers/delete" && req.method === "POST") return artWriterDel(req, env);

    // ---- ページ表示回数カウンター ----
    if (url.pathname === "/api/views" && req.method === "GET") return viewCount(url, req, env);

    // 手動/初回: 30件ずつ購読(RUN_KEY で保護)。全部やるには数回叩くか、cronに任せる
    if (url.pathname === "/subscribe" && url.searchParams.get("key") === env.RUN_KEY) {
      const msg = await subscribeBatch(env);
      return new Response(msg, { status: 200 });
    }

    // 30件ずつ RSS から最新動画を取り込む(初回シード/タイトル修正用)。RUN_KEYで保護
    if (url.pathname === "/refresh" && url.searchParams.get("key") === env.RUN_KEY) {
      const msg = await refreshBatch(env);
      return new Response(msg, { status: 200 });
    }

    // KVを全消去(やり直し用)。RUN_KEYで保護
    if (url.pathname === "/reset" && url.searchParams.get("key") === env.RUN_KEY) {
      const l = await env.PBERS_KV.list();
      await Promise.all(l.keys.map((k) => env.PBERS_KV.delete(k.name)));
      return new Response("cleared " + l.keys.length, { status: 200 });
    }

    // 統計取得の手動テスト(既存): /run?key=RUN_KEY
    if (url.pathname === "/discord/setup" && env.RUN_KEY && url.searchParams.get("key") === env.RUN_KEY) return dcSetup(url, env);
    if (url.pathname === "/run" && url.searchParams.get("key") === env.RUN_KEY) {
      const r = await dispatch(env);
      return new Response("dispatched: HTTP " + r.status, { status: 200 });
    }

    // ---- 掲示板バックアップ(RUN_KEYで保護) ----
    if (url.pathname === "/board/backup" && url.searchParams.get("key") === env.RUN_KEY) {
      return new Response(await backupBoard(env, true), { status: 200 });   // 手動で即バックアップ
    }
    if (url.pathname === "/board/backup/get" && url.searchParams.get("key") === env.RUN_KEY) {
      const d = url.searchParams.get("date");                                // JSONを取得(保存/確認用)
      const b = (d && await env.PBERS_KV.get("bak:board:" + d)) || (await env.PBERS_KV.get("bak:board:latest"));
      return new Response(b || "{}", { headers: { "Content-Type": "application/json", ...CORS } });
    }
    if (url.pathname === "/board/backup/list" && url.searchParams.get("key") === env.RUN_KEY) {
      const l = await env.PBERS_KV.list({ prefix: "bak:board:2" });
      return json(l.keys.map((k) => k.name).sort());
    }
    if (url.pathname === "/board/restore" && url.searchParams.get("key") === env.RUN_KEY) {
      return new Response(await restoreBoard(env, url.searchParams.get("date")), { status: 200 });   // バックアップから復元(全置換)
    }
    if (url.pathname === "/board/lookup" && url.searchParams.get("key") === env.RUN_KEY) {
      return boardLookup(url, env);   // 開示請求対応: ?thread=<id>&no=<n> のIP/UA/日時
    }

    return new Response("ok");
   } catch (e) {
    // どんな例外も表に出さない安全網(ダッシュボードの"uncaught exception"を防ぐ)。
    // /yt は再送ループ回避のため2xxで返し、それ以外はCORS付きの500 JSONを返す。
    try { if (new URL(req.url).pathname === "/yt") return new Response("", { status: 204 }); } catch (_) {}
    return json({ error: "server_error" }, 500);
   }
  }
};

/* ---- GitHub Actions を起動(統計取得) ---- */
async function dispatch(env) {
  return fetch("https://api.github.com/repos/0-Alpha/pbers/actions/workflows/daily.yml/dispatches", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + env.GH_TOKEN,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pbers-cron-worker",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ ref: "main" })
  });
}

/* ---- 30件ずつ購読(初回＆リース更新)。KVのcursorで巡回 ---- */
async function subscribeBatch(env) {
  const ids = await channelIds(env);
  if (!ids.length) return "no channels";
  let cur = parseInt((await env.PBERS_KV.get("subcursor")) || "0", 10);
  if (!(cur >= 0) || cur >= ids.length) cur = 0;
  const slice = ids.slice(cur, cur + BATCH);
  const results = await Promise.all(slice.map((id) => subscribeOne(id, env)));  // 並列で速く
  const n = results.filter(Boolean).length;
  const nextCur = (cur + slice.length) % ids.length;
  await env.PBERS_KV.put("subcursor", String(nextCur));
  return `subscribed ${n}/${slice.length} (ch ${cur}..${cur + slice.length} of ${ids.length}). next=${nextCur}`;
}
async function subscribeOne(id, env) {
  const form = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.topic": TOPIC(id),
    "hub.callback": env.CALLBACK_URL,
    "hub.verify": "async",
    "hub.secret": env.HUB_SECRET || "",
    "hub.lease_seconds": "864000"
  });
  try {
    const r = await fetch(HUB, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form
    });
    return r.status === 202 || r.status === 204;
  } catch (e) { return false; }
}

async function channelIds(env) {
  try {
    const r = await fetch(SITE + "/channels.json");
    return r.ok ? await r.json() : [];
  } catch (e) { return []; }
}

/* ---- RSS から最新動画を取り込んで feed(投稿順タイムライン)にマージ ---- */
async function refreshBatch(env) {
  const ids = await channelIds(env);
  if (!ids.length) return "no channels";
  let cur = parseInt((await env.PBERS_KV.get("refcursor")) || "0", 10);
  if (!(cur >= 0) || cur >= ids.length) cur = 0;
  const slice = ids.slice(cur, cur + REFRESH_BATCH);
  const per = await Promise.all(slice.map((id) => fetchRecent(id)));
  const items = [].concat.apply([], per);
  await mergeIntoFeed(env, items);
  const nextCur = (cur + slice.length) % ids.length;
  await env.PBERS_KV.put("refcursor", String(nextCur));
  return `refreshed ${slice.length} ch, +${items.length} vids (ch ${cur}..${cur + slice.length} of ${ids.length}). next=${nextCur}`;
}
// 1チャンネルの最新 RECENT_PER_CH 本を返す
async function fetchRecent(id) {
  const items = [];
  try {
    const r = await fetch("https://www.youtube.com/feeds/videos.xml?channel_id=" + id);
    if (!r.ok) return items;
    const xml = await r.text();
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
    for (const entry of entries.slice(0, RECENT_PER_CH)) {
      const vid = (entry.match(/<yt:videoId>(.*?)<\/yt:videoId>/) || [])[1];
      const title = decode((entry.match(/<title>(.*?)<\/title>/) || [])[1] || "");
      const published = (entry.match(/<published>(.*?)<\/published>/) || [])[1] || "";
      if (!vid) continue;
      const c = await classify(vid);
      items.push({
        vid, cid: id, title, published, short: c.short,
        url: "https://www.youtube.com/watch?v=" + vid, thumb: c.thumb, at: Date.now()
      });
    }
  } catch (e) { /* skip */ }
  return items;
}
// feed に vid 重複を避けて追加し、published 降順で FEED_MAX 件に整える。新しい動画が無ければ書き込まない(KVの書き込み回数対策)
let _feedMem = null;
async function mergeIntoFeed(env, items) {
  let feed = (await env.PBERS_KV.get("feed", "json")) || [];
  const seen = new Set(feed.map((x) => x.vid));
  let added = 0;
  for (const it of items) { if (!seen.has(it.vid)) { feed.push(it); seen.add(it.vid); added++; } }
  if (!added) return;
  feed.sort((a, b) => (Date.parse(b.published) || 0) - (Date.parse(a.published) || 0));
  feed = feed.slice(0, FEED_MAX);
  await env.PBERS_KV.put("feed", JSON.stringify(feed));
  _feedMem = { t: Date.now(), v: feed };
}
// ショート判定＋サムネ決定(2段)。
// 1) i.ytimg.com/vi/<id>/oardefault.jpg(縦専用サムネ)が200 → 縦型ショート。CDNなので確実・高速。
// 2) 404(=横素材)のときだけ /shorts/<id> で確認。ショートは尺(3分以下)で決まりアスペクト比は問わないため、
//    横向きでもショート指定がありうる。200=ショート / リダイレクト=ロング。縦サムネが無いので横サムネを使う。
async function classify(vid) {
  const oar = "https://i.ytimg.com/vi/" + vid + "/oardefault.jpg";
  const hq = "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg";
  try {
    const r = await fetch(oar, { method: "HEAD" });
    if (r.status === 200) return { short: true, thumb: oar };   // 縦型ショート
  } catch (e) { /* fall through */ }
  // 横素材: 横型ショートかロングかを /shorts/ で判定。redirect:manual で3xxを追わずに受ける
  // (横ショートは200のまま／ロングは /watch へリダイレクト＝非200)。Cookieで同意ページ回避。
  try {
    const s = await fetch("https://www.youtube.com/shorts/" + vid, {
      method: "HEAD", redirect: "manual",
      headers: { "Cookie": "SOCS=CAI; CONSENT=YES+", "Accept-Language": "en-US,en;q=0.9" }
    });
    if (s.status === 200) return { short: true, thumb: hq };    // 横型ショート
  } catch (e) { /* 想定外(同意ページ等)は下でロング扱い＝従来通りで悪化なし */ }
  return { short: false, thumb: hq };
}
/* ---- 新着通知の処理(投稿順タイムライン: 同チャンネル複数OK) ---- */
async function handleNotification(xml, env) {
  if (/<at:deleted-entry/.test(xml)) return;                 // 削除通知は無視
  // フィード全体の<title>ではなく<entry>内から取る(でないと "YouTube video feed" になる)
  const entry = (xml.match(/<entry>[\s\S]*?<\/entry>/) || [])[0] || xml;
  const vid = (entry.match(/<yt:videoId>(.*?)<\/yt:videoId>/) || [])[1];
  const cid = (entry.match(/<yt:channelId>(.*?)<\/yt:channelId>/) || [])[1];
  const title = decode((entry.match(/<title>(.*?)<\/title>/) || [])[1] || "");
  const published = (entry.match(/<published>(.*?)<\/published>/) || [])[1] || "";
  if (!vid || !cid) return;

  const feed = (await env.PBERS_KV.get("feed", "json")) || [];
  if (feed.some((x) => x.vid === vid)) return;               // 既出(タイトル編集の再通知など)はスキップ

  const c = await classify(vid);
  await mergeIntoFeed(env, [{
    vid, cid, title, published, short: c.short,
    url: "https://www.youtube.com/watch?v=" + vid, thumb: c.thumb, at: Date.now()
  }]);
}

/* ---- 署名検証(YouTube は sha1) ---- */
async function verifySig(secret, body, header) {
  const [algo, hex] = (header || "").split("=");
  if (algo !== "sha1" || !hex) return true;                  // 不明な形式は通す
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const calc = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return calc === hex;
}

function decode(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,X-Board-Key,X-PM-Key,X-Drop-Key",
  "Access-Control-Max-Age": "86400"
};
function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });
}

/* ---- 掲示板の YouTube 埋め込み: PBers に登録されたチャンネルの動画だけサイト内で再生できる ----
 * それ以外は「YouTubeで開く」リンクだけ(学校のタブレット等で YouTube を止めているフィルタの抜け道にしない)。
 * 動画の投稿者は YouTube の oEmbed で調べ、結果は board_ytvid(D1)に覚える。登録チャンネルの一覧は
 * gen_data.py が書く /yt_owners.json(ID・@ハンドル・名前)。 */
let _ytOwners = null;
async function ytOwners() {
  if (_ytOwners && Date.now() - _ytOwners.t < 3600000) return _ytOwners;
  try {
    const r = await fetch(SITE + "/yt_owners.json");
    if (r.ok) {
      const j = await r.json();
      _ytOwners = { t: Date.now(), ids: new Set(j.ids || []), handles: new Set((j.handles || []).map((h) => String(h).toLowerCase())), names: new Set(j.names || []) };
    }
  } catch (e) {}
  return _ytOwners;   // 取れなければ null
}
function ytOwnerMatch(own, j) {
  const m = String(j.author_url || "").match(/youtube\.com\/(?:channel\/(UC[\w-]{22})|(@[^/?#]+))/i);
  if (m && m[1] && own.ids.has(m[1])) return true;
  if (m && m[2]) { let h = m[2]; try { h = decodeURIComponent(h); } catch (e) {} if (own.handles.has(h.toLowerCase())) return true; }
  return own.names.has(String(j.author_name || "").trim());
}
let _ytReady = false;
async function ytOk(url, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const ids = [...new Set(String(url.searchParams.get("v") || "").split(",").filter((x) => /^[A-Za-z0-9_-]{11}$/.test(x)))].slice(0, 40);
  const out = {};
  if (!ids.length) return json({ ok: true, v: out });
  if (!_ytReady) { await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_ytvid(vid TEXT PRIMARY KEY, ok INTEGER NOT NULL, author TEXT, checked INTEGER NOT NULL)").run(); _ytReady = true; }
  const now = Date.now();
  const { results } = await env.DB.prepare("SELECT vid, ok, checked FROM board_ytvid WHERE vid IN (" + ids.map((_, i) => "?" + (i + 1)).join(",") + ")").bind(...ids).all();
  for (const r of results || []) if (r.ok || now - r.checked < 3 * 86400000) out[r.vid] = !!r.ok;   // 「登録外」は3日で調べ直す(後から登録されることがある)
  const todo = ids.filter((v) => !(v in out)).slice(0, 12);
  const own = todo.length ? await ytOwners() : null;
  if (own) {
    const st = [];
    await Promise.all(todo.map(async (v) => {
      let res = null;
      try {
        const r = await fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + v));
        if (r.ok) { const j = await r.json(); res = { ok: ytOwnerMatch(own, j), author: String(j.author_url || j.author_name || "").slice(0, 200) }; }
        else if (r.status >= 400 && r.status < 500 && r.status !== 429) res = { ok: false, author: "" };   // 削除・非公開・埋め込み禁止
      } catch (e) {}
      if (!res) return;   // 通信失敗は覚えない(次に調べ直す)
      out[v] = res.ok;
      st.push(env.DB.prepare("INSERT OR REPLACE INTO board_ytvid(vid, ok, author, checked) VALUES(?1, ?2, ?3, ?4)").bind(v, res.ok ? 1 : 0, res.author, now));
    }));
    if (st.length) { try { await env.DB.batch(st); } catch (e) {} }
  }
  return json({ ok: true, v: out });   // 載っていない動画は「まだ分からない」(画面側は YouTube へのリンク扱い)
}

/* ================= PB予測市場(PBC) =================
 * 架空のコイン PBC(PBCoin)で、PB界隈の出来事を予想して売り買いする。PBC はお金や景品には交換できない。
 * 値付けは LMSR(対数マーケットスコアリング)。各選択肢の値段 = その選択肢が当たる見込みで、全部足すと100%。
 * 当たった選択肢の株は 1株 = 1 PBC で払い戻す。買う人が多い選択肢ほど値段が上がる。
 * アカウントはブラウザが作るランダムな鍵(X-PM-Key)。サーバーは塩付きハッシュだけを持つ。
 * テーブル(他アプリとぶつからないよう pm_ 接頭辞): pm_users / pm_state / pm_pos / pm_trades / pm_claims
 * 締切を過ぎた選択肢(例: 12/31 を過ぎた「〜12/31」)は売り買いを止め、値段の計算から外す。当否は判定のときに決まる。 */
// 売り買いの手数料の率と、その率になった時刻。変える時は行を足す(過去の統計がずれないよう、前の行は消さない)
const PM_FEES = [
  [0, 0],
  [Date.parse("2026-12-13T17:04:45.749Z"), 0.02],
  [Date.parse("2026-12-15T13:49:24.161Z"), 0.01],
];
const PM = {
  start: 1000,      // 初めて受け取る日の PBC
  daily: 100,       // 2日目からの毎日の PBC
  netMax: 3,        // 同じ回線から1日に受け取れるアカウント数(家族の分)
  joinMax: 2,       // 同じ回線で新しく始められる人数(joinDays 日あたり)。鍵を作り直して 1000 PBC を何度も受け取るのを防ぐ
  joinDays: 7,
  // PBドロップのごほうび(1日1回。同じ日に上の段まで伸ばしたら差額を足す)。
  // 本物の記録は 1回落とすごとに最大約11点・1.1秒以上なので、それを外れた記録には出さない
  dropReward: [[4000, 500], [3000, 200]],
  dropPerDrop: 14, dropSecPerDrop: 0.8,
  maxTrade: 100000,
  // 売り買いの手数料。誰にも渡らずに消える = PBC が増えすぎないための出口
  get fee() { const t = Date.now(); let f = 0; for (const x of PM_FEES) if (t >= x[0]) f = x[1]; return f; },
};
const PM_MARKETS = {
  "mikan-50man": {
    q: "みかんぼーるの登録者が50万人に届くのはいつ？",
    short: "みかん50万人はいつ？",
    ch: "UCRCQ3G1d0DM2krO-Fx5LOuQ",
    goal: 500000,
    pick: "予想する時期", how: "届くと思う時期", tail: "に50万人",
    b: 3000,   // 流動性。大きいほど1回の売り買いで値段が動きにくい
    opened: Date.parse("2026-12-11T00:00:00+09:00"),
    rule: "PBersの記録で登録者数(YouTubeの表示)が初めて50万人以上になった日(日本時間)の月で判定します。",
    outcomes: [
      { label: "〜12/31", sub: "12月中", ends: Date.parse("2027-01-01T00:00:00+09:00") },
      { label: "1/1〜1/31", sub: "1月中",  ends: Date.parse("2027-02-01T00:00:00+09:00") },
      { label: "2/1〜2/28", sub: "2月中",  ends: Date.parse("2027-03-01T00:00:00+09:00") },
      { label: "3/1〜3/31", sub: "3月中",  ends: Date.parse("2027-04-01T00:00:00+09:00") },
      { label: "4/1〜4/30", sub: "4月中",  ends: Date.parse("2027-05-01T00:00:00+09:00") },
      { label: "5月以降", sub: "5/1以降", ends: 0 },
    ],
  },
  "top-2027-07": {
    q: "2027年7月1日に登録者数1位のPBerは？",
    short: "2027/7/1の登録者1位は？",
    kind: "top",
    b: 3000,
    opened: Date.parse("2026-12-13T21:00:00+09:00"),
    pick: "1位になると思うPBer", how: "1位になると思うPBer", tail: "が1位",
    init: [0.6, 0.25, 0.08, 0.07],   // 始まりの値段(みかんは伸びが速く、田中MIDは離れている)
    rule: "PBers(日本版)の2027年7月1日(日本時間)の記録で、登録者数がいちばん多いチャンネルで判定します。YouTube の表示が同じ数のときは、前の日の記録で多い方にします。売り買いは6月30日いっぱいまでです。",
    outcomes: [
      { label: "みかんぼーる", sub: "Æž!みかんぼーる", ch: "UCRCQ3G1d0DM2krO-Fx5LOuQ", color: "#ff9f2e", ends: Date.parse("2027-07-01T00:00:00+09:00") },
      { label: "フヒフム", sub: "Æž!フヒフム", ch: "UCkjdTrE4hiJ4qNOV7NPGSSw", color: "#e8546a", ends: Date.parse("2027-07-01T00:00:00+09:00") },
      { label: "田中MID", sub: "田中MID", ch: "UC6BwO1hK3hHd-Hr43jokcyg", color: "#4f86ec", ends: Date.parse("2027-07-01T00:00:00+09:00") },
      { label: "それ以外", sub: "ほかのPBer", color: "#9a8cf0", ends: Date.parse("2027-07-01T00:00:00+09:00") },
    ],
  },
  "views-202701": {
    q: "1月の再生数、フヒフムと田中MIDはどっちが上？",
    short: "1月の再生数はどっちが上？",
    kind: "views",
    chs: ["UCkjdTrE4hiJ4qNOV7NPGSSw", "UC6BwO1hK3hHd-Hr43jokcyg"],
    // 総再生数の差をとる記録の日(0時の記録は前日の最終値なので、1/1 0:00 = 12/31、2/1 0:00 = 1/31)。画面の途中経過に使う
    from: "2026-12-31", to: "2027-01-31",
    b: 3000,
    opened: Date.parse("2026-12-25T19:32:00+09:00"),
    pick: "予想", how: "再生数が上になると思う方", tail: "",
    init: [0.5, 0.5],   // 12/1〜25 はフヒフム1,125万・田中MID1,108万でほぼ互角
    // 月末まで売り買いできると、結果がほぼ見えてから買えてしまうので、1/20 いっぱいで締め切る
    rule: "PBers(日本版)の記録で、2027年1月1日0:00から2月1日0:00(日本時間)までに増えた総再生数が多い方のチャンネルで判定します。ロング・ショート・ライブ配信を全部合わせた数で、動画の削除などで減った分はそのまま引かれます。その時刻の記録が取れなかったときは、2人ともその次の記録を使います。売り買いは1月20日いっぱいまでで、2月1日以降に判定します。",
    outcomes: [
      { label: "フヒフム", sub: "再生数が上", ch: "UCkjdTrE4hiJ4qNOV7NPGSSw", ends: Date.parse("2027-01-21T00:00:00+09:00") },
      { label: "田中MID", sub: "再生数が上", ch: "UC6BwO1hK3hHd-Hr43jokcyg", ends: Date.parse("2027-01-21T00:00:00+09:00") },
    ],
  },
  "fuhifumu-20261225": {
    q: "フヒフムは12/25にロング動画かショート動画を投稿する？",
    short: "フヒフムは12/25に投稿する？",
    kind: "post",
    ch: "UCkjdTrE4hiJ4qNOV7NPGSSw",
    b: 1500,
    opened: Date.parse("2026-12-15T22:00:00+09:00"),
    pick: "予想", how: "当たると思う方", tail: "",
    init: [0.7, 0.3],   // 12/25は金曜。直近7回の金曜のうち5回投稿していた
    // 当日は投稿を見てから買えてしまうので、前の日いっぱいで締め切る
    rule: "フヒフムのYouTubeチャンネルで、2026年12月25日(日本時間)の0:00〜23:59に公開されたロング動画かショート動画が1本でもあれば「はい」、無ければ「いいえ」です。ライブ配信とそのアーカイブ、コミュニティ投稿は数えません。売り買いは12月24日いっぱいまでで、12月26日以降に判定します。",
    outcomes: [
      { label: "はい", sub: "投稿する", ch: "UCkjdTrE4hiJ4qNOV7NPGSSw", ends: Date.parse("2026-12-25T00:00:00+09:00") },
      { label: "いいえ", sub: "投稿しない", color: "#8b909a", ends: Date.parse("2026-12-25T00:00:00+09:00") },
    ],
  },
};
const PM_ORDER = ["views-202701", "top-2027-07", "mikan-50man", "fuhifumu-20261225"];   // 一覧の並び(自動の問いはこの後ろ)

/* ---- 自動の問い「AはBを1か月以内に追い越す？」 ----
 * gen_data.py が毎日 assets/pm_auto.json に候補(登録者2万人以上で、予測では30日以内にすぐ上のチャンネルを追い越す組)と
 * 直近45日の登録者数を書く。cron(6時間ごと)がそれを読んで、
 *   1) 開いている問いを判定: 作った日より後の記録で A の登録者数(YouTube の表示)が B を上回った日があれば「はい」、
 *      期限の日の記録まで来て一度も無ければ「いいえ」。当たった株に 1株 = 1 PBC を払う
 *   2) 開いている問いが PM_AUTO.openMax 個になるまで、予測で早く追い越す組から新しく作る(同じ組は30日空ける)
 * 定義は pm_auto テーブルの行から作る(ID は pass-…) */
const PM_AUTO = { openMax: 6, days: 30, b: 1500, showDoneDays: 7, url: "https://pbers.com/assets/pm_auto.json" };
const pmAutoMem = {};   // mid -> 定義(行は作った後は変わらない)
function pmMd(day) { return +day.slice(5, 7) + "/" + +day.slice(8, 10); }
function pmAddDays(day, n) { return new Date(Date.parse(day + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10); }
function pmAutoDef(r) {
  const ends = Date.parse(r.day_end + "T00:00:00+09:00") + 864e5;   // 期限の日の終わり(日本時間)
  return {
    q: r.an + "は" + pmMd(r.day_end) + "までに" + r.bn + "を追い越す？",
    short: r.an + " → " + r.bn,
    kind: "pass", auto: true, chs: [r.a, r.b], b: PM_AUTO.b, opened: r.opened, gap: r.gap, dayEnd: r.day_end,
    pick: "予想", how: "当たると思う方", tail: "",
    rule: "PBers(日本版)の毎日の記録で、" + pmMd(r.day0) + "より後、" + pmMd(r.day_end) + "(日本時間)までに" + r.an + "の登録者数(YouTube の表示)が" + r.bn +
      "を上回った日があれば「はい」、無ければ「いいえ」で、自動で判定します。追い越した記録が出た時点で売り買いは終わります。",
    outcomes: [
      { label: "はい", sub: "追い越す", ch: r.a, ends },
      { label: "いいえ", sub: "追い越さない", ch: r.b, ends },
    ],
  };
}
// 市場の定義(固定の市場 or 自動の問い)
async function pmGet(env, mid) {
  if (PM_MARKETS[mid]) return PM_MARKETS[mid];
  if (!/^pass-[\w-]{4,60}$/.test(mid)) return null;
  if (pmAutoMem[mid]) return pmAutoMem[mid];
  const r = await env.DB.prepare("SELECT * FROM pm_auto WHERE mid=?1").bind(mid).first();
  return r ? (pmAutoMem[mid] = pmAutoDef(r)) : null;
}
// 判定して、当たった株に払い戻す(管理者の手動判定と自動判定の共通)
async function pmSettle(env, mid, m, w) {
  await pmState(env, mid, m);
  const now = Date.now();
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE pm_state SET winner=?2, resolved=?3, ver=ver+1 WHERE mid=?1 AND winner IS NULL").bind(mid, w, now),
    env.DB.prepare("UPDATE pm_users SET bal = bal + (SELECT shares FROM pm_pos WHERE pm_pos.uid = pm_users.uid AND mid=?1 AND oi=?2) WHERE uid IN (SELECT uid FROM pm_pos WHERE mid=?1 AND oi=?2 AND shares > 0) AND (SELECT resolved FROM pm_state WHERE mid=?1) = ?3").bind(mid, w, now),
  ]);
  pmRankMem = null;
  return { ok: !!r[0].meta.changes, paid: r[1].meta.changes };
}
async function pmAutoTick(env) {
  if (!env.DB) return { error: "db_unconfigured" };
  await pmPrepare(env);
  const res = await fetch((env.PM_AUTO_URL || PM_AUTO.url) + "?t=" + Date.now(), { cf: { cacheTtl: 0 } });
  if (!res.ok) return { error: "fetch_" + res.status };
  const d = await res.json();
  if (!d || !d.ch || !d.days || !d.asof) return { error: "bad_data" };
  const out = { asof: d.asof, resolved: [], created: [] };
  // 1) 判定
  const { results: open } = await env.DB.prepare("SELECT a.* FROM pm_auto a LEFT JOIN pm_state s ON s.mid = a.mid WHERE s.winner IS NULL").all();
  let nOpen = 0;
  for (const r of open || []) {
    const A = d.ch[r.a], B = d.ch[r.b];
    let passed = null;
    if (A && B) {
      for (let i = 0; i < d.days.length; i++) {
        const day = d.days[i];
        if (day <= r.day0 || day > r.day_end) continue;
        if (A.subs[i] != null && B.subs[i] != null && A.subs[i] > B.subs[i]) { passed = day; break; }
      }
    }
    const w = passed ? 0 : d.asof >= r.day_end ? 1 : -1;
    if (w < 0) { nOpen++; continue; }
    const st = await pmSettle(env, r.mid, await pmGet(env, r.mid), w);
    await env.DB.prepare("UPDATE pm_auto SET res_day=?2 WHERE mid=?1").bind(r.mid, passed || d.asof).run();
    out.resolved.push({ mid: r.mid, winner: w, day: passed || d.asof, paid: st.paid });
  }
  // 2) 新しく作る(記録が古い時は作らない)
  if (d.asof < pmAddDays(ymdJST(), -2)) return out;
  const { results: recent } = await env.DB.prepare("SELECT a, b FROM pm_auto WHERE day0 > ?1").bind(pmAddDays(d.asof, -PM_AUTO.days)).all();
  const seen = new Set((recent || []).map((x) => x.a + "|" + x.b));
  for (const c of d.cands || []) {
    if (nOpen >= PM_AUTO.openMax) break;
    if (seen.has(c.a + "|" + c.b) || !d.ch[c.a] || !d.ch[c.b]) continue;
    const mid = "pass-" + d.asof.replace(/-/g, "") + "-" + (await sha(c.a + "|" + c.b)).slice(0, 8);
    const row = { mid, a: c.a, b: c.b, an: String(d.ch[c.a].name).trim(), bn: String(d.ch[c.b].name).trim(), day0: d.asof, day_end: pmAddDays(d.asof, PM_AUTO.days),
      opened: Date.now(), gap: c.gap, fc_days: c.days };
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO pm_auto(mid, a, b, an, bn, day0, day_end, opened, gap, fc_days) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)")
      .bind(row.mid, row.a, row.b, row.an, row.bn, row.day0, row.day_end, row.opened, row.gap, row.fc_days).run();
    if (!ins.meta.changes) continue;
    await pmState(env, mid, pmAutoDef(row));
    seen.add(c.a + "|" + c.b); nOpen++;
    out.created.push({ mid, q: pmAutoDef(row).q });
  }
  return out;
}
/* ---- PBドロップのランキング(drop_ テーブル) ----
 * 遊ぶ人は端末ごとの鍵(X-Drop-Key、localStorage)で区別する。名前は最後に登録した名前を出す。
 * ズル対策は軽め: 1ゲームごとに /start で札(時刻入り・署名つき)を出し、/score はその札1枚につき1回だけ。
 *   落とした数に対して点が多すぎる / 落とした数に対して時間が短すぎる 記録は受け付けない。
 * 管理者(X-Board-Key)は /api/drop/delete で記録を消せる(その人の記録を全部消す)。 */
const DROP = { top: 30, minGapMs: 450, maxAgeMs: 6 * 3600e3, nameMax: 12 };
let dropReady = false;
async function dropPrepare(env) {
  if (dropReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS drop_runs(run TEXT PRIMARY KEY, uid TEXT NOT NULL, score INTEGER NOT NULL, tier INTEGER NOT NULL, drops INTEGER NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS drop_runs_uid ON drop_runs(uid, score)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS drop_runs_day ON drop_runs(day, score)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS drop_users(uid TEXT PRIMARY KEY, name TEXT NOT NULL, at INTEGER NOT NULL)"),
  ]);
  dropReady = true;
}
async function dropUid(req, env) {
  const k = String(req.headers.get("X-Drop-Key") || "");
  if (!/^[0-9a-f]{32,64}$/.test(k)) return null;
  return await sha("drop|" + k + "|" + (env.SALT || "pbers"));
}
async function dropSign(t, uid, env) { return (await sha("dropstart|" + t + "|" + uid + "|" + (env.SALT || "pbers"))).slice(0, 20); }
async function dropStart(req, env) {
  const uid = await dropUid(req, env); if (!uid) return json({ error: "bad_key" }, 400);
  const t = Date.now();
  return json({ run: t + "." + (await dropSign(t, uid, env)) });
}
// 1回の合体で入る点の最大は最上段の 66 点、ダブル(最上段どうし)は +300。最上段を2つ作るには最低128個は落とす
function dropMaxScore(drops) { return 66 * drops + 300 * Math.ceil(drops / 128) + 66; }
async function dropScore(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const uid = await dropUid(req, env); if (!uid) return json({ error: "bad_key" }, 400);
  let b; try { b = await req.json(); } catch (e) { return json({ error: "bad_json" }, 400); }
  const run = String(b.run || ""), m = run.match(/^(\d{13})\.([0-9a-f]{20})$/);
  if (!m || m[2] !== await dropSign(m[1], uid, env)) return json({ error: "bad_run" }, 400);
  const t0 = +m[1], now = Date.now();
  const score = Math.floor(+b.score), drops = Math.floor(+b.drops), tier = Math.floor(+b.tier);
  if (!(score > 0 && drops > 0 && tier >= 0 && tier <= 11)) return json({ error: "bad_score" }, 400);
  if (now - t0 > DROP.maxAgeMs) return json({ error: "too_old" }, 400);
  if (now - t0 < drops * DROP.minGapMs || score > dropMaxScore(drops)) return json({ error: "rejected" }, 400);
  let name = clean(b.name, DROP.nameMax).replace(/[\u0000-\u001f\u007f]/g, "").trim() || "名無しのボール";
  if (nameBannable(name)) return json({ error: "bad_name" }, 400);
  await dropPrepare(env);
  const day = ymdJST(), at = now;
  const r = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO drop_runs(run, uid, score, tier, drops, at, day) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)").bind(run, uid, score, tier, drops, at, day),
    env.DB.prepare("INSERT INTO drop_users(uid, name, at) VALUES(?1, ?2, ?3) ON CONFLICT(uid) DO UPDATE SET name = ?2, at = ?3").bind(uid, name, at),
  ]);
  if (!r[0].meta.changes) return json({ error: "used_run" }, 409);
  dropBoardMem = null;
  const me = await dropMe(env, uid, day);
  const out = { ok: true, me };
  if (score >= PM.dropReward[PM.dropReward.length - 1][0]) out.pbc = await pmDropReward(req, env, score, drops, now - t0, day);
  return json(out);
}
// ドロップの点数に応じて予測市場の PBC を渡す(X-PM-Key のアカウントへ)
async function pmDropReward(req, env, score, drops, ms, day) {
  pmRankMem = null;
  const want = (PM.dropReward.find((x) => score >= x[0]) || [0, 0])[1];
  if (!want) return { error: "low" };
  if (score > drops * PM.dropPerDrop || ms < drops * PM.dropSecPerDrop * 1000) return { error: "rejected" };
  await pmPrepare(env);
  const uid = await pmUid(req, env); if (!uid) return { error: "no_user", want };
  const u = await env.DB.prepare("SELECT bal FROM pm_users WHERE uid=?1").bind(uid).first();
  if (!u) return { error: "no_user", want };
  const had = await env.DB.prepare("SELECT got FROM pm_drop WHERE uid=?1 AND day=?2").bind(uid, day).first();
  const prev = had ? had.got : 0;
  if (want <= prev) return { error: "done", got: prev };
  const net = await sha(ninkiNet(ninkiIP(req)) + "|pm|" + (env.SALT || "pbers"));
  if (!had) {
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM pm_drop WHERE net=?1 AND day=?2").bind(net, day).first();
    if (c && c.n >= PM.netMax) return { error: "net_limit" };
  }
  const add = want - prev, now = Date.now();
  const r = await env.DB.batch([
    env.DB.prepare("INSERT INTO pm_drop(uid, day, got, net, at) VALUES(?1, ?2, ?3, ?4, ?5) ON CONFLICT(uid, day) DO UPDATE SET got = ?3, at = ?5 WHERE pm_drop.got = ?6")
      .bind(uid, day, want, net, now, prev),
    env.DB.prepare("UPDATE pm_users SET bal = bal + ?2 WHERE uid=?1 AND (SELECT got FROM pm_drop WHERE uid=?1 AND day=?3) = ?4 AND (SELECT at FROM pm_drop WHERE uid=?1 AND day=?3) = ?5")
      .bind(uid, add, day, want, now),
    env.DB.prepare("SELECT bal FROM pm_users WHERE uid=?1").bind(uid),
  ]);
  if (!r[0].meta.changes || !r[1].meta.changes) return { error: "done" };
  return { ok: true, got: want, add, bal: r[2].results[0].bal };
}
// 1人1行の自己ベスト表(全期間と今日)。ランキングと「自分の順位」はここから作る。
// 開くたびに drop_runs を集計すると読み取り行数がかさむので、isolate 内で2分使い回す(記録・削除で作り直す)
let dropBoardMem = null;
async function dropBoard(env, day) {
  if (dropBoardMem && dropBoardMem.day === day && Date.now() - dropBoardMem.t < 120000) return dropBoardMem;
  // 全期間は、人ごとに索引(uid, score)の先頭だけを見る(全記録を集計すると、遊ばれた回数だけ読み取りが増え続ける)
  const [a, d] = await Promise.all([
    env.DB.prepare("SELECT u.name AS name, r.score AS score, r.tier AS tier, u.uid AS uid FROM drop_users u JOIN drop_runs r" +
      " ON r.rowid = (SELECT x.rowid FROM drop_runs x WHERE x.uid = u.uid ORDER BY x.score DESC LIMIT 1) ORDER BY r.score DESC").all(),
    env.DB.prepare("SELECT u.name AS name, MAX(r.score) AS score, r.tier AS tier, r.uid AS uid FROM drop_runs r JOIN drop_users u ON u.uid = r.uid" +
      " WHERE r.day=?1 GROUP BY r.uid ORDER BY score DESC").bind(day).all(),
  ]);
  dropBoardMem = { t: Date.now(), day, all: a.results || [], day_: d.results || [] };
  return dropBoardMem;
}
async function dropMe(env, uid, day) {
  const bd = await dropBoard(env, day), out = {};
  for (const [p, rows] of [["all", bd.all], ["day", bd.day_]]) {
    const mine = rows.find((x) => x.uid === uid);
    out[p] = mine ? { best: mine.score, rank: rows.filter((x) => x.score > mine.score).length + 1 } : null;
  }
  return out;
}
async function dropRank(url, req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await dropPrepare(env);
  const p = url.searchParams.get("p") === "day" ? "day" : "all", day = ymdJST();
  const bd = await dropBoard(env, day), results = (p === "day" ? bd.day_ : bd.all).slice(0, DROP.top);
  const uid = await dropUid(req, env), admin = isAdmin(req, env);
  const rows = (results || []).map((x) => {
    const o = { name: x.name, score: x.score, tier: x.tier };
    if (uid && x.uid === uid) o.me = true;
    if (admin) o.uid = x.uid;
    return o;
  });
  const out = { p, day, rows };
  if (uid) out.me = await dropMe(env, uid, day);
  return json(out);
}
async function dropDelete(req, env) {
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch (e) { return json({ error: "bad_json" }, 400); }
  const uid = String(b.uid || ""); if (!/^[0-9a-f]{32}$/.test(uid)) return json({ error: "bad_uid" }, 400);
  await dropPrepare(env);
  const r = await env.DB.prepare("DELETE FROM drop_runs WHERE uid=?1").bind(uid).run();
  dropBoardMem = null;
  return json({ ok: true, deleted: r.meta.changes });
}

const PM_HIST = 600;   // 推移グラフに返す取引の数(新しい順)
let pmReady = false;
async function pmPrepare(env) {
  if (pmReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_users(uid TEXT PRIMARY KEY, bal REAL NOT NULL, created INTEGER NOT NULL, last_day TEXT NOT NULL, days INTEGER NOT NULL DEFAULT 1)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_state(mid TEXT PRIMARY KEY, qs TEXT NOT NULL, ver INTEGER NOT NULL DEFAULT 0, vol REAL NOT NULL DEFAULT 0, n INTEGER NOT NULL DEFAULT 0, winner INTEGER, resolved INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_pos(uid TEXT NOT NULL, mid TEXT NOT NULL, oi INTEGER NOT NULL, shares REAL NOT NULL, cost REAL NOT NULL, PRIMARY KEY(uid, mid, oi))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_trades(id INTEGER PRIMARY KEY AUTOINCREMENT, mid TEXT NOT NULL, uid TEXT NOT NULL, oi INTEGER NOT NULL, side INTEGER NOT NULL, shares REAL NOT NULL, pbc REAL NOT NULL, at INTEGER NOT NULL, ps TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS pm_trades_mid ON pm_trades(mid, id)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_claims(net TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(net, day))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_joins(net TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(net, day))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_auto(mid TEXT PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL, an TEXT NOT NULL, bn TEXT NOT NULL, day0 TEXT NOT NULL, day_end TEXT NOT NULL, opened INTEGER NOT NULL, gap INTEGER, fc_days INTEGER, res_day TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_names(uid TEXT PRIMARY KEY, name TEXT NOT NULL, at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pm_drop(uid TEXT NOT NULL, day TEXT NOT NULL, got REAL NOT NULL, net TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(uid, day))"),
  ]);
  pmReady = true;
}
async function pmUid(req, env) {
  const k = String(req.headers.get("X-PM-Key") || "");
  if (!/^[0-9a-f]{32,64}$/.test(k)) return null;
  return await sha("pm|" + k + "|" + (env.SALT || "pbers"));
}
function pmAlive(m, st, now) {
  return m.outcomes.map((o) => st.winner == null && (!o.ends || now < o.ends));
}
// 締切前の選択肢だけで値段を出す(合計100%)
function pmPrices(m, qs, alive) {
  let mx = -Infinity;
  qs.forEach((q, i) => { if (alive[i]) mx = Math.max(mx, q / m.b); });
  const e = qs.map((q, i) => (alive[i] ? Math.exp(q / m.b - mx) : 0));
  const S = e.reduce((a, c) => a + c, 0) || 1;
  return e.map((x) => x / S);
}
// 画面とランキングに出す値段。全部の選択肢が締め切られて判定を待つ間は、締め切った時の値段のままにする
function pmShown(m, st, alive) {
  return pmPrices(m, st.qs, st.winner == null && !alive.some(Boolean) ? alive.map(() => true) : alive);
}
// p = その選択肢の今の値段。X PBC で買える株 / Δ株を売って戻る PBC
function pmSharesFor(b, p, X) { return b * Math.log1p(Math.expm1(X / b) / p); }
function pmRefundFor(b, p, d) { return -b * Math.log1p(p * Math.expm1(-d / b)); }
async function pmState(env, mid, m) {
  let st = await env.DB.prepare("SELECT * FROM pm_state WHERE mid=?1").bind(mid).first();
  if (!st) {
    // init があれば、その値段から始まるように株の量を置く(値段 ∝ exp(q/b))
    const lo = m.init ? Math.min(...m.init) : 1;
    const q0 = m.outcomes.map((o, i) => (m.init ? m.b * Math.log(m.init[i] / lo) : 0));
    await env.DB.prepare("INSERT OR IGNORE INTO pm_state(mid, qs) VALUES(?1, ?2)").bind(mid, JSON.stringify(q0)).run();
    st = await env.DB.prepare("SELECT * FROM pm_state WHERE mid=?1").bind(mid).first();
  }
  st.qs = JSON.parse(st.qs);
  return st;
}
const pmHistMem = {};   // mid -> {ver, rows}。取引が増えた時だけ読み直す
async function pmMarket(url, req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await pmPrepare(env);
  const mid = url.searchParams.get("id") || "mikan-50man", m = await pmGet(env, mid);
  if (!m) return json({ error: "no_market" }, 404);
  const now = Date.now(), st = await pmState(env, mid, m), alive = pmAlive(m, st, now);
  let h = pmHistMem[mid];
  if (!h || h.ver !== st.ver) {
    const { results } = await env.DB.prepare("SELECT at, ps FROM pm_trades WHERE mid=?1 ORDER BY id DESC LIMIT ?2").bind(mid, PM_HIST).all();
    h = pmHistMem[mid] = { ver: st.ver, rows: (results || []).reverse().map((r) => [r.at, JSON.parse(r.ps)]) };
  }
  const out = {
    id: mid, q: m.q, short: m.short, kind: m.kind || "date", ch: m.ch, goal: m.goal, rule: m.rule, opened: m.opened, b: m.b, fee: PM.fee,
    pick: m.pick, how: m.how, tail: m.tail, init: m.init, chs: m.chs, from: m.from, to: m.to, auto: !!m.auto, gap: m.gap, dayEnd: m.dayEnd,
    outcomes: m.outcomes.map((o) => ({ label: o.label, sub: o.sub, ends: o.ends, ch: o.ch, color: o.color })),
    alive, prices: pmShown(m, st, alive), vol: st.vol, n: st.n, winner: st.winner, resolved: st.resolved,
    hist: h.rows, now, day: ymdJST(), start: PM.start, daily: PM.daily,
  };
  const uid = await pmUid(req, env);
  if (uid) {
    const u = await env.DB.prepare("SELECT bal, last_day, days FROM pm_users WHERE uid=?1").bind(uid).first();
    if (u) {
      const { results } = await env.DB.prepare("SELECT oi, shares, cost FROM pm_pos WHERE uid=?1 AND mid=?2 AND shares > 1e-9").bind(uid, mid).all();
      const nm = await env.DB.prepare("SELECT name FROM pm_names WHERE uid=?1").bind(uid).first();
      out.me = { bal: u.bal, claimed: u.last_day === out.day, days: u.days, pos: results || [], name: nm ? nm.name : "" };
    }
  }
  return json(out);
}
// 市場の一覧(切り替えのタブ用)
async function pmList(env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await pmPrepare(env);
  const now = Date.now(), out = [];
  // 自動の問い: 開いているもの(期限の近い順) → 判定して PM_AUTO.showDoneDays 日以内のもの
  const { results: autos } = await env.DB.prepare("SELECT a.mid FROM pm_auto a LEFT JOIN pm_state s ON s.mid = a.mid WHERE s.winner IS NULL OR s.resolved > ?1 ORDER BY (s.winner IS NOT NULL), a.day_end, a.fc_days")
    .bind(now - PM_AUTO.showDoneDays * 864e5).all();
  for (const id of PM_ORDER.concat((autos || []).map((x) => x.mid))) {
    const m = await pmGet(env, id); if (!m) continue;
    const st = await pmState(env, id, m), alive = pmAlive(m, st, now), ps = pmShown(m, st, alive);
    let top = -1; ps.forEach((p, i) => { if (p > 0 && (top < 0 || p > ps[top])) top = i; });
    out.push({ id, q: m.q, short: m.short || m.q, auto: !!m.auto, vol: st.vol, n: st.n, winner: st.winner,
      top: st.winner != null ? st.winner : top, p: top >= 0 ? ps[top] : null, label: m.outcomes[st.winner != null ? st.winner : Math.max(0, top)].label });
  }
  return json({ markets: out });
}
// 資産ランキング: 残高 + 持っている株を今の値段で数えた額(判定済みの市場は払い戻し済みなので0)
// cash = 株を今すぐ全部売った時に手元に残る額。売るほど値段が下がる分と手数料を引く。
// 同じ市場の株はまとめて売った額(売る順番によらない): -b・ln(1 + Σ p(e^(-d/b) - 1))。締切後で売れない株は0
const PM_RANK = { top: 30, ttlMs: 20000, nameMax: 12 };
let pmRankMem = null;
async function pmRankAll(env) {
  if (pmRankMem && Date.now() - pmRankMem.at < PM_RANK.ttlMs) return pmRankMem.rows;
  const now = Date.now(), price = {}, sell = {};   // sell = いま売れる市場の {b, ps}
  const { results: mids } = await env.DB.prepare("SELECT DISTINCT mid FROM pm_pos WHERE shares > 1e-9").all();
  for (const { mid: id } of mids || []) {
    const m = await pmGet(env, id); if (!m) continue;
    const st = await pmState(env, id, m), alive = pmAlive(m, st, now);
    price[id] = st.winner != null ? m.outcomes.map(() => 0) : pmShown(m, st, alive);
    if (alive.some(Boolean)) sell[id] = { b: m.b, ps: pmPrices(m, st.qs, alive) };
  }
  const [us, ps, ns] = await env.DB.batch([
    env.DB.prepare("SELECT uid, bal FROM pm_users"),
    env.DB.prepare("SELECT uid, mid, oi, shares FROM pm_pos WHERE shares > 1e-9"),
    env.DB.prepare("SELECT uid, name FROM pm_names"),
  ]);
  const tot = {}, held = {}, cash = {}, lots = {}, names = {}, keep = 1 - PM.fee;
  for (const u of us.results || []) { tot[u.uid] = cash[u.uid] = u.bal; held[u.uid] = 0; }
  for (const p of ps.results || []) {
    if (!(p.uid in tot) || !price[p.mid]) continue;
    const v = p.shares * (price[p.mid][p.oi] || 0); tot[p.uid] += v; held[p.uid] += v;
    const s = sell[p.mid]; if (!s) continue;
    const k = p.uid + "|" + p.mid, l = lots[k] || (lots[k] = { uid: p.uid, b: s.b, x: 0 });
    l.x += s.ps[p.oi] * Math.expm1(-p.shares / s.b);
  }
  for (const l of Object.values(lots)) cash[l.uid] -= l.b * Math.log1p(l.x) * keep;
  for (const n of ns.results || []) names[n.uid] = n.name;
  const rows = Object.keys(tot).map((uid) => ({ uid, total: tot[uid], held: held[uid], cash: cash[uid], name: names[uid] || "" }))
    .sort((a, b) => b.total - a.total);
  pmRankMem = { at: Date.now(), rows };
  return rows;
}
async function pmRank(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await pmPrepare(env);
  const rows = await pmRankAll(env), uid = await pmUid(req, env), admin = isAdmin(req, env);
  const out = rows.slice(0, PM_RANK.top).map((r) => {
    const o = { name: r.name, total: r.total, held: r.held, cash: r.cash };
    if (uid && r.uid === uid) o.me = true;
    if (admin) o.uid = r.uid;
    return o;
  });
  let me = null;
  if (uid) { const i = rows.findIndex((r) => r.uid === uid); if (i >= 0) me = { rank: i + 1, total: rows[i].total, cash: rows[i].cash, name: rows[i].name }; }
  return json({ rows: out, me, users: rows.length });
}
// ランキングに出す名前。空で送ると消す。管理者は uid を付けて他人の名前を消せる
async function pmName(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await pmPrepare(env);
  let b; try { b = await req.json(); } catch (e) { return json({ error: "bad_json" }, 400); }
  if (b.uid && isAdmin(req, env)) {
    await env.DB.prepare("DELETE FROM pm_names WHERE uid=?1").bind(String(b.uid)).run();
    pmRankMem = null; return json({ ok: true });
  }
  const uid = await pmUid(req, env); if (!uid) return json({ error: "bad_key" }, 400);
  const u = await env.DB.prepare("SELECT 1 FROM pm_users WHERE uid=?1").bind(uid).first();
  if (!u) return json({ error: "no_user" }, 400);
  const name = clean(b.name, PM_RANK.nameMax).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (name && nameBannable(name)) return json({ error: "bad_name" }, 400);
  if (name) await env.DB.prepare("INSERT INTO pm_names(uid, name, at) VALUES(?1, ?2, ?3) ON CONFLICT(uid) DO UPDATE SET name = ?2, at = ?3").bind(uid, name, Date.now()).run();
  else await env.DB.prepare("DELETE FROM pm_names WHERE uid=?1").bind(uid).run();
  pmRankMem = null;
  return json({ ok: true, name });
}
async function pmClaim(req, env) {
  pmRankMem = null;   // 残高が動くのでランキングを作り直す
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await pmPrepare(env);
  const uid = await pmUid(req, env); if (!uid) return json({ error: "bad_key" }, 400);
  const day = ymdJST(), now = Date.now();
  const u = await env.DB.prepare("SELECT bal, last_day FROM pm_users WHERE uid=?1").bind(uid).first();
  if (u && u.last_day === day) return json({ error: "claimed", bal: u.bal }, 409);
  const net = await sha(ninkiNet(ninkiIP(req)) + "|pm|" + (env.SALT || "pbers"));
  const c = await env.DB.prepare("SELECT n FROM pm_claims WHERE net=?1 AND day=?2").bind(net, day).first();
  if (c && c.n >= PM.netMax) return json({ error: "net_limit" }, 429);
  if (!u) {   // 新しく始める人(1000 PBC)は回線ごとに数を絞る
    const since = new Date(Date.now() + 9 * 3600e3 - (PM.joinDays - 1) * 86400e3).toISOString().slice(0, 10);
    const j = await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM pm_joins WHERE net=?1 AND day >= ?2").bind(net, since).first();
    if (j && j.n >= PM.joinMax) return json({ error: "join_limit" }, 429);
  }
  const got = u ? PM.daily : PM.start;
  const r = await env.DB.batch([
    env.DB.prepare("INSERT INTO pm_users(uid, bal, created, last_day, days) VALUES(?1, ?2, ?3, ?4, 1) ON CONFLICT(uid) DO UPDATE SET bal = bal + ?5, last_day = ?4, days = days + 1 WHERE pm_users.last_day <> ?4")
      .bind(uid, PM.start, now, day, PM.daily),
    env.DB.prepare("INSERT INTO pm_claims(net, day, n) VALUES(?1, ?2, 1) ON CONFLICT(net, day) DO UPDATE SET n = n + 1").bind(net, day),
    env.DB.prepare("SELECT bal FROM pm_users WHERE uid=?1").bind(uid),
    u ? env.DB.prepare("SELECT 1") : env.DB.prepare("INSERT INTO pm_joins(net, day, n) VALUES(?1, ?2, 1) ON CONFLICT(net, day) DO UPDATE SET n = n + 1").bind(net, day),
  ]);
  if (!r[0].meta.changes) return json({ error: "claimed" }, 409);
  return json({ ok: true, got, bal: r[2].results[0].bal, first: !u });
}
// 売り買い。買いは amount = 使う PBC、売りは amount = 売る株数。
// 値段は同時に来た取引で変わるので、状態の版(ver)が読んだ時のままの時だけ書く(違えば読み直してやり直す)
async function pmTrade(req, env) {
  pmRankMem = null;   // 残高が動くのでランキングを作り直す
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await pmPrepare(env);
  const uid = await pmUid(req, env); if (!uid) return json({ error: "bad_key" }, 400);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const mid = String(b.id || ""), m = await pmGet(env, mid); if (!m) return json({ error: "no_market" }, 404);
  const oi = Number(b.oi), sell = b.side === "sell";
  let amt = Number(b.amount);
  if (!Number.isInteger(oi) || oi < 0 || oi >= m.outcomes.length) return json({ error: "bad_outcome" }, 400);
  if (!(amt > 0) || amt > PM.maxTrade) return json({ error: "bad_amount" }, 400);
  if (!sell) amt = Math.floor(amt * 100) / 100;
  if (!(amt >= 1) && !sell) return json({ error: "too_small" }, 400);
  for (let tries = 0; tries < 4; tries++) {
    const now = Date.now(), st = await pmState(env, mid, m), alive = pmAlive(m, st, now);
    if (st.winner != null) return json({ error: "resolved" }, 400);
    if (!alive[oi]) return json({ error: "outcome_closed" }, 400);
    const p = pmPrices(m, st.qs, alive)[oi];
    const u = await env.DB.prepare("SELECT bal FROM pm_users WHERE uid=?1").bind(uid).first();
    if (!u) return json({ error: "no_user" }, 400);
    let shares, pbc, fee;   // pbc = 財布から出る/財布に入る額(手数料込み)。市場に入る/市場から出る額は pbc ∓ fee
    if (sell) {
      const pos = await env.DB.prepare("SELECT shares FROM pm_pos WHERE uid=?1 AND mid=?2 AND oi=?3").bind(uid, mid, oi).first();
      const held = pos ? pos.shares : 0;
      if (amt > held) { if (amt - held < 1e-6) amt = held; else return json({ error: "not_enough_shares" }, 400); }
      shares = amt; const gross = pmRefundFor(m.b, p, shares); fee = gross * PM.fee; pbc = gross - fee;
    } else {
      if (amt > u.bal + 1e-9) return json({ error: "not_enough_pbc", bal: u.bal }, 400);
      pbc = amt; fee = amt * PM.fee; shares = pmSharesFor(m.b, p, amt - fee);
    }
    // 手数料を知らない古いページ(b.fee なし)は手数料なしで見積もっているので、手数料を足し戻して比べる
    const chk = b.fee != null ? (sell ? pbc : shares) : (sell ? pbc + fee : pmSharesFor(m.b, p, amt));
    if (b.min != null && Number(b.min) > 0 && chk < Number(b.min) * 0.995) return json({ error: "moved" }, 409);
    const qs = st.qs.slice(); qs[oi] += sell ? -shares : shares;
    const ps = pmPrices(m, qs, alive).map((x) => Math.round(x * 10000) / 10000);
    const nv = st.ver + 1, ok = "(SELECT ver FROM pm_state WHERE mid=?2) = ?3";
    const stmts = [
      sell
        ? env.DB.prepare("UPDATE pm_state SET qs=?2, ver=ver+1, vol=vol+?3, n=n+1 WHERE mid=?1 AND ver=?4 AND winner IS NULL AND (SELECT shares FROM pm_pos WHERE uid=?5 AND mid=?1 AND oi=?6) >= ?7 - 1e-9")
            .bind(mid, JSON.stringify(qs), pbc, st.ver, uid, oi, shares)
        : env.DB.prepare("UPDATE pm_state SET qs=?2, ver=ver+1, vol=vol+?3, n=n+1 WHERE mid=?1 AND ver=?4 AND winner IS NULL AND (SELECT bal FROM pm_users WHERE uid=?5) >= ?6 - 1e-9")
            .bind(mid, JSON.stringify(qs), pbc, st.ver, uid, pbc),
      env.DB.prepare("UPDATE pm_users SET bal = MAX(0, bal + ?4) WHERE uid=?1 AND " + ok).bind(uid, mid, nv, sell ? pbc : -pbc),
      sell
        ? env.DB.prepare("UPDATE pm_pos SET cost = CASE WHEN shares - ?5 < 1e-6 THEN 0 ELSE cost * (shares - ?5) / shares END, shares = MAX(0, shares - ?5) WHERE uid=?1 AND mid=?2 AND oi=?4 AND " + ok)
            .bind(uid, mid, nv, oi, shares)
        : env.DB.prepare("INSERT INTO pm_pos(uid, mid, oi, shares, cost) SELECT ?1, ?2, ?4, ?5, ?6 WHERE " + ok + " ON CONFLICT(uid, mid, oi) DO UPDATE SET shares = shares + excluded.shares, cost = cost + excluded.cost")
            .bind(uid, mid, nv, oi, shares, pbc),
      env.DB.prepare("INSERT INTO pm_trades(mid, uid, oi, side, shares, pbc, at, ps) SELECT ?2, ?1, ?4, ?5, ?6, ?7, ?8, ?9 WHERE " + ok)
        .bind(uid, mid, nv, oi, sell ? -1 : 1, shares, pbc, now, JSON.stringify(ps)),
      env.DB.prepare("SELECT bal FROM pm_users WHERE uid=?1").bind(uid),
    ];
    const r = await env.DB.batch(stmts);
    if (!r[0].meta.changes) continue;   // 誰かの取引と重なった。読み直す
    return json({ ok: true, side: sell ? "sell" : "buy", oi, shares, pbc, fee, prices: ps, bal: r[4].results[0].bal });
  }
  return json({ error: "busy" }, 503);
}
// 判定(管理者のみ)。当たった選択肢の株を 1株 = 1 PBC で払い戻す。winner = 選択肢の番号
/* ---- 予測市場の統計(公開): GET /api/pm/stats ----
 * 日ごと(JST)の流通量・出来高・取引回数・手数料・配った PBC・取引した人数。/market/stats/ で使う。
 *   流通量 = 財布の合計 + 市場に入っている PBC。配った PBC で増え、手数料で減り、判定の払い戻しとの差で動く。
 *   配った PBC の内訳 = gave_start(はじめての人の1,000) + gave_daily(2日目からの毎日の100) + gave_drop(ドロップのごほうび)
 *   財布   = 配った PBC − 買い + 売り + 判定の払い戻し(pm_users.bal の合計と一致する)
 * 手数料は取引の行に残していないので、PM_FEES の率から計算する(買い = 額×率、売りは手数料を引いた後の額が残っているので 額×率/(1−率))。
 * markets[].flow = その市場に入っている PBC の動き [[時(UTCの1時間単位), 額], …]。買うと増え、売ると減り、判定で 0 になる。
 * layers = 資産(財布 + 持ち株をその日の終わりの値段で数えた額)の層ごとの人数。取引を最初からたどって作る。
 *   毎日の受け取りは「何日受け取ったか」しか残っていないので、とびとびに受け取った人の過去の日は推定。
 *   終わった日の人数と上位の額は KV(PM_LV_KEY)に残して、あとから動かないようにする。
 * leaders = その日の終わりに資産が1位だった人(最近の PM_LEAD 人まで)の、毎日の資産。rows = [日, 1位の番号(-1 = 載せていない人), 額…]。
 *   名前は資産ランキングと同じもの。uid は出さない。
 * 結果は30分キャッシュ(KV pmst:cache4)。 */
const PM_LV = [500, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 15000, 20000, 30000, 50000, 100000, 200000, 500000, 1000000];   // 層の境目。表示側で近い層をまとめる
const PM_LV_KEY = "pmst:lv2";   // { 日: { c: 層ごとの人数, t: 上位10人の [uidの先頭10字, 額] } }。PM_LV や計算を変えたら番号を上げる
const PM_LEAD = 8;
const PM_FLOW_HOURLY = 45;      // これより古い日の flow は1日1点にする
let _pmstMem = null;
async function pmStats(env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const hdr = { "Content-Type": "application/json", "Cache-Control": "public, max-age=300", ...CORS };
  if (_pmstMem && Date.now() - _pmstMem.t < 600000) return new Response(_pmstMem.s, { headers: hdr });
  const hit = await env.PBERS_KV.get("pmst:cache4");
  if (hit) { _pmstMem = { t: Date.now(), s: hit }; return new Response(hit, { headers: hdr }); }
  await pmPrepare(env);
  const now = Date.now(), dayOf = (ms) => Math.floor((ms + BST_OFF) / BST_DAY), today = dayOf(now);
  const dayEnd = (d) => Math.min(now, (d + 1) * BST_DAY - BST_OFF - 1);
  const dnum = (s) => Math.round(Date.parse(s + "T00:00:00Z") / BST_DAY);
  const feeAt = (t) => { let f = 0; for (const x of PM_FEES) if (t >= x[0]) f = x[1]; return f; };
  const [tr, us, cl, dr, rs, nm] = (await env.DB.batch([
    env.DB.prepare("SELECT at, uid, mid, oi, side, shares, pbc FROM pm_trades ORDER BY id"),
    env.DB.prepare("SELECT uid, created, last_day, days FROM pm_users"),
    env.DB.prepare("SELECT day, SUM(n) AS n FROM pm_claims GROUP BY day"),
    env.DB.prepare("SELECT uid, day, got FROM pm_drop"),
    env.DB.prepare("SELECT mid, winner, resolved FROM pm_state WHERE winner IS NOT NULL"),
    env.DB.prepare("SELECT uid, name FROM pm_names"),
  ])).map((r) => r.results || []);
  const lvKv = (await env.PBERS_KV.get(PM_LV_KEY, "json")) || {};
  const D = {}, at = (d) => D[d] || (D[d] = { tr: [], nu: 0, claims: 0, drop: 0, get: [], pay: [] });
  for (const r of tr) at(dayOf(r.at)).tr.push(r);
  for (const r of cl) at(dnum(r.day)).claims += r.n;
  for (const r of dr) { const x = at(dnum(r.day)); x.drop += r.got; x.get.push([r.uid, r.got]); }
  for (const r of rs) at(dayOf(r.resolved)).pay.push(r);
  // 毎日の受け取り: 初日と最後の日は確か。残りは取引やドロップをした日 → 早い日 の順に当てる
  const act = {};
  for (const r of tr) (act[r.uid] || (act[r.uid] = new Set())).add(dayOf(r.at));
  for (const r of dr) (act[r.uid] || (act[r.uid] = new Set())).add(dnum(r.day));
  for (const u of us) {
    const c = dayOf(u.created), l = dnum(u.last_day), set = new Set([c, l]), a = act[u.uid] || new Set();
    at(c).nu++; at(c).get.push([u.uid, PM.start]);
    for (const busy of [true, false]) for (let d = c + 1; d < l && set.size < u.days; d++) if (a.has(d) === busy) set.add(d);
    for (const d of set) if (d !== c) at(d).get.push([u.uid, PM.daily]);
  }
  const ks = Object.keys(D).map(Number), days = [], inMk = {}, mk = {}, layers = [], r1 = (v) => Math.round(v * 10) / 10;
  const bal = {}, pos = {}, qs = {}, defs = {}, price = {};   // その日の終わりの財布 / 持ち株(uid → "mid|oi" → 株) / 市場の株の量
  const done = new Set(), idle = new Set(us.map((u) => u.uid));
  const PR = {}, tops = [];   // 日 → 終わりの値段 / [日, 1位の uid]
  const full = {}; for (const u of us) full[u.uid.slice(0, 10)] = u.uid;
  const worth = (b, p, pr) => {   // 財布 + 持ち株をその値段で数えた額
    let v = b || 0;
    for (const k in p || {}) { const i = k.lastIndexOf("|"), ps = pr[k.slice(0, i)]; if (ps) v += p[k] * (ps[+k.slice(i + 1)] || 0); }
    return v;
  };
  let wallet = 0, lvNew = false;
  for (let d = ks.length ? Math.min(...ks) : today; d <= today; d++) {   // 動きのない日も1行にする
    const x = at(d), uids = new Set();
    let vol = 0, fee = 0;
    for (const g of x.get) { bal[g[0]] = (bal[g[0]] || 0) + g[1]; idle.delete(g[0]); }
    for (const t of x.tr) {
      const f = feeAt(t.at), ff = t.side > 0 ? t.pbc * f : t.pbc * f / (1 - f), net = t.side > 0 ? t.pbc - ff : -(t.pbc + ff);
      vol += t.pbc; fee += ff; uids.add(t.uid);
      inMk[t.mid] = (inMk[t.mid] || 0) + net; wallet -= net;
      bal[t.uid] = (bal[t.uid] || 0) - t.side * t.pbc;
      const p = pos[t.uid] || (pos[t.uid] = {}), k = t.mid + "|" + t.oi; p[k] = (p[k] || 0) + t.side * t.shares;
      if (!(t.mid in defs)) {
        const m = defs[t.mid] = await pmGet(env, t.mid), lo = m && m.init ? Math.min(...m.init) : 1;
        if (m) qs[t.mid] = m.outcomes.map((o, i) => (m.init ? m.b * Math.log(m.init[i] / lo) : 0));
      }
      if (qs[t.mid]) qs[t.mid][t.oi] += t.side * t.shares;
      const m = mk[t.mid] || (mk[t.mid] = { vol: 0, n: 0, flow: [] }); m.vol += t.pbc; m.n++;
      const h = d > today - PM_FLOW_HOURLY ? Math.floor(t.at / 3600e3) : Math.floor(dayEnd(d) / 3600e3), last = m.flow[m.flow.length - 1];
      if (last && last[0] === h) last[1] = r0(inMk[t.mid]); else m.flow.push([h, r0(inMk[t.mid])]);
    }
    const gStart = x.nu * PM.start, gDaily = Math.max(0, x.claims - x.nu) * PM.daily, gave = gStart + gDaily + x.drop;   // pm_claims には初日の受け取りも入っている
    wallet += gave - fee;
    for (const p of x.pay) {   // 判定: 当たった株を 1株 = 1 PBC で払い戻す
      for (const uid in pos) { const n = Math.max(0, pos[uid][p.mid + "|" + p.winner] || 0); bal[uid] = (bal[uid] || 0) + n; wallet += n; }
      inMk[p.mid] = 0; done.add(p.mid);
      if (mk[p.mid]) mk[p.mid].flow.push([Math.floor(p.resolved / 3600e3), 0]);
    }
    const held = Object.values(inMk).reduce((a, c) => a + c, 0);
    days.push([d, r1(wallet + held), r1(vol), x.tr.length, r1(fee), r1(gave), uids.size, r1(wallet), r1(held), gStart, gDaily, r1(x.drop)]);
    for (const id in qs) price[id] = done.has(id) ? null : pmShown(defs[id], { qs: qs[id], winner: null }, pmAlive(defs[id], { winner: null }, dayEnd(d)));
    PR[d] = { ...price };
    let L = d < today ? lvKv[d] : null;
    if (!L) {
      const c = new Array(PM_LV.length + 1).fill(0), all = [];
      for (const uid in bal) {
        if (idle.has(uid)) continue;
        const v = worth(bal[uid], pos[uid], price);
        let i = 0; while (i < PM_LV.length && v + 0.005 >= PM_LV[i]) i++;   // 1,000ちょうどが誤差で下の層に落ちないように
        c[i]++; all.push([uid.slice(0, 10), r1(v)]);
      }
      L = { c, t: all.sort((a, b) => b[1] - a[1]).slice(0, 10) };
      if (d < today) { lvKv[d] = L; lvNew = true; }
    }
    if (L.t.length) tops.push([d, full[L.t[0][0]]]);
    layers.push([d].concat(L.c));
  }
  // 1位になったことがある人だけ、最初からたどり直して毎日の資産を出す
  const seen = []; for (const t of tops.slice().reverse()) if (t[1] && !seen.includes(t[1])) seen.push(t[1]);
  const lead = seen.slice(0, PM_LEAD), first = {}; tops.forEach((t, i) => { if (!(t[1] in first)) first[t[1]] = i; });
  lead.sort((a, b) => first[a] - first[b]);   // 並び(= 色)は初めて1位になった順
  const lb = {}, lp = {}, lrows = [], names = {}; for (const n of nm) names[n.uid] = n.name;
  for (const u of lead) lp[u] = {};
  for (const [d] of days) {
    const x = D[d], top = tops.find((t) => t[0] === d), fix = d < today && lvKv[d] ? lvKv[d].t : [];
    for (const g of x.get) if (lp[g[0]]) lb[g[0]] = (lb[g[0]] || 0) + g[1];
    for (const t of x.tr) if (lp[t.uid]) { const k = t.mid + "|" + t.oi; lb[t.uid] -= t.side * t.pbc; lp[t.uid][k] = (lp[t.uid][k] || 0) + t.side * t.shares; }
    for (const p of x.pay) for (const u of lead) lb[u] = (lb[u] || 0) + Math.max(0, lp[u][p.mid + "|" + p.winner] || 0);
    lrows.push([d, top ? lead.indexOf(top[1]) : -1].concat(lead.map((u) => {
      if (!(u in lb)) return null;
      const f = fix.find((q) => q[0] === u.slice(0, 10));
      return f ? f[1] : r1(worth(lb[u], lp[u], PR[d]));
    })));
  }
  const leaders = { names: lead.map((u) => names[u] || ""), cut: seen.length > PM_LEAD, rows: lrows };
  const markets = [];
  for (const id of Object.keys(mk).sort((a, b) => mk[b].vol - mk[a].vol).slice(0, 12)) {
    const m = await pmGet(env, id); if (m) markets.push({ id, name: m.short || m.q, vol: r0(mk[id].vol), n: mk[id].n, done: done.has(id), flow: mk[id].flow });
  }
  const s = JSON.stringify({ updated: now, today, cols: ["day", "supply", "vol", "trades", "fee", "gave", "traders", "wallet", "held", "gave_start", "gave_daily", "gave_drop"], days, markets, layers: { edges: PM_LV, rows: layers }, leaders });
  try {
    await env.PBERS_KV.put("pmst:cache4", s, { expirationTtl: 1800 });
    if (lvNew) await env.PBERS_KV.put(PM_LV_KEY, JSON.stringify(lvKv));
  } catch (e) {}
  _pmstMem = { t: now, s };
  return new Response(s, { headers: hdr });
}
function r0(v) { return Math.round(v); }

async function pmResolve(req, env) {
  pmRankMem = null;   // 残高が動くのでランキングを作り直す
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  await pmPrepare(env);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const mid = String(b.id || ""), m = await pmGet(env, mid); if (!m) return json({ error: "no_market" }, 404);
  const w = Number(b.winner);
  if (!Number.isInteger(w) || w < 0 || w >= m.outcomes.length) return json({ error: "bad_outcome" }, 400);
  const r = await pmSettle(env, mid, m, w);
  if (!r.ok) return json({ error: "already_resolved" }, 409);
  return json({ ok: true, winner: w, paid: r.paid });
}

/* ================= 掲示板(board): スレッド + レス形式 ================= */
/* 必要な設定:
 *   D1 binding : DB
 *   Variables  : BOARD_PUBLIC = "1" で全体公開(未設定/その他は非公開=管理者のみ)
 *   Secrets    : BOARD_KEY    (管理キー。閲覧解錠・投稿・モデレーション)
 *                SALT         (IPハッシュ / 日替りID用の塩。推奨)
 *                TURNSTILE_SECRET (任意。設定すると一般投稿にCAPTCHA必須)
 *   D1 スキーマ (他プロジェクトとの衝突回避のため board_ 接頭辞で隔離):
 *     CREATE TABLE IF NOT EXISTS board_threads(
 *       id INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL, title TEXT NOT NULL,
 *       created INTEGER NOT NULL, bumped INTEGER NOT NULL, posts INTEGER NOT NULL DEFAULT 1,
 *       ip_hash TEXT, hidden INTEGER DEFAULT 0);
 *     CREATE INDEX IF NOT EXISTS idx_board_threads ON board_threads(board, bumped);
 *     CREATE TABLE IF NOT EXISTS board_posts(
 *       id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, no INTEGER NOT NULL,
 *       name TEXT NOT NULL, body TEXT NOT NULL, uid TEXT, created INTEGER NOT NULL,
 *       ip_hash TEXT, hidden INTEGER DEFAULT 0, admin INTEGER DEFAULT 0,
 *       ip TEXT, ua TEXT);   -- ip/ua は発信者情報開示用(内部保存のみ・公開しない・IP_RETENTION_DAYS で自動削除)
 *     CREATE INDEX IF NOT EXISTS idx_board_posts ON board_posts(thread_id, no);
 */
function isAdmin(req, env) {
  const k = req.headers.get("X-Board-Key") || "";
  return !!(env.BOARD_KEY && k && k === env.BOARD_KEY);
}
async function sha(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
function ymdJST() {                        // 日替りID用の日付(JST)
  const d = new Date(Date.now() + 9 * 3600e3);
  return d.toISOString().slice(0, 10);
}
function clean(s, max) { return String(s == null ? "" : s).replace(/\r\n/g, "\n").trim().slice(0, max); }
// スレの種別タグ(PB主)。キーのみ許可、未知/未指定は 'pb'。テーブルは初回書込時に自動作成。
// 種別タグ = チャンネル。サーバー(PB / 雑談)はタグから決まる: Z_TAGS は雑談サーバー、それ以外(未指定含む)はPBサーバー。
//   PB  : pb(#総合) pb-news(#速報・ランキング) pb-talk(#PBer語り) pb-anka(#安価・企画) oekaki(#絵・画像) shitsumon(#質問・相談) pb-video(#動画)
//   雑談: zatsudan(#雑談) z-anka(#安価・企画) z-vs(#強さ比べ・VS) z-game(#ゲーム) z-video(#動画・画像) z-sodo(#騒動・警視庁) z-nsfw(#閲覧注意)
//   共通: unei(#お知らせ) youbou(#要望・報告) …一覧上はPBサーバー側に数える
const Z_TAGS = ["zatsudan", "z-anka", "z-vs", "z-game", "z-video", "z-sodo", "z-nsfw"];
const ALL_HIDE = ["z-nsfw"];   // 閲覧注意(淫夢・下ネタ): サーバーの「すべてのスレ」には出さず、チャンネルを開いた時だけ
const TAG_SET = new Set(["pb", "pb-news", "pb-talk", "pb-anka", "pb-video", "neta", "kousatsu", "shitsumon", "oekaki", "unei", "youbou"].concat(Z_TAGS));
// ?srv=pb|z (旧 ?tag=-zatsudan は srv=pb と同じ扱い) → スレのタグがそのサーバーに属する条件。col はタグを返すSQL式
function srvSql(srv, col) {
  if (srv !== "pb" && srv !== "z") return "";
  const list = srv === "z" ? Z_TAGS.filter((k) => ALL_HIDE.indexOf(k) < 0) : Z_TAGS;   // 雑談の「すべて」は閲覧注意を除く
  return "COALESCE(" + col + ",'pb')" + (srv === "z" ? " IN " : " NOT IN ") + "(" + list.map((k) => "'" + k + "'").join(",") + ")";
}
function srvParam(url) {
  const s = url.searchParams.get("srv"), t = url.searchParams.get("tag") || "";
  return (s === "pb" || s === "z") ? s : (t === "-zatsudan" ? "pb" : "");
}
// unei(運営・お知らせ)は管理人のスレだけ。一般の人が選んだら youbou(要望・報告)にする(公式スレに見せかけるのを防ぐ)
function userTag(tag, admin) { return (tag === "unei" && !admin) ? "youbou" : tag; }
let _locksReady = false;   // スレのロック(管理者のみ)。行があればロック中=一般の書き込み不可
async function ensureLocks(env) {
  if (_locksReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_locks(thread_id INTEGER PRIMARY KEY, at INTEGER NOT NULL)").run();
  _locksReady = true;
}
async function isLocked(env, tid) {
  try { await ensureLocks(env); return !!(await env.DB.prepare("SELECT 1 AS x FROM board_locks WHERE thread_id=?1").bind(tid).first()); } catch (e) { return false; }
}
async function threadLock(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10); if (!tid) return json({ error: "bad_id" }, 400);
  await ensureLocks(env);
  if (b.lock === false) await env.DB.prepare("DELETE FROM board_locks WHERE thread_id=?1").bind(tid).run();
  else await env.DB.prepare("INSERT OR REPLACE INTO board_locks(thread_id,at) VALUES(?1,?2)").bind(tid, Date.now()).run();
  return json({ ok: true, locked: b.lock !== false });
}
/* ---- 通報(一般ユーザー → 管理者) ----
 * POST /api/board/report            { thread, no, reason, note }  1人(回線)1レスにつき1回。1時間20件まで
 * GET  /api/board/reports           管理者: 未対応の通報をレスごとにまとめて返す
 * POST /api/board/reports/resolve   管理者: { thread, no } の通報を対応済みに
 * 通報者は回線のハッシュだけ保存(IPそのものは持たない)。通報だけで自動で消したりはしない(集団通報での悪用を避ける)。 */
const REPORT_REASONS = new Set(["attack", "selfharm", "privacy", "spam", "other"]);
let _reportsReady = false;
async function ensureReports(env) {
  if (_reportsReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_reports(id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, no INTEGER NOT NULL, reason TEXT NOT NULL, note TEXT, created INTEGER NOT NULL, reporter TEXT NOT NULL, status INTEGER NOT NULL DEFAULT 0, UNIQUE(thread_id, no, reporter))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_reports_open ON board_reports(status, created)"),
  ]);
  _reportsReady = true;
}
async function reportCreate(req, env) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10), no = parseInt(b.no, 10);
  if (!tid || !no) return json({ error: "bad_id" }, 400);
  const reason = String(b.reason || "");
  if (!REPORT_REASONS.has(reason)) return json({ error: "bad_reason" }, 400);
  const note = clean(b.note, 200);
  const p = await env.DB.prepare("SELECT no FROM board_posts WHERE thread_id=?1 AND no=?2").bind(tid, no).first();
  if (!p) return json({ error: "not_found" }, 404);
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  const iph = await sha(ip + "|" + (env.SALT || "pbers"));
  await ensureReports(env);
  if (!g.admin) {   // 1回線1時間20件まで(台帳から数える)
    const r0 = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_reports WHERE reporter=?1 AND created>=?2").bind(iph, Date.now() - 3600000).first();
    if (((r0 && r0.n) || 0) >= 20) return json({ error: "too_fast" }, 429);
  }
  const r = await env.DB.prepare("INSERT OR IGNORE INTO board_reports(thread_id,no,reason,note,created,reporter,status) VALUES(?1,?2,?3,?4,?5,?6,0)")
    .bind(tid, no, reason, note, Date.now(), iph).run();
  const dup = r && r.meta && r.meta.changes === 0;
  return json({ ok: true, dup: !!dup });
}
async function reportList(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  await ensureReports(env);
  const { results } = await env.DB.prepare(
    "SELECT r.thread_id, r.no, COUNT(*) AS n, MAX(r.created) AS last, MIN(r.created) AS first," +
    " GROUP_CONCAT(r.reason) AS reasons, GROUP_CONCAT(NULLIF(r.note,''), char(10)) AS notes," +
    " (SELECT t.title FROM board_threads t WHERE t.id=r.thread_id) AS title," +
    " (SELECT p.name FROM board_posts p WHERE p.thread_id=r.thread_id AND p.no=r.no) AS name," +
    " (SELECT p.uid FROM board_posts p WHERE p.thread_id=r.thread_id AND p.no=r.no) AS uid," +
    " (SELECT substr(p.body,1,200) FROM board_posts p WHERE p.thread_id=r.thread_id AND p.no=r.no) AS body," +
    " (SELECT p.hidden FROM board_posts p WHERE p.thread_id=r.thread_id AND p.no=r.no) AS hidden" +
    " FROM board_reports r WHERE r.status=0 GROUP BY r.thread_id, r.no ORDER BY n DESC, last DESC LIMIT 200").all();
  return json({ ok: true, reports: results || [] });
}
async function reportResolve(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10), no = parseInt(b.no, 10);
  if (!tid || !no) return json({ error: "bad_id" }, 400);
  await ensureReports(env);
  await env.DB.prepare("UPDATE board_reports SET status=1 WHERE thread_id=?1 AND no=?2 AND status=0").bind(tid, no).run();
  return json({ ok: true });
}
let _tagsReady = false;   // DDLは1回だけ(isolate単位)。毎リクエストの書き込み往復を無くす
async function ensureTags(env) {
  if (_tagsReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_tags(thread_id INTEGER PRIMARY KEY, tag TEXT NOT NULL)").run();
  // チャンネル(タグ)を board_threads にも持たせる(読み取り行数対策)。チャンネルで絞った一覧を
  // (board, tag, bumped) の索引で必要な50件だけ読めるようにする。正は board_tags のまま、書き込み時に両方へ入れる。
  try { await env.DB.prepare("ALTER TABLE board_threads ADD COLUMN tag TEXT").run(); } catch (e) {}   // 既にあれば失敗するだけ
  try {
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_threads_tag ON board_threads(board, tag, bumped)").run();
    // 未設定のスレ(列を足す前のスレ・旧Workerが立てたスレ)を埋める。索引で tag IS NULL の行だけ読む
    await env.DB.prepare("UPDATE board_threads SET tag=COALESCE((SELECT tg.tag FROM board_tags tg WHERE tg.thread_id=board_threads.id),'pb') WHERE board='general' AND tag IS NULL").run();
  } catch (e) {}
  _tagsReady = true;
}
// 自己削除用の鍵。投稿のthread/no/createdとSALTから決定的に算出(保存不要)。
// 投稿時にだけ本人へ返し、削除時に一致すれば本人と判定。SALTを知らない第三者は偽造できない。
async function delkeyFor(env, thread, no, created) {
  return await sha("del|" + thread + "|" + no + "|" + created + "|" + (env.SALT || "pbers"));
}
async function guard(req, env, { write, cost = 20 }) {
  // 閲覧/投稿の共通ガード。戻り値: {admin} または {err, status}
  if (!env.DB) return { err: "db_unconfigured", status: 503 };
  const pub = env.BOARD_PUBLIC === "1", admin = isAdmin(req, env);
  if (!pub && !admin) return { err: "private", status: 403 };
  if (write && !admin) {   // 出禁(IP ban)チェック: banされたIPからの投稿を拒否
    const ip = req.headers.get("CF-Connecting-IP") || "0";
    const iph = await sha(ip + "|" + (env.SALT || "pbers"));
    try { if (await env.PBERS_KV.get("bban:" + iph)) return { err: "banned", status: 403 }; } catch (e) {}
  }
  return { admin, pub };
}
// トリップ(なりすまし防止): 名前欄の「名前#合言葉」を「名前◆xxxxxxxxxx」にする。
// 合言葉は SALT 付きで一方向に変換するだけで保存しない。同じ合言葉なら毎回同じ◆になり、知らない人には作れない。
// 手で「◆」を打って偽装できないよう、名前部分の◆は◇に置き換える。全角＃も可。
async function tripName(raw, env) {
  const s = String(raw == null ? "" : raw).replace(/[\r\n]+/g, " ");
  const i = s.search(/[#＃]/);
  const name = clean(i === -1 ? s : s.slice(0, i), 24).replace(/◆/g, "◇") || "名無し";
  const key = i === -1 ? "" : s.slice(i + 1).slice(0, 64);
  if (!key) return name;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("trip|" + key + "|" + (env.SALT || "pbers")));
  return name + "◆" + btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/[^A-Za-z0-9]/g, "").slice(0, 10);
}
/* ---- 名前の保護(なりすまし防止) ----
 * 「名前#合言葉」(トリップ)で書き込んだ名前は、その◆の持ち主の名前として board_names に登録する。
 * 以後その名前は、登録された◆を付けた書き込みでしか使えない(トリップ無し・別の合言葉は投稿を止める)。
 * 名前の比べ方: NFKC・小文字・空白除去。【…】(…)「…」など括弧以降の肩書きは無視。
 * 登録名が4文字以上なら「その名前で始まる名前」も同じ扱い(ペラルーシ本物 → ペラルーシ)。
 * 説明文の例(合言葉)など誰でも思いつく合言葉は使えない(全員同じ◆になってしまうため)。管理者は制限なし。 */
const NAME_FREE = new Set(["", "名無し", "ななし", "nanashi", "anonymous"]);
const WEAK_KEYS = new Set(["合言葉", "あいことば", "aikotoba", "password", "pass", "1234", "12345", "123456", "0000", "名前", "なまえ"]);
// 2026-12-05 時点でスレの流れ・証拠から本人と判断した◆(なりすまし騒ぎの決着用の初期登録)
const NAME_SEEDS = [
  ["ペラルーシ", "AoXxdl5IJn"], ["湯ポール龘", "xS54rprzH2"], ["生ハム寿司", "FqiZI85Wab,YT4CYLJ5Jr,jVYRjo5hO9"],
  ["天音メルカ", "92MO5VogiO"], ["帝国議会において神聖なる俺", "16lOCEoS5a"], ["donbas_ball", "uQgQRirnFv,Ot5BefAXRY"],
  ["崩壊フィンランドボール", "Bbd3isbdBf"], ["ましゅまろぼーる", "zgrBmmDiMo,UZe3PGTlPZ"], ["mvz", "IwXwdzobHA"],
  ["やらりー好きボール", "9lpMBKb9mH"],
];
function nameCore(n) {
  let s = String(n == null ? "" : n).normalize("NFKC").replace(/^名前\(任意\)/, "");
  s = s.split(/[【\[(「『〔《]/)[0];
  return s.replace(/[\s\u200b-\u200d\u2060\ufeff]+/g, "").toLowerCase();
}
let _namesReady = false;
async function ensureNames(env) {
  if (_namesReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_names(core TEXT PRIMARY KEY, trips TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, seed INTEGER DEFAULT 0)").run();
  const now = Date.now();
  await env.DB.batch(NAME_SEEDS.map(([n, t]) => env.DB.prepare("INSERT OR IGNORE INTO board_names(core,trips,created,updated,seed) VALUES(?1,?2,?3,?3,1)").bind(nameCore(n), t, now)));
  _namesReady = true;
}
async function nameOwner(env, core) {   // この名前を押さえている登録(完全一致を優先、なければ前方一致)
  return await env.DB.prepare(
    "SELECT core,trips FROM board_names WHERE core=?1 OR (length(core)>=4 AND substr(?1,1,length(core))=core) ORDER BY (core=?1) DESC, length(core) DESC LIMIT 1"
  ).bind(core).first();
}
async function namePolicy(raw, env, admin) {
  const s = String(raw == null ? "" : raw);
  const i = s.search(/[#＃]/);
  const key = i === -1 ? "" : s.slice(i + 1).normalize("NFKC").trim().toLowerCase();
  if (key && WEAK_KEYS.has(key)) return { err: "weak_trip" };
  const name = await tripName(raw, env);
  if (admin) return { name };
  const j = name.indexOf("◆");
  const core = nameCore(j === -1 ? name : name.slice(0, j)), trip = j === -1 ? "" : name.slice(j + 1);
  if (NAME_FREE.has(core)) return { name };
  try {
    await ensureNames(env);
    const row = await nameOwner(env, core);
    if (row) {
      if (trip && String(row.trips).split(",").indexOf(trip) !== -1) return { name };
      return { err: "name_taken", owner: row.core };
    }
    if (trip && core.length >= 2) {
      await env.DB.prepare("INSERT OR IGNORE INTO board_names(core,trips,created,updated,seed) VALUES(?1,?2,?3,?3,0)").bind(core, trip, Date.now()).run();
    }
  } catch (e) {}   // 表が使えない時は名前の保護を飛ばして投稿は通す
  return { name };
}
async function namesList(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  await ensureNames(env);
  const { results } = await env.DB.prepare("SELECT core,trips,created,updated,seed FROM board_names ORDER BY updated DESC LIMIT 1000").all();
  return json({ ok: true, names: results || [] });
}
// 管理者: { name, trip, action: "add" | "remove" | "delete" }。name は表示名のままでよい(中で比べ方をそろえる)
async function namesEdit(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const core = nameCore(b.name), trip = String(b.trip || "").replace(/^[◆\s]+/, "").trim();
  if (!core || NAME_FREE.has(core)) return json({ error: "bad_name" }, 400);
  await ensureNames(env);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT trips FROM board_names WHERE core=?1").bind(core).first();
  if (b.action === "delete") {
    await env.DB.prepare("DELETE FROM board_names WHERE core=?1").bind(core).run();
    return json({ ok: true });
  }
  if (!/^[A-Za-z0-9]{10}$/.test(trip)) return json({ error: "bad_trip" }, 400);
  let trips = row ? String(row.trips).split(",").filter(Boolean) : [];
  if (b.action === "remove") trips = trips.filter((t) => t !== trip);
  else if (trips.indexOf(trip) === -1) trips.push(trip);
  if (!trips.length) await env.DB.prepare("DELETE FROM board_names WHERE core=?1").bind(core).run();
  else await env.DB.prepare("INSERT INTO board_names(core,trips,created,updated,seed) VALUES(?1,?2,?3,?3,0) ON CONFLICT(core) DO UPDATE SET trips=?2, updated=?3").bind(core, trips.join(","), now).run();
  return json({ ok: true, core, trips });
}
function likeEsc(s) { return String(s == null ? "" : s).replace(/[\\%_]/g, "\\$&"); }
// ---- 同一URL連投ブロック(ID非依存) ----
// 荒らしはIPを変えて逃げられるが「同じ動画リンクを短時間に複数スレへ撒く手口」は変わらない。
// URLを正規化(YouTubeは動画ID)し、直近URL_WINDOWで別スレに URL_MAX_THREADS 回以上出たら以降は拒否。
const URL_WINDOW_MS = 10 * 60 * 1000;   // 集計ウィンドウ(10分)
const URL_MAX_THREADS = 3;              // 同一URLが直近10分でこの数の別スレに出たら以降ブロック
function urlTokens(text) {
  const s = String(text || ""), toks = new Set(), re = /https?:\/\/[^\s<>"']+/gi;
  let m;
  while ((m = re.exec(s))) {
    const u = m[0];
    const ym = u.match(/(?:youtube\.com\/(?:watch\?[^ ]*?\bv=|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    if (ym) { toks.add("yt:" + ym[1]); continue; }              // YouTubeは動画IDに正規化(パラメータ違いを無視)
    const n = u.replace(/^https?:\/\//i, "").split(/[?#]/)[0].replace(/[)\]}>,.。、!！?？]+$/, "").toLowerCase();
    if (/^([a-z0-9-]+\.)*pbers\.com(\/|$)/.test(n)) continue;   // 自サイト(スレへのリンク・添付画像)は数えない
    if (n) toks.add("u:" + n);
  }
  return [...toks].slice(0, 10);
}
async function urlSpamKey(tok) { return "us:" + (await sha(tok)).slice(0, 24); }
// 直近 URL_WINDOW_MS の書き込み(本文)とスレタイから、同じURLが出た「別のスレ」を数える。閾値以上なら true。
// 以前は KV に記録していたが、書き込みのたびに KV の書き込みが発生して無料枠を圧迫したため D1 で数える。
let _postIdxReady = false;
async function ensurePostIdx(env) {
  if (_postIdxReady) return;
  try {
    await env.DB.batch([
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_posts_created ON board_posts(created)"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_posts_iph ON board_posts(ip_hash, created)"),
    ]);
  } catch (e) {}
  _postIdxReady = true;
}
async function urlSpamBlocked(env, tokens, tid) {
  await ensurePostIdx(env);
  const cut = Date.now() - URL_WINDOW_MS;
  for (const tok of tokens) {
    const like = "%" + likeEsc(tok.slice(tok.indexOf(":") + 1)) + "%";
    let ids = new Set();
    try {
      const [a, b] = await Promise.all([
        // DISTINCT の + も同じ理由(無いと直近10分ではなく全レスを読む)
        env.DB.prepare("SELECT DISTINCT +thread_id AS t FROM board_posts WHERE created>=?1 AND thread_id<>?3 AND body LIKE ?2 ESCAPE '\\' LIMIT 10").bind(cut, like, tid).all(),
        env.DB.prepare("SELECT id AS t FROM board_threads WHERE created>=?1 AND id<>?3 AND title LIKE ?2 ESCAPE '\\' LIMIT 10").bind(cut, like, tid).all(),
      ]);
      ids = new Set([...(a.results || []), ...(b.results || [])].map((r) => r.t));
    } catch (e) {}
    if (ids.size >= URL_MAX_THREADS) return true;
  }
  return false;
}
// 手動管理のNGネーム・リスト(部分一致)。IPローテーション荒らしはIPが変わっても名前が同じことが多く、
// 名前で弾くのが最も確実。ここに登録した文字列を名前に含む投稿は拒否＆自動ban。追加はこの配列に足すだけ。
const NG_NAMES = ["69のカルシウム"];
// 名前欄が荒らしサイン(URL / 「荒らし」/ NGネーム / 私用領域文字 を含む)なら自動banの対象
function nameBannable(name) {
  const s = String(name || "");
  if (/https?:\/\//i.test(s) || s.indexOf("荒らし") !== -1) return true;
  // 私用領域(PUA U+E000–U+F8FF)文字を含む名前は、偽装名(例: 「69のカルシウム」風にU+F8F0等で作った名前)が大半。
  // 正規ユーザーはまず使わないため強いシグナルとしてブロックする。
  if (/[-]/.test(s)) return true;
  for (const ng of NG_NAMES) { if (ng && s.indexOf(ng) !== -1) return true; }
  return false;
}
// 連投フラッド検知(ID/名前非依存)。本文が空白除去で30文字以上かつ「文字種が2以下」の
// 単一文字/絵文字の壁(例: ⬜️の連打)は荒らしとみなして拒否する。誤爆を避けるため種類3以上は通す。
function floodBody(body) {
  const s = String(body || "").replace(/\s+/g, "");
  if (s.length < 30) return false;
  return new Set(Array.from(s)).size <= 2;
}
async function autoBanIp(env, iph, days) {   // IPを自動ban(既定3日で自動失効)。metadata は ban一覧(管理者)用
  const meta = { metadata: { t: Date.now(), d: days, r: "auto" } };
  try { await env.PBERS_KV.put("bban:" + iph, "1", days > 0 ? { expirationTtl: days * 86400, ...meta } : meta); } catch (e) {}
}
async function urlSpamRecord(env, tokens, tid) {   // このスレでのURL出現を記録(TTL付き)
  const now = Date.now();
  for (const tok of tokens) {
    const key = await urlSpamKey(tok);
    let list;
    try { list = JSON.parse((await env.PBERS_KV.get(key)) || "[]"); } catch (e) { list = []; }
    list = list.filter((e) => now - (e.t || 0) < URL_WINDOW_MS);
    if (!list.some((e) => e.tid === tid)) list.push({ t: now, tid: tid });
    try { await env.PBERS_KV.put(key, JSON.stringify(list.slice(-40)), { expirationTtl: Math.ceil(URL_WINDOW_MS / 1000) + 60 }); } catch (e) {}
  }
}
// この回線(ip_hash)の最後のレス/スレ立てから seconds 秒たっていなければ false。KV を使わない連投制限
async function recentlyPosted(env, iph, table, seconds) {
  await ensurePostIdx(env);
  try {
    const r = await env.DB.prepare("SELECT MAX(created) AS t FROM " + (table === "threads" ? "board_threads" : "board_posts") + " WHERE ip_hash=?1").bind(iph).first();
    return !!(r && r.t && Date.now() - r.t < seconds * 1000);
  } catch (e) { return false; }
}
async function rateLimit(req, env, tag, seconds) {
  // KVのexpirationTTLは最低60秒。15秒等の短い制限も出せるよう「最終投稿時刻」を保存して経過で判定。
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  const key = "rl:" + tag + ":" + (await sha(ip));
  const prev = await env.PBERS_KV.get(key);
  const now = Date.now();
  if (prev && now - parseInt(prev, 10) < seconds * 1000) return false;
  await env.PBERS_KV.put(key, String(now), { expirationTtl: Math.max(60, seconds) });
  return true;
}

const THREAD_ORDER = { bump: "bumped DESC", new: "created DESC", posts: "posts DESC, bumped DESC" };
async function threadList(url, req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const board = "general";
  // 軽量モード(D1の読み取り行数対策): 全スレ一覧は1回で約450行×3を読むため、
  // トップの新着欄(?limit=5)やタブの新着バッジ(?ids=自分のスレ)ではサブクエリ無しで必要分だけ読む。
  const ids = (url.searchParams.get("ids") || "").split(",").map((x) => parseInt(x, 10)).filter((x) => x > 0).slice(0, 50);
  const lim = parseInt(url.searchParams.get("limit"), 10);
  if (ids.length) {
    const ph = ids.map((_, i) => "?" + (i + 1)).join(",");
    const { results } = await env.DB.prepare("SELECT id,title,created,bumped,posts FROM board_threads WHERE id IN (" + ph + ") AND hidden=0").bind(...ids).all();
    return json({ public: g.pub, admin: g.admin, sort: "bump", threads: results || [] });
  }
  if (lim > 0 && lim <= 50) {
    // ?srv=pb(旧 ?tag=-zatsudan): そのサーバーのスレだけ(トップの新着欄から雑談サーバーを外す)
    const sw = srvSql(srvParam(url), "tag");
    const exSql = sw ? " AND " + sw : "";
    if (exSql) { try { await ensureTags(env); } catch (e) {} }
    const { results } = await env.DB.prepare("SELECT id,title,created,bumped,posts FROM board_threads WHERE board=?1 AND hidden=0" + exSql + " ORDER BY bumped DESC LIMIT ?2").bind(board, lim).all();
    return json({ public: g.pub, admin: g.admin, sort: "bump", threads: results || [] });
  }
  const sort = url.searchParams.get("sort");
  if (url.searchParams.has("page")) return threadPage(url, env, g, board, sort);   // ページ単位(50件)で読む
  const hot = sort === "hot";                              // 勢い順(今伸びてるスレ)はJS側で算出
  const order = hot ? THREAD_ORDER.bump : (THREAD_ORDER[sort] || THREAD_ORDER.bump);   // 未知の値は最終レス順にフォールバック
  try { await ensureTags(env); } catch (e) {}              // タグ表(無ければ作成)。サブクエリの参照先を保証
  // admin = 1レス目(=スレ主)が管理人投稿か。スキーマ変更不要で board_posts から導出。tag = 種別(無ければpb扱い)
  try { await ensureLocks(env); } catch (e) {}
  const adminSel = ",(SELECT p.admin FROM board_posts p WHERE p.thread_id=t.id AND p.no=1) AS admin,COALESCE(t.tag,'pb') AS tag," +
    "(SELECT 1 FROM board_locks l WHERE l.thread_id=t.id) AS locked";
  const sql = g.admin
    ? "SELECT t.id,t.title,t.created,t.bumped,t.posts,t.hidden" + adminSel + " FROM board_threads t WHERE t.board=?1 ORDER BY " + order + " LIMIT 1000"
    : "SELECT t.id,t.title,t.created,t.bumped,t.posts,t.hidden" + adminSel + " FROM board_threads t WHERE t.board=?1 AND t.hidden=0 ORDER BY " + order + " LIMIT 1000";
  const { results } = await env.DB.prepare(sql).bind(board).all();
  let rows = results || [];
  let outSort = THREAD_ORDER[sort] ? sort : "bump";
  if (hot) {
    const now = Date.now();
    rows = rows.map((r) => {                                // 勢い ≒ 1日あたりのレス数(経過時間+2hで新スレの過大評価を抑制)
      const ageH = Math.max(0, now - (r.created || now)) / 3600000;
      const mo = (r.posts || 1) * 24 / (ageH + 2);
      return Object.assign({}, r, { hot: Math.round(mo * 10) / 10 });
    }).sort((a, b) => b.hot - a.hot);
    outSort = "hot";
  }
  return json({ public: g.pub, admin: g.admin, sort: outSort, threads: rows });
}
/* ---- チャンネルの新着件数: GET /api/board/chans ----
 * 直近7日に動いたスレの [id, 最終レス時刻, レス数, タグ, 作成時刻] を返す。件数の計算(前回見た時点との差)は画面側。
 * board_threads だけ読む(レス本文は読まない)。同じ isolate では2分使い回す(印の反映が最大2分遅れるだけ)。 */
let _chMem = null;
async function chanActivity(req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const hdr = { "Content-Type": "application/json", "Cache-Control": "public, max-age=30", ...CORS };
  if (_chMem && Date.now() - _chMem.t < 120000) return new Response(_chMem.s, { headers: hdr });
  try { await ensureTags(env); } catch (e) {}
  await ensureThreadIdx(env);
  const now = Date.now();
  const { results } = await env.DB.prepare(
    "SELECT t.id,t.bumped,t.posts,t.created,t.tag" +
    " FROM board_threads t WHERE t.board='general' AND t.hidden=0 AND t.bumped > ?1 ORDER BY t.bumped DESC LIMIT 500").bind(now - 7 * 86400000).all();
  const th = (results || []).map((r) => [r.id, r.bumped, r.posts || 0, r.tag || "pb", r.created || 0]);
  const s = JSON.stringify({ ok: true, now, th });
  _chMem = { t: now, s };
  return new Response(s, { headers: hdr });
}
// スレ一覧をページ単位で返す(?page=0,1,..&sort=&tag=)。全スレを毎回読むとD1の読み取り行数が膨らむため、
// 内側で並べ替え+LIMIT/OFFSETして1ページ分(+次ページ有無判定の1件)に絞ってから、外側でadmin/tagのサブクエリを付ける。
const THREAD_PER_PAGE = 50;
let _thIdxReady = false;
async function ensureThreadIdx(env) {   // 並べ替え用インデックス(初回のみ。既存なら何もしない)
  if (_thIdxReady) return;
  try {
    await env.DB.batch([
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_threads ON board_threads(board, bumped)"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_threads_created ON board_threads(board, created)"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_threads_posts ON board_threads(board, posts)"),
    ]);
  } catch (e) {}
  _thIdxReady = true;
}
// 勢い順・レス数順は全スレを読んで並べ替えるので重い(1回 約700〜900行)。一般向けは30秒使い回す。新着順・新しい順は索引で軽く、すぐ反映したいので毎回読む
const _thPageMem = new Map();
async function threadPage(url, env, g, board, sort) {
  const ckey = (!g.admin && (sort === "hot" || sort === "posts")) ? [board, sort, url.searchParams.get("tag") || "", url.searchParams.get("srv") || "", url.searchParams.get("page") || "0"].join("|") : "";
  if (ckey) {
    const hit = _thPageMem.get(ckey);
    if (hit && Date.now() - hit.t < 30000) return new Response(hit.s, { headers: { "Content-Type": "application/json", ...CORS } });
  }
  const res = await threadPage0(url, env, g, board, sort);
  if (ckey && res.status === 200) {
    const s = await res.clone().text();
    if (_thPageMem.size > 80) _thPageMem.clear();
    _thPageMem.set(ckey, { t: Date.now(), s });
  }
  return res;
}
async function threadPage0(url, env, g, board, sort) {
  try { await ensureTags(env); } catch (e) {}
  try { await ensureLocks(env); } catch (e) {}
  await ensureThreadIdx(env);
  const page = Math.min(Math.max(parseInt(url.searchParams.get("page"), 10) || 0, 0), 100);
  const tag = url.searchParams.get("tag") || "";
  const hot = sort === "hot";
  const now = Date.now();
  const s = hot ? "hot" : (THREAD_ORDER[sort] ? sort : "bump");
  const order = hot ? "hot DESC" : THREAD_ORDER[s];
  const where = ["t.board=?1"], binds = [board];
  if (!g.admin) where.push("t.hidden=0");
  if (TAG_SET.has(tag)) { binds.push(tag); where.push("t.tag=?" + binds.length); }   // 1チャンネル(索引 board,tag,bumped で必要分だけ読む)
  else {   // ?srv=pb|z: サーバー内のすべてのチャンネル(旧 ?tag=-zatsudan は srv=pb)
    const sw = srvSql(srvParam(url), "t.tag");
    if (sw) where.push(sw);
  }
  binds.push(now); const nowP = "?" + binds.length;
  binds.push(THREAD_PER_PAGE + 1); const limP = "?" + binds.length;
  binds.push(page * THREAD_PER_PAGE); const offP = "?" + binds.length;
  // 勢い ≒ 1日あたりのレス数(経過時間+2hで新スレの過大評価を抑制)。旧JS算出と同じ式
  const inner = "SELECT t.id,t.title,t.created,t.bumped,t.posts,t.hidden,COALESCE(t.tag,'pb') AS tag," +
    "ROUND(t.posts*24.0/(MAX(0," + nowP + "-t.created)/3600000.0+2),1) AS hot" +
    " FROM board_threads t WHERE " + where.join(" AND ") + " ORDER BY " + order + " LIMIT " + limP + " OFFSET " + offP;
  const sql = "SELECT x.*,(SELECT p.admin FROM board_posts p WHERE p.thread_id=x.id AND p.no=1) AS admin," +
    "(SELECT 1 FROM board_locks l WHERE l.thread_id=x.id) AS locked" +
    " FROM (" + inner + ") x ORDER BY " + order.replace(/(^|, )(\w)/g, "$1x.$2");
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  const rows = results || [];
  const more = rows.length > THREAD_PER_PAGE;
  return json({ public: g.pub, admin: g.admin, sort: s, paged: true, page, more, threads: rows.slice(0, THREAD_PER_PAGE) });
}
async function boardSearch(url, req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  if (!q) return json({ public: g.pub, admin: g.admin, q: "", threads: [] });
  // 同じ言葉の検索は3分間使い回す(isolate内)。新しい書き込みの反映は最大3分遅れる
  const ck = (g.admin ? "a|" : "p|") + q;
  const hit = _srchMem.get(ck);
  if (hit && Date.now() - hit.t < 180000) return new Response(hit.s, { headers: { "Content-Type": "application/json", ...CORS } });
  try { await ensureTags(env); } catch (e) {}   // t.tag 列を保証
  const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";   // LIKEワイルドカードをエスケープ
  const hidT = g.admin ? "" : " AND t.hidden=0", hidP = g.admin ? "" : " AND p.hidden=0";
  const sel = "SELECT t.id,t.title,t.posts,t.bumped,t.hidden,t.tag,(SELECT pa.admin FROM board_posts pa WHERE pa.thread_id=t.id AND pa.no=1) AS admin";
  // 本文はスレタイ全部 + 直近7日の書き込みから探す(全レスを読まない。D1の読み取り行数対策。14日だと1回 約9,000行で、1日の上限の2割を使っていた)
  // 30日だと1回で約1万〜1.7万行を読んでいた(掲示板が伸びて範囲内の書き込みが急増)
  // 1) 直近30日のレスから一致を1回で集める(スレごとに最初に一致したレス番号) 2) スレを引く 3) 抜粋は一致したレスだけ読む
  const SEARCH_DAYS = 7, since = Date.now() - SEARCH_DAYS * 86400000;
  // GROUP BY の + は索引の選び間違いを防ぐ印: 無いと thread_id の索引で全レスを読んでしまい、日数を絞る意味がなくなる
  const { results: hitP } = await env.DB.prepare(
    "SELECT p.thread_id AS t, MIN(p.no) AS no FROM board_posts p WHERE p.created>=?1" + hidP + " AND p.body LIKE ?2 ESCAPE '\\' GROUP BY +p.thread_id LIMIT 500")
    .bind(since, like).all();
  const firstNo = {}; (hitP || []).forEach((r) => { firstNo[r.t] = r.no; });
  const { results } = await env.DB.prepare(sel + " FROM board_threads t WHERE t.board='general'" + hidT +
    " AND (t.title LIKE ?1 ESCAPE '\\' OR t.id IN (SELECT value FROM json_each(?2))) ORDER BY t.bumped DESC LIMIT 50")
    .bind(like, JSON.stringify(Object.keys(firstNo).map(Number))).all();
  const rows = results || [];
  const pairs = rows.filter((r) => firstNo[r.id] != null).map((r) => [r.id, firstNo[r.id]]);
  if (pairs.length) {
    const { results: sn } = await env.DB.prepare(
      "SELECT p.thread_id AS t, p.body FROM json_each(?1) j JOIN board_posts p ON p.thread_id=json_extract(j.value,'$[0]') AND p.no=json_extract(j.value,'$[1]')")
      .bind(JSON.stringify(pairs)).all();
    const sm = {}; (sn || []).forEach((r) => { sm[r.t] = r.body; });
    rows.forEach((r) => { if (sm[r.id] != null) r.snippet = sm[r.id]; });
  }
  const s = JSON.stringify({ public: g.pub, admin: g.admin, q: q, recent: true, days: SEARCH_DAYS, threads: rows });
  if (_srchMem.size > 60) _srchMem.clear();
  _srchMem.set(ck, { t: Date.now(), s });
  return new Response(s, { headers: { "Content-Type": "application/json", ...CORS } });
}
const _srchMem = new Map();
/* ---- 1000レスで次スレ(5ch式) ----
 * 1000番のレスが付いたら、そのスレは書き込み終了。同じタグで「タイトル PartN」を自動で立て、
 * 旧スレの1001番と新スレの1番に相互リンクを置く。旧スレ→次スレの対応は board_next に持つ。 */
const THREAD_MAX = 1000;
let _nextReady = false;
async function ensureNext(env) {
  if (_nextReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_next(thread_id INTEGER PRIMARY KEY, next_id INTEGER NOT NULL)").run();
  _nextReady = true;
}
async function nextOf(env, tid) {
  try { await ensureNext(env); const r = await env.DB.prepare("SELECT next_id FROM board_next WHERE thread_id=?1").bind(tid).first(); return r ? r.next_id : null; } catch (e) { return null; }
}
function nextTitle(t) {   // 「〜 Part3」→「〜 Part4」、番号なし→「〜 Part2」(60字に収める)
  const m = String(t).match(/^(.*?)\s*(?:Part|part|PART|その)\s*(\d+)\s*$/);
  const base = m ? m[1] : String(t), suf = " Part" + (m ? parseInt(m[2], 10) + 1 : 2);
  return base.slice(0, 60 - suf.length) + suf;
}
async function rollOver(env, tid, now) {
  await ensureNext(env);
  const old = await nextOf(env, tid); if (old) return old;
  const th = await env.DB.prepare("SELECT title FROM board_threads WHERE id=?1").bind(tid).first();
  const tagRow = await env.DB.prepare("SELECT tag FROM board_tags WHERE thread_id=?1").bind(tid).first().catch(() => null);
  await ensureTags(env);
  const r = await env.DB.prepare(
    "INSERT INTO board_threads(board,title,created,bumped,posts,ip_hash,hidden,tag) VALUES('general',?1,?2,?2,1,'system',0,?3)")
    .bind(nextTitle(th ? th.title : "スレ"), now, (tagRow && tagRow.tag) || "pb").run();
  const nid = r.meta.last_row_id;
  const sys = "INSERT INTO board_posts(thread_id,no,name,body,uid,created,ip_hash,hidden,admin,ip,ua) VALUES(?1,?2,'PBers',?3,'',?4,'system',0,1,'','')";
  await ensureTags(env);
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO board_next(thread_id,next_id) VALUES(?1,?2)").bind(tid, nid),
    env.DB.prepare(sys).bind(nid, 1, "前スレが1000レスに達したので、次スレを立てました。\n前スレ: " + SITE + "/board/?t=" + tid, now),
    env.DB.prepare(sys).bind(tid, THREAD_MAX + 1, "このスレッドは1000レスに達したので、これ以上書き込めません。\n次スレ: " + SITE + "/board/?t=" + nid, now + 1),
    env.DB.prepare("UPDATE board_threads SET posts=?2 WHERE id=?1").bind(tid, THREAD_MAX + 1),
    env.DB.prepare("INSERT OR REPLACE INTO board_tags(thread_id,tag) VALUES(?1,?2)").bind(nid, (tagRow && tagRow.tag) || "pb"),
  ]);
  return nid;
}
async function threadShow(url, req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const id = parseInt(url.searchParams.get("id"), 10);
  if (!id) return json({ error: "bad_id" }, 400);
  const th = await env.DB.prepare("SELECT id,title,created,bumped,posts,hidden FROM board_threads WHERE id=?1").bind(id).first();
  if (!th || (th.hidden && !g.admin)) return json({ error: "not_found" }, 404);
  const sql = g.admin
    ? "SELECT no,name,body,uid,created,hidden,admin FROM board_posts WHERE thread_id=?1 ORDER BY no ASC LIMIT 1001"
    : "SELECT no,name,body,uid,created,hidden,admin FROM board_posts WHERE thread_id=?1 AND hidden=0 ORDER BY no ASC LIMIT 1001";
  // レス・タグ・アンケートを並列取得(D1往復の待ち時間を短縮)
  const [postsRes, tagRes, poll, sheet, locked, eds] = await Promise.all([
    env.DB.prepare(sql).bind(id).all(),
    env.DB.prepare("SELECT tag FROM board_tags WHERE thread_id=?1").bind(id).first().catch(() => null),
    pollFor(req, env, id, g.admin),
    sheetFor(env, id),
    isLocked(env, id),
    editsOf(env, id, 0),
  ]);
  const full = th.posts >= THREAD_MAX;
  const next = full ? await nextOf(env, id) : null;
  return json({ public: g.pub, admin: g.admin, thread: th, tag: tagRes ? tagRes.tag : null, posts: markEdited((postsRes && postsRes.results) || [], eds), poll: poll, sheet: sheet, locked: locked, full: full, next: next });
}
/* ---- スレを開いている間の自動更新 ----
 * GET /api/board/new?id=スレ&after=手元の最後のレス番号 → それより後のレスだけ返す(全部は読み直さない。1回2〜3行)。
 * 次に聞きに来るまでの秒数(wait)もここで決める: 盛り上がっているスレは短く、静かなスレは長く。
 * アクセスが増えすぎたら LIVE の秒数を増やすだけで、開いている画面にもすぐ効く。 */
const LIVE = {
  hot: 10,        // 直近10分に5レス以上(1時間30件のペース)
  warm: 20,       // 10分以内に書き込みあり
  calm: 30,       // 1時間以内に書き込みあり
  idle: 60,       // それより静か
  max: 100,       // 1回で返す数(残りは次の回で)
  settleMs: 1500, // 同時投稿で番号が前後しても取りこぼさないよう、書き込まれた直後のレスは次の回に回す
};
async function threadNew(url, req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const id = parseInt(url.searchParams.get("id"), 10), after = Math.max(0, parseInt(url.searchParams.get("after"), 10) || 0);
  if (!id) return json({ error: "bad_id" }, 400);
  const th = await env.DB.prepare("SELECT posts,bumped,hidden,(SELECT created FROM board_posts WHERE thread_id=?1 AND no=board_threads.posts-4) AS c5 FROM board_threads WHERE id=?1").bind(id).first();
  if (!th || (th.hidden && !g.admin)) return json({ error: "not_found" }, 404);
  const now = Date.now();
  let posts = [];
  if (th.posts > after) {
    const { results } = await env.DB.prepare("SELECT no,name,body,uid,created,hidden,admin FROM board_posts WHERE thread_id=?1 AND no>?2" + (g.admin ? "" : " AND hidden=0") + " AND +created<=?3 ORDER BY no ASC LIMIT ?4")   // +created = 時刻の索引を使わせない(スレ番号の索引で読む)
      .bind(id, after, now - LIVE.settleMs, LIVE.max).all();
    posts = results || [];
    if (posts.length) markEdited(posts, await editsOf(env, id, after));
  }
  const ago = now - th.bumped, more = posts.length >= LIVE.max || ago < LIVE.settleMs;   // まだ渡していないレスがある
  const full = th.posts >= THREAD_MAX && !more;
  const wait = more ? 2 : th.c5 && now - th.c5 < 600e3 ? LIVE.hot : ago < 600e3 ? LIVE.warm : ago < 3600e3 ? LIVE.calm : LIVE.idle;
  return json({ posts, n: th.posts, wait, full, next: full ? await nextOf(env, id) : null });
}
async function threadCreate(req, env, ctx) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const title = clean(b.title, 60);
  const body = clean(b.body, 2000);
  if (!title) return json({ error: "no_title" }, 400);
  if (!body) return json({ error: "empty" }, 400);
  const nm = await namePolicy(b.name, env, g.admin);
  if (nm.err) return json({ error: nm.err, owner: nm.owner }, 403);
  const name = nm.name;
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  let pass;   // 今回確認に通った人へ渡す通行証(次から24時間は確認なし)
  var spamToks = urlTokens(title + " " + body);   // タイトルも対象(荒らしはタイトルにURLを入れる)
  if (!g.admin) {
    if (nameBannable(name)) { await autoBanIp(env, await sha(ip + "|" + (env.SALT || "pbers")), 3); return json({ error: "banned" }, 403); }
    if (floodBody(body) || floodBody(title)) return json({ error: "flood" }, 429);   // 単一文字/絵文字の連投壁を拒否
    if (env.TURNSTILE_SECRET && !(await tsPassOk(b.pass, ip, env))) {   // 24時間以内に同じ回線で確認済みなら省く
      if (!(await verifyTurnstile(b.token, ip, env))) return json({ error: "captcha" }, 400);
      pass = await tsPassNew(ip, env);
    }
    if (spamToks.length && await urlSpamBlocked(env, spamToks, 0)) return json({ error: "url_spam" }, 429);
    if (await recentlyPosted(env, await sha(ip + "|" + (env.SALT || "pbers")), "threads", 60)) return json({ error: "too_fast", pass }, 429);
  }
  const iph = await sha(ip + "|" + (env.SALT || "pbers"));
  const uid = (await sha(ip + "|" + ymdJST() + "|" + (env.SALT || "pbers"))).slice(0, 6);
  const ua = (req.headers.get("User-Agent") || "").slice(0, 300);   // 開示請求用(内部保存のみ・公開しない)
  const now = Date.now();
  var tag = userTag(TAG_SET.has(b.tag) ? b.tag : "pb", g.admin);   // 種別タグ(PB主・未指定はpb)
  try { await ensureTags(env); } catch (e) {}
  const r = await env.DB.prepare(
    "INSERT INTO board_threads(board,title,created,bumped,posts,ip_hash,hidden,tag) VALUES('general',?1,?2,?2,1,?3,0,?4)")
    .bind(title, now, iph, tag).run();
  const tid = r.meta.last_row_id;
  await env.DB.prepare(
    "INSERT INTO board_posts(thread_id,no,name,body,uid,created,ip_hash,hidden,admin,ip,ua) VALUES(?1,1,?2,?3,?4,?5,?6,0,?7,?8,?9)")
    .bind(tid, name, body, uid, now, iph, g.admin ? 1 : 0, ip, ua).run();
  try { await env.DB.prepare("INSERT OR REPLACE INTO board_tags(thread_id,tag) VALUES(?1,?2)").bind(tid, tag).run(); } catch (e) {}
  if (b.poll) { try { await createPoll(env, tid, b.poll, now); } catch (e) {} }   // スレ主のアンケート添付(任意)
  if (b.sheet) { try { await createSheet(env, tid, b.sheet, now); } catch (e) {} }  // スレ主の表添付(任意)
  await imgMarkPosted(env, body);
  if (DC_ON) dcLater(ctx, env, () => dcEnsureThread(env, tid));   // Discordのフォーラムにも投稿
  return json({ ok: true, id: tid, pass, del: await delkeyFor(env, tid, 1, now) });    // del=OP(1レス目)の自己削除キー
}
// ---- アンケート(投票) ----
// スレ主が作成時にOPへ1つ添付できる。質問+選択肢(最大10)、複数回答許可、結果を投票前に見せる/隠す、期間最大7日。
// 票は入れ直し不可(IPハッシュで1回)。合計投票数は常に公開。テーブルは初回書込時に自動作成。
let _pollsReady = false;   // DDLは1回だけ(isolate単位)
async function ensurePolls(env) {
  if (_pollsReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_polls(thread_id INTEGER PRIMARY KEY, question TEXT NOT NULL, options TEXT NOT NULL, multi INTEGER DEFAULT 0, hide INTEGER DEFAULT 0, created INTEGER NOT NULL, closes INTEGER NOT NULL, counts TEXT NOT NULL, votes INTEGER DEFAULT 0)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_poll_votes(thread_id INTEGER NOT NULL, voter TEXT NOT NULL, choices TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(thread_id, voter))").run();
  _pollsReady = true;
}
async function createPoll(env, tid, p, now) {
  if (!p || typeof p !== "object") return;
  const question = clean(p.question, 140);
  let options = Array.isArray(p.options) ? p.options.map((o) => clean(o, 60)).filter(Boolean).slice(0, 10) : [];
  if (!question || options.length < 2) return;               // 質問と2択以上が無ければアンケート無し
  const multi = p.multi ? 1 : 0, hide = p.hide ? 1 : 0;
  let days = parseInt(p.days, 10); if (!Number.isInteger(days) || days < 1) days = 7; if (days > 7) days = 7;
  const closes = now + days * 86400000;
  await ensurePolls(env);
  await env.DB.prepare("INSERT INTO board_polls(thread_id,question,options,multi,hide,created,closes,counts,votes) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0)")
    .bind(tid, question, JSON.stringify(options), multi, hide, now, closes, JSON.stringify(options.map(() => 0))).run();
}

/* ---- 表(スプレッドシート風)をスレッドに添付 ---- *
 * board_ 接頭辞(dopatterとのD1共有衝突回避)。色は固定16色パレットのindex(0-15)のみ保存し、
 * 任意のCSS色文字列は受け取らない(CSSインジェクション防止)。セル文字は保存時に長さ制限・描画時にエスケープ。 */
const SHEET_MAX_COLS = 8, SHEET_MAX_ROWS = 12, SHEET_CELL_MAX = 50;
let _sheetsReady = false;
async function ensureSheets(env) {
  if (_sheetsReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_sheets(thread_id INTEGER PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL)").run();
  _sheetsReady = true;
}
async function createSheet(env, tid, t, now) {
  if (!t || typeof t !== "object") return;
  let rows = parseInt(t.rows, 10), cols = parseInt(t.cols, 10);
  if (!(rows >= 1) || !(cols >= 1)) return;
  rows = Math.min(rows, SHEET_MAX_ROWS); cols = Math.min(cols, SHEET_MAX_COLS);
  const grid = Array.isArray(t.grid) ? t.grid : [];
  const out = []; let hasContent = false;
  for (let r = 0; r < rows; r++) {
    const row = Array.isArray(grid[r]) ? grid[r] : [];
    const orow = [];
    for (let c = 0; c < cols; c++) {
      const cell = (row[c] && typeof row[c] === "object") ? row[c] : {};
      const v = clean(cell.v, SHEET_CELL_MAX);
      let col = parseInt(cell.c, 10); if (!(col >= 0 && col <= 15)) col = -1;   // 0-15のみ。範囲外は色なし
      if (v) hasContent = true;
      orow.push({ v: v, c: col });
    }
    out.push(orow);
  }
  if (!hasContent) return;   // 中身が空の表は作らない
  await ensureSheets(env);
  await env.DB.prepare("INSERT INTO board_sheets(thread_id,data,created) VALUES(?1,?2,?3)")
    .bind(tid, JSON.stringify({ rows: rows, cols: cols, grid: out }), now).run();
}
async function sheetFor(env, tid) {   // threadShow用: 無ければnull、壊れていてもnull
  try {
    const row = await env.DB.prepare("SELECT data FROM board_sheets WHERE thread_id=?1").bind(tid).first();
    return row && row.data ? JSON.parse(row.data) : null;
  } catch (e) { return null; }
}
async function pollFor(req, env, tid, admin) {
  // threadShow用: アンケートの表示状態を組み立てる。テーブル未作成でも安全にnull。
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  const voter = await sha(ip + "|poll|" + (env.SALT || "pbers"));
  let poll = null, mine = null;
  try {   // アンケート本体と自分の投票を並列取得(テーブル未作成なら例外→null)
    [poll, mine] = await Promise.all([
      env.DB.prepare("SELECT * FROM board_polls WHERE thread_id=?1").bind(tid).first(),
      env.DB.prepare("SELECT choices FROM board_poll_votes WHERE thread_id=?1 AND voter=?2").bind(tid, voter).first(),
    ]);
  } catch (e) { return null; }
  if (!poll) return null;
  const voted = !!mine, closed = Date.now() >= poll.closes;
  const reveal = !poll.hide || voted || closed || admin;     // 結果を見せてよいか(合計数は常に見せる)
  let options = [], counts = [], myChoices = null;
  try { options = JSON.parse(poll.options); } catch (e) {}
  try { counts = JSON.parse(poll.counts); } catch (e) {}
  if (voted) { try { myChoices = JSON.parse(mine.choices); } catch (e) {} }
  return {
    question: poll.question, options: options, multi: !!poll.multi, hide: !!poll.hide,
    closes: poll.closes, closed: closed, votes: poll.votes || 0,
    voted: voted, myChoices: myChoices, counts: reveal ? counts : null,
  };
}
// ---- PBers参院選 ----
// 途中経過は返さない。締切の後(または管理者)だけ得票を返す。二重投票は voter の主キーで防ぐ。テーブルは初回の投票で作る
const SENKYO_ON = false;   // 一旦取り下げ中。投票を受け付けない。入っている票は消さない
const SENKYO = {
  closes: Date.parse("2026-11-14T00:00:00+09:00"),   // 11月13日いっぱいまで
  removed: ["UCVYMXYU6j0M5Gj1xwywKDyg", "UCRCQ3G1d0DM2krO-Fx5LOuQ", "UCGo_IzKD2-TooYrTGFt2fDA", "UCa-Pej_sn8Uw_mwXLKZiuIg", "UCYmJ2rqzqNtXBm-gn438zGw", "UCxKNMaOOdi32HNUFTOCw-8w", "UCfJp9c3kSkIjYFevd2G1RKg"],   // 候補者から外れた人。この人に入った票は数えず、入れた人はもう一度投票できる
  cands: { "UC6BwO1hK3hHd-Hr43jokcyg": "w", "UC2fMWFGgy-ENfkqlK0CUwrg": "e", "UCXCVbJCSF4FLP_TfojbkvUA": "e", "UCXn5jlX_q9OtdFqDgC7fj8Q": "e", "UCkjdTrE4hiJ4qNOV7NPGSSw": "w", "UC_qD8VahU0Fr3q1SKg6kYtg": "w", "UCnZNY63Txhu4ot3l2lbicOA": "w", "UC1swbrz9S2VKVABS673ACgQ": "w", "UC3N1ZsVd8KkOmSryri0AesA": "w", "UCZ-zUkkdNTYAYDgkDyeb_hA": "w" },
};
function senkyoCloses(env) { return Number(env.SENKYO_CLOSES) || SENKYO.closes; }
const SENKYO_LIST = SENKYO.removed.map((id) => "'" + id + "'").join(",");
const SENKYO_VALID = "cand NOT IN (" + SENKYO_LIST + ") AND pcand NOT IN (" + SENKYO_LIST + ")";
async function senkyoVoter(req, env) {
  return await sha((req.headers.get("CF-Connecting-IP") || "0") + "|senkyo|" + (env.SALT || "pbers"));
}
async function senkyoStatus(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const closes = senkyoCloses(env), open = Date.now() < closes, out = { closes, open, voted: false, revote: false, results: null };
  const canSee = !open && isAdmin(req, env);   // 結果は締切後も管理者だけが見られる
  const voter = await senkyoVoter(req, env);
  try {
    const mine = await env.DB.prepare("SELECT cand, pcand FROM senkyo_votes WHERE voter=?1").bind(voter).first();
    out.voted = !!mine && !SENKYO.removed.includes(mine.cand) && !SENKYO.removed.includes(mine.pcand);
    out.revote = !!mine && !out.voted;
    if (canSee) {
      const c = await env.DB.prepare("SELECT cand, COUNT(*) AS n FROM senkyo_votes WHERE cand<>'' AND " + SENKYO_VALID + " GROUP BY cand").all();
      const p = await env.DB.prepare("SELECT party, COUNT(*) AS n FROM senkyo_votes WHERE party<>'' AND " + SENKYO_VALID + " GROUP BY party").all();
      const pc = await env.DB.prepare("SELECT pcand AS cand, COUNT(*) AS n FROM senkyo_votes WHERE pcand<>'' AND " + SENKYO_VALID + " GROUP BY pcand").all();
      const t = await env.DB.prepare("SELECT COUNT(*) AS n FROM senkyo_votes WHERE " + SENKYO_VALID).first();
      out.results = { cands: c.results || [], parties: p.results || [], pcands: pc.results || [], total: (t && t.n) || 0 };
    }
  } catch (e) {   // まだ誰も投票していない(テーブルがない)
    if (canSee) out.results = { cands: [], parties: [], pcands: [], total: 0 };
  }
  return json(out);
}
async function senkyoVote(req, env) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  if (!SENKYO_ON || Date.now() >= senkyoCloses(env)) return json({ error: "closed" }, 400);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  // 比例は非拘束名簿: 候補者名(pcand)か党名(party)のどちらか1つ。候補者の党はサイト側の集計で決まる
  const cand = String(b.cand || ""), block = String(b.block || ""), party = String(b.party || ""), pcand = String(b.pcand || "");
  // 候補者がいない選挙区(いまは中日本)は、選挙区の票なしで比例だけ入れられる
  const noCands = ["e", "c", "w"].includes(block) && !Object.values(SENKYO.cands).includes(block);
  if (cand ? SENKYO.cands[cand] !== block : !noCands) return json({ error: "bad_cand" }, 400);
  if (!!party === !!pcand) return json({ error: "bad_prop" }, 400);
  if (party && !["s", "m", "l"].includes(party)) return json({ error: "bad_party" }, 400);
  if (pcand && !SENKYO.cands[pcand]) return json({ error: "bad_pcand" }, 400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS senkyo_votes(voter TEXT PRIMARY KEY, block TEXT NOT NULL, cand TEXT NOT NULL, party TEXT NOT NULL, pcand TEXT NOT NULL, created INTEGER NOT NULL)").run();
  const voter = await senkyoVoter(req, env);
  await env.DB.prepare("DELETE FROM senkyo_votes WHERE voter=?1 AND NOT (" + SENKYO_VALID + ")").bind(voter).run();   // 候補者から外れた人への票は入れ直せる
  try {
    await env.DB.prepare("INSERT INTO senkyo_votes(voter,block,cand,party,pcand,created) VALUES(?1,?2,?3,?4,?5,?6)").bind(voter, block, cand, party, pcand, Date.now()).run();
  } catch (e) { return json({ error: "voted" }, 409); }
  return json({ ok: true });
}
// ---- PBers人気投票 ----
// 結果は誰でも見られる。票は投票から少し時間をおいて順に開票するので、投票の直後に数字が動かず、誰の票かも結びつかない。
// 二重投票は voter の主キーで防ぐ。voter はIPから作った値で、IPそのものは残さない。テーブルは初回の投票で作る。
// 候補の一覧はサイト側(assets/ninki.json)が持つ。一覧にないIDの票はサイトで数えない
const NINKI = {
  closes: Date.parse("2026-11-14T00:00:00+09:00"),   // 11月13日いっぱいまで
  max: 3,
  delayMin: 5, delayMax: 30,   // 投票から開票までの分。この間でばらつかせる
  bucketMs: 5 * 60 * 1000,       // 結果を更新する間隔
  stepMs: 15 * 60 * 1000,        // 推移グラフの1区切り
};
function ninkiCloses(env) { return Number(env.NINKI_CLOSES) || NINKI.closes; }
// IPv6 は1回線に /64(ほぼ無限のアドレス)が割り当てられ、端末が一時アドレスを作り替えたり
// 手で足したりできる。アドレス丸ごとだと同じ回線から何票も入るので、IPv6 は前半 /64 で1票にする。
// 携帯は端末ごとに別の /64 なので、他人とぶつかることはまずない。IPv4 は今まで通りアドレスそのもの。
function ninkiNet(ip) {
  ip = String(ip || "0").trim().toLowerCase();
  if (!ip.includes(":")) return ip;                                   // IPv4
  const m = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (m) return m[1];   // IPv4 を IPv6 の形で書いたもの
  const [head, tail] = ip.split("::");
  const a = head ? head.split(":") : [];
  const b = tail === undefined ? [] : (tail ? tail.split(":") : []);
  const full = tail === undefined ? a : a.concat(Array(Math.max(0, 8 - a.length - b.length)).fill("0"), b);
  return full.slice(0, 4).map((x) => (parseInt(x || "0", 16) || 0).toString(16)).join(":") + "::/64";
}
function ninkiIP(req) { return req.headers.get("CF-Connecting-IP") || "0"; }
async function ninkiVoter(req, env) {
  return await sha(ninkiNet(ninkiIP(req)) + "|ninki|" + (env.SALT || "pbers"));
}
// /64 にする前に IPv6 で入れた票は、アドレス丸ごとのハッシュで入っている。同じアドレスからの2票目はこちらで止める
async function ninkiLegacyVoter(req, env) {
  const ip = ninkiIP(req);
  return ninkiNet(ip) === ip ? null : await sha(ip + "|ninki|" + (env.SALT || "pbers"));
}
async function ninkiVoted(req, env) {
  const keys = [await ninkiVoter(req, env)], old = await ninkiLegacyVoter(req, env);
  if (old) keys.push(old);
  const q = keys.length === 1 ? "SELECT 1 AS x FROM ninki_votes WHERE voter=?1" : "SELECT 1 AS x FROM ninki_votes WHERE voter IN (?1, ?2)";
  return !!(await env.DB.prepare(q).bind(...keys).first());
}
async function ninkiStatus(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const closes = ninkiCloses(env), out = { closes, open: Date.now() < closes, voted: false };
  try {
    out.voted = await ninkiVoted(req, env);
  } catch (e) {}   // まだ誰も投票していない(テーブルがない)
  return json(out);
}
let ninkiSnap = null;   // 同じ更新回の間は集計し直さない(拠点ごとのメモリ)
let ninkiReady = false;
// D1 は読んだ行数で課金・上限がかかる。全部の票を読み直すと、更新のたび・拠点ごとに票の数×8行ほど読むことになる。
// そこで前回の集計を ninki_snap に保存し、次の回は「前回から今回までに開いた票」と「前回から今回までに入った票の数」だけを読む。
// 取りこぼしや手で消した票を直すため、NINKI_FULL_MS ごとに1回だけ全部を数え直す
const NINKI_FULL_MS = 3 * 60 * 60 * 1000;
async function ninkiPrepare(env) {
  if (ninkiReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ninki_snap(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS ninki_votes_opens ON ninki_votes(opens)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS ninki_votes_created ON ninki_votes(created)").run();
  ninkiReady = true;
}
function ninkiAdd(snap, rows, step) {   // 開いた票を集計に足す。cands と trend は {キー: 数} で持つ
  for (const r of rows) {
    snap.counted++;
    const t = Math.floor(r.opens / step) * step;
    snap.people[t] = (snap.people[t] || 0) + 1;
    for (const c of [r.c1, r.c2, r.c3]) {
      if (!c) continue;
      snap.cands[c] = (snap.cands[c] || 0) + 1;
      const k = t + "|" + c;
      snap.tc[k] = (snap.tc[k] || 0) + 1;
    }
  }
}
function ninkiPublic(snap, bucket) {   // サイトに返す形にする
  const tc = Object.keys(snap.tc).map((k) => { const i = k.indexOf("|"); return [Number(k.slice(0, i)), k.slice(i + 1), snap.tc[k]]; }).sort((a, b) => a[0] - b[0]);
  return {
    closes: snap.closes, open: snap.at < snap.closes, at: snap.at, next: snap.at + bucket, total: snap.total, counted: snap.counted,
    cands: Object.keys(snap.cands).map((c) => ({ cand: c, n: snap.cands[c] })),
    trend: { step: snap.step, cands: tc, people: Object.keys(snap.people).map(Number).sort((a, b) => a - b).map((t) => [t, snap.people[t]]) },
  };
}
async function ninkiResults(env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const bucket = Number(env.NINKI_BUCKET_MS) || NINKI.bucketMs, step = Number(env.NINKI_STEP_MS) || NINKI.stepMs, closes = ninkiCloses(env);
  const at = Math.floor(Date.now() / bucket) * bucket;
  if (ninkiSnap && ninkiSnap.at === at && ninkiSnap.closes === closes) return json(ninkiSnap);
  try {
    let table = true;
    try { await ninkiPrepare(env); } catch (e) { table = false; }   // まだ誰も投票していない(テーブルがない)
    if (!table) {
      ninkiSnap = ninkiPublic({ closes, at, step, total: 0, counted: 0, cands: {}, tc: {}, people: {} }, bucket);
      return json(ninkiSnap);
    }
    const row = await env.DB.prepare("SELECT at, body FROM ninki_snap WHERE id=1").first();
    let prev = null;
    try { prev = row ? JSON.parse(row.body) : null; } catch (e) { prev = null; }
    if (prev && prev.at === at && prev.closes === closes && prev.step === step) {   // ほかの拠点が今回の分をもう数えた
      ninkiSnap = ninkiPublic(prev, bucket);
      return json(ninkiSnap);
    }
    const full = !prev || prev.closes !== closes || prev.step !== step || prev.at > at || Math.floor(prev.at / NINKI_FULL_MS) !== Math.floor(at / NINKI_FULL_MS);
    let snap;
    if (full) {
      snap = { closes, at, step, total: 0, counted: 0, cands: {}, tc: {}, people: {} };
      const t = await env.DB.prepare("SELECT COUNT(*) AS n FROM ninki_votes WHERE created<=?1").bind(at).first();
      snap.total = (t && t.n) || 0;
      const r = await env.DB.prepare("SELECT c1, c2, c3, opens FROM ninki_votes WHERE opens<=?1").bind(at).all();
      ninkiAdd(snap, r.results || [], step);
    } else {
      snap = Object.assign({}, prev, { at, cands: Object.assign({}, prev.cands), tc: Object.assign({}, prev.tc), people: Object.assign({}, prev.people) });
      const t = await env.DB.prepare("SELECT COUNT(*) AS n FROM ninki_votes WHERE created>?1 AND created<=?2").bind(prev.at, at).first();
      snap.total += (t && t.n) || 0;
      const r = await env.DB.prepare("SELECT c1, c2, c3, opens FROM ninki_votes WHERE opens>?1 AND opens<=?2").bind(prev.at, at).all();
      ninkiAdd(snap, r.results || [], step);
    }
    await env.DB.prepare("INSERT OR REPLACE INTO ninki_snap(id, at, body) VALUES(1, ?1, ?2)").bind(at, JSON.stringify(snap)).run();
    ninkiSnap = ninkiPublic(snap, bucket);
    return json(ninkiSnap);
  } catch (e) {
    // 読めないとき(上限に達したなど)は0票を返さない。サイトは前の表示を残す
    return json({ error: "unavailable" }, 503);
  }
}
async function ninkiVote(req, env) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  if (Date.now() >= ninkiCloses(env)) return json({ error: "closed" }, 400);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const picks = Array.isArray(b.picks) ? b.picks.map(String) : [];
  if (!picks.length || picks.length > NINKI.max || new Set(picks).size !== picks.length) return json({ error: "bad_picks" }, 400);
  if (!picks.every((id) => /^UC[\w-]{22}$/.test(id))) return json({ error: "bad_picks" }, 400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ninki_votes(voter TEXT PRIMARY KEY, c1 TEXT NOT NULL, c2 TEXT NOT NULL, c3 TEXT NOT NULL, created INTEGER NOT NULL, opens INTEGER NOT NULL)").run();
  const voter = await ninkiVoter(req, env), now = Date.now();
  if (await ninkiVoted(req, env)) return json({ error: "voted" }, 409);
  const r = new Uint32Array(1); crypto.getRandomValues(r);
  const opens = now + (NINKI.delayMin + (r[0] / 2 ** 32) * (NINKI.delayMax - NINKI.delayMin)) * 60000;
  try {
    await env.DB.prepare("INSERT INTO ninki_votes(voter,c1,c2,c3,created,opens) VALUES(?1,?2,?3,?4,?5,?6)").bind(voter, picks[0], picks[1] || "", picks[2] || "", now, Math.round(opens)).run();
  } catch (e) { return json({ error: "voted" }, 409); }
  return json({ ok: true });
}
async function pollVote(req, env) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10); if (!tid) return json({ error: "bad_id" }, 400);
  let poll; try { poll = await env.DB.prepare("SELECT * FROM board_polls WHERE thread_id=?1").bind(tid).first(); } catch (e) { poll = null; }
  if (!poll) return json({ error: "no_poll" }, 404);
  if (Date.now() >= poll.closes) return json({ error: "closed" }, 400);
  let options = []; try { options = JSON.parse(poll.options); } catch (e) {}
  let choices = Array.isArray(b.choices) ? b.choices.map((x) => parseInt(x, 10)).filter((x) => Number.isInteger(x) && x >= 0 && x < options.length) : [];
  choices = [...new Set(choices)];
  if (!choices.length) return json({ error: "no_choice" }, 400);
  if (!poll.multi && choices.length !== 1) return json({ error: "single_only" }, 400);
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  const voter = await sha(ip + "|poll|" + (env.SALT || "pbers"));
  let counts = []; try { counts = JSON.parse(poll.counts); } catch (e) {}
  if (counts.length !== options.length) counts = options.map((_, i) => counts[i] || 0);
  choices.forEach((i) => { counts[i] = (counts[i] || 0) + 1; });
  const total = (poll.votes || 0) + 1, now = Date.now();
  try {
    await env.DB.batch([                                     // PRIMARY KEY(thread_id,voter) で二重投票を防止(競合時はbatch失敗)
      env.DB.prepare("INSERT INTO board_poll_votes(thread_id,voter,choices,created) VALUES(?1,?2,?3,?4)").bind(tid, voter, JSON.stringify(choices), now),
      env.DB.prepare("UPDATE board_polls SET counts=?2, votes=?3 WHERE thread_id=?1").bind(tid, JSON.stringify(counts), total),
    ]);
  } catch (e) { return json({ error: "voted" }, 409); }       // 既に投票済み
  return json({ ok: true, counts: counts, votes: total, myChoices: choices, closes: poll.closes });
}
// 管理者専用: 直近7日の書き込みを ip_hash 別に集計(24h/3日/7日)。同一人物の寡占を確認する用途。
// uidは日替りで人物識別に使えないため、安定するip_hashで束ね、参考にその人が使ったuid一覧も返す。
async function boardStats(url, req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  if (!g.admin) return json({ error: "forbidden" }, 403);
  const now = Date.now(), d1 = now - 86400000, d3 = now - 3 * 86400000, d7 = now - 7 * 86400000;
  let results = [];
  try { ({ results } = await env.DB.prepare("SELECT ip_hash, uid, created, hidden, admin FROM board_posts WHERE created >= ?1").bind(d7).all()); } catch (e) { results = []; }
  const map = {}; let t24 = 0, t3 = 0, t7 = 0;
  for (const r of (results || [])) {
    const k = r.ip_hash || "?";
    const m = map[k] || (map[k] = { c24: 0, c3: 0, c7: 0, uids: {}, last: 0, admin: 0 });
    m.c7++; t7++;
    if (r.created >= d3) { m.c3++; t3++; }
    if (r.created >= d1) { m.c24++; t24++; }
    if (r.uid) m.uids[r.uid] = 1;
    if (r.admin === 1) m.admin = 1;   // 2 は Discord の公式PBer(運営ではない)
    if (r.created > m.last) m.last = r.created;
  }
  const rows = Object.keys(map).map((k) => ({
    ip: k.slice(0, 12), c24: map[k].c24, c3: map[k].c3, c7: map[k].c7,
    uids: Object.keys(map[k].uids), last: map[k].last, admin: map[k].admin,
  })).sort((a, b) => b.c7 - a.c7 || b.c3 - a.c3);
  return json({ ok: true, now, totals: { h24: t24, d3: t3, d7: t7 }, uniq: rows.length, rows });
}
async function postCreate(req, env, ctx) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10);
  const body = clean(b.body, 2000);
  if (!tid) return json({ error: "bad_id" }, 400);
  if (!body) return json({ error: "empty" }, 400);
  const nm = await namePolicy(b.name, env, g.admin);
  if (nm.err) return json({ error: nm.err, owner: nm.owner }, 403);
  const name = nm.name;
  const th = await env.DB.prepare("SELECT id,posts,hidden FROM board_threads WHERE id=?1").bind(tid).first();
  if (!th || th.hidden) return json({ error: "not_found" }, 404);
  if (th.posts >= THREAD_MAX) return json({ error: "full", next: await nextOf(env, tid) }, 403);
  if (!g.admin && await isLocked(env, tid)) return json({ error: "locked" }, 403);
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  let pass;   // 今回確認に通った人へ渡す通行証(次から24時間は確認なし)
  var spamToks = urlTokens(body);
  if (!g.admin) {
    if (nameBannable(name)) { await autoBanIp(env, await sha(ip + "|" + (env.SALT || "pbers")), 3); return json({ error: "banned" }, 403); }
    if (floodBody(body)) return json({ error: "flood" }, 429);   // 単一文字/絵文字の連投壁を拒否
    if (env.TURNSTILE_SECRET && !(await tsPassOk(b.pass, ip, env))) {   // 24時間以内に同じ回線で確認済みなら省く
      if (!(await verifyTurnstile(b.token, ip, env))) return json({ error: "captcha" }, 400);
      pass = await tsPassNew(ip, env);
    }
    if (spamToks.length && await urlSpamBlocked(env, spamToks, tid)) return json({ error: "url_spam" }, 429);
    if (await recentlyPosted(env, await sha(ip + "|" + (env.SALT || "pbers")), "posts", 15)) return json({ error: "too_fast", pass }, 429);
  }
  const iph = await sha(ip + "|" + (env.SALT || "pbers"));
  const uid = (await sha(ip + "|" + ymdJST() + "|" + (env.SALT || "pbers"))).slice(0, 6);
  const ua = (req.headers.get("User-Agent") || "").slice(0, 300);   // 開示請求用(内部保存のみ・公開しない)
  const now = Date.now();
  // レス番号はスレの posts を1文で +1 して受け取る(読んでから書く方式だと同時投稿で同じ番号が2つできていた)
  // 1000に達していたら更新されない(同時投稿でも1000番は1人だけ)
  const up = await env.DB.prepare("UPDATE board_threads SET posts=posts+1, bumped=?2 WHERE id=?1 AND posts<?3 RETURNING posts").bind(tid, now, THREAD_MAX).first();
  if (!up) return json({ error: "full", next: await nextOf(env, tid) }, 403);
  const no = up.posts;
  await env.DB.prepare(
    "INSERT INTO board_posts(thread_id,no,name,body,uid,created,ip_hash,hidden,admin,ip,ua) VALUES(?1,?2,?3,?4,?5,?6,?7,0,?8,?9,?10)")
    .bind(tid, no, name, body, uid, now, iph, g.admin ? 1 : 0, ip, ua).run();
  await imgMarkPosted(env, body);
  let next = null;
  if (no >= THREAD_MAX) { try { next = await rollOver(env, tid, now); } catch (e) {} }   // 1000番を取った投稿が次スレを立てる
  if (DC_ON) dcLater(ctx, env, async () => { await dcReply(env, tid, no, name, body, uid); if (next) await dcEnsureThread(env, next); });   // Discordにも
  return json({ ok: true, no, next, pass, del: await delkeyFor(env, tid, no, now) });        // del=このレスの自己削除キー
}
// 自己削除: 本文だけ空にする(ソフト削除)。番号・名前・スレ構造・開示用のIP/UAは保持。
// スレのタグ変更。スレ主(1レス目の自己削除キーを持つ人)か管理者のみ。キーは投稿時に本人へだけ返している。
async function threadTag(req, env) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10);
  const tag = userTag(String(b.tag || ""), g.admin);
  if (!tid) return json({ error: "bad_id" }, 400);
  if (!TAG_SET.has(tag)) return json({ error: "bad_tag" }, 400);
  const th = await env.DB.prepare("SELECT id,hidden FROM board_threads WHERE id=?1").bind(tid).first();
  if (!th || (th.hidden && !g.admin)) return json({ error: "not_found" }, 404);
  if (!g.admin) {
    const op = await env.DB.prepare("SELECT created FROM board_posts WHERE thread_id=?1 AND no=1").bind(tid).first();
    if (!op || String(b.token || "") !== (await delkeyFor(env, tid, 1, op.created))) return json({ error: "forbidden" }, 403);
    if (!(await rateLimit(req, env, "tg", 10))) return json({ error: "too_fast" }, 429);
  }
  await ensureTags(env);
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO board_tags(thread_id,tag) VALUES(?1,?2)").bind(tid, tag),
    env.DB.prepare("UPDATE board_threads SET tag=?2 WHERE id=?1").bind(tid, tag),
  ]);
  return json({ ok: true, tag });
}
async function postDelete(req, env, ctx) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10), no = parseInt(b.no, 10);
  if (!tid || !no) return json({ error: "bad_id" }, 400);
  const p = await env.DB.prepare("SELECT no,body,created,hidden,ip_hash FROM board_posts WHERE thread_id=?1 AND no=?2").bind(tid, no).first();
  if (!p) return json({ error: "not_found" }, 404);
  if (g.admin && b.hard) {                                                       // 管理者: 行ごと完全削除(取り消し不可)
    await env.DB.prepare("DELETE FROM board_posts WHERE thread_id=?1 AND no=?2").bind(tid, no).run();
    await imgDropIn(env, [p.body].concat(await editsDrop(env, tid, no)));
    dcLater(ctx, env, () => dcRemove(env, tid, no));
    return json({ ok: true, hard: true });
  }
  if (!p.body) return json({ ok: true });                                        // 既に削除済み(冪等)
  const expected = await delkeyFor(env, tid, no, p.created);
  if (!g.admin && String(b.token || "") !== expected) return json({ error: "forbidden" }, 403);
  await env.DB.prepare("UPDATE board_posts SET body='' WHERE thread_id=?1 AND no=?2").bind(tid, no).run();
  await imgDropIn(env, [p.body].concat(await editsDrop(env, tid, no)), g.admin ? null : p.ip_hash);   // 編集前の文(履歴)も消す。                    // 他人の画像URLを貼っただけなら消さない
  dcLater(ctx, env, () => dcRemove(env, tid, no));
  return json({ ok: true });
}
/* ---- レスの編集(本人だけ・履歴は公開) ----
 * POST /api/board/edit   { thread, no, body, token }   token = 投稿時に本人へ返した自己削除キー。管理者でも他人のレスは編集できない
 * GET  /api/board/edits?thread=&no=  → 編集前の文(古い順)。at = その文を書いた時刻
 * board_edits の1行 = 書き換えられた「前の文」と、書き換えた時刻(at)・書き換えた回線(ip/ua は開示請求用・公開しない)。
 * 番号・名前・ID・投稿時刻・スレの並び順は変えない。本人が削除・管理者が完全削除したら履歴も消える。非表示のレスの履歴は出さない。 */
const EDIT_MAX = 20, EDIT_WAIT = 10;   // 1レスあたりの編集回数 / 同じ回線の編集の間隔(秒)
let _editsReady = false;
async function ensureEdits(env) {
  if (_editsReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_edits(id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, no INTEGER NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, ip_hash TEXT, ip TEXT, ua TEXT)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_edits ON board_edits(thread_id, no, at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_edits_iph ON board_edits(ip_hash, at)"),
  ]);
  _editsReady = true;
}
async function editsOf(env, tid, after) {   // スレの中で編集されたレス → 最後に編集した時刻。表がまだ無ければ空
  try { return (await env.DB.prepare("SELECT no,MAX(at) AS at FROM board_edits WHERE thread_id=?1 AND no>?2 GROUP BY no").bind(tid, after).all()).results || []; } catch (e) { return []; }
}
function markEdited(posts, eds) {
  if (eds.length) { const m = new Map(eds.map((e) => [e.no, e.at])); for (const p of posts) if (p.body && m.has(p.no)) p.edited = m.get(p.no); }
  return posts;
}
async function editsDrop(env, tid, no) {   // 履歴を消して、入っていた文を返す(中の画像も消すため)。no=0 はスレ全部
  try {
    const { results } = await env.DB.prepare("DELETE FROM board_edits WHERE thread_id=?1" + (no ? " AND no=?2" : "") + " RETURNING body").bind(...(no ? [tid, no] : [tid])).all();
    return (results || []).map((r) => r.body);
  } catch (e) { return []; }
}
async function postEdit(req, env) {
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const tid = parseInt(b.thread, 10), no = parseInt(b.no, 10), body = clean(b.body, 2000);
  if (!tid || !no) return json({ error: "bad_id" }, 400);
  if (!body) return json({ error: "empty" }, 400);
  const p = await env.DB.prepare("SELECT p.body,p.created,p.hidden,t.hidden AS th FROM board_posts p JOIN board_threads t ON t.id=p.thread_id WHERE p.thread_id=?1 AND p.no=?2").bind(tid, no).first();
  if (!p || !p.body || ((p.hidden || p.th) && !g.admin)) return json({ error: "no_post" }, 404);
  if (String(b.token || "") !== (await delkeyFor(env, tid, no, p.created))) return json({ error: "forbidden" }, 403);
  if (!g.admin && await isLocked(env, tid)) return json({ error: "locked" }, 403);
  if (body === p.body) return json({ ok: true, body, same: true });
  await ensureEdits(env);
  const ip = req.headers.get("CF-Connecting-IP") || "0", iph = await sha(ip + "|" + (env.SALT || "pbers"));
  const now = Date.now();
  if (!g.admin) {
    if (floodBody(body)) return json({ error: "flood" }, 429);
    const old = new Set(urlTokens(p.body)), toks = urlTokens(body).filter((t) => !old.has(t));   // 編集で足したURLだけ見る
    if (toks.length && await urlSpamBlocked(env, toks, tid)) return json({ error: "url_spam" }, 429);
    const last = await env.DB.prepare("SELECT MAX(at) AS t FROM board_edits WHERE ip_hash=?1").bind(iph).first();
    if (last && last.t && now - last.t < EDIT_WAIT * 1000) return json({ error: "too_fast" }, 429);
  }
  const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_edits WHERE thread_id=?1 AND no=?2").bind(tid, no).first();
  if (cnt && cnt.n >= EDIT_MAX) return json({ error: "edit_limit" }, 403);
  const ua = (req.headers.get("User-Agent") || "").slice(0, 300);
  // 前の文の控えと書き換えを1まとまりで。先に別の編集・削除が入っていたらどちらも起きない(body=読んだ時の文 の時だけ)
  const r = await env.DB.batch([
    env.DB.prepare("INSERT INTO board_edits(thread_id,no,body,at,ip_hash,ip,ua) SELECT thread_id,no,body,?4,?5,?6,?7 FROM board_posts WHERE thread_id=?1 AND no=?2 AND body=?3").bind(tid, no, p.body, now, iph, ip, ua),
    env.DB.prepare("UPDATE board_posts SET body=?4 WHERE thread_id=?1 AND no=?2 AND body=?3").bind(tid, no, p.body, body),
  ]);
  if (!r[1].meta.changes) return json({ error: "edit_conflict" }, 409);
  await imgMarkPosted(env, body);
  return json({ ok: true, body, edited: now });
}
async function editsShow(url, req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const tid = parseInt(url.searchParams.get("thread"), 10), no = parseInt(url.searchParams.get("no"), 10);
  if (!tid || !no) return json({ error: "bad_id" }, 400);
  const p = await env.DB.prepare("SELECT p.body,p.created,p.hidden,t.hidden AS th FROM board_posts p JOIN board_threads t ON t.id=p.thread_id WHERE p.thread_id=?1 AND p.no=?2").bind(tid, no).first();
  if (!p || !p.body || ((p.hidden || p.th) && !g.admin)) return json({ error: "no_post" }, 404);
  let rows = [];
  try { rows = (await env.DB.prepare("SELECT body,at FROM board_edits WHERE thread_id=?1 AND no=?2 ORDER BY id").bind(tid, no).all()).results || []; } catch (e) {}
  return json({ versions: rows.map((r, i) => ({ body: r.body, at: i ? rows[i - 1].at : p.created })) });   // 行の at は「次の文に変えた時刻」なので1つずらす
}
async function boardHide(req, env, ctx) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const hide = b.hide === false ? 0 : 1;
  if (b.kind === "thread") {
    const id = parseInt(b.id, 10); if (!id) return json({ error: "bad_id" }, 400);
    if (b.hard) {                                                                // スレを完全削除(レス・タグ・投票も一緒に)
      try {
        const { results: bs } = await env.DB.prepare("SELECT body FROM board_posts WHERE thread_id=?1").bind(id).all();
        await imgDropIn(env, (bs || []).map((r) => r.body).concat(await editsDrop(env, id, 0)));
      } catch (e) {}
      await env.DB.prepare("DELETE FROM board_posts WHERE thread_id=?1").bind(id).run();
      await env.DB.prepare("DELETE FROM board_threads WHERE id=?1").bind(id).run();
      try { await env.DB.prepare("DELETE FROM board_tags WHERE thread_id=?1").bind(id).run(); } catch (e) {}
      try { await env.DB.prepare("DELETE FROM board_polls WHERE thread_id=?1").bind(id).run(); } catch (e) {}
      try { await env.DB.prepare("DELETE FROM board_poll_votes WHERE thread_id=?1").bind(id).run(); } catch (e) {}
      try { await env.DB.prepare("DELETE FROM board_sheets WHERE thread_id=?1").bind(id).run(); } catch (e) {}
      try { await env.DB.prepare("DELETE FROM board_locks WHERE thread_id=?1").bind(id).run(); } catch (e) {}
      dcLater(ctx, env, () => dcRemove(env, id, 0));
      return json({ ok: true, hard: true });
    }
    await env.DB.prepare("UPDATE board_threads SET hidden=?2 WHERE id=?1").bind(id, hide).run();
    if (hide) dcLater(ctx, env, () => dcRemove(env, id, 0));   // 戻しても Discord には再投稿しない(次の書き込みで作り直す)
  } else {                                   // レス1件を非表示(thread_id + no で指定)
    const tid = parseInt(b.thread, 10), no = parseInt(b.no, 10);
    if (!tid || !no) return json({ error: "bad_id" }, 400);
    await env.DB.prepare("UPDATE board_posts SET hidden=?3 WHERE thread_id=?1 AND no=?2").bind(tid, no, hide).run();
    if (hide) dcLater(ctx, env, () => dcRemove(env, tid, no));
  }
  return json({ ok: true });
}
// 管理者: 指定uidのレスを一括完全削除。contains(本文に含む文字列)で対象を絞れる。
// exclude=["tid:no",...] で残したいレスを除外(＝荒らし以外を保留できる)。OPが消えたスレは自動で非表示。
async function boardPurge(req, env, ctx) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const uid = clean(b.uid, 8);
  if (!uid) return json({ error: "no_uid" }, 400);
  const contains = clean(b.contains, 200);
  const exclude = Array.isArray(b.exclude) ? b.exclude.map(String) : [];
  let sql = "SELECT thread_id,no,body FROM board_posts WHERE uid=?1", binds = [uid];
  if (contains) { sql += " AND body LIKE ?2 ESCAPE '\\'"; binds.push("%" + likeEsc(contains) + "%"); }
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  let deleted = 0; const hit = new Set(), gone = [];
  for (const r of (results || [])) {
    if (exclude.indexOf(r.thread_id + ":" + r.no) !== -1) continue;
    await env.DB.prepare("DELETE FROM board_posts WHERE thread_id=?1 AND no=?2").bind(r.thread_id, r.no).run();
    await imgDropIn(env, [r.body].concat(await editsDrop(env, r.thread_id, r.no)));
    deleted++; hit.add(r.thread_id); gone.push([r.thread_id, r.no]);
  }
  let hiddenThreads = 0;                                                         // OP(1レス目)が消えたスレは非表示に
  for (const tid of hit) {
    const op = await env.DB.prepare("SELECT no FROM board_posts WHERE thread_id=?1 AND no=1").bind(tid).first();
    if (!op) { await env.DB.prepare("UPDATE board_threads SET hidden=1 WHERE id=?1").bind(tid).run(); hiddenThreads++; gone.push([tid, 0]); }
  }
  dcLater(ctx, env, async () => {   // Discord からも消す(スレごと消えるものを先に。1回の上限を考え40件まで)
    const th = gone.filter((g) => !g[1]).map((g) => g[0]);
    const todo = gone.filter((g) => !g[1]).concat(gone.filter((g) => g[1] && th.indexOf(g[0]) < 0)).slice(0, 40);
    for (const g of todo) await dcRemove(env, g[0], g[1]);
  });
  return json({ ok: true, deleted, hiddenThreads });
}
/* ---- Discord連携(掲示板 → Discord の一方向コピー) ----
 * 掲示板の各チャンネル(タグ)を Discord のフォーラムとして写す。スレ = フォーラムの投稿、レス = その中のメッセージ。
 * カテゴリ「PBers掲示板」の中に: お知らせ / 📌PBサーバーの案内 + PBのフォーラム / 📌雑談サーバーの案内 + 雑談のフォーラム / 要望・報告。
 * Discord 側からも書ける(フォーラムの投稿 → 掲示板の新スレ、返信 → レス)。そちらは下の dcPoll が1分ごとに読む(Cron「* * * * *」が必要)。
 * 必要: Secret DISCORD_BOT_TOKEN。初回だけ /discord/setup?key=<RUN_KEY>&guild=<サーバーID> を開いてチャンネルを作る(再実行すると足りない物だけ作り、案内文を更新)。
 * 対応表(D1・board_接頭辞): board_dc_cfg(k,v) 設定とチャンネルID / board_dc_th スレ→Discordのスレ / board_dc_msg レス→メッセージ。
 * 連携前からあるスレは、次に書き込みがあった時にフォーラムへ現れる(1レス目 + その書き込み)。
 * 非表示・削除は Discord からも消す(1レス目は「削除されました」に書き換え)。トークン未設定なら何もしない。
 * 板でチャンネル(タグ)を移したスレは、Discord では元のフォーラムに残る(フォーラム間の移動はできない)。 */
// 連携のスイッチ。2026-12-16 に切った(false = 新しい書き込みを互いにコピーしない)。
// 切っている間も、掲示板で非表示・削除したものは Discord に写してある分からも消す(dcRemove)。
// true に戻すと、切っている間に Discord の既存のスレや新しいスレに書かれた分がまとめて掲示板に載るので注意
const DC_ON = false;
const DC_API = "https://discord.com/api/v10";
const DC_TAGS = {
  "pb": ["総合", "ポーランドボール・PBerの話題全般"],
  "pb-news": ["速報・ランキング", "登録者の順位・記録・1位争いの話"],
  "pb-talk": ["PBer語り", "好き嫌い・ティア表・批評など。悪口・決めつけはほどほどに"],
  "pb-anka": ["安価・企画", "安価で〇〇作ろう・クイズ・投票企画など(PB関係)"],
  "oekaki": ["絵・画像", "PBの絵・国旗・立ち絵など"],
  "shitsumon": ["質問・相談", "PBのルール・おすすめPBer・投稿の相談など"],
  "pb-video": ["動画", "PBの動画を貼る・紹介する"],
  "zatsudan": ["雑談", "PBに関係ない話題全般"],
  "z-anka": ["安価・企画", "安価で国作ろ・新元号など(PB以外)"],
  "z-vs": ["強さ比べ・VS", "〇〇VS〇〇・強さ比べ"],
  "z-game": ["ゲーム", "ゲームの話"],
  "z-video": ["動画・画像", "PB以外の動画・GIF・画像を貼る"],
  "z-sodo": ["騒動・警視庁", "なりすまし・荒らし・特定の人をめぐる話。誹謗中傷・晒しは禁止"],
  "z-nsfw": ["閲覧注意", "淫夢・下ネタなど。苦手な人は見ないでね。エロ画像は禁止"],
  "unei": ["お知らせ", "PBers からのお知らせ"],
  "youbou": ["要望・報告", "チャンネルの掲載申請・サイトへの要望・不具合の報告"],
};
const DC_PB = ["pb", "pb-news", "pb-talk", "pb-anka", "oekaki", "shitsumon", "pb-video"];
const DC_LAYOUT = [].concat(
  [{ kind: "f", key: "unei", name: "お知らせ" }],
  [{ kind: "g", key: "pb", name: "📌pbサーバーの案内" }],
  DC_PB.map((k) => ({ kind: "f", key: k, name: "pb｜" + DC_TAGS[k][0] })),
  [{ kind: "g", key: "z", name: "📌雑談サーバーの案内" }],
  Z_TAGS.map((k) => ({ kind: "f", key: k, name: "雑｜" + DC_TAGS[k][0] })),
  [{ kind: "f", key: "youbou", name: "要望・報告" }]
);
// 権限ビット(Discord)。@everyone は書き込み・スレ作成を拒否、ボットには許可。
const DC_P = { VIEW: 1n << 10n, SEND: 1n << 11n, MANAGE_MSG: 1n << 13n, EMBED: 1n << 14n, HISTORY: 1n << 16n,
  MANAGE_TH: 1n << 34n, PUB_TH: 1n << 35n, PRIV_TH: 1n << 36n, SEND_TH: 1n << 38n };
const DC_ALLOW_BOT = DC_P.VIEW | DC_P.SEND | DC_P.EMBED | DC_P.HISTORY | DC_P.PUB_TH | DC_P.SEND_TH | DC_P.MANAGE_TH | DC_P.MANAGE_MSG;
const dcSleep = (ms) => new Promise((r) => setTimeout(r, ms));
function dcChanUrl(tag) { return SITE + (Z_TAGS.indexOf(tag) >= 0 ? "/zatsudan/" : "/board/") + "?c=" + tag; }

let _dcReady = false, _dcCfg = null, _dcCfgT = 0;
async function ensureDc(env) {
  if (_dcReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_dc_cfg(k TEXT PRIMARY KEY, v TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_dc_th(thread_id INTEGER PRIMARY KEY, dc TEXT NOT NULL DEFAULT '', t INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_dc_msg(thread_id INTEGER NOT NULL, no INTEGER NOT NULL, msg TEXT NOT NULL, PRIMARY KEY(thread_id, no))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_dc_cur(dc TEXT PRIMARY KEY, last TEXT NOT NULL)"),
  ]);
  _dcReady = true;
}
async function dcCfg(env, fresh) {   // 設定は5分だけ isolate 内で使い回す(書き込みごとにD1を読まない)
  if (!fresh && _dcCfg && Date.now() - _dcCfgT < 300000) return _dcCfg;
  const m = {};
  const { results } = await env.DB.prepare("SELECT k,v FROM board_dc_cfg").all();
  (results || []).forEach((r) => { m[r.k] = r.v; });
  _dcCfg = m; _dcCfgT = Date.now();
  return m;
}
async function dcFetch(env, method, path, body) {
  for (let i = 0; i < 2; i++) {
    const r = await fetch((env.DC_API_BASE || DC_API) + path, {   // DC_API_BASE はローカル試験用(本番は未設定)
      method,
      headers: { "Authorization": "Bot " + env.DISCORD_BOT_TOKEN, "Content-Type": "application/json", "User-Agent": "DiscordBot (https://pbers.com, 1.0)" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429 && i === 0) {   // レート制限: 指示された秒数だけ待って1回だけやり直す
      let w = 1; try { w = (await r.json()).retry_after || 1; } catch (e) {}
      await dcSleep(Math.min(w, 5) * 1000); continue;
    }
    let data = null; if (r.status !== 204) { try { data = await r.json(); } catch (e) {} }
    return { ok: r.ok, status: r.status, data };
  }
  return { ok: false, status: 429, data: null };
}
// 投稿の背後で Discord に反映する(返事は待たせない)。トークンが無ければ何もしない
function dcLater(ctx, env, fn) {
  if (!env.DISCORD_BOT_TOKEN || !env.DB || !ctx) return;
  ctx.waitUntil((async () => { try { await ensureDc(env); await fn(); } catch (e) {} })());
}
// 本文の行頭の Markdown(引用 > ・見出し # ・箇条書き)と [リンク] を文字のまま見せる。メンションは allowed_mentions で無効化
function dcEsc(s) {
  return String(s || "").replace(/\[/g, "\\[").split("\n")
    .map((l) => /^\s*(>|#|-#|[-*+]\s|\d+[.)]\s)/.test(l) ? "\\" + l.replace(/^\s+/, "") : l).join("\n");
}
// ネタバレ表示にするチャンネル(本文・画像リンクを ||…|| で隠す。押すと見える)。フォーラムのタイトルは隠せない
const DC_SPOILER = ["z-nsfw"];
function dcMsg(tid, no, name, body, uid, spoiler) {
  const nm = dcEsc(String(name || "名無し").replace(/\s+/g, " ")) + (uid ? " ID:" + uid : "");
  const head = "-# " + no + " ・ " + nm + (no === 1 ? " ・ [掲示板で開く](<" + SITE + "/board/?t=" + tid + ">)" : "");
  let txt = body ? dcEsc(body) : "（この書き込みは削除されました）";
  if (spoiler && body) {
    if (txt.length > 1900) txt = txt.slice(0, 1890) + "…";
    txt = "||" + txt.replace(/\|\|/g, "|\u200b|") + "||";   // 本文中の || で隠しが途切れないように
  }
  let s = head + "\n" + txt;
  if (s.length > 2000) s = s.slice(0, 1960) + "…\n-# 続きは掲示板で";
  return { content: s, allowed_mentions: { parse: [] } };
}
// 掲示板のスレに対応する Discord のスレ(フォーラム投稿)を返す。無ければ1レス目で作る。同時に2つ作らないよう行を先に確保する
async function dcEnsureThread(env, tid) {
  for (let i = 0; i < 5; i++) {
    const row = await env.DB.prepare("SELECT dc,t FROM board_dc_th WHERE thread_id=?1").bind(tid).first();
    if (row && row.dc) return row.dc;
    if (row && Date.now() - row.t < 60000) { await dcSleep(1500); continue; }   // 別の処理が作成中
    if (row) await env.DB.prepare("DELETE FROM board_dc_th WHERE thread_id=?1 AND dc=''").bind(tid).run();   // 作成途中で止まった古い確保
    const claim = await env.DB.prepare("INSERT OR IGNORE INTO board_dc_th(thread_id,dc,t) VALUES(?1,'',?2)").bind(tid, Date.now()).run();
    if (!claim.meta || !claim.meta.changes) continue;
    const dc = await dcCreateThread(env, tid);
    if (!dc) { await env.DB.prepare("DELETE FROM board_dc_th WHERE thread_id=?1").bind(tid).run(); return null; }
    await env.DB.prepare("UPDATE board_dc_th SET dc=?2 WHERE thread_id=?1").bind(tid, dc).run();
    return dc;
  }
  return null;
}
async function dcCreateThread(env, tid) {
  const cfg = await dcCfg(env);
  const th = await env.DB.prepare(
    "SELECT t.title,t.tag,t.hidden,p.name,p.body,p.uid,p.hidden AS ph FROM board_threads t LEFT JOIN board_posts p ON p.thread_id=t.id AND p.no=1 WHERE t.id=?1")
    .bind(tid).first();
  if (!th || th.hidden) return null;
  const forum = cfg["f:" + (th.tag || "pb")] || cfg["f:pb"];
  if (!forum) return null;
  const r = await dcFetch(env, "POST", "/channels/" + forum + "/threads",
    { name: String(th.title || "スレ").slice(0, 100), message: dcMsg(tid, 1, th.name, th.ph ? "" : th.body, th.uid, DC_SPOILER.indexOf(th.tag) >= 0) });
  return r.ok && r.data ? r.data.id : null;   // フォーラム投稿のIDは、最初のメッセージのIDと同じ
}
async function dcReply(env, tid, no, name, body, uid) {
  const ch = await dcEnsureThread(env, tid); if (!ch) return;
  const tg = await env.DB.prepare("SELECT tag FROM board_threads WHERE id=?1").bind(tid).first();
  const r = await dcFetch(env, "POST", "/channels/" + ch + "/messages", dcMsg(tid, no, name, body, uid, !!tg && DC_SPOILER.indexOf(tg.tag) >= 0));
  if (r.ok && r.data) {
    await env.DB.prepare("INSERT OR REPLACE INTO board_dc_msg(thread_id,no,msg) VALUES(?1,?2,?3)").bind(tid, no, r.data.id).run();
  } else if (r.status === 404) {   // Discord 側でスレが消された → 対応を捨てる(次の書き込みで作り直す)
    await env.DB.batch([
      env.DB.prepare("DELETE FROM board_dc_th WHERE thread_id=?1").bind(tid),
      env.DB.prepare("DELETE FROM board_dc_msg WHERE thread_id=?1").bind(tid),
    ]);
  }
}
// 掲示板で消した物を Discord からも消す。no 無し = スレごと。1レス目はスレの見出しなので本文だけ書き換える
async function dcRemove(env, tid, no) {
  const th = await env.DB.prepare("SELECT dc FROM board_dc_th WHERE thread_id=?1").bind(tid).first();
  if (!th || !th.dc) return;
  if (!no) {
    await dcFetch(env, "DELETE", "/channels/" + th.dc);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM board_dc_th WHERE thread_id=?1").bind(tid),
      env.DB.prepare("DELETE FROM board_dc_msg WHERE thread_id=?1").bind(tid),
    ]);
    return;
  }
  if (no === 1) {
    const m = dcMsg(tid, 1, "", "");
    m.content = "-# 1 ・ [掲示板で開く](<" + SITE + "/board/?t=" + tid + ">)\n（この書き込みは削除されました）";
    await dcFetch(env, "PATCH", "/channels/" + th.dc + "/messages/" + th.dc, m);
    return;
  }
  const m = await env.DB.prepare("SELECT msg FROM board_dc_msg WHERE thread_id=?1 AND no=?2").bind(tid, no).first();
  if (!m) return;
  await dcFetch(env, "DELETE", "/channels/" + th.dc + "/messages/" + m.msg);
  await env.DB.prepare("DELETE FROM board_dc_msg WHERE thread_id=?1 AND no=?2").bind(tid, no).run();
}
function dcGuide(srv, cfg) {
  const list = srv === "z" ? Z_TAGS : DC_PB;
  const ch = (k) => cfg["f:" + k] ? "<#" + cfg["f:" + k] + ">" : "#" + DC_TAGS[k][0];
  return (srv === "z"
      ? "**雑談サーバー**\nPBに関係ない話題はこちら。\n\n"
      : "**PBサーバー**\nポーランドボール・PBerの話題はこちら。淫夢・下ネタは雑談の閲覧注意へ。\n\n") +
    list.map((k) => ch(k) + "　" + DC_TAGS[k][1]).join("\n") +
    "\n\n**共通**\n" + ch("unei") + "　" + DC_TAGS.unei[1] + "\n" + ch("youbou") + "　" + DC_TAGS.youbou[1] +
    "\n\n**掲示板とつながっています**" +
    "\n・フォーラムの投稿・返信は、1分ほどで PBers 掲示板にも載ります（名前は「Discordの表示名＠Discord」）。" +
    "\n・掲示板の書き込みも、ここに流れてきます。" +
    "\n・掲示板のルール（荒らし・誹謗中傷・個人情報・宣伝の禁止）がそのまま適用されます。消された書き込みは両方から消えます。" +
    "\n・Discord で書き込みを編集・削除しても、掲示板には反映されません。" +
    "\n掲示板 → <" + SITE + (srv === "z" ? "/zatsudan/" : "/board/") + ">";
}
// チャンネルごとの権限。フォーラムは @everyone が投稿・返信できる(お知らせは返信だけ)。案内チャンネルは読むだけ
function dcPerms(guild, bot, kind, key) {
  let allow = 0n, deny = DC_P.PRIV_TH;
  if (kind === "f" && key !== "unei") allow = DC_P.SEND | DC_P.SEND_TH;           // フォーラムの「投稿を作成」は SEND の権限
  else if (kind === "f") { allow = DC_P.SEND_TH; deny |= DC_P.SEND; }             // お知らせ: 新しい投稿は管理人(掲示板)だけ
  else deny |= DC_P.SEND | DC_P.PUB_TH | DC_P.SEND_TH;                             // 案内・カテゴリ
  return [
    { id: guild, type: 0, allow: String(allow), deny: String(deny) },             // @everyone(ロールIDはサーバーIDと同じ)
    { id: bot, type: 1, allow: String(DC_ALLOW_BOT), deny: "0" },                 // このボット
  ];
}
function dcTopic(kind, key) {
  if (kind === "g") return "PBers 掲示板とつながっています。書き込みは各フォーラムへ。掲示板 → " + SITE + (key === "z" ? "/zatsudan/" : "/board/");
  return DC_TAGS[key][1] + (DC_SPOILER.indexOf(key) >= 0 ? "\n掲示板からの書き込みはネタバレ表示で隠しています(押すと見えます)。" : "") + (key === "unei" ? "" : "\nここに投稿・返信すると、1分ほどで PBers 掲示板にも載ります。") + "\n掲示板 → " + dcChanUrl(key);
}
// 初回セットアップ(RUN_KEYで保護): カテゴリ・案内チャンネル・フォーラムを作る。
// 再実行すると、あるチャンネルは権限と説明を今の設定に更新し、無い物だけ作り、案内文を書き換える。
async function dcSetup(url, env) {
  const txt = (s, st) => new Response(s, { status: st || 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  if (!env.DISCORD_BOT_TOKEN) return txt("Secret DISCORD_BOT_TOKEN が未設定です", 400);
  await ensureDc(env);
  const cfg = await dcCfg(env, true);
  const guild = url.searchParams.get("guild") || cfg.guild || "";
  if (!/^\d{15,22}$/.test(guild)) return txt("guild=<DiscordサーバーのID> を付けて開いてください", 400);
  const me = await dcFetch(env, "GET", "/users/@me");
  if (!me.ok) return txt("ボットのトークンが使えません: HTTP " + me.status, 400);
  const bot = me.data.id;
  const save = async (k, v) => { await env.DB.prepare("INSERT OR REPLACE INTO board_dc_cfg(k,v) VALUES(?1,?2)").bind(k, v).run(); cfg[k] = v; };
  const log = [];
  if (cfg.guild !== guild) await save("guild", guild);
  if (cfg.bot !== bot) await save("bot", bot);
  // あれば更新(PATCH)、無ければ(404)作る。1チャンネル1リクエストで済ませる(無料プランは1回50リクエストまで)
  const upsert = async (k, body, label) => {
    if (cfg[k]) {
      const p = await dcFetch(env, "PATCH", "/channels/" + cfg[k], { permission_overwrites: body.permission_overwrites, topic: body.topic, nsfw: body.type === 4 ? undefined : false });
      if (p.ok) { log.push("更新: " + label); return; }
      if (p.status !== 404) { log.push("更新に失敗: " + label + " HTTP " + p.status + " " + JSON.stringify(p.data).slice(0, 200)); return; }
    }
    const r = await dcFetch(env, "POST", "/guilds/" + guild + "/channels", body);
    if (!r.ok) { log.push("作成に失敗: " + label + " HTTP " + r.status + " " + JSON.stringify(r.data).slice(0, 200)); return; }
    await save(k, r.data.id); log.push("作成: " + label);
  };
  await upsert("cat", { name: "PBers掲示板", type: 4, permission_overwrites: dcPerms(guild, bot, "c") }, "カテゴリ PBers掲示板");
  if (!cfg.cat) return txt(log.join("\n"), 500);
  let pos = 0;
  for (const it of DC_LAYOUT) {
    const body = { name: it.name, parent_id: cfg.cat, position: pos++, permission_overwrites: dcPerms(guild, bot, it.kind, it.key), topic: dcTopic(it.kind, it.key) };
    if (it.kind === "g") body.type = 0;
    else { body.type = 15; body.default_auto_archive_duration = 10080; body.nsfw = false; }   // 閲覧注意は年齢制限(NSFW)ではなくネタバレ表示で隠す
    await upsert((it.kind === "g" ? "g:" : "f:") + it.key, body, it.name);
  }
  for (const srv of ["pb", "z"]) {   // 案内チャンネルの説明文(初回は投稿、以後は書き換え)
    const ch = cfg["g:" + srv]; if (!ch) continue;
    const msg = { content: dcGuide(srv, cfg), allowed_mentions: { parse: [] }, flags: 4 };
    let r = cfg["gm:" + srv] ? await dcFetch(env, "PATCH", "/channels/" + ch + "/messages/" + cfg["gm:" + srv], msg) : null;
    if (!r || !r.ok) { r = await dcFetch(env, "POST", "/channels/" + ch + "/messages", msg); if (r.ok) await save("gm:" + srv, r.data.id); }
    log.push((r.ok ? "案内文: " : "案内文の投稿に失敗: ") + (srv === "z" ? "雑談" : "PB"));
  }
  _dcCfg = null;
  return txt(log.join("\n") + "\n\n完了。掲示板と Discord の書き込みが、互いにコピーされます(Discord→掲示板は1分ごと)。");
}

/* ---- Discord → 掲示板(1分ごとの cron で読み取り) ----
 * 常駐ボットは使わず、REST で「動きのあったスレ」だけ読む: サーバーのアクティブなスレ一覧(1回)→ 最後のメッセージIDが
 * 前回より進んだスレだけ、その後のメッセージを取る。読んだ位置は board_dc_cur(DiscordのスレID→最後に読んだID)。
 * ボット自身・Webhook のメッセージは読み飛ばす(掲示板→Discord のコピーが戻ってこない)。
 * Discord で立った投稿 → 掲示板の新スレ、返信 → レス。名前は「表示名＠Discord」、「PBer」ロールの人は表示名そのまま＋公式マーク(admin=2)。
 * 書き込みIDは Discord のユーザーから日替りで作る。
 * 出禁(KV bban:)・連投・URLスパム・名前の保護は掲示板と同じ。載せられなかった時はスレに短い案内を返す。
 * 画像の添付は R2(掲示板の画像置き場)に写して載せる(Discord の添付URLは期限付きのため)。 */
async function dcPoll(env) {
  if (!DC_ON) return;
  if (!env.DISCORD_BOT_TOKEN || !env.DB) return;
  await ensureDc(env);
  const cfg = await dcCfg(env);
  if (!cfg.guild || !cfg.bot) return;
  const budget = { n: 44 };   // 1回の外部リクエスト上限(無料プラン50)の内側で回す。残りは次の分に
  const forumTag = {};
  Object.keys(cfg).forEach((k) => { if (k.indexOf("f:") === 0) forumTag[cfg[k]] = k.slice(2); });
  budget.n--;
  const act = await dcFetch(env, "GET", "/guilds/" + cfg.guild + "/threads/active");
  if (!act.ok || !act.data) return;
  const ths = (act.data.threads || []).filter((t) => forumTag[t.parent_id] && t.last_message_id);
  if (!ths.length) return;
  // 動きがなければ D1 を読まない: 全スレの「最後のメッセージID」の並びが前回と同じなら何もしない
  // (毎分 board_dc_cur / board_dc_th を読むと 1日に約90万行。D1 無料枠の1日500万行の大きな割合になる)
  const sig = await sha(ths.map((t) => t.id + ":" + t.last_message_id).sort().join(","));
  if (sig === _dcSig) return;
  const sv = await env.DB.prepare("SELECT v FROM board_dc_cfg WHERE k='sig'").first();
  if (sv && sv.v === sig) { _dcSig = sig; return; }
  let complete = true;   // 全スレを最後まで読めたら sig を覚える(途中で止まったら次の分に続きを読む)
  const ids = JSON.stringify(ths.map((t) => t.id));
  const [curRes, mapRes] = await Promise.all([
    env.DB.prepare("SELECT dc,last FROM board_dc_cur WHERE dc IN (SELECT value FROM json_each(?1))").bind(ids).all(),
    env.DB.prepare("SELECT thread_id,dc FROM board_dc_th WHERE dc IN (SELECT value FROM json_each(?1))").bind(ids).all(),
  ]);
  const cur = {}, map = {};
  (curRes.results || []).forEach((r) => { cur[r.dc] = r.last; });
  (mapRes.results || []).forEach((r) => { map[r.dc] = r.thread_id; });
  const setCur = (dc, last) => env.DB.prepare("INSERT OR REPLACE INTO board_dc_cur(dc,last) VALUES(?1,?2)").bind(dc, String(last)).run();
  const B = (s) => BigInt(s || "0");
  for (const t of ths) {
    if (budget.n < 4) { complete = false; break; }
    const last = cur[t.id];
    if (last && B(t.last_message_id) <= B(last)) continue;   // 動きなし
    let tid = map[t.id], after = last || t.id;
    if (!tid) {
      // 対応が無い: ボットが立てたスレ(掲示板で消された)や、前に載せられなかった投稿 → 読み飛ばす
      if (last || t.owner_id === cfg.bot) { await setCur(t.id, t.last_message_id); continue; }
      // Discord で新しく立った投稿 → 掲示板に新スレ(最初のメッセージのIDはスレのIDと同じ)
      budget.n--;
      const st = await dcFetch(env, "GET", "/channels/" + t.id + "/messages/" + t.id);
      if (!st.ok || !st.data || st.data.author.bot) { await setCur(t.id, t.last_message_id); continue; }
      tid = await dcImportThread(env, t, forumTag[t.parent_id], st.data, budget);
      after = t.id;
      if (!tid) { await setCur(t.id, t.last_message_id); continue; }
    }
    budget.n--;
    const r = await dcFetch(env, "GET", "/channels/" + t.id + "/messages?after=" + after + "&limit=50");
    if (!r.ok || !Array.isArray(r.data)) { complete = false; continue; }
    const msgs = r.data.slice().sort((a, b) => (B(a.id) < B(b.id) ? -1 : 1));
    let seen = after, cut = false;
    for (const m of msgs) {
      if (budget.n < 3) { cut = true; break; }
      seen = m.id;
      if (m.author.bot || m.webhook_id || (m.type !== 0 && m.type !== 19)) continue;   // ボット(掲示板からのコピー)・システムは無視
      await dcImportPost(env, tid, t.id, m, budget);
    }
    // 最後まで読めた(50件未満で途中で止めていない)なら、最後のメッセージが消されていても読み終わりとして記録する
    if (cut || msgs.length >= 50) complete = false;
    else if (B(t.last_message_id) > B(seen)) seen = t.last_message_id;
    await setCur(t.id, seen);
  }
  if (complete) {
    await env.DB.prepare("INSERT OR REPLACE INTO board_dc_cfg(k,v) VALUES('sig',?1)").bind(sig).run();
    _dcSig = sig;
  }
}
let _dcSig = "";
// 公式PBer: Discord サーバーで「PBer」ロールを持つ人。掲示板では admin=2 として保存し、名前の横に公式マークを出す
// (名前の文字ではなく印なので、掲示板で同じ記号を打っても真似できない)。ロールとメンバーは10分だけ覚える
let _dcRole = { t: 0, id: null };
const _dcMem = new Map();
async function dcMember(env, cfg, m, budget) {
  if (Date.now() - _dcRole.t > 600000 && budget.n > 2) {
    budget.n--;
    const r = await dcFetch(env, "GET", "/guilds/" + cfg.guild + "/roles");
    const role = r.ok && Array.isArray(r.data) ? r.data.find((x) => String(x.name || "").trim().toLowerCase() === "pber") : null;
    _dcRole = { t: Date.now(), id: role ? role.id : null };
  }
  const c = _dcMem.get(m.author.id);
  if (c && Date.now() - c.t < 600000) return c;
  let mem = m.member && Array.isArray(m.member.roles) ? m.member : null;
  if (!mem && budget.n > 2) {
    budget.n--;
    const r = await dcFetch(env, "GET", "/guilds/" + cfg.guild + "/members/" + m.author.id);
    if (r.ok && r.data) mem = r.data;
  }
  const v = { t: Date.now(), official: !!(_dcRole.id && mem && (mem.roles || []).indexOf(_dcRole.id) >= 0), nick: (mem && mem.nick) || "" };
  if (_dcMem.size > 500) _dcMem.clear();
  _dcMem.set(m.author.id, v);
  return v;
}
async function dcAuthor(env, m, cfg, budget) {
  const mem = await dcMember(env, cfg, m, budget);
  const raw = String(mem.nick || m.author.global_name || m.author.username || "名無し").replace(/[#＃◆\r\n]/g, "").trim().slice(0, 20) || "名無し";
  const salt = env.SALT || "pbers";
  let name;
  if (mem.official) name = (await namePolicy(raw, env, true)).name;   // 公式PBer: そのままの名前(公式マークで区別)
  else {
    const nm = await namePolicy(raw.slice(0, 16) + "＠Discord", env, false);   // 保護された名前に似ていたら名無しにする
    name = nm.err ? "名無し＠Discord" : nm.name;
  }
  return {
    name,
    official: mem.official ? 2 : 0,
    iph: await sha("discord:" + m.author.id + "|" + salt),                                   // 出禁・連投の判定用(IPの代わり)
    uid: (await sha("discord:" + m.author.id + "|" + ymdJST() + "|" + salt)).slice(0, 6),   // 書き込みID(日替り)
  };
}
// Discord のメッセージ → 掲示板の本文。メンション等を読める形にし、返信は >>番号、画像は R2 に写す
async function dcBody(env, m, tid, budget) {
  let body = String(m.content || "")
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<@!?(\d+)>/g, (s, id) => { const u = (m.mentions || []).find((x) => x.id === id); return "@" + (u ? (u.global_name || u.username) : "user"); })
    .replace(/<@&\d+>/g, "@role").replace(/<#\d+>/g, "#channel").replace(/<t:(\d+)(:\w)?>/g, (s, n) => new Date(n * 1000).toISOString().slice(0, 16).replace("T", " "));
  const ref = m.message_reference && m.message_reference.message_id;
  if (ref && tid) {
    let no = ref === m.channel_id ? 1 : 0;
    if (!no) { const x = await env.DB.prepare("SELECT no FROM board_dc_msg WHERE thread_id=?1 AND msg=?2").bind(tid, ref).first(); if (x) no = x.no; }
    if (no) body = ">>" + no + "\n" + body;
  }
  for (const a of (m.attachments || []).slice(0, 4)) {
    let u = null;
    if (env.BOARD_IMG && /^image\//.test(a.content_type || "") && a.size <= IMG_MAX && budget.n > 2) {
      budget.n--;
      try {
        const r = await fetch(a.url);
        const buf = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        const type = buf && buf.length <= IMG_MAX ? imgSniff(buf) : null;
        if (type) {
          const rnd = new Uint8Array(12); crypto.getRandomValues(rnd);
          const name = btoa(String.fromCharCode(...rnd)).replace(/\+/g, "-").replace(/\//g, "_") + "." + IMG_EXT[type];
          await env.BOARD_IMG.put("b/" + name, buf, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
          await ensureImgs(env);
          await env.DB.prepare("INSERT INTO board_images(name,created,size,type,uid,ip_hash,ip,posted) VALUES(?1,?2,?3,?4,?5,?6,?7,1)")
            .bind(name, Date.now(), buf.length, type, "", "discord", "discord").run();
          u = imgUrlFor(env, name);
        }
      } catch (e) {}
    }
    body += (body ? "\n" : "") + (u || "（添付: " + String(a.filename || "ファイル").slice(0, 60) + "）");
  }
  if (!body && (m.sticker_items || []).length) body = "（スタンプ: " + m.sticker_items.map((s) => s.name).join(", ") + "）";
  return clean(body, 2000);
}
async function dcNotice(env, ch, m, why, budget) {   // 掲示板に載せられなかった時、Discord のスレに短く返す
  if (budget.n < 2) return;
  budget.n--;
  await dcFetch(env, "POST", "/channels/" + ch + "/messages",
    { content: "-# ⚠ この書き込みは掲示板に載りませんでした（" + why + "）", message_reference: { message_id: m.id, fail_if_not_exists: false }, allowed_mentions: { parse: [] } });
}
async function dcCheck(env, au, body, tid) {   // 掲示板と同じ書き込み制限。問題なければ null
  if (!body) return "本文がありません";
  try { if (await env.PBERS_KV.get("bban:" + au.iph)) return "書き込みが制限されています"; } catch (e) {}
  if (nameBannable(au.name)) return "書き込みが制限されています";
  if (floodBody(body)) return "同じ文字の連続は書き込めません";
  const toks = urlTokens(body);
  if (toks.length && await urlSpamBlocked(env, toks, tid || 0)) return "同じURLの連投です";
  return null;
}
async function dcImportPost(env, tid, ch, m, budget) {
  const au = await dcAuthor(env, m, await dcCfg(env), budget);
  const body = await dcBody(env, m, tid, budget);
  const ng = await dcCheck(env, au, body, tid);
  if (ng) return dcNotice(env, ch, m, ng, budget);
  if (await recentlyPosted(env, au.iph, "posts", 10)) return dcNotice(env, ch, m, "連投は10秒あけてください", budget);
  if (await isLocked(env, tid)) return dcNotice(env, ch, m, "このスレはロックされています", budget);
  const now = Date.now();
  const up = await env.DB.prepare("UPDATE board_threads SET posts=posts+1, bumped=?2 WHERE id=?1 AND hidden=0 AND posts<?3 RETURNING posts").bind(tid, now, THREAD_MAX).first();
  if (!up) return dcNotice(env, ch, m, "このスレには書き込めません", budget);
  const no = up.posts;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO board_posts(thread_id,no,name,body,uid,created,ip_hash,hidden,admin,ip,ua) VALUES(?1,?2,?3,?4,?5,?6,?7,0,?8,'discord',?9)")
      .bind(tid, no, au.name, body, au.uid, now, au.iph, au.official, "discord:" + m.author.id),
    env.DB.prepare("INSERT OR REPLACE INTO board_dc_msg(thread_id,no,msg) VALUES(?1,?2,?3)").bind(tid, no, m.id),
  ]);
  if (no >= THREAD_MAX) {   // 1000番 → 次スレ(Discord にも立てる)
    try { const next = await rollOver(env, tid, now); if (next && budget.n > 2) { budget.n--; await dcEnsureThread(env, next); } } catch (e) {}
  }
}
async function dcImportThread(env, t, tag, st, budget) {
  const au = await dcAuthor(env, st, await dcCfg(env), budget);
  const title = clean(t.name, 60) || "無題";
  const body = await dcBody(env, st, 0, budget);
  const ng = (await dcCheck(env, au, body, 0)) || (floodBody(title) ? "同じ文字の連続は書き込めません" : null);
  if (ng) { await dcNotice(env, t.id, st, ng, budget); return null; }
  if (await recentlyPosted(env, au.iph, "threads", 60)) { await dcNotice(env, t.id, st, "スレ立ては1分あけてください", budget); return null; }
  const now = Date.now();
  const tg = userTag(TAG_SET.has(tag) ? tag : "pb", false);
  await ensureTags(env);
  const r = await env.DB.prepare("INSERT INTO board_threads(board,title,created,bumped,posts,ip_hash,hidden,tag) VALUES('general',?1,?2,?2,1,?3,0,?4)")
    .bind(title, now, au.iph, tg).run();
  const tid = r.meta.last_row_id;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO board_posts(thread_id,no,name,body,uid,created,ip_hash,hidden,admin,ip,ua) VALUES(?1,1,?2,?3,?4,?5,?6,0,?7,'discord',?8)")
      .bind(tid, au.name, body, au.uid, now, au.iph, au.official, "discord:" + st.author.id),
    env.DB.prepare("INSERT OR REPLACE INTO board_tags(thread_id,tag) VALUES(?1,?2)").bind(tid, tg),
    env.DB.prepare("INSERT OR REPLACE INTO board_dc_th(thread_id,dc,t) VALUES(?1,?2,?3)").bind(tid, t.id, now),
  ]);
  return tid;
}
// 管理者: IP出禁。uid か ip_hash を指定。uid からは投稿のip_hashを解決してban。on=false で解除。
/* ---- 掲示板の活動統計(公開): GET /api/board/activity ----
 * 日ごと(JST)の レス数 / 文字数 / 画像数 / 新スレ数 / 書き込みID数 を返す。
 * D1の読み取りを抑えるため、確定した過去の日は KV(bst:base)に保存して今日以降だけ数え直す。
 * 削除・非表示の反映のため、7日ごとに全期間を数え直す。結果は2時間キャッシュ(bst:cache3)。
 * 文字数: 本文の文字数から添付画像のURL(1枚≒45字)を除く。本人削除のレスは本文が空なので0字。管理者が非表示にしたレス・スレは数えない。 */
const BST_DAY = 86400000, BST_OFF = 9 * 3600000;
let _bstIdx = false, _bstMem = null;
/* 直近7日間に、たくさん書いた上位5人が全体の何割を占めるか。返すのは割合と人数だけ(名前・IP・1人ずつの数は出さない)。
 * 同じ回線(ip_hash)・同じトリップ・同じ名前を1人にまとめる。スマホ回線はIPが変わるので、回線だけだと1人が何人にも分かれる。
 * 「名無し」と2文字以下の名前は、別の人が同じ名前になりやすいので名前ではまとめない。 */
const BST_TOP = { days: 7, n: 5 };
function bstTop(rows) {
  const up = {}, cnt = {};
  const root = (k) => { while (up[k] !== k) k = up[k] = up[up[k]]; return k; };
  const add = (k) => { if (!(k in up)) up[k] = k; return k; };
  for (const r of rows) {
    const nm = String(r.name || ""), i = nm.indexOf("◆"), base = nm.replace(/\s+/g, " ").trim();
    const ip = add("i" + r.h);
    const id = i >= 0 ? "t" + nm.slice(i) : base.length > 2 && !NAME_FREE.has(base) ? "n" + base : "";
    if (id) up[root(add(id))] = root(ip);
  }
  let total = 0;
  for (const r of rows) { const k = root("i" + r.h); cnt[k] = (cnt[k] || 0) + 1; total++; }
  const v = Object.values(cnt).sort((a, b) => b - a);
  return { days: BST_TOP.days, n: Math.min(BST_TOP.n, v.length), posts: v.slice(0, BST_TOP.n).reduce((a, b) => a + b, 0), total, people: v.length };
}
// 日 d の点 = d までの7日間(d-6 〜 d、JST)。[日, 上位5人のレス, 全体のレス, 人数]
function bstTopDay(rows, d) {
  const t = bstTop(rows.filter((r) => { const x = Math.floor((r.c + BST_OFF) / BST_DAY); return x > d - BST_TOP.days && x <= d; }));
  return [d, t.posts, t.total, t.people];
}
// 直近7日間(今)と、日ごとの推移。昨日までの点は KV(bst:top)に残し、足りない日だけ計算する(1回に10日まで。CPU時間の対策)
async function bstTopAll(env, now, today) {
  let base = null; try { base = JSON.parse((await env.PBERS_KV.get("bst:top")) || "null"); } catch (e) {}
  if (!base || !base.rows) base = { upto: today - 11, rows: [] };
  const need = []; for (let d = base.upto + 1; d < today && need.length < 10; d++) need.push(d);
  const from = now - BST_TOP.days * BST_DAY, start = need.length ? Math.min(from, (need[0] - BST_TOP.days + 1) * BST_DAY - BST_OFF) : from;
  const { results } = await env.DB.prepare("SELECT p.created AS c, p.ip_hash AS h, p.name AS name FROM board_posts p WHERE p.created >= ?1 AND p.hidden=0 AND p.uid<>''" +
    " AND p.thread_id NOT IN (SELECT id FROM board_threads WHERE hidden=1)").bind(start).all();
  const rows = results || [];
  if (need.length) {
    base = { upto: need[need.length - 1], rows: base.rows.concat(need.map((d) => bstTopDay(rows, d))) };
    try { await env.PBERS_KV.put("bst:top", JSON.stringify(base)); } catch (e) {}
  }
  return Object.assign(bstTop(rows.filter((r) => r.c >= from)), { hist: base.rows });
}
async function boardActivity(req, env) {
  const g = await guard(req, env, {}); if (g.err) return json({ error: g.err }, g.status);
  const hdr = { "Content-Type": "application/json", "Cache-Control": "public, max-age=300", ...CORS };
  if (_bstMem && Date.now() - _bstMem.t < 600000) return new Response(_bstMem.s, { headers: hdr });
  const hit = await env.PBERS_KV.get("bst:cache3");
  if (hit) { _bstMem = { t: Date.now(), s: hit }; return new Response(hit, { headers: hdr }); }
  if (!_bstIdx) {   // 日付範囲で読むための索引(初回だけ作る。既にあれば何もしない)
    try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_posts_created ON board_posts(created)").run(); } catch (e) {}
    _bstIdx = true;
  }
  const now = Date.now(), today = Math.floor((now + BST_OFF) / BST_DAY);
  let base = null; try { base = JSON.parse((await env.PBERS_KV.get("bst:base")) || "null"); } catch (e) {}
  const full = !base || !base.days || now - (base.built || 0) > 7 * BST_DAY;
  const from = full ? 0 : (base.upto + 1) * BST_DAY - BST_OFF;
  const IMG = "'https://img.pbers.com/b/'";
  const nImg = "((LENGTH(p.body)-LENGTH(REPLACE(p.body," + IMG + ",'')))/24)";
  const { results } = await env.DB.prepare(
    "SELECT CAST((p.created+" + BST_OFF + ")/" + BST_DAY + " AS INTEGER) AS d, COUNT(*) AS p," +
    " SUM(MAX(0, LENGTH(p.body) - 45*" + nImg + ")) AS c, SUM(" + nImg + ") AS i," +
    " SUM(CASE WHEN p.no=1 THEN 1 ELSE 0 END) AS t, COUNT(DISTINCT p.uid) AS u" +
    " FROM board_posts p WHERE p.created >= ?1 AND p.hidden=0" +
    " AND p.thread_id NOT IN (SELECT id FROM board_threads WHERE hidden=1)" +
    " GROUP BY d ORDER BY d").bind(from).all();
  const days = full ? {} : Object.assign({}, base.days);
  for (const r of (results || [])) days[r.d] = [r.p || 0, r.c || 0, r.i || 0, r.t || 0, r.u || 0];
  const done = {};   // 確定した日(昨日まで)だけ保存
  for (const k in days) if (+k < today) done[k] = days[k];
  if (full || base.upto !== today - 1) {
    try { await env.PBERS_KV.put("bst:base", JSON.stringify({ built: full ? now : base.built, upto: today - 1, days: done })); } catch (e) {}
  }
  const list = Object.keys(days).map(Number).sort((a, b) => a - b).map((d) => [d].concat(days[d]));
  let top = null;
  try { top = await bstTopAll(env, now, today); } catch (e) {}
  const s = JSON.stringify({ updated: now, today, cols: ["day", "posts", "chars", "images", "threads", "ids"], days: list, top });
  try { await env.PBERS_KV.put("bst:cache3", s, { expirationTtl: 7200 }); } catch (e) {}   // 2時間(KVの書き込み回数対策)
  _bstMem = { t: now, s };
  return new Response(s, { headers: hdr });
}
/* ---- 掲示板の画像アップロード(R2) ----
 * POST /api/board/upload        本文=画像バイナリ(webp/png/jpeg/gif, 4MBまで) → { ok, url }
 * GET  /api/board/img/<名前>     R2から配信(IMG_BASE 未設定時の配信先)
 * POST /api/board/img/delete    管理者: { url } の画像を削除
 * 台帳は D1 board_images。投稿に使われなかった画像は cron で24時間後に消す。
 * IPは開示請求用に内部保存のみ(IP_RETENTION_DAYS で消す)。EXIF(位置情報)はブラウザ側で描き直して除去している。 */
const IMG_MAX = 4 * 1024 * 1024;
const IMG_PER_HOUR = 30;      // 1回線あたり1時間のアップロード上限
const IMG_PER_DAY = 1500;     // サイト全体の1日上限(R2の無料枠を守る)
const IMG_EXT = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif" };
const IMG_NAME_RE = /^[A-Za-z0-9_-]{16}\.(webp|png|jpg|gif)$/;
// 本文中の自前画像URLから R2 上の名前を拾う(配信元がカスタムドメインでもWorkerでも)
const IMG_URL_RE = /https:\/\/(?:img\.pbers\.com\/b|pbers-cron\.myray0629\.workers\.dev\/api\/board\/img)\/([A-Za-z0-9_-]{16}\.(?:webp|png|jpg|gif))/g;
function imgNamesIn(text) {
  const out = new Set(); let m; IMG_URL_RE.lastIndex = 0;
  while ((m = IMG_URL_RE.exec(String(text || "")))) out.add(m[1]);
  return [...out].slice(0, 20);
}
function imgSniff(u) {   // 中身(先頭バイト)で種類を判定。拡張子やContent-Typeは信用しない
  if (u.length > 12 && u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46 && u[8] === 0x57 && u[9] === 0x45 && u[10] === 0x42 && u[11] === 0x50) return "image/webp";
  if (u.length > 8 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return "image/png";
  if (u.length > 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return "image/jpeg";
  if (u.length > 6 && u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x38) return "image/gif";
  return null;
}
function imgUrlFor(env, name) {
  const base = String(env.IMG_BASE || "").replace(/\/+$/, "");
  return base ? base + "/b/" + name : "https://pbers-cron.myray0629.workers.dev/api/board/img/" + name;
}
function imgPh(n) { return Array.from({ length: n }, (_, i) => "?" + (i + 1)).join(","); }
let _imgReady = false;
async function ensureImgs(env) {
  if (_imgReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS board_images(name TEXT PRIMARY KEY, created INTEGER NOT NULL, size INTEGER, type TEXT, uid TEXT, ip_hash TEXT, ip TEXT, posted INTEGER DEFAULT 0)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_images_sweep ON board_images(posted, created)"),
  ]);
  _imgReady = true;
}
async function imgUpload(req, env) {
  if (!env.BOARD_IMG) return json({ error: "img_unconfigured" }, 503);
  const g = await guard(req, env, { write: true }); if (g.err) return json({ error: g.err }, g.status);
  if ((parseInt(req.headers.get("Content-Length"), 10) || 0) > IMG_MAX) return json({ error: "img_big" }, 413);
  const buf = new Uint8Array(await req.arrayBuffer());
  if (!buf.length) return json({ error: "img_empty" }, 400);
  if (buf.length > IMG_MAX) return json({ error: "img_big" }, 413);
  const type = imgSniff(buf);
  if (!type) return json({ error: "img_type" }, 415);
  const ip = req.headers.get("CF-Connecting-IP") || "0";
  const iph = await sha(ip + "|" + (env.SALT || "pbers"));
  if (!g.admin) {   // 回数制限: 台帳(board_images)の直近1時間の自分の件数と、直近24時間の全体の件数
    await ensureImgs(env);
    try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_images_iph ON board_images(ip_hash, created)").run(); } catch (e) {}
    try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_images_created ON board_images(created)").run(); } catch (e) {}
    const now0 = Date.now();
    const [hn, dn] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM board_images WHERE ip_hash=?1 AND created>=?2").bind(iph, now0 - 3600000).first(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM board_images WHERE created>=?1").bind(now0 - 86400000).first(),
    ]);
    if (((hn && hn.n) || 0) >= IMG_PER_HOUR) return json({ error: "img_many" }, 429);
    if (((dn && dn.n) || 0) >= IMG_PER_DAY) return json({ error: "img_full" }, 429);
  }
  const rnd = new Uint8Array(12); crypto.getRandomValues(rnd);   // 12バイト → base64urlで16文字(推測不能)
  const name = btoa(String.fromCharCode(...rnd)).replace(/\+/g, "-").replace(/\//g, "_") + "." + IMG_EXT[type];
  await env.BOARD_IMG.put("b/" + name, buf, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  await ensureImgs(env);
  const uid = (await sha(ip + "|" + ymdJST() + "|" + (env.SALT || "pbers"))).slice(0, 6);
  await env.DB.prepare("INSERT INTO board_images(name,created,size,type,uid,ip_hash,ip,posted) VALUES(?1,?2,?3,?4,?5,?6,?7,0)")
    .bind(name, Date.now(), buf.length, type, uid, iph, ip).run();
  return json({ ok: true, url: imgUrlFor(env, name) });
}
async function imgServe(url, env) {
  const name = url.pathname.slice("/api/board/img/".length);
  if (!env.BOARD_IMG || !IMG_NAME_RE.test(name)) return new Response("not found", { status: 404, headers: CORS });
  const o = await env.BOARD_IMG.get("b/" + name);
  if (!o) return new Response("not found", { status: 404, headers: { ...CORS, "Cache-Control": "public, max-age=300" } });
  return new Response(o.body, { headers: {
    ...CORS,
    "Content-Type": (o.httpMetadata && o.httpMetadata.contentType) || "application/octet-stream",
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
    "ETag": o.httpEtag,
  } });
}
async function imgMarkPosted(env, body) {   // 投稿に使われた画像は掃除の対象から外す
  const names = imgNamesIn(body); if (!names.length) return;
  try {
    await ensureImgs(env);
    await env.DB.prepare("UPDATE board_images SET posted=1 WHERE name IN (" + imgPh(names.length) + ")").bind(...names).run();
  } catch (e) {}
}
// 本文群に含まれる自前画像を R2 と台帳から消す。onlyIph を渡すとその回線が上げた画像だけ消す(本人削除用)
async function imgDropIn(env, bodies, onlyIph) {
  if (!env.BOARD_IMG || !env.DB) return;
  let names = [...new Set([].concat(...bodies.map(imgNamesIn)))].slice(0, 500);
  if (!names.length) return;
  try {
    await ensureImgs(env);
    const { results } = await env.DB.prepare("SELECT name,ip_hash FROM board_images WHERE name IN (" + imgPh(names.length) + ")").bind(...names).all();
    names = (results || []).filter((r) => !onlyIph || r.ip_hash === onlyIph).map((r) => r.name);
    if (!names.length) return;
    await env.BOARD_IMG.delete(names.map((n) => "b/" + n));
    await env.DB.prepare("DELETE FROM board_images WHERE name IN (" + imgPh(names.length) + ")").bind(...names).run();
  } catch (e) {}
}
async function imgDelete(req, env) {
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  if (!env.BOARD_IMG) return json({ error: "img_unconfigured" }, 503);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const names = imgNamesIn(b.url).slice(0, 1);
  if (!names.length) return json({ error: "bad_id" }, 400);
  await env.BOARD_IMG.delete("b/" + names[0]);
  try { await ensureImgs(env); await env.DB.prepare("DELETE FROM board_images WHERE name=?1").bind(names[0]).run(); } catch (e) {}
  return json({ ok: true });
}
async function imgSweep(env) {   // 上げたまま投稿されなかった画像(24時間以上前)を消す。1回100件まで
  if (!env.BOARD_IMG || !env.DB) return;
  await ensureImgs(env);
  const { results } = await env.DB.prepare("SELECT name FROM board_images WHERE posted=0 AND created < ?1 LIMIT 100").bind(Date.now() - 86400000).all();
  const names = (results || []).map((r) => r.name);
  if (!names.length) return;
  await env.BOARD_IMG.delete(names.map((n) => "b/" + n));
  await env.DB.prepare("DELETE FROM board_images WHERE name IN (" + imgPh(names.length) + ")").bind(...names).run();
}
// imgurアルバム(/a/ ・/gallery/)の代表画像(og:image=1枚目)を解決して返す。結果はKVにキャッシュ。
// クライアントはCORSでアルバムページを取れないのでWorker側で取得する。
async function imgurResolve(url, env) {
  const a = (url.searchParams.get("a") || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 20);
  if (!a) return json({ error: "bad_id" }, 400);
  const ck = "imgur:" + a;
  try { const c = await env.PBERS_KV.get(ck); if (c !== null) return json({ ok: true, img: c || null }); } catch (e) {}
  let img = null;
  try {
    const r = await fetch("https://imgur.com/a/" + a, { headers: { "User-Agent": "Mozilla/5.0 (compatible; pbers/1.0)", "Accept-Language": "en" } });
    const h = await r.text();
    const m = h.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
           || h.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
    if (m) img = m[1].split("?")[0].replace(/&amp;/g, "&");
    if (img && !/^https:\/\/i\.imgur\.com\//i.test(img)) img = null;   // i.imgur.com の直画像だけ許可
  } catch (e) {}
  try { await env.PBERS_KV.put(ck, img || "", { expirationTtl: img ? 2592000 : 3600 }); } catch (e) {}   // 成功30日/失敗1h
  return json({ ok: true, img: img });
}
async function boardBan(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const on = b.on === false ? false : true;
  let iph = clean(b.iph, 64);
  if (!iph && b.uid) {
    const row = await env.DB.prepare("SELECT ip_hash FROM board_posts WHERE uid=?1 AND ip_hash IS NOT NULL AND ip_hash<>'' ORDER BY created DESC LIMIT 1").bind(clean(b.uid, 8)).first();
    if (row) iph = row.ip_hash;
  }
  if (!iph) return json({ error: "no_target" }, 400);
  // 期間: days(日数)。既定3日、0で無期限。モバイルのIP使い回しによる巻き込み防止のため自動失効が既定。
  const days = (b.days === 0 || b.days === "0") ? 0 : (parseInt(b.days, 10) || 3);
  try {
    const meta = { metadata: { t: Date.now(), d: days, r: "manual", uid: clean(b.uid, 8) || "" } };
    if (on) await env.PBERS_KV.put("bban:" + iph, "1", days > 0 ? { expirationTtl: days * 86400, ...meta } : meta);
    else await env.PBERS_KV.delete("bban:" + iph);
  } catch (e) { return json({ error: "kv" }, 500); }
  return json({ ok: true, banned: on, iph, days: on ? days : 0 });
}
// 管理者: ban一覧。KV の bban:* を並べ、各IPハッシュの最後の書き込み(ID・名前・スレ)を添えて誰のbanか分かるようにする。
// IPそのものは返さない。解除は /api/board/ban に {iph, on:false}。
async function boardBans(req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  const keys = [];
  let cursor;
  try {
    for (let i = 0; i < 5; i++) {
      const r = await env.PBERS_KV.list({ prefix: "bban:", cursor });
      keys.push(...r.keys);
      if (r.list_complete) break;
      cursor = r.cursor;
    }
  } catch (e) { return json({ error: "kv" }, 500); }
  const rows = keys.map((k) => ({ iph: k.name.slice(5), exp: k.expiration ? k.expiration * 1000 : 0, meta: k.metadata || null }));
  const last = {};
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_board_posts_iph ON board_posts(ip_hash, created)").run(); } catch (e) {}
  for (let i = 0; i < rows.length; i += 80) {   // D1のバインド上限に収まるよう分割
    const part = rows.slice(i, i + 80).map((r) => r.iph);
    const ph = part.map((_, j) => "?" + (j + 1)).join(",");
    try {
      const { results } = await env.DB.prepare(
        "SELECT x.ip_hash, x.uid, x.name, x.created, x.thread_id, x.no, substr(x.body,1,80) AS body, x.cnt," +
        " (SELECT t.title FROM board_threads t WHERE t.id=x.thread_id) AS title FROM (" +
        "SELECT p.*, ROW_NUMBER() OVER (PARTITION BY p.ip_hash ORDER BY p.created DESC) AS rn, COUNT(*) OVER (PARTITION BY p.ip_hash) AS cnt" +
        " FROM board_posts p WHERE p.ip_hash IN (" + ph + ")) x WHERE x.rn=1").bind(...part).all();
      for (const r of (results || [])) last[r.ip_hash] = r;
    } catch (e) {}
  }
  rows.forEach((r) => { r.last = last[r.iph] || null; });
  rows.sort((a, b) => (a.exp ? 1 : 0) - (b.exp ? 1 : 0) || ((b.last && b.last.created) || 0) - ((a.last && a.last.created) || 0));
  return json({ ok: true, bans: rows });
}
/* ページ表示回数: D1テーブル pageviews(page TEXT PRIMARY KEY, count INTEGER)。
 * ?page=<パス>&hit=1 で加算(重複はクライアント側でその日1回に制御)。?hit無しは閲覧のみ。 */
async function viewCount(url, req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  let page = (url.searchParams.get("page") || "/").slice(0, 300);
  if (page.charAt(0) !== "/") page = "/" + page;           // 自サイトのパスのみ扱う
  if (url.searchParams.get("hit") === "1") {
    await env.DB.prepare(
      "INSERT INTO pageviews(page,count) VALUES(?1,1) ON CONFLICT(page) DO UPDATE SET count=count+1"
    ).bind(page).run();
  }
  const row = await env.DB.prepare("SELECT count FROM pageviews WHERE page=?1").bind(page).first();
  return json({ page: page, count: (row && row.count) || 0 });
}

/* ================= 掲示板バックアップ(KVに日次スナップショット) ================= */
async function boardSnapshot(env) {
  const th = await env.DB.prepare("SELECT * FROM board_threads ORDER BY id").all();
  const po = await env.DB.prepare("SELECT * FROM board_posts ORDER BY id").all();
  let ed = []; try { ed = (await env.DB.prepare("SELECT * FROM board_edits ORDER BY id").all()).results || []; } catch (e) {}
  return { v: 1, at: Date.now(), threads: th.results || [], posts: po.results || [], edits: ed };
}
async function backupBoard(env, force) {
  if (!env.DB || !env.PBERS_KV) return "no db/kv";
  const date = ymdJST();
  const key = "bak:board:" + date;
  if (!force && (await env.PBERS_KV.get(key))) return "already backed up " + date;   // 1日1回
  let snap;
  try { snap = await boardSnapshot(env); } catch (e) { return "snapshot failed: " + (e && e.message); }
  const body = JSON.stringify(snap);
  await env.PBERS_KV.put(key, body);
  await env.PBERS_KV.put("bak:board:latest", body);
  const l = await env.PBERS_KV.list({ prefix: "bak:board:2" });   // 日付キー(2026-...)のみ。14日分残す
  const dates = l.keys.map((k) => k.name).sort();
  while (dates.length > 14) { await env.PBERS_KV.delete(dates.shift()); }
  return `backed up ${date}: ${snap.threads.length} threads / ${snap.posts.length} posts`;
}
async function restoreBoard(env, date) {
  if (!env.DB || !env.PBERS_KV) return "no db/kv";
  const key = date ? "bak:board:" + date : "bak:board:latest";
  const body = await env.PBERS_KV.get(key);
  if (!body) return "no backup: " + key;
  let snap; try { snap = JSON.parse(body); } catch (e) { return "bad backup json"; }
  const stmts = [
    env.DB.prepare("DELETE FROM board_posts"),
    env.DB.prepare("DELETE FROM board_threads")
  ];
  (snap.threads || []).forEach((t) => stmts.push(
    env.DB.prepare("INSERT INTO board_threads(id,board,title,created,bumped,posts,ip_hash,hidden) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)")
      .bind(t.id, t.board, t.title, t.created, t.bumped, t.posts, t.ip_hash, t.hidden)));
  (snap.posts || []).forEach((p) => stmts.push(
    env.DB.prepare("INSERT INTO board_posts(id,thread_id,no,name,body,uid,created,ip_hash,hidden,admin,ip,ua) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)")
      .bind(p.id, p.thread_id, p.no, p.name, p.body, p.uid, p.created, p.ip_hash, p.hidden, p.admin, p.ip == null ? null : p.ip, p.ua == null ? null : p.ua)));
  if (snap.edits) {   // 編集の履歴(入っていない古いバックアップの時は今のまま)
    await ensureEdits(env);
    stmts.push(env.DB.prepare("DELETE FROM board_edits"));
    snap.edits.forEach((e) => stmts.push(env.DB.prepare("INSERT INTO board_edits(id,thread_id,no,body,at,ip_hash,ip,ua) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)")
      .bind(e.id, e.thread_id, e.no, e.body, e.at, e.ip_hash, e.ip == null ? null : e.ip, e.ua == null ? null : e.ua)));
  }
  await env.DB.batch(stmts);   // 全置換(アトミック)
  return `restored ${key}: ${(snap.threads || []).length} threads / ${(snap.posts || []).length} posts`;
}

/* ---- 発信者情報開示 用: IP/UAの保管期間 & 照会 ---- */
const IP_RETENTION_DAYS = 180;   // これを過ぎた投稿は ip/ua を消す(投稿自体は残す)
async function purgeOldIps(env) {
  if (!env.DB) return;
  const cutoff = Date.now() - IP_RETENTION_DAYS * 86400000;
  await env.DB.prepare("UPDATE board_posts SET ip=NULL, ua=NULL WHERE ip IS NOT NULL AND created < ?1").bind(cutoff).run();
  try { await env.DB.prepare("UPDATE board_edits SET ip=NULL, ua=NULL WHERE ip IS NOT NULL AND at < ?1").bind(cutoff).run(); } catch (e) {}
  try { await env.DB.prepare("UPDATE board_images SET ip=NULL WHERE ip IS NOT NULL AND created < ?1").bind(cutoff).run(); } catch (e) {}
}
// 管理照会(RUN_KEY保護): 特定レスの IP/UA/日時 を返す。開示請求対応・むやみに使わない
async function boardLookup(url, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  const tid = parseInt(url.searchParams.get("thread"), 10);
  const no = parseInt(url.searchParams.get("no"), 10);
  if (!tid || !no) return json({ error: "need thread & no" }, 400);
  const row = await env.DB.prepare(
    "SELECT thread_id,no,name,body,uid,created,ip,ua,ip_hash,hidden,admin FROM board_posts WHERE thread_id=?1 AND no=?2"
  ).bind(tid, no).first();
  if (!row) return json({ error: "not_found" }, 404);
  row.created_iso = new Date(row.created).toISOString();
  try { row.edits = (await env.DB.prepare("SELECT body,at,ip,ua,ip_hash FROM board_edits WHERE thread_id=?1 AND no=?2 ORDER BY id").bind(tid, no).all()).results || []; } catch (e) {}   // body=前の文, at/ip=書き換えた時
  return json(row);
}

// 通行証: 一度ロボット確認に通った回線は TS_PASS_MS の間、確認を省く。中身は「期限.署名」。
// 署名は回線(IPv4はそのまま、IPv6は先頭64ビット)と期限から作るので、別の回線では使えず期限も書き換えられない。保存もしない。
const TS_PASS_MS = 24 * 3600e3;
function ipNet(ip) {
  if (!ip.includes(":")) return ip;
  const [a, b] = ip.split("::"), h = a ? a.split(":") : [];
  if (b !== undefined) { const t = b ? b.split(":") : []; while (h.length + t.length < 8) h.push("0"); h.push(...t); }
  return h.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(":");
}
async function tsPassSig(exp, ip, env) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TURNSTILE_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const m = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("tspass|" + exp + "|" + ipNet(ip)));
  return [...new Uint8Array(m)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function tsPassNew(ip, env) {
  const exp = Date.now() + TS_PASS_MS;
  return exp + "." + (await tsPassSig(exp, ip, env));
}
async function tsPassOk(pass, ip, env) {
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(String(pass || ""));
  if (!m || +m[1] <= Date.now() || +m[1] > Date.now() + TS_PASS_MS) return false;
  return m[2] === (await tsPassSig(+m[1], ip, env));
}
async function verifyTurnstile(token, ip, env) {
  if (!token) return false;
  try {   // 外部通信の失敗で掲示板が500にならないよう保護(失敗時は不許可=クリーンな400)
    const form = new URLSearchParams();
    form.set("secret", env.TURNSTILE_SECRET);
    form.set("response", token);
    form.set("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const d = await r.json().catch(() => ({}));
    return !!d.success;
  } catch (e) {
    return false;
  }
}

/* ================= 記事(articles) ================= *
 * D1: board_articles(slug PK, title, body[Markdown], description, tags, status[draft|published], created, updated)
 * 公開状態は KV 'articles_public' ("1"で一般公開)。管理はエディタ /write/ から。
 * 認証は掲示板と同じ X-Board-Key(=env.BOARD_KEY)。Pages Functions は cookie 'pbers_ak' を
 * X-Board-Key に載せ替えて呼ぶので、管理者は SSR ページでも中身が見える。
 */
let _artReady = false;
async function ensureArticles(env) {
  if (_artReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_articles(slug TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, description TEXT DEFAULT '', tags TEXT DEFAULT '', status TEXT DEFAULT 'draft', created INTEGER NOT NULL, updated INTEGER NOT NULL)").run();
  // 著者カラム(既存テーブルには後付け。存在時はエラーになるので握りつぶす)
  try { await env.DB.prepare("ALTER TABLE board_articles ADD COLUMN author TEXT DEFAULT ''").run(); } catch (e) {}
  try { await env.DB.prepare("ALTER TABLE board_articles ADD COLUMN author_token TEXT DEFAULT ''").run(); } catch (e) {}
  // 寄稿者(ライター)ロスター。管理者が name を登録すると token を発行して本人へ渡す。
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS board_writers(token TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL)").run();
  _artReady = true;
  try {   // 初回のみ見本記事を1本シード(空のときだけ)
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_articles").first();
    if (c && c.n === 0) {
      const now = Date.now();
      await env.DB.prepare("INSERT INTO board_articles(slug,title,body,description,tags,status,created,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)")
        .bind("polandball-towa", SEED_ART.title, SEED_ART.body, SEED_ART.description, SEED_ART.tags, "published", now, now).run();
    }
  } catch (e) {}
}
async function articlesPublic(env) {
  try { return (await env.PBERS_KV.get("articles_public")) === "1"; } catch (e) { return false; }
}
// 記事の権限判定: 管理者(BOARD_KEY) / 寄稿者(board_writers の token) / なし。X-Board-Key を使う。
async function authRole(req, env) {
  const k = req.headers.get("X-Board-Key") || "";
  if (!k) return { role: null, name: "", token: "" };
  if (env.BOARD_KEY && k === env.BOARD_KEY) return { role: "admin", name: "運営", token: "" };
  try {
    await ensureArticles(env);
    const w = await env.DB.prepare("SELECT token,name FROM board_writers WHERE token=?1").bind(k).first();
    if (w) return { role: "writer", name: w.name, token: w.token };
  } catch (e) {}
  return { role: null, name: "", token: "" };
}
function genToken() {
  return "w_" + [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function artMe(req, env) { const a = await authRole(req, env); return json({ role: a.role, name: a.name }); }
async function artWriters(req, env) {
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  const { results } = await env.DB.prepare("SELECT token,name,created FROM board_writers ORDER BY created DESC").all();
  return json({ ok: true, writers: results || [] });
}
async function artWriterAdd(req, env) {
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  let b; try { b = await req.json(); } catch (e) { b = {}; }
  const name = clean(b.name, 40); if (!name) return json({ error: "no_name" }, 400);
  const token = genToken();
  await env.DB.prepare("INSERT INTO board_writers(token,name,created) VALUES(?1,?2,?3)").bind(token, name, Date.now()).run();
  return json({ ok: true, token, name });
}
async function artWriterDel(req, env) {
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  let b; try { b = await req.json(); } catch (e) { b = {}; }
  await env.DB.prepare("DELETE FROM board_writers WHERE token=?1").bind(clean(b.token, 60)).run();
  return json({ ok: true });
}
function slugify(s) {
  return String(s || "").trim().toLowerCase()
    .replace(/[^\w぀-ヿ一-鿿-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || ("a" + Date.now());
}
const ART_COLS = "SELECT slug,title,description,tags,status,author,created,updated FROM board_articles";
async function artList(url, req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  const a = await authRole(req, env), pub = await articlesPublic(env);
  const view = url.searchParams.get("view");   // 'paper'=公開ページ用(published のみ) / 既定=エディタ用(役割別)
  if (view === "paper") {
    if (!pub && a.role !== "admin") return json({ public: pub, role: a.role, admin: a.role === "admin", gated: true, items: [] });
    const { results } = await env.DB.prepare(ART_COLS + " WHERE status='published' ORDER BY created DESC").all();
    return json({ public: pub, role: a.role, admin: a.role === "admin", gated: false, items: results || [] });
  }
  if (a.role === "admin") {
    const { results } = await env.DB.prepare(ART_COLS + " ORDER BY (status='review') DESC, updated DESC").all();
    return json({ public: pub, role: "admin", admin: true, gated: false, items: results || [] });
  }
  if (a.role === "writer") {
    const { results } = await env.DB.prepare(ART_COLS + " WHERE author_token=?1 ORDER BY updated DESC").bind(a.token).all();
    return json({ public: pub, role: "writer", admin: false, gated: false, items: results || [] });
  }
  if (!pub) return json({ public: pub, role: null, admin: false, gated: true, items: [] });
  const { results } = await env.DB.prepare(ART_COLS + " WHERE status='published' ORDER BY created DESC").all();
  return json({ public: pub, role: null, admin: false, gated: false, items: results || [] });
}
async function artPage(url, req, env) {
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  const slug = (url.searchParams.get("slug") || "").slice(0, 120);
  const admin = isAdmin(req, env), pub = await articlesPublic(env);
  if (!slug) {   // index(一覧)用
    if (!pub && !admin) return json({ public: pub, admin, gated: true, index: true, items: [] });
    const sql = admin
      ? "SELECT slug,title,description,tags,status,created,updated FROM board_articles ORDER BY (status='published') DESC, created DESC"
      : "SELECT slug,title,description,tags,status,created,updated FROM board_articles WHERE status='published' ORDER BY created DESC";
    const { results } = await env.DB.prepare(sql).all();
    return json({ public: pub, admin, gated: false, index: true, items: results || [] });
  }
  const a = await env.DB.prepare("SELECT * FROM board_articles WHERE slug=?1").bind(slug).first();
  if (!a) return json({ public: pub, admin, found: false });
  const viewable = admin || (pub && a.status === "published");
  if (!viewable) return json({ public: pub, admin, found: true, gated: true, status: a.status });
  return json({
    public: pub, admin, found: true, gated: false, status: a.status,
    slug: a.slug, title: a.title, description: a.description || "", author: a.author || "",
    tags: (a.tags || "").split(",").map((s) => s.trim()).filter(Boolean),
    created: a.created, updated: a.updated, html: mdToHtml(a.body || "")
  });
}
async function artRaw(url, req, env) {
  const a = await authRole(req, env);
  if (a.role !== "admin" && a.role !== "writer") return json({ error: "forbidden" }, 403);
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  const slug = (url.searchParams.get("slug") || "").slice(0, 120);
  const row = await env.DB.prepare("SELECT * FROM board_articles WHERE slug=?1").bind(slug).first();
  if (!row) return json({ found: false });
  if (a.role === "writer" && (row.author_token || "") !== a.token) return json({ error: "not_owner" }, 403);
  return json({ found: true, slug: row.slug, title: row.title, body: row.body, description: row.description || "", tags: row.tags || "", status: row.status, author: row.author || "", created: row.created, updated: row.updated });
}
async function artSave(req, env) {
  const a = await authRole(req, env);
  if (a.role !== "admin" && a.role !== "writer") return json({ error: "forbidden" }, 403);
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  let b; try { b = await req.json(); } catch (e) { return json({ error: "bad_json" }, 400); }
  const title = clean(b.title, 200), body = clean(b.body, 60000);
  if (!title) return json({ error: "no_title" }, 400);
  let slug = clean(b.slug, 120); if (!slug) slug = slugify(title);
  const desc = clean(b.description, 300), tags = clean(b.tags, 200);
  const now = Date.now();
  const old = clean(b.oldSlug, 120);
  const ex = await env.DB.prepare("SELECT created,author,author_token FROM board_articles WHERE slug=?1").bind(old || slug).first();
  // ライターは自分の記事のみ編集可
  if (a.role === "writer" && ex && (ex.author_token || "") !== a.token) return json({ error: "not_owner" }, 403);
  const created = ex ? ex.created : now;
  // ステータス: 直接公開モード。管理者・寄稿者とも draft/review/published を設定可能
  // (寄稿者は自分の記事のみ。所有権チェックは上で実施済み)。
  const status = ["draft", "review", "published"].indexOf(b.status) >= 0 ? b.status : "draft";
  // 著者: ライターは自分名固定。管理者は入力があれば設定、無ければ既存を保持。
  let author, author_token;
  if (a.role === "writer") { author = a.name; author_token = a.token; }
  else {
    author = ex ? (ex.author || "") : "";
    if (typeof b.author === "string" && b.author.trim()) author = clean(b.author, 60);
    author_token = ex ? (ex.author_token || "") : "";
  }
  if (old && old !== slug) { try { await env.DB.prepare("DELETE FROM board_articles WHERE slug=?1").bind(old).run(); } catch (e) {} }
  await env.DB.prepare("INSERT INTO board_articles(slug,title,body,description,tags,status,author,author_token,created,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(slug) DO UPDATE SET title=?2,body=?3,description=?4,tags=?5,status=?6,author=?7,author_token=?8,updated=?10")
    .bind(slug, title, body, desc, tags, status, author, author_token, created, now).run();
  return json({ ok: true, slug, status });
}
async function artDelete(req, env) {
  const a = await authRole(req, env);
  if (a.role !== "admin" && a.role !== "writer") return json({ error: "forbidden" }, 403);
  if (!env.DB) return json({ error: "db_unconfigured" }, 503);
  await ensureArticles(env);
  let b; try { b = await req.json(); } catch (e) { return json({ error: "bad_json" }, 400); }
  const slug = clean(b.slug, 120);
  if (a.role === "writer") {
    const row = await env.DB.prepare("SELECT author_token FROM board_articles WHERE slug=?1").bind(slug).first();
    if (row && (row.author_token || "") !== a.token) return json({ error: "not_owner" }, 403);
  }
  await env.DB.prepare("DELETE FROM board_articles WHERE slug=?1").bind(slug).run();
  return json({ ok: true });
}
async function artPublicSet(req, env) {
  if (!isAdmin(req, env)) return json({ error: "forbidden" }, 403);
  let b; try { b = await req.json(); } catch (e) { b = {}; }
  const on = b.on === 1 || b.on === "1" || b.on === true;
  await env.PBERS_KV.put("articles_public", on ? "1" : "0");
  return json({ ok: true, public: on });
}

/* Markdown → HTML(簡易)。gen_data.py の pure-python 版と同等の記法に対応。 */
function mdEsc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
// 属性値を安全化する。u は mdEsc 済み(& < > は実体化済み)前提。
// (1) javascript:/data:/vbscript:/file: 等の危険スキームを拒否(http/https/mailto と相対URLのみ許可)、
// (2) 属性を抜け出せる引用符(" ')を実体化。戻り値が null のときはリンク/画像にせずテキスト表示する。
function mdSafeUrl(u) {
  var probe = String(u == null ? "" : u).replace(/&amp;/g, "&").replace(/[\u0000- ]+/g, "").toLowerCase();
  if (/^(?:javascript|data|vbscript|file):/.test(probe)) return null;          // 危険スキームは不許可
  var scheme = (probe.match(/^([a-z][a-z0-9+.\-]*):/) || [])[1];                // スキームがあれば許可リストで判定
  if (scheme && scheme !== "http" && scheme !== "https" && scheme !== "mailto") return null;
  return String(u).replace(/"/g, "&quot;").replace(/'/g, "&#39;");             // 属性破壊防止
}
function mdAttrEsc(s) { return String(s == null ? "" : s).replace(/"/g, "&quot;"); }   // alt など属性用に引用符を無害化
function mdInline(s) {
  s = mdEsc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, a, u) => {
    const su = mdSafeUrl(u);
    return su ? '<img src="' + su + '" alt="' + mdAttrEsc(a) + '" loading="lazy">' : a;   // 危険URLはaltテキストのみ
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
    const su = mdSafeUrl(u);
    if (!su) return t;                                                          // 危険URLはリンク化せずテキストのみ
    return '<a href="' + su + '"' + (/^https?:/i.test(su) ? ' target="_blank" rel="noopener"' : '') + '>' + t + '</a>';
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  return s;
}
function mdToHtml(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const out = []; let para = [], i = 0;
  const flush = () => { if (para.length) { const t = para.join(" ").trim(); if (t) out.push("<p>" + mdInline(t) + "</p>"); para = []; } };
  while (i < lines.length) {
    const st = lines[i].trim();
    if (!st) { flush(); i++; continue; }
    if (/^-{3,}$/.test(st)) { flush(); out.push("<hr>"); i++; continue; }
    let m = st.match(/^(#{1,6})\s+(.*)$/);
    if (m) { flush(); const lv = m[1].length, tag = lv <= 2 ? "h2" : (lv === 3 ? "h3" : "h4"); out.push("<" + tag + ">" + mdInline(m[2].trim()) + "</" + tag + ">"); i++; continue; }
    if (st[0] === ">") { flush(); const buf = []; while (i < lines.length && lines[i].trim()[0] === ">") { buf.push(lines[i].replace(/^\s*>\s?/, "")); i++; } out.push("<blockquote>" + mdInline(buf.join(" ").trim()) + "</blockquote>"); continue; }
    if (/^[-*]\s+/.test(st)) { flush(); const it = []; while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) { it.push(lines[i].trim().replace(/^[-*]\s+/, "")); i++; } out.push("<ul>" + it.map((x) => "<li>" + mdInline(x) + "</li>").join("") + "</ul>"); continue; }
    if (/^\d+\.\s+/.test(st)) { flush(); const it = []; while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) { it.push(lines[i].trim().replace(/^\d+\.\s+/, "")); i++; } out.push("<ol>" + it.map((x) => "<li>" + mdInline(x) + "</li>").join("") + "</ol>"); continue; }
    para.push(st); i++;
  }
  flush();
  return out.join("\n");
}

const SEED_ART = {
  title: "ポーランドボールとは？ 歴史・ルール・日本での広がりをやさしく解説",
  description: "ポーランドボール(Polandball／カントリーボール)とは何かを、誕生の歴史から独特の作画ルール、日本での「ポーランドボーラー(PBer)」文化の広がりまで、はじめての人にもわかりやすく解説します。",
  tags: "解説,入門,ポーランドボール",
  body: [
    "**ポーランドボール(Polandball)** は、国や地域を「丸いキャラクター(ボール)」として描き、その国旗をまとわせて、歴史や国際関係、あるあるネタを風刺・コメディとして表現するインターネット発の文化です。「**カントリーボール(Countryball)**」とも呼ばれます。この記事では、ポーランドボールとは何かを、はじめての人にもわかるように整理して紹介します。",
    "",
    "## どんなもの？ ひと目でわかる特徴",
    "",
    "ポーランドボールの世界には、ゆるやかに共有されている「お約束」があります。",
    "",
    "- **国＝ボール**：それぞれの国を、国旗の模様をつけた丸い球体として描く。",
    "- **味のある作画**：あえて手描き風・ラフなタッチで描かれることが多く、素朴さそのものが魅力になっている。",
    "- **独特の言葉づかい**：わざと崩した英語(ブロークンイングリッシュ)でしゃべるのが定番。カタコトな感じがコメディを生む。",
    "- **国ごとのキャラ付け**：歴史や地理、国民性のステレオタイプを、あくまでネタとしてデフォルメして描く。",
    "",
    "こうした「様式」を共有しているからこそ、作者が違っても同じ世界観として楽しめるのがポーランドボールの面白いところです。",
    "",
    "## 名前の由来と歴史",
    "",
    "ポーランドボールは、2009年ごろに海外のインターネット掲示板(イメージボード)の国際交流板で生まれたとされています。ある投稿者が、ポーランドをネタにした簡素な絵のコマ漫画を投稿したのが広まりのきっかけと言われ、そこから「国をボールとして描く」というスタイルが世界中のユーザーに模倣され、ジャンルとして定着していきました。",
    "",
    "「ポーランドボール」という名前はこの発祥に由来しますが、今では特定の国に限らず、世界中の国・地域が登場する総称として使われています。掲示板からReddit、そしてYouTubeやSNSへと舞台を移しながら、10年以上にわたって作られ続けている、息の長いネットカルチャーです。",
    "",
    "## 日本での広がり ―「ポーランドボーラー(PBer)」",
    "",
    "日本でも、ポーランドボールを題材にした動画を作るクリエイターが数多く活動しています。こうした作り手は親しみを込めて **「ポーランドボーラー(PBer)」** と呼ばれます。",
    "",
    "日本のポーランドボーラーの作品は、世界史・地理・国際情勢をテーマにしたものが多く、合成音声やゆっくり系のナレーションを用いた解説スタイルと相性が良いのが特徴です。ショート動画で気軽に楽しめるものから、じっくり作り込まれたロング動画まで、作風の幅もどんどん広がっています。",
    "",
    "## PBersでできること",
    "",
    "このサイト **[PBers](/)** では、日本で活動するポーランドボーラーの登録者数・総再生数・投稿数などの公開データを横断的に集計し、ランキングや成長の推移としてまとめています。ファン同士が語り合える[掲示板](/board/)もあります。",
    "",
    "> ポーランドボールは、国という大きなものを「丸くてかわいいボール」に落とし込み、歴史や国際関係を身近に感じさせてくれる文化です。まずは気になった作品をひとつ、のぞいてみてください。"
  ].join("\n")
};
