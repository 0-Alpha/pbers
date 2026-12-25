/* PB予測市場。架空のコイン PBC で、PB界隈の出来事が「いつ起きるか」を売り買いする。
   値付けは Worker の /api/pm(LMSR)。値段 = みんなの予想する確率で、選択肢の合計は100%。
   当たった選択肢の株は 1株 = 1 PBC。PBC は毎日受け取れる遊び用のコインで、お金や景品には交換できない。
   各選択肢は液体の入った瓶で見せる。液面の高さ = 値段。売り買いすると液面が揺れて動く。 */
(function () {
  var KEY = 'pbers_pm_key';
  var MKEY = 'pbers_pm_mid';
  var MID = (function () {   // ?m=市場ID > 前に見た市場 > 一覧の先頭
    var m = (location.search.match(/[?&]m=([\w-]+)/) || [])[1];
    if (m) return m;
    try { return localStorage.getItem(MKEY) || ''; } catch (e) { return ''; }
  })();
  var list = null, rank = null, boardKey = '';
  var COLORS = ['#ffb347', '#ff7f50', '#f2547a', '#c455c4', '#8063ea', '#4f86ec'];   // 時期の順(早い→遅い)
  // 色: チャンネルの選択肢はそのチャンネルのテーマカラー(サイト共通)。1位争いの「それ以外」は灰色
  function col(i) {
    var o = mk && mk.outcomes[i]; if (!o) return COLORS[i % COLORS.length];
    if (o.ch) {
      var c = chan(o.ch);
      if (c && c.row && c.row.color) return i > 0 && mk.kind === 'pass' && col(0) === c.row.color ? '#8b909a' : c.row.color;   // 2人が同じ色なら「いいえ」は灰色
    }
    if (mk.kind === 'top' && !o.ch) return '#8b909a';
    return o.color || COLORS[i % COLORS.length];
  }
  var root = null, api = '', ctx = null, mk = null, sel = -1, side = 'buy', amount = '', busy = false;
  var jars = [], raf = 0, visible = true, timer = 0, lastBal = null, msg = null, hover = -1;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function key() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
  function newKey() {
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    var k = [].map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    try { localStorage.setItem(KEY, k); } catch (e) {}
    return k;
  }
  function pct(p) { var v = p * 100; return v >= 99.5 ? '>99' : v < 0.5 ? (v > 0 ? '<1' : '0') : String(Math.round(v)); }
  function coin(n) { return Math.floor(n + 1e-9).toLocaleString('ja-JP'); }
  function feeTxt(f) { return (f < 10 ? (Math.ceil(f * 10) / 10).toFixed(1) : Math.ceil(f).toLocaleString('ja-JP')) + ' PBC'; }
  function num1(n) { return (Math.round(n * 10) / 10).toLocaleString('ja-JP', { maximumFractionDigits: 1 }); }
  function md(ms) { var d = new Date(ms + 9 * 3600e3); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); }
  function mdj(ms) { var d = new Date(ms + 9 * 3600e3); return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日'; }
  function man(n) { return (Math.round(n / 1000) / 10).toLocaleString('ja-JP') + '万人'; }

  function req(path, body) {
    var h = {}; var k = key(); if (k) h['X-PM-Key'] = k;
    if (boardKey) h['X-Board-Key'] = boardKey;
    if (body) h['Content-Type'] = 'application/json';
    return fetch(api + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return { error: 'bad_response' }; }).then(function (j) { j._status = r.status; return j; }); });
  }

  /* ---- LMSR(サーバーと同じ式。見積もり用) ---- */
  // 手数料(mk.fee、1%)は買うときは払う額から、売るときは受け取る額から引かれて消える
  function buyQuote(i, X) {
    var b = mk.b, p = mk.prices[i], f = X * (mk.fee || 0);
    var d = b * Math.log1p(Math.expm1((X - f) / b) / p);
    return { shares: d, fee: f, prices: shift(i, d) };
  }
  function sellQuote(i, d) {
    var b = mk.b, p = mk.prices[i];
    var g = -b * Math.log1p(p * Math.expm1(-d / b)), f = g * (mk.fee || 0);
    return { pbc: g - f, fee: f, prices: shift(i, -d) };
  }
  function shift(i, d) {   // 選択肢 i の株が d 増えた後の値段
    var p = mk.prices[i], g = Math.exp(d / mk.b), den = 1 - p + p * g;
    return mk.prices.map(function (x, j) { return !mk.alive[j] ? 0 : j === i ? p * g / den : x / den; });
  }
  // 全部の選択肢が締め切られて、判定を待っている間
  function waiting() { return mk.winner == null && !mk.alive.some(Boolean); }
  function held(i) {
    var r = mk && mk.me && mk.me.pos.filter(function (x) { return x.oi === i; })[0];
    return r ? r.shares : 0;
  }

  /* ---- 今の登録者数と直近30日の伸び ---- */
  function chan(id) { return id && ctx && ctx.chan ? ctx.chan(id) : null; }
  function chanName(id) { var c = chan(id); return c && c.row ? String(c.row.name).trim() : ''; }
  function pace(chId, goal) {
    var c = chan(chId || mk.ch);
    if (!c || !c.series || !c.row) return null;
    var days = c.series.days, s = c.series.subs, last = -1;
    for (var i = s.length - 1; i >= 0; i--) if (s[i] != null) { last = i; break; }
    if (last < 0) return null;
    var from = -1;
    for (var j = Math.max(0, last - 30); j < last; j++) if (s[j] != null) { from = j; break; }
    if (from < 0) return null;
    var span = (Date.parse(days[last]) - Date.parse(days[from])) / 864e5;
    var now = Math.max(c.row.subs || 0, s[last]);
    var rate = span > 0 ? (s[last] - s[from]) / span : 0;
    var out = { subs: now, rate: rate, left: Math.max(0, (goal || mk.goal || 0) - now) };
    return out;
  }

  /* ---- 再生数の対決(kind: views): 2人の、判定に使う期間のここまでの再生数。まだ始まっていなければ直近30日 ---- */
  function duel() {
    var cs = (mk.chs || []).map(chan);
    if (cs.length < 2 || !cs.every(function (c) { return c && c.series && c.series.views; })) return null;
    var days = cs[0].series.days, vs = cs.map(function (c) { return c.series.views; });
    var ok = function (i) { return vs.every(function (v) { return v[i] != null; }); };
    var next = function (day) { for (var i = 0; i < days.length; i++) if (days[i] >= day && ok(i)) return i; return -1; };   // その日か、無ければ次の記録
    var last = days.length - 1; while (last >= 0 && !ok(last)) last--;
    if (last < 1) return null;
    var a = mk.from ? next(mk.from) : -1, z = mk.to ? next(mk.to) : -1, live = a >= 0 && a < last;
    if (live) { if (z > a) last = z; }
    else a = next(new Date(Date.parse(days[last]) - 30 * 864e5).toISOString().slice(0, 10));
    if (a < 0 || a >= last) return null;
    return { live: live, day: days[last], v: vs.map(function (v) { return v[last] - v[a]; }) };
  }
  function manV(n) { return Math.round(n / 1e4).toLocaleString('ja-JP') + '万回'; }

  /* ---- 描画 ---- */
  function render() {
    if (!root) return;
    if (!mk) { root.innerHTML = '<div class="pm-load" role="status">' + (msg ? esc(msg) : '読み込み中…') + '</div>'; return; }
    var me = mk.me, resolved = mk.winner != null, top = mk.kind === 'top', pass = mk.kind === 'pass', views = mk.kind === 'views';
    var avs = (pass || views ? mk.chs : top ? mk.outcomes.map(function (o) { return o.ch; }) : [mk.ch]).map(function (id) {
      var c = chan(id); return c && c.row && c.row.avatar ? c.row.avatar.replace(/=s\d+.*$/, '=s96') : '';
    }).filter(Boolean);
    var qs = '';
    if (pass) {   // 追い越し: 2人の今の登録者数・1日の伸びと、今の差
      var pa = pace(mk.chs[0], 1), pb = pace(mk.chs[1], 1);
      qs = [pa, pb].map(function (pc, i) {
        if (!pc) return '';
        return '<span class="pm-qc" style="--c:' + col(i) + '"><i></i>' + esc(chanName(mk.chs[i])) + ' <b class="num">' + Math.round(pc.subs).toLocaleString('ja-JP') + '人</b>' + (pc.rate > 0 ? ' <small class="num">+' + Math.round(pc.rate).toLocaleString('ja-JP') + '/日</small>' : '') + '</span>';
      }).join('') + (pa && pb ? '<span class="pm-qc">' + (pa.subs < pb.subs ? '差 <b class="num">' + (pb.subs - pa.subs).toLocaleString('ja-JP') + '</b>人' : '<b>今は追い越しています</b>') + '</span>' : '');
    } else if (top) {   // 1位争い: 候補の今の登録者数と1日の伸び
      qs = mk.outcomes.map(function (o, i) {
        var pc = o.ch && pace(o.ch, 1); if (!pc) return '';
        return '<span class="pm-qc" style="--c:' + col(i) + '"><i></i>' + esc(o.label) + ' <b class="num">' + man(pc.subs) + '</b>' + (pc.rate > 0 ? ' <small class="num">+' + Math.round(pc.rate).toLocaleString('ja-JP') + '/日</small>' : '') + '</span>';
      }).join('');
    } else if (views) {   // 再生数の対決: 2人の再生数と差、締切
      var du = duel();
      qs = (du ? '<span class="pm-qc">' + (du.live ? +du.day.slice(5, 7) + '/' + +du.day.slice(8) + 'までの再生数' : '直近30日の再生数') + '</span>' + du.v.map(function (v, i) {
        return '<span class="pm-qc" style="--c:' + col(i) + '"><i></i>' + esc(mk.outcomes[i].label) + ' <b class="num">' + manV(v) + '</b></span>';
      }).join('') + '<span class="pm-qc">差 <b class="num">' + manV(Math.abs(Math.round(du.v[0] / 1e4) - Math.round(du.v[1] / 1e4)) * 1e4) + '</b></span>' : '') +
        (resolved ? '' : '<span class="pm-qc">' + (waiting() ? '売り買いは締め切りました・判定待ち' : '売り買いは <b class="num">' + md(mk.outcomes[0].ends - 1) + '</b> いっぱいまで') + '</span>');
    } else if (mk.kind === 'post') {   // その日に投稿するか: 締切だけ
      qs = waiting() ? '売り買いは締め切りました・判定待ち' : '売り買いは <b class="num">' + md(mk.outcomes[0].ends - 1) + '</b> いっぱいまで';
    } else {
      var pc = pace();
      qs = pc ? '今 <b class="num">' + man(pc.subs) + '</b>・あと <b class="num">' + man(pc.left) + '</b>' +
        (pc.rate > 0 ? '・直近30日は1日 <b class="num">+' + Math.round(pc.rate).toLocaleString('ja-JP') + '</b>人' : '') : '';
    }
    root.innerHTML = statLink() + tabs() +
      '<div class="pm">' +
        '<div class="pm-main">' +
          '<header class="pm-q">' +
            (avs.length ? '<span class="pm-avs">' + avs.map(function (a) { return '<img class="pm-av" src="' + esc(a) + '" alt="" width="56" height="56" referrerpolicy="no-referrer">'; }).join('') + '</span>' : '') +
            '<div class="pm-qt"><h3>' + esc(mk.q) + '</h3>' +
              '<p class="pm-qs' + (top || pass || views ? ' pm-qs-top' : '') + '">' + qs + '</p>' +
              (mk.auto ? '<p class="pm-auto">自動の問い・予測で1か月以内に追い越しそうな組から作りました</p>' : '') +
            '</div>' +
          '</header>' +
          '<div class="pm-jars" role="radiogroup" aria-label="' + esc(mk.pick || '予想') + '" style="--n:' + mk.outcomes.length + '">' + mk.outcomes.map(function (o, i) {
            var dead = !mk.alive[i] && !resolved, win = resolved && mk.winner === i;
            return '<button type="button" class="pm-jar-b' + (dead ? ' dead' : '') + (win ? ' win' : '') + (resolved && !win ? ' lost' : '') + '" role="radio" data-i="' + i + '" aria-checked="' + (sel === i) + '" style="--c:' + col(i) + '"' + (dead || resolved ? ' aria-disabled="true"' : '') + '>' +
              '<span class="pm-pct num" data-pct="' + i + '">' + (dead && !waiting() ? '締切' : win ? '的中' : resolved ? '—' : pct(mk.prices[i]) + '<small>%</small>') + '</span>' +
              '<span class="pm-jar"><canvas data-jar="' + i + '" aria-hidden="true"></canvas>' + (held(i) > 1e-6 ? '<span class="pm-mine" title="持っている株">' + num1(held(i)) + '株</span>' : '') + '</span>' +
              '<span class="pm-lb">' + esc(o.label).replace('〜', '〜<wbr>') + '</span><span class="pm-sb">' + esc(jarSub(o)) + '</span>' +
            '</button>';
          }).join('') + '</div>' +
          '<section class="pm-chart" aria-label="予想の推移"><div class="pm-ch-head"><h4>予想の推移</h4><span class="pm-ch-stat">取引 <b class="num">' + mk.n.toLocaleString('ja-JP') + '</b> 回・出来高 <b class="num">' + coin(mk.vol) + '</b> PBC</span></div>' +
            '<div class="pm-ch-box" id="pm-ch"></div><div class="pm-legend" id="pm-legend"></div></section>' +
          rules() +
        '</div>' +
        '<aside class="pm-side">' + wallet() + (resolved ? resolvedBox() : trade()) + noMoney() + positions() + '</aside>' +
      '</div>' + '<section class="pm-rank" id="pm-rank" aria-label="資産ランキング"></section>';
    bind();
    drawRank();
    setupJars();
    drawChart();
  }

  function jarSub(o) {   // 1位争いの瓶の下は今の登録者数
    if (mk.kind === 'top' && o.ch) { var pc = pace(o.ch, 1); if (pc) return man(pc.subs); }
    return o.sub;
  }
  /* ---- 市場の切り替え ---- */
  function statLink() {
    return '<a class="bd-statlink" href="/market/stats/"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 20h16v2H2V4h2v16Zm3-3V10h3v7H7Zm5 0V5h3v12h-3Zm5 0v-5h3v5h-3Z"/></svg>予測市場の統計（流通量・出来高・手数料）→</a>';
  }
  function tabs() {
    if (!list || list.length < 2) return '';
    var fixed = list.filter(function (m) { return !m.auto; }), auto = list.filter(function (m) { return m.auto; });
    var big = function (m) {
      return '<button type="button" class="pm-tab" data-mid="' + esc(m.id) + '" aria-current="' + (m.id === MID) + '">' +
        '<b>' + esc(m.short) + '</b><small>' + (m.winner != null ? '判定済み: ' + esc(m.label) : esc(m.label) + ' <span class="num">' + (m.p != null ? pct(m.p) : '—') + '%</span>') + '</small></button>';
    };
    var small = function (m) {   // 追い越しの問い: 「A → B」と、追い越す確率(判定後は結果)
      var yes = m.top === 0 ? m.p : m.p != null ? 1 - m.p : null;
      return '<button type="button" class="pm-tab sm' + (m.winner != null ? ' done' : '') + '" data-mid="' + esc(m.id) + '" aria-current="' + (m.id === MID) + '">' +
        '<b>' + esc(m.short) + '</b>' + (m.winner != null ? '<small>' + (m.winner === 0 ? '追い越した' : '追い越さなかった') + '</small>'
          : '<small class="num">' + (yes != null ? pct(yes) : '—') + '%</small>') + '</button>';
    };
    return '<nav class="pm-tabs" aria-label="予測市場">' + fixed.map(big).join('') + '</nav>' +
      (auto.length ? '<nav class="pm-tabs pm-tabs-sm" aria-label="追い越しの問い"><span class="pm-tabs-k">1か月以内に追い越す？</span>' + auto.map(small).join('') + '</nav>' : '');
  }
  function bindTabs() {
    root.querySelectorAll('.pm-tab').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.dataset.mid; if (id === MID) return;
        MID = id; try { localStorage.setItem(MKEY, id); } catch (e) {}
        try { history.replaceState(null, '', location.pathname + '?m=' + encodeURIComponent(id) + location.hash); } catch (e) {}
        mk = null; sel = -1; side = 'buy'; amount = ''; jars = []; render(); load(true);
      });
    });
  }
  function loadList() {
    return req('/list').then(function (r) {
      if (!r || !r.markets) return;
      list = r.markets;
      if (!list.some(function (m) { return m.id === MID; })) MID = list.length ? list[0].id : 'mikan-50man';
    }).catch(function () {});
  }
  /* ---- 資産ランキング ---- */
  function loadRank() {
    var h = {}; var k = key(); if (k) h['X-PM-Key'] = k; if (boardKey) h['X-Board-Key'] = boardKey;
    return fetch(api + '/rank', { headers: h, cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (r) { if (r && r.rows) { rank = r; drawRank(); } }).catch(function () {});
  }
  function drawRank() {
    var box = root && root.querySelector('#pm-rank'); if (!box) return;
    var me = mk && mk.me, keepFocus = document.activeElement && document.activeElement.id === 'pm-name-in';
    if (keepFocus) return;   // 名前を打っている間は描き直さない
    var rows = rank ? rank.rows : null;
    box.innerHTML = '<div class="pm-rk-head"><h4>資産ランキング</h4><span class="pm-rk-n">残高と、持っている株を今の値段で数えた合計' + (rank ? '・' + rank.users.toLocaleString('ja-JP') + '人' : '') + '<br>「全部売ると」は、今すぐ全部売って手元に残る額</span></div>' +
      (rows ? (rows.length ? '<ol class="pm-rk">' + rows.map(function (r, i) {
        return '<li class="' + (r.me ? 'me' : '') + '"><span class="pm-rk-i num">' + (i + 1) + '</span>' +
          '<span class="pm-rk-nm">' + (r.name ? esc(r.name) : '<span class="anon">名無し</span>') + (r.me ? '<small>あなた</small>' : '') + '</span>' +
          '<span class="pm-rk-v"><b class="num">' + coin(r.total) + '</b><small class="num">' + (r.held > 0.5 ? (r.cash != null ? '全部売ると ' + coin(r.cash) : '株 ' + coin(r.held)) : r.cash != null ? '株なし' : '') + '</small></span>' +
          (r.uid ? '<button type="button" class="pm-rk-del" data-uid="' + esc(r.uid) + '" title="この名前を消す">✕</button>' : '') + '</li>';
      }).join('') + '</ol>' : '<p class="pm-rk-e">まだ誰もいません</p>') : '<p class="pm-rk-e">読み込み中…</p>') +
      (rank && rank.me && !rows.some(function (r) { return r.me; }) ? '<p class="pm-rk-me">あなたは <b class="num">' + rank.me.rank + '位</b>(' + coin(rank.me.total) + ' PBC' + (rank.me.cash != null && rank.me.total - rank.me.cash > 0.5 ? '・全部売ると ' + coin(rank.me.cash) : '') + ')</p>' : '') +
      (me ? '<div class="pm-rk-form"><label for="pm-name-in">ランキングでの名前</label><input id="pm-name-in" type="text" maxlength="12" autocomplete="off" placeholder="名無し" value="' + esc(me.name || '') + '">' +
        '<button type="button" id="pm-name-set">' + (me.name ? '変える' : '載せる') + '</button><span class="pm-rk-msg" id="pm-name-msg" role="status"></span></div>' : '');
    var bt = box.querySelector('#pm-name-set'), inp = box.querySelector('#pm-name-in');
    if (bt) {
      var send = function () {
        var nm = inp.value.trim(), m = box.querySelector('#pm-name-msg');
        bt.disabled = true;
        req('/name', { name: nm }).then(function (r) {
          bt.disabled = false;
          if (r.error) { m.textContent = r.error === 'bad_name' ? 'その名前は使えません' : '保存できませんでした'; return; }
          mk.me.name = r.name; inp.blur(); loadRank();
        }).catch(function () { bt.disabled = false; m.textContent = '通信できませんでした'; });
      };
      bt.addEventListener('click', send);
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') send(); });
    }
    box.querySelectorAll('.pm-rk-del').forEach(function (b) {
      b.addEventListener('click', function () {
        if (!confirm('この人のランキングの名前を消します(PBC と株はそのまま)。')) return;
        req('/name', { uid: b.dataset.uid }).then(loadRank);
      });
    });
  }

  function wallet() {
    var me = mk.me, k = key();
    var head = '<div class="pm-w-k">あなたの PBC</div>';
    if (!me) {
      return '<div class="pm-wallet">' + head + '<div class="pm-bal num" id="pm-bal">0</div>' +
        '<button type="button" class="pm-claim go" id="pm-claim">' + coinSvg() + '<span>はじめる<small>' + mk.start.toLocaleString('ja-JP') + ' PBC を受け取る</small></span></button>' +
        (k ? '' : '<p class="pm-w-n">登録はいりません。PBC はこのブラウザに保存されます。</p>') +
        '<div class="pm-keep pm-keep-in"><b>前に遊んだことがある?</b><p>別のブラウザや端末で開くと、別の人として始まります。前のコードがあれば読み込めます。</p>' +
          '<div class="pm-keep-r"><input id="pm-wkey-in" type="text" autocomplete="off" spellcheck="false" placeholder="32文字の引き継ぎコード" aria-label="引き継ぎコード"><button type="button" id="pm-wkey-set">読み込む</button></div></div>' +
        '</div>';
    }
    return '<div class="pm-wallet">' + head + '<div class="pm-bal num" id="pm-bal">' + coin(me.bal) + '</div>' +
      (me.claimed
        ? '<div class="pm-claim done" aria-live="polite">' + checkSvg() + '<span>今日の分は受け取り済み<small>明日また ' + mk.daily + ' PBC</small></span></div>'
        : '<button type="button" class="pm-claim go" id="pm-claim">' + coinSvg() + '<span>今日の ' + mk.daily + ' PBC を受け取る<small>' + me.days + '日目 → ' + (me.days + 1) + '日目</small></span></button>') +
      keepBox(k) + '</div>';
  }
  // 引き継ぎコード: ログインが無いので、PBC と株はこのブラウザの鍵だけで見分けている。
  // 別のブラウザ・アプリ内ブラウザ・シークレットで開くと消えたように見えるので、「控えた」を押すまで目立たせる
  var SAVED = 'pbers_pm_saved';
  function keySaved(k) { try { return localStorage.getItem(SAVED) === k; } catch (e) { return false; } }
  function keepBox(k) {
    if (!k || keySaved(k)) return '';
    return '<div class="pm-keep" role="note"><b>引き継ぎコードを控えてください</b>' +
      '<p>PBC と株はこのブラウザにだけ保存されています。別のブラウザや端末、アプリ内のブラウザ、シークレットで開くと消えたように見えます。このコードがあれば、どこでも続きから遊べます。</p>' +
      '<div class="pm-keep-r"><code class="num">' + esc(k) + '</code><button type="button" id="pm-wcopy">コピー</button></div>' +
      '<button type="button" class="pm-keep-ok" id="pm-wsaved">控えた(この表示を閉じる)</button>' +
      '<p class="pm-keep-n">コードを知っている人は、あなたの PBC を使えます。人に見せないでください。あとから「遊び方と判定」でも見られます。</p></div>';
  }
  function bindKeep(scope) {
    var cp = scope.querySelector('#pm-wcopy');
    if (cp) cp.addEventListener('click', function () {
      if (navigator.clipboard) navigator.clipboard.writeText(key()).then(function () { cp.textContent = 'コピーしました'; }, function () { cp.textContent = 'コピーできませんでした'; });
    });
    var ok = scope.querySelector('#pm-wsaved');
    if (ok) ok.addEventListener('click', function () { try { localStorage.setItem(SAVED, key()); } catch (e) {} refreshSide(); });
    var ks = scope.querySelector('#pm-wkey-set');
    if (ks) ks.addEventListener('click', function () { useCode(ks, scope.querySelector('#pm-wkey-in')); });
  }
  // コードで続ける: そのコードの記録がサーバーにある時だけ切り替える(適当なコードで新しい人を作れないように)
  function useCode(btn, input) {
    var v = (input.value || '').trim().toLowerCase();
    if (!/^[0-9a-f]{32,64}$/.test(v)) { btn.textContent = 'コードが違います'; return; }
    if (v === key()) { btn.textContent = '今のコードです'; return; }
    btn.disabled = true; btn.textContent = '確かめています…';
    fetch(api + '/market?id=' + encodeURIComponent(MID || 'mikan-50man'), { headers: { 'X-PM-Key': v }, cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        btn.disabled = false;
        if (!d || !d.me) { btn.textContent = 'このコードの記録はありません'; return; }
        try { localStorage.setItem(KEY, v); localStorage.setItem(SAVED, v); } catch (e) {}
        load(true);
      })
      .catch(function () { btn.disabled = false; btn.textContent = '通信できませんでした'; });
  }
  function coinSvg() { return '<svg class="pm-coin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 8.5h3.3a2 2 0 0 1 0 4H9.5V8.5zm0 4v3.5"/></svg>'; }
  function checkSvg() { return '<svg class="pm-coin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.7 2.7L16.2 9"/></svg>'; }

  function trade() {
    if (waiting()) return '<div class="pm-trade empty"><p><b>売り買いは締め切りました</b><br>判定を待っています。当たった株は 1株 = 1 PBC で払い戻します。</p></div>';
    if (sel < 0 || !mk.alive[sel]) return '<div class="pm-trade empty"><p>上の瓶から、' + esc(mk.how || '予想') + 'を選んでください。</p></div>';
    var o = mk.outcomes[sel], c = col(sel), h = held(sel);
    return '<div class="pm-trade" style="--c:' + c + '">' +
      '<div class="pm-t-head"><span class="pm-t-dot"></span><b>' + esc(o.label) + '</b><span class="pm-t-sub">' + esc((mk.kind === 'top' ? '' : o.sub) + (mk.tail || '')) + '</span><span class="pm-t-p num">' + pct(mk.prices[sel]) + '%</span></div>' +
      '<div class="pm-seg" role="group" aria-label="買う・売る">' +
        '<button type="button" data-side="buy" aria-pressed="' + (side === 'buy') + '">買う</button>' +
        '<button type="button" data-side="sell" aria-pressed="' + (side === 'sell') + '"' + (h > 1e-6 ? '' : ' disabled') + '>売る' + (h > 1e-6 ? ' <span class="num">' + num1(h) + '株</span>' : '') + '</button>' +
      '</div>' +
      '<label class="pm-amt"><span class="pm-amt-k">' + (side === 'buy' ? '使う PBC' : '売る株数') + '</span>' +
        '<input id="pm-amt" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="' + esc(amount) + '" aria-describedby="pm-quote">' +
        '<span class="pm-amt-u">' + (side === 'buy' ? 'PBC' : '株') + '</span></label>' +
      '<div class="pm-chips">' + (side === 'buy'
        ? [['+10', 10], ['+50', 50], ['+100', 100], ['全部', 'max']]
        : [['1/4', .25], ['半分', .5], ['全部', 1]]).map(function (x) { return '<button type="button" data-chip="' + x[1] + '">' + x[0] + '</button>'; }).join('') + '</div>' +
      '<div class="pm-quote" id="pm-quote" aria-live="polite"></div>' +
      '<button type="button" class="pm-go" id="pm-go" disabled></button>' +
      '<p class="pm-msg" id="pm-msg" role="status"></p>' +
    '</div>';
  }
  function resolvedBox() {
    var o = mk.outcomes[mk.winner];
    return '<div class="pm-trade empty"><p><b>判定済み: ' + esc(o.label) + '(' + esc(o.sub) + ')</b><br>当たった株は 1株 = 1 PBC で払い戻しました。</p></div>';
  }
  function positions() {
    var me = mk.me; if (!me || !me.pos.length) return '';
    return '<div class="pm-pos"><h4>持っている株</h4>' + me.pos.map(function (r) {
      var o = mk.outcomes[r.oi], live = mk.alive[r.oi], val = live ? sellQuote(r.oi, r.shares).pbc : 0;
      return '<div class="pm-pos-r" style="--c:' + col(r.oi) + '"><span class="pm-t-dot"></span>' +
        '<span class="pm-pos-n"><b>' + esc(o.label) + '</b><small>' + num1(r.shares) + '株・平均 ' + pct(r.cost / r.shares) + '%</small></span>' +
        (mk.winner != null
          ? '<span class="pm-pos-v">' + (mk.winner === r.oi ? '<span>払い戻し <b class="num">' + coin(r.shares) + '</b></span><small>PBC を受け取りました</small>' : '<span>外れ</span><small>0 PBC</small>') + '</span>'
          : '<span class="pm-pos-v"><span>当たれば <b class="num">' + coin(r.shares) + '</b></span><small>' + (live ? '今売ると ' + coin(val) : '締切・判定待ち') + '</small></span>') +
        (live ? '<button type="button" class="pm-pos-s" data-sell="' + r.oi + '">売る</button>' : '') + '</div>';
    }).join('') + '</div>';
  }
  // 折りたたまずにいつも見せる注意書き
  function noMoney() {
    return '<div class="pm-nomoney" role="note"><b>お金を賭けるのは禁止です</b>' +
      '<p>PBC は遊び用のコインです。予想の結果に本物のお金・ギフト券・ゲームのアイテムなどを賭けたり、PBC や引き継ぎコードを売り買いしたりしないでください。</p></div>';
  }
  function rules() {
    return '<details class="pm-rules"><summary>遊び方と判定</summary><ul>' +
      '<li>PBC は毎日受け取れる遊び用のコインです(初日 ' + mk.start.toLocaleString('ja-JP') + '、次の日から毎日 ' + mk.daily + ')。ゲームの「ドロップ」で3,000点を取ると200、4,000点で500 PBC(1日1回)。お金や景品には交換できません。</li>' +
      '<li>' + esc(mk.how || '当たると思う選択肢') + 'の株を買います。%はみんなの予想で、買われるほど上がり、全部の選択肢を足すと100%です。</li>' +
      '<li>当たった選択肢の株は 1株 = 1 PBC になり、外れた株は0になります。判定の前ならいつでも売れます。</li>' +
      (mk.fee ? '<li>売り買いのたびに ' + Math.round(mk.fee * 100) + '% の手数料がかかります(買うときは払う額から、売るときは受け取る額から)。手数料は誰にも渡らずに消えます。</li>' : '') +
      '<li>' + esc(mk.rule) + (mk.kind === 'date' ? '期限を過ぎた時期は、その日から売り買いできません。' : '') + '</li>' +
      '<li>資産ランキングは、残高と、持っている株を今の値段で数えた額の合計です。株をまとめて売ると自分の売りで値段が下がるので、実際に手元に残る額は「全部売ると」の方です(手数料も引いた額。締め切られて判定を待っている株は売れないので入れません)。</li>' +
      '<li>PBC と株はこのブラウザに保存されます。別の端末で続けるときは下の引き継ぎコードを使ってください。</li>' +
      '</ul>' + transfer() + '</details>';
  }
  function transfer() {
    var k = key();
    return '<div class="pm-xfer">' +
      (k && mk.me ? '<div class="pm-xfer-r"><span>引き継ぎコード</span><code id="pm-key" class="num">' + esc(k) + '</code><button type="button" id="pm-copy">コピー</button></div>' : '') +
      '<div class="pm-xfer-r"><span>コードで続ける</span><input id="pm-key-in" type="text" autocomplete="off" spellcheck="false" placeholder="32文字のコード"><button type="button" id="pm-key-set">読み込む</button></div>' +
      '<p class="pm-w-n">コードを知っている人は、あなたの PBC を使えます。人に見せないでください。</p></div>';
  }

  /* ---- 操作 ---- */
  function bind() {
    bindTabs();
    root.querySelectorAll('.pm-jar-b').forEach(function (b) {
      b.addEventListener('click', function () {
        var i = +b.dataset.i; if (!mk.alive[i]) return;
        if (sel !== i) { sel = i; side = 'buy'; amount = ''; }
        refreshSide(); markSel();
      });
      b.addEventListener('keydown', function (e) {   // 矢印キーで選択肢を移る
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        var d = e.key === 'ArrowRight' ? 1 : -1, i = +b.dataset.i;
        for (var k = 0; k < mk.outcomes.length; k++) { i = (i + d + mk.outcomes.length) % mk.outcomes.length; if (mk.alive[i]) break; }
        var nb = root.querySelector('.pm-jar-b[data-i="' + i + '"]'); if (nb) { nb.focus(); nb.click(); }
      });
    });
    var cl = root.querySelector('#pm-claim'); if (cl) cl.addEventListener('click', claim);
    bindKeep(root);
    root.querySelectorAll('[data-sell]').forEach(function (b) {
      b.addEventListener('click', function () { sel = +b.dataset.sell; side = 'sell'; amount = String(Math.floor(held(sel) * 100) / 100); refreshSide(); markSel(); var t = root.querySelector('.pm-trade'); if (t && t.scrollIntoView) t.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }); });
    });
    var cp = root.querySelector('#pm-copy');
    if (cp) cp.addEventListener('click', function () { if (navigator.clipboard) navigator.clipboard.writeText(key()).then(function () { cp.textContent = 'コピーしました'; }); });
    var ks = root.querySelector('#pm-key-set');
    if (ks) ks.addEventListener('click', function () { useCode(ks, root.querySelector('#pm-key-in')); });
    bindTrade();
  }
  function markSel() {
    root.querySelectorAll('.pm-jar-b').forEach(function (b) { b.setAttribute('aria-checked', String(+b.dataset.i === sel)); });
  }
  function refreshSide() {
    var s = root.querySelector('.pm-side'); if (!s) return;
    s.innerHTML = wallet() + (mk.winner != null ? resolvedBox() : trade()) + noMoney() + positions();
    var cl = s.querySelector('#pm-claim'); if (cl) cl.addEventListener('click', claim);
    bindKeep(s);
    s.querySelectorAll('[data-sell]').forEach(function (b) {
      b.addEventListener('click', function () { sel = +b.dataset.sell; side = 'sell'; amount = String(Math.floor(held(sel) * 100) / 100); refreshSide(); markSel(); });
    });
    bindTrade();
  }
  function bindTrade() {
    var t = root.querySelector('.pm-trade'); if (!t || t.classList.contains('empty')) { quote(); return; }
    t.querySelectorAll('[data-side]').forEach(function (b) {
      b.addEventListener('click', function () { if (b.disabled || side === b.dataset.side) return; side = b.dataset.side; amount = ''; refreshSide(); });
    });
    var inp = t.querySelector('#pm-amt');
    inp.addEventListener('input', function () { amount = inp.value.replace(/[^\d.]/g, ''); if (amount !== inp.value) inp.value = amount; quote(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    t.querySelectorAll('[data-chip]').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.dataset.chip, cur = parseFloat(amount) || 0;
        if (side === 'buy') amount = v === 'max' ? String(Math.floor((mk.me ? mk.me.bal : 0) * 100) / 100) : String(cur + (+v));
        else amount = String(Math.floor(held(sel) * (+v) * 100) / 100);
        inp.value = amount; quote(); inp.focus();
      });
    });
    t.querySelector('#pm-go').addEventListener('click', go);
    quote();
  }
  function quote() {
    var q = root.querySelector('#pm-quote'), g = root.querySelector('#pm-go');
    jars.forEach(function (j) { j.ghost = null; });
    if (!q || !g) return;
    var a = parseFloat(amount) || 0, o = mk.outcomes[sel], me = mk.me;
    g.disabled = true;
    if (!me) { q.innerHTML = '<p class="pm-q-n">まず上の「はじめる」で PBC を受け取ってください。</p>'; g.textContent = '買う'; return; }
    if (side === 'buy') {
      g.textContent = a > 0 ? o.label + ' を ' + coin(a) + ' PBC で買う' : '買う';
      if (!(a > 0)) { q.innerHTML = rowsHtml([['今の値段', pct(mk.prices[sel]) + '%'], ['当たれば', '1株 = 1 PBC']]); return; }
      if (a > me.bal + 1e-9) { q.innerHTML = '<p class="pm-q-n err">PBC が足りません(持っているのは ' + coin(me.bal) + ')</p>'; return; }
      if (a < 1) { q.innerHTML = '<p class="pm-q-n">1 PBC から買えます</p>'; return; }
      var r = buyQuote(sel, a);
      setGhost(r.prices);
      q.innerHTML = rowsHtml([
        ['手に入る株', num1(r.shares) + '株'],
        ['平均の値段', pct(a / r.shares) + '%'],
        ['当たれば', '<b class="pm-win">' + coin(r.shares) + ' PBC</b><small> (+' + coin(r.shares - a) + ')</small>'],
        ['値段の動き', pct(mk.prices[sel]) + '% → ' + pct(r.prices[sel]) + '%'],
      ].concat(r.fee > 0 ? [['手数料(' + Math.round(mk.fee * 100) + '%)', feeTxt(r.fee)]] : []));
      g.disabled = busy;
    } else {
      var h = held(sel);
      g.textContent = a > 0 ? o.label + ' を ' + num1(a) + '株 売る' : '売る';
      if (!(a > 0)) { q.innerHTML = rowsHtml([['持っている株', num1(h) + '株']]); return; }
      if (a > h + 1e-6) { q.innerHTML = '<p class="pm-q-n err">持っている株は ' + num1(h) + '株です</p>'; return; }
      var s = sellQuote(sel, Math.min(a, h));
      setGhost(s.prices);
      q.innerHTML = rowsHtml([
        ['受け取る PBC', '<b class="pm-win">' + coin(s.pbc) + ' PBC</b>'],
        ['平均の値段', pct(s.pbc / a) + '%'],
        ['値段の動き', pct(mk.prices[sel]) + '% → ' + pct(s.prices[sel]) + '%'],
      ].concat(s.fee > 0 ? [['手数料(' + Math.round(mk.fee * 100) + '%)', feeTxt(s.fee)]] : []));
      g.disabled = busy;
    }
  }
  function rowsHtml(rows) { return '<dl>' + rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd class="num">' + r[1] + '</dd></div>'; }).join('') + '</dl>'; }
  function setGhost(ps) { jars.forEach(function (j, i) { j.ghost = mk.alive[i] && Math.abs(ps[i] - mk.prices[i]) > 0.002 ? ps[i] : null; }); }
  function say(t, err) { var m = root.querySelector('#pm-msg'); if (m) { m.textContent = t || ''; m.classList.toggle('err', !!err); } }
  var ERR = {
    not_enough_pbc: 'PBC が足りません。', not_enough_shares: '株が足りません。', moved: '他の人の取引で値段が動きました。もう一度確かめてください。',
    outcome_closed: 'この選択肢はもう締め切りました。', resolved: 'この予想はもう判定されました。', busy: '混み合っています。少し待ってからもう一度。',
    claimed: '今日の分はもう受け取っています。', net_limit: 'この回線からは今日はもう受け取れません(1日3人まで)。',
    join_limit: 'この回線では最近始めた人が多いので、新しくは始められません。前に遊んだことがあれば、引き継ぎコードで続けてください。', bad_key: 'このブラウザの記録が読めませんでした。',
    no_user: 'まず PBC を受け取ってください。', too_small: '1 PBC から買えます。'
  };
  function go() {
    if (busy || !mk.me) return;
    var a = parseFloat(amount) || 0; if (!(a > 0)) return;
    var exp = side === 'buy' ? buyQuote(sel, a).shares : sellQuote(sel, Math.min(a, held(sel))).pbc;
    busy = true; quote(); say('送信中…');
    var i = sel;
    req('/trade', { id: MID, oi: i, side: side, amount: side === 'sell' && a > held(i) - 1e-6 ? held(i) : a, min: exp, fee: mk.fee || 0 }).then(function (r) {
      busy = false;
      if (r.error) { say(ERR[r.error] || 'うまくいきませんでした(' + r.error + ')', true); quote(); if (r.error === 'moved' || r.error === 'outcome_closed') load(); return; }
      amount = '';
      applyPrices(r.prices, i);
      load().then(function () { say(side === 'buy' ? num1(r.shares) + '株 買いました。' : coin(r.pbc) + ' PBC で売りました。'); loadRank(); loadList().then(refreshTabs); });
    }).catch(function () { busy = false; say('通信できませんでした。', true); quote(); });
  }
  function claim() {
    var b = root.querySelector('#pm-claim'); if (!b || busy) return;
    if (!key()) newKey();
    busy = true; b.disabled = true;
    req('/claim', {}).then(function (r) {
      busy = false;
      if (r.error) { b.disabled = false; b.insertAdjacentHTML('afterend', '<p class="pm-w-n err">' + esc(ERR[r.error] || 'うまくいきませんでした') + '</p>'); if (r.error === 'claimed') load(); return; }
      lastBal = mk.me ? mk.me.bal : 0;
      load().then(function () { rollBal(lastBal, r.bal); loadRank(); });
    }).catch(function () { busy = false; b.disabled = false; });
  }
  function rollBal(from, to) {   // 残高を数え上げる
    var el = root.querySelector('#pm-bal'); if (!el || reduce) return;
    var t0 = performance.now(), D = 900;
    el.classList.add('up');
    (function step(t) {
      var k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 4);
      el.textContent = coin(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step); else setTimeout(function () { el.classList.remove('up'); }, 300);
    })(t0);
  }

  /* ---- 瓶(液体) ---- */
  function setupJars() {
    var old = jars; jars = [];
    root.querySelectorAll('canvas[data-jar]').forEach(function (cv) {
      var i = +cv.dataset.jar, prev = old[i];
      var target = mk.winner != null ? (mk.winner === i ? 1 : 0) : mk.alive[i] || waiting() ? mk.prices[i] : 0;
      jars[i] = {
        cv: cv, c2: cv.getContext('2d'), color: col(i), seed: i * 1.7,
        lv: prev ? prev.lv : (reduce ? target : 0), vel: prev ? prev.vel : 0, target: target,
        energy: prev ? prev.energy : (reduce ? 0 : 0.6), ghost: null,
      };
    });
    sizeJars();
    start();
  }
  function applyPrices(ps, from) {   // 取引のあとの値段へ液面を動かし、動いた分だけ揺らす
    ps.forEach(function (p, i) {
      var j = jars[i]; if (!j) return;
      var d = Math.abs(p - j.target); j.target = p; j.energy = Math.min(1.4, j.energy + d * 6 + (i === from ? 0.5 : 0));
      var el = root.querySelector('[data-pct="' + i + '"]'); if (el && (mk.alive[i] || waiting())) el.innerHTML = pct(p) + '<small>%</small>';
    });
  }
  function sizeJars() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    jars.forEach(function (j) {
      var r = j.cv.getBoundingClientRect();
      j.w = Math.max(1, r.width); j.h = Math.max(1, r.height);
      j.cv.width = Math.round(j.w * dpr); j.cv.height = Math.round(j.h * dpr);
      j.c2.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
  }
  function start() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame(t) {
    raf = 0;
    if (!root || !root.isConnected || !jars.length) return;
    if (!visible || document.hidden) { setTimeout(start, 400); return; }
    var sec = t / 1000;
    jars.forEach(function (j, i) { if (j) { step(j); paint(j, sec, i === sel); } });
    raf = requestAnimationFrame(frame);
  }
  function step(j) {   // ばね: 液面が目標の高さへ少し行き過ぎて戻る
    if (reduce) { j.lv = j.target; j.energy = 0; return; }
    j.vel += (j.target - j.lv) * 0.035; j.vel *= 0.86; j.lv += j.vel;
    j.energy = Math.max(0, j.energy * 0.985 + Math.abs(j.vel) * 0.8 - 0.0015);
  }
  function paint(j, sec, on) {
    var g = j.c2, w = j.w, h = j.h, pad = 6, top = pad + 4, H = h - top - pad;
    g.clearRect(0, 0, w, h);
    var lv = Math.max(0, Math.min(1, j.lv)), y0 = top + H * (1 - lv);
    if (lv > 0.0005) {
      var amp = (reduce ? 0 : 1.4 + j.energy * 9) * Math.min(1, lv * 10 + 0.15);
      // 液面。点は3pxおきだが、最後は必ず右端ちょうどに打つ(手前で止めると右下の角へ斜めに切れて、右端にすき間ができる)
      var wave = function (ph, k1, k2, a) {
        var L = -1, R = w + 1, yAt = function (x) {
          return Math.min(h, y0 + Math.sin(x * k1 + ph) * amp * a + Math.sin(x * k2 - ph * 1.37 + j.seed) * amp * a * 0.55);
        };
        g.beginPath(); g.moveTo(L, h + 1);
        for (var x = L; x < R; x += 3) g.lineTo(x, yAt(x));
        g.lineTo(R, yAt(R)); g.lineTo(R, h + 1); g.closePath();
      };
      g.globalAlpha = 0.42; g.fillStyle = j.color;
      wave(sec * 1.6 + j.seed + 2, 0.09, 0.17, 1.1); g.fill();
      g.globalAlpha = 1;
      g.fillStyle = j.color; wave(sec * 2.1 + j.seed, 0.075, 0.13, 1); g.fill();
    }
    if (j.ghost != null) {   // 見積もりの液面
      var gy = top + H * (1 - j.ghost);
      g.save(); g.setLineDash([4, 4]); g.lineWidth = 1.5; g.strokeStyle = j.color; g.globalAlpha = 0.95;
      g.beginPath(); g.moveTo(4, gy); g.lineTo(w - 4, gy); g.stroke();
      if (j.ghost > lv) { g.globalAlpha = 0.16; g.fillStyle = j.color; g.fillRect(0, gy, w, y0 - gy); }
      g.restore();
    }
  }


  /* ---- 推移グラフ ---- */
  function series() {
    var n = mk.outcomes.length, pts = [[mk.opened, mk.init ? mk.init.slice() : mk.outcomes.map(function () { return 1 / n; })]];
    mk.hist.forEach(function (r) { pts.push(r); });
    pts.push([Math.max(mk.now, pts[pts.length - 1][0]), mk.prices.slice()]);
    return pts;
  }
  function drawChart() {
    var box = root.querySelector('#pm-ch'); if (!box) return;
    var W = Math.max(280, box.clientWidth), H = W < 520 ? 180 : 220, L = 6, R = 40, T = 10, B = 24;
    var pts = series(), t0 = pts[0][0], t1 = Math.max(pts[pts.length - 1][0], t0 + 3600e3);
    var X = function (t) { return L + (W - L - R) * (t - t0) / (t1 - t0); }, Y = function (p) { return T + (H - T - B) * (1 - p); };
    var grid = [0, .25, .5, .75, 1].map(function (p) {
      return '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(p) + '" y2="' + Y(p) + '" class="pm-g"/>' + '<text x="' + (W - R + 6) + '" y="' + (Y(p) + 4) + '" class="pm-gt">' + Math.round(p * 100) + '%</text>';
    }).join('');
    var ticks = '', days = (t1 - t0) / 864e5, stepD = days > 60 ? 14 : days > 20 ? 7 : days > 6 ? 2 : 1;
    for (var t = Math.ceil((t0 + 9 * 3600e3) / 864e5) * 864e5 - 9 * 3600e3; t <= t1; t += stepD * 864e5) if (X(t) > L + 16 && X(t) < W - R - 12) ticks += '<text x="' + X(t) + '" y="' + (H - 6) + '" class="pm-gt" text-anchor="middle">' + md(t) + '</text>';
    ticks = '<text x="' + L + '" y="' + (H - 6) + '" class="pm-gt">' + md(t0) + '</text>' + ticks;
    var lines = mk.outcomes.map(function (o, i) {
      var p = pts.map(function (r) { return [X(r[0]), Y(r[1][i] || 0)]; });
      return '<path d="' + smooth(p) + '" class="pm-ln" style="--c:' + col(i) + '"' + (hover >= 0 && hover !== i ? ' data-dim="1"' : '') + '/>' +
        '<circle cx="' + p[p.length - 1][0] + '" cy="' + p[p.length - 1][1] + '" r="3.5" fill="' + col(i) + '"/>';
    }).join('');
    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="各時期の予想(%)の推移">' + grid + ticks + lines +
      '<line id="pm-cx" class="pm-cx" y1="' + T + '" y2="' + (H - B) + '" x1="-9" x2="-9"/></svg>';
    legend(null);
    var svg = box.querySelector('svg'), cx = box.querySelector('#pm-cx');
    svg.addEventListener('pointermove', function (e) {
      var r = svg.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width, t = t0 + (x - L) / (W - L - R) * (t1 - t0), k = 0;
      for (var a = 0; a < pts.length; a++) if (pts[a][0] <= t) k = a;
      cx.setAttribute('x1', X(pts[k][0])); cx.setAttribute('x2', X(pts[k][0]));
      legend(pts[k]);
    });
    svg.addEventListener('pointerleave', function () { cx.setAttribute('x1', -9); cx.setAttribute('x2', -9); legend(null); });
  }
  function legend(pt) {
    var el = root.querySelector('#pm-legend'); if (!el) return;
    var ps = pt ? pt[1] : mk.prices;
    el.innerHTML = (pt ? '<span class="pm-lg-t num">' + mdj(pt[0]) + '</span>' : '') + mk.outcomes.map(function (o, i) {
      return '<span class="pm-lg" style="--c:' + col(i) + '"><i></i>' + esc(o.label) + ' <b class="num">' + (mk.alive[i] || pt || waiting() ? pct(ps[i] || 0) + '%' : '締切') + '</b></span>';
    }).join('');
  }
  function smooth(p) {   // 値段は次の取引まで変わらないので階段。段差だけをなめらかなS字でつなぐ
    var s = 'M' + p[0][0].toFixed(1) + ',' + p[0][1].toFixed(1);
    for (var i = 1; i < p.length; i++) {
      var x0 = p[i - 1][0], y0 = p[i - 1][1], x1 = p[i][0], y1 = p[i][1];
      if (Math.abs(y1 - y0) < 0.05) { s += 'L' + x1.toFixed(1) + ',' + y1.toFixed(1); continue; }
      var w = Math.min(14, Math.max(0, x1 - x0)), xa = x1 - w;
      s += 'L' + xa.toFixed(1) + ',' + y0.toFixed(1) + 'C' + (xa + w / 2).toFixed(1) + ',' + y0.toFixed(1) + ' ' + (x1 - w / 2).toFixed(1) + ',' + y1.toFixed(1) + ' ' + x1.toFixed(1) + ',' + y1.toFixed(1);
    }
    return s;
  }

  /* ---- 読み込み ---- */
  function refreshTabs() {
    if (!root) return;
    var ns = root.querySelectorAll('.pm-tabs'); if (!ns.length) return;
    ns[0].insertAdjacentHTML('beforebegin', tabs());
    ns.forEach(function (x) { x.remove(); });
    bindTabs();
  }
  function load(full) {
    var want = MID;
    return req('/market?id=' + encodeURIComponent(MID)).then(function (r) {
      if (want !== MID) return;   // 読み込み中に別の市場へ切り替えた
      if (r.error) { msg = '読み込めませんでした(' + r.error + ')'; if (!mk) render(); return; }
      var first = !mk;
      var oldPrices = mk && mk.prices;
      mk = r; msg = null;
      if (sel < 0 || !mk.alive[sel]) {   // 最初は一番高い時期を選んでおく
        sel = -1; var best = -1;
        mk.prices.forEach(function (p, i) { if (mk.alive[i] && (best < 0 || p > best)) { best = p; sel = i; } });
      }
      if (first || full || !root.querySelector('.pm')) { render(); return; }
      // 他の人の取引: 液面だけ動かし、右の欄とグラフを描き直す
      if (oldPrices && oldPrices.some(function (p, i) { return Math.abs(p - mk.prices[i]) > 1e-6; })) applyPrices(mk.prices, -1);
      var keepFocus = document.activeElement && document.activeElement.id === 'pm-amt';
      refreshSide(); drawChart();
      var st = root.querySelector('.pm-ch-stat'); if (st) st.innerHTML = '取引 <b class="num">' + mk.n.toLocaleString('ja-JP') + '</b> 回・出来高 <b class="num">' + coin(mk.vol) + '</b> PBC';
      root.querySelectorAll('.pm-jar').forEach(function (el, i) {
        var m = el.querySelector('.pm-mine'), h = held(i);
        if (h > 1e-6) { if (!m) { el.insertAdjacentHTML('beforeend', '<span class="pm-mine"></span>'); m = el.querySelector('.pm-mine'); } m.textContent = num1(h) + '株'; }
        else if (m) m.remove();
      });
      if (keepFocus) { var inp = root.querySelector('#pm-amt'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }
    }).catch(function (e) { if (window.console) console.error('pm load', e); msg = '通信できませんでした。'; if (!mk) render(); });
  }

  var resizeT = 0;
  window.addEventListener('resize', function () {
    if (!root || !mk) return;
    clearTimeout(resizeT); resizeT = setTimeout(function () { sizeJars(); drawChart(); }, 120);
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && root && root.isConnected && mk) load(); });

  window.PBERS_PM = {
    mount: function (el, boardApi, c) {
      api = String(boardApi || '').replace(/\/board\/?$/, '') + '/pm';
      ctx = c || null; boardKey = (c && c.boardKey) || '';
      if (root !== el) { root = el; mk = null; }
      if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (es) { visible = es[0].isIntersecting; }).observe(el);
      }
      render();
      loadList().then(function () { return load(true); }).then(loadRank);
      clearInterval(timer);
      timer = setInterval(function () { if (root && root.isConnected && !root.closest('[hidden]') && !document.hidden) { load(); loadRank(); } }, 30000);
    }
  };
})();
