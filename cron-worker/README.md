# PBers Cron Worker (統計トリガー + WebSub 新着通知)

`worker.js` を Cloudflare Worker(ダッシュボードの `pbers-cron`)に貼り替えて使う。

## コマンドでデプロイ(2026-12-19〜。ダッシュボードに貼ってもよい)
`wrangler.jsonc` に つなぎ先・変数・cron をダッシュボードと同じ内容で書いてある。`cron-worker/` で:
```bash
npx wrangler deploy --dry-run   # つなぎ先の一覧を確認
npx wrangler deploy
npx wrangler rollback           # 前の版に戻す
```
- ダッシュボードで つなぎ先・変数・cron を変えたら、`wrangler.jsonc` も同じにする(デプロイするとこの内容に揃う)。
- 秘密の鍵は Cloudflare にだけあり、`keep_vars` でそのまま残る。`wrangler.jsonc` には書かない。

## セットアップ手順

### 1. KV を作成してバインド
1. Cloudflare → **Workers & Pages → KV → Create namespace**（例: `pbers_kv`）
2. Worker `pbers-cron` → **Settings → Variables → KV Namespace Bindings**
   - Variable name: **`PBERS_KV`** / Namespace: いま作った `pbers_kv`

### 2. Secret / Variable を登録
Worker → **Settings → Variables and Secrets**

| 名前 | 種類 | 値 |
|---|---|---|
| `GH_TOKEN` | Secret | GitHub の fine-grained token（既存） |
| `RUN_KEY` | Secret | 手動実行用の合言葉（既存） |
| `HUB_SECRET` | Secret | 任意の秘密文字列（署名検証用・新規） |
| `CALLBACK_URL` | Variable(Text) | `https://pbers-cron.<あなたのサブドメイン>.workers.dev/yt` |

### 3. コードを貼り替え
Worker の **Edit code** で中身を全部消して `worker.js` を貼り付け → **Deploy**。

### 4. Cron を確認
**Settings → Triggers → Cron Triggers** に `0 3,9,15,21 * * *`（既存）。JST 0時(UTC 15時)の回だけ、統計取得(daily.yml)も workflow_dispatch で起動する（Secret `GH_TOKEN` が必要。GitHub の schedule は遅れるので予備扱い）。
※このcronで「統計取得＋購読のリース更新」が毎回走る（購読は失効しない）。

### 5. 購読を開始
ブラウザで下記を開く:

```
https://pbers-cron.<サブドメイン>.workers.dev/subscribe?key=<RUN_KEY>
```

- 無料プランの「1リクエスト最大50サブリクエスト」上限のため、**1回で30チャンネルずつ**購読する。
- 返り値の例: `subscribed 30/30 (ch 0..30 of 92). next=30`
- **全部購読するには、続けて数回叩く**（`next=30 → 60 → 90 → 0`）。KVの `subcursor` が巡回位置を覚えている。
- 以降は cron（6時間ごと）が自動で30件ずつ巡回し、リースを更新し続ける。
- 購読すると直後に Hub が確認 GET（`/yt`）＋各チャンネルの最新動画を初回通知（`POST /yt`）してくるので、`/videos` にデータが入り始める。

### 6. 動作確認
- どれかのチャンネルが新着動画を上げる（またはあなたのテスト動画）と、数秒後に `POST /yt` へ通知が届く。
- `https://pbers-cron.<サブドメイン>.workers.dev/videos` を開いて、最新動画 JSON が入っていれば成功。

## 掲示板の画像アップロード(R2)

掲示板の投稿欄から画像を直接上げられるようにする設定。**R2 を付けるまでは添付ボタンは出ない**(従来どおり imgur のURLを貼る方式だけ)。

1. Cloudflare → **R2 → Create bucket**（例: `pbers-board-img`）
2. Worker `pbers-cron` → **Settings → Bindings → Add → R2 bucket**
   - Variable name: **`BOARD_IMG`** / Bucket: いま作ったバケット
3. （推奨）バケット → **Settings → Custom Domains → Connect Domain** で `img.pbers.com` を付け、
   Worker の Variable(Text) に **`IMG_BASE` = `https://img.pbers.com`** を登録。
   - これで画像は Cloudflare の CDN から直接配信され、Worker のリクエスト数(無料枠 10万/日)を消費しない。
   - 未設定でも動く(その場合は `https://pbers-cron.../api/board/img/<名前>` を Worker 経由で配信)。
   - 一度 `IMG_BASE` を付けたら外さない(貼られたURLがそのドメインになるため)。
4. `worker.js` を貼り替えて Deploy。D1 の `board_images` 表は初回アップロード時に自動作成。

仕組み:
- ブラウザ側で描き直してから送る → EXIF(撮影場所など)が消え、長辺2048pxに縮む。PNGはそのまま(重ければWebP)、写真はWebP、GIFはアニメを残すため無加工。4MB・1投稿4枚まで。
- サーバーは中身の先頭バイトで種類を判定(PNG/JPEG/GIF/WebP以外は拒否)。名前は推測できない16文字。
- 回数制限: 1回線 30枚/時、サイト全体 1500枚/日。ban中の回線は不可。
- 投稿されなかった画像は cron で24時間後に削除。本人がレスを削除すると、本人が上げた画像も消える。管理者の完全削除・ID一括削除・スレ削除でも消える。管理者は画像だけ消すこともできる(「画像削除」ボタン)。
- 発信者情報開示用に IP を `board_images.ip` に内部保存(レスと同じく保管期間後に自動削除)。

## サイト側
サイトは `window.PBERS_VIDEOS_API` に Worker の `/videos` URL を設定すると「最新動画」を表示する（`index.html` 参照）。
例: `window.PBERS_VIDEOS_API = "https://pbers-cron.<サブドメイン>.workers.dev/videos";`

## 仕組みメモ
- Topic: `https://www.youtube.com/xml/feeds/videos.xml?channel_id=UCxxxx`
- Hub: `https://pubsubhubbub.appspot.com/`
- 監視対象は `https://pbers.pages.dev/channels.json`（`gen_data.py` が自動生成）。
- 通知はタイトル編集でも飛ぶため `videoId` で重複排除。削除通知は無視。
- リースは最大約10日。cron で毎回再購読して更新。

## Discord 連携(掲示板 ⇄ Discord)

**2026-12-16 から停止中**(worker.js の `DC_ON = false`)。非表示・削除だけは Discord の写しにも反映する。

掲示板の各チャンネルを Discord のフォーラムとして写し、Discord からの書き込みも掲示板に載せる。
- 掲示板 → Discord: スレ = フォーラムの投稿、レス = その中のメッセージ(書き込みと同時)。
- Discord → 掲示板: フォーラムの新しい投稿 = 新スレ、返信 = レス(1分ごとの cron で読む)。名前は「表示名＠Discord」、書き込みIDは Discord のユーザーから日替り。
  出禁・連投・URLスパム・名前の保護は掲示板と同じ。載せられなかった時は Discord のスレに短い案内を返す。画像の添付は R2 に写して載せる。
- 掲示板で非表示・削除したものは Discord からも消える(Discord 由来の書き込みも)。Discord での編集・削除は掲示板に反映しない。
- カテゴリ「PBers掲示板」の中に、お知らせ / 📌pbサーバーの案内 + `pb｜…` / 📌雑談サーバーの案内 + `雑｜…` / 要望・報告。
  お知らせは返信だけ可(新しい投稿は掲示板の管理人だけ)。案内チャンネルは読むだけ。

1. https://discord.com/developers/applications → **New Application** → **Bot** で **Reset Token** してトークンを控える(他人に見せない)。
   同じ Bot の画面で **Privileged Gateway Intents → MESSAGE CONTENT INTENT** をオンにする(Discord→掲示板で本文を読むのに必要)。
2. Worker `pbers-cron` → **Settings → Variables and Secrets** に **`DISCORD_BOT_TOKEN`**(Secret)としてトークンを登録。
3. ボットをサーバーに招待(`<APPLICATION_ID>` はアプリの General Information にある ID):
   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot&permissions=326686043152
   ```
4. `worker.js` を貼り替えて Deploy。**Settings → Triggers → Cron Triggers** に **`* * * * *`**(毎分)を追加(既存の cron はそのまま)。
   毎分の cron は Discord の読み取りだけを行い、購読更新・バックアップ等は既存の cron のときだけ動く。
5. Discord で開発者モードを有効にし、サーバーを右クリック → **サーバーIDをコピー**。ブラウザで下記を開く:
   ```
   https://pbers-cron.<サブドメイン>.workers.dev/discord/setup?key=<RUN_KEY>&guild=<サーバーID>
   ```
   再実行すると、あるチャンネルは権限・説明を今の設定に更新し、無い物だけ作り、案内文を書き換える。

- 対応表は D1 の `board_dc_cfg` / `board_dc_th` / `board_dc_msg` / `board_dc_cur`(初回に自動作成)。
- 連携前からあるスレは、次に掲示板へ書き込みがあった時に「1レス目 + その書き込み」でフォーラムに現れる。
- 掲示板でチャンネルを移したスレは、Discord では元のフォーラムに残る。
- `DISCORD_BOT_TOKEN` を消せば連携は止まる(掲示板には影響しない)。

## PBドロップのランキング(/api/drop/*)
- `POST /api/drop/start` … 1ゲームごとの札、`POST /api/drop/score` … 記録を登録(札1枚につき1回)、
  `GET /api/drop/rank?p=day|all` … 今日/歴代の上位30人、`POST /api/drop/delete` … 管理者がその人の記録を消す
- テーブルは `drop_runs` / `drop_users`(初回に自動作成)。端末の鍵は `X-Drop-Key` ヘッダー

## スレの自動更新
スレを開いている間、`GET /api/board/new?id=&after=` で手元の最後のレスより後だけを取って足す(1回 D1 2〜5行)。
次に聞くまでの秒数は Worker の `LIVE` が決める: 直近10分に5レス以上=10秒 / 10分以内に書き込み=20秒 / 1時間以内=30秒 / それより静か=60秒。
**アクセスが増えすぎたら `LIVE` の秒数を増やしてデプロイするだけ**(開いている画面にも次の回から効く)。
別のタブを見ている間・15分操作がない時・1000レス到達で止まる(画面側は assets/app.js の `liveStart`)。
