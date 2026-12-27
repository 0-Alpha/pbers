/* 統計ページ。日ごとの集計を読んで SVG で描く。
 *   /board/stats/  掲示板   … Worker の /api/board/activity
 *   /market/stats/ 予測市場 … Worker の /api/pm/stats(.bst-page の data-stats="market") */
(function () {
  var MARKET = !!document.querySelector('.bst-page[data-stats="market"]');
  var API = (window.PBERS_BOARD_API || '');
  API = MARKET ? API.replace(/\/board\/?$/, '') + '/pm/stats' : API + '/activity';
  // 公開のたびに変わる ?v= を API にも付ける。付けないと、ブラウザに5分残る古い応答を新しい画面が読んで表示が欠ける
  API += '?' + (((document.currentScript || {}).src || '').split('?')[1] || '');
  var DAY = 86400000, OFF = 9 * 3600000;
  // avg: 1 = 7日間の移動平均の線を棒に重ねる
  // parts: 棒を内訳で積み上げる(k = その列、per = 1人あたりの額。人数に直して見せる)
  // kind: bar = 日ごとの量 / cum = 日ごとの量の累計 / level = その日の終わりの値(流通量)
  var CHARTS = MARKET ? [
    { k: 1, kind: 'level', title: '流通量', unit: 'PBC', note: 'みんなの財布と、市場に入っている PBC の合計です' },
    { k: 2, kind: 'bar', title: '毎日の出来高', unit: 'PBC', note: '買った額と売った額の合計です' },
    { k: 3, kind: 'bar', title: '毎日の取引回数', unit: '回' },
    { k: 4, kind: 'bar', title: '毎日の手数料', unit: 'PBC', note: '誰にも渡らずに消えた PBC です' },
    { k: 5, kind: 'bar', title: '毎日の配った PBC', unit: 'PBC', note: 'はじめての人に1,000、次の日から毎日100、ドロップのごほうびが200か500です',
      parts: [{ k: 9, name: 'はじめての人', per: 1000 }, { k: 10, name: '毎日の受け取り', per: 100 }, { k: 11, name: 'ドロップのごほうび' }] },
    { k: 6, kind: 'bar', title: '毎日の取引した人数', unit: '人', sum: '期間ののべ ' }
  ] : [
    { k: 1, kind: 'bar', avg: 1, title: '毎日のレス数', unit: 'レス' },
    { k: 2, kind: 'bar', avg: 1, title: '毎日の文字数', unit: '字' },
    { k: 1, kind: 'cum', title: 'レスの累計', unit: 'レス' },
    { k: 2, kind: 'cum', title: '文字の累計', unit: '字' },
    { k: 5, kind: 'bar', avg: 1, title: '毎日の書き込み人数（ID数）', unit: '人', note: 'IDは日替わりなので、その日に書き込んだ回線のおおよその数です' },
    { k: 4, kind: 'bar', avg: 1, title: '毎日の新しいスレッド', unit: 'スレ' }
  ];
  var RANGES = [{ d: 30, l: '30日' }, { d: 90, l: '90日' }, { d: 365, l: '1年' }, { d: 0, l: '全期間' }];
  var rows = [], cum = [], range = 90, today = 0;

  function $(id) { return document.getElementById(id); }
  function fmt(n) { return Math.round(n).toLocaleString('ja-JP'); }
  function short(n) {   // 軸ラベル用の短い表記
    if (n >= 1e8) return +(n / 1e8).toFixed(n >= 1e9 ? 0 : 1) + '億';
    if (n >= 1e4) return +(n / 1e4).toFixed(n >= 1e5 ? 0 : 1) + '万';
    return String(Math.round(n));
  }
  function dayDate(d) { return new Date(d * DAY); }   // UTCで扱えばJSTの日付そのもの
  function md(d) { var t = dayDate(d); return (t.getUTCMonth() + 1) + '/' + t.getUTCDate(); }
  function ymd(d) { var t = dayDate(d); return t.getUTCFullYear() + '年' + (t.getUTCMonth() + 1) + '月' + t.getUTCDate() + '日'; }
  function niceStep(v) {   // 1,2,5×10^k のうち v 以上で最小(1未満にはしない=件数に小数の目盛りを出さない)
    if (!(v > 1)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }

  // 抜けている日(書き込み0)を埋めて、最初の日から今日まで1日1行にする
  function fill(list, cols) {
    var by = {}; list.forEach(function (r) { by[r[0]] = r; });
    var first = list.length ? list[0][0] : today, out = [];
    for (var d = first; d <= today; d++) out.push(by[d] || [d].concat(cols.slice(1).map(function () { return 0; })));
    return out;
  }

  function view() {
    var n = range ? Math.min(range, rows.length) : rows.length;
    return { from: rows.length - n, rows: rows.slice(rows.length - n), cum: cum.slice(rows.length - n) };
  }

  function fmtAvg(n) { return n >= 10 ? fmt(n) : (Math.round(n * 10) / 10).toFixed(1); }
  // その日までの7日間の平均。最初の6日と、まだ途中の今日は出さない(今日を入れると線の端が毎回下がって見える)
  function avg7(k) {
    var v = view(), out = [];
    for (var i = v.from; i < rows.length; i++) {
      if (i < 6 || rows[i][0] >= today) { out.push(null); continue; }
      var s = 0; for (var j = i - 6; j <= i; j++) s += rows[j][k];
      out.push(s / 7);
    }
    return out;
  }

  function tiles() {
    var last = rows[rows.length - 1] || [], tot = cum[cum.length - 1] || [], v = view();
    if (MARKET) {
      var prev = rows[rows.length - 2], df = prev ? Math.round(last[1]) - Math.round(prev[1]) : 0;
      return putTiles([
        { l: '流通量', v: fmt(last[1] || 0), s: '<span class="bst-nb">財布 ' + fmt(last[7] || 0) + '</span>・<span class="bst-nb">市場 ' + fmt(last[8] || 0) + '</span>' + (prev ? '<br>今日 ' + (df < 0 ? '−' : '+') + fmt(Math.abs(df)) : '') },
        { l: '出来高の累計', v: fmt(tot[2] || 0), s: '今日 +' + fmt(last[2] || 0) },
        { l: '取引回数の累計', v: fmt(tot[3] || 0), s: '今日 +' + fmt(last[3] || 0) },
        { l: '手数料の累計', v: fmt(tot[4] || 0), s: '今日 +' + fmt(last[4] || 0) }
      ]);
    }
    var avg = v.rows.length ? v.rows.reduce(function (a, r) { return a + r[1]; }, 0) / v.rows.length : 0;
    putTiles([
      { l: 'レスの累計', v: fmt(tot[1] || 0), s: '今日 +' + fmt(last[1] || 0) },
      { l: '文字の累計', v: fmt(tot[2] || 0), s: '今日 +' + fmt(last[2] || 0) },
      { l: 'スレッドの累計', v: fmt(tot[4] || 0), s: '今日 +' + fmt(last[4] || 0) },
      { l: '1日あたりのレス', v: fmtAvg(avg), s: (range ? '直近' + RANGES.filter(function (r) { return r.d === range; })[0].l : '全期間') + 'の平均' }
    ]);
  }
  function putTiles(t) {
    $('bst-tiles').innerHTML = t.map(function (x) {
      return '<div class="bst-tile"><div class="bst-tl">' + x.l + '</div><div class="bst-tv num">' + x.v + '</div><div class="bst-ts">' + x.s + '</div></div>';
    }).join('');
  }

  function draw(card, c) {
    var host = card.querySelector('.bst-plot'), v = view(), line = c.kind !== 'bar';
    var data = (c.kind === 'cum' ? v.cum : v.rows).map(function (r) { return r[c.k]; });
    var av = c.avg ? avg7(c.k) : null, parts = c.parts && v.rows.length && v.rows[0].length > c.parts[c.parts.length - 1].k ? c.parts : null;
    var W = Math.max(280, host.clientWidth), H = W < 520 ? 190 : 230;
    var L = 46, R = 10, T = 10, B = 26, pw = W - L - R, ph = H - T - B, n = data.length;
    var mn = Math.min.apply(null, data), mx = Math.max.apply(null, data.concat([0])), lo, hi, tick;
    // 目盛りは整数の切りのいい幅(1,2,5,10…)で3〜5本。累計は期間の最小値付近から(0からだと短い期間の伸びが見えない)
    lo = line ? mn : 0;
    tick = niceStep((mx - lo) / 4);
    lo = Math.floor(lo / tick) * tick;
    hi = Math.max(lo + tick * 2, Math.ceil(mx / tick) * tick);
    var y = function (val) { return T + ph - (val - lo) / (hi - lo) * ph; };
    var step = pw / n, x = function (i) { return L + step * (i + 0.5); };
    var g = '';
    for (var tv = lo; tv <= hi + tick / 2; tv += tick) {   // 目盛り
      var ty = y(tv);
      g += '<line class="bst-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + ty + '" y2="' + ty + '"/>' +
        '<text class="bst-ax" x="' + (L - 6) + '" y="' + (ty + 4) + '" text-anchor="end">' + short(tv) + '</text>';
    }
    var every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 64))));   // 日付ラベルは64pxに1つ程度
    for (var j = n - 1; j >= 0; j -= every) {
      g += '<text class="bst-ax" x="' + x(j) + '" y="' + (H - 7) + '" text-anchor="middle">' + md(v.rows[j][0]) + '</text>';
    }
    var marks = '';
    if (c.kind === 'bar') {
      var gap = step >= 6 ? 2 : step >= 3 ? 1 : 0, bw = Math.max(1, step - gap), rr = Math.min(4, bw / 2);
      // 上だけ角丸(基線側は四角)
      var bar = function (cls, bx, top, bot) {
        var h = bot - top;
        if (h < rr) return '<rect class="' + cls + '" x="' + bx + '" y="' + top + '" width="' + bw + '" height="' + Math.max(1, h) + '"/>';
        return '<path class="' + cls + '" d="M' + bx + ',' + bot + 'V' + (top + rr) + 'Q' + bx + ',' + top + ' ' + (bx + rr) + ',' + top +
          'H' + (bx + bw - rr) + 'Q' + (bx + bw) + ',' + top + ' ' + (bx + bw) + ',' + (top + rr) + 'V' + bot + 'Z"/>';
      };
      data.forEach(function (val, k) {
        if (!val) return;
        var bx = L + step * k + gap / 2;
        if (!parts) { marks += bar('bst-bar', bx, y(val), T + ph); return; }
        var has = parts.map(function (p, i) { return { i: i, v: v.rows[k][p.k] }; }).filter(function (o) { return o.v > 0; }), acc = 0;
        has.forEach(function (o, q) {   // 下から積む。段の間は2pxあけ、角丸は一番上の段だけ
          var bot = y(acc), top = y(acc + o.v); acc += o.v;
          if (q === has.length - 1) marks += bar('bst-p' + o.i, bx, top, bot);
          else marks += '<rect class="bst-p' + o.i + '" x="' + bx + '" y="' + (top + 2) + '" width="' + bw + '" height="' + Math.max(1, bot - top - 2) + '"/>';
        });
      });
      if (av) {
        var ap = []; av.forEach(function (a, k) { if (a != null) ap.push(x(k).toFixed(1) + ',' + y(a).toFixed(1)); });
        var ad = 'd="M' + ap.join('L') + '"/>';
        marks = '<g class="bst-dim">' + marks + '</g>' + (ap.length > 1 ? '<path class="bst-avg-b" ' + ad + '<path class="bst-avg" ' + ad : '');
      }
    } else {
      var pts = data.map(function (val, k) { return x(k).toFixed(1) + ',' + y(val).toFixed(1); });
      marks = '<path class="bst-area" d="M' + x(0).toFixed(1) + ',' + (T + ph) + 'L' + pts.join('L') + 'L' + x(n - 1).toFixed(1) + ',' + (T + ph) + 'Z"/>' +
        '<path class="bst-line" d="M' + pts.join('L') + '"/>';
    }
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + c.title + '">' +
      g + '<line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/>' + marks +
      '<line class="bst-cross" y1="' + T + '" y2="' + (T + ph) + '" hidden/><circle class="bst-dot" r="4" hidden/>' +
      '<rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '"/></svg><div class="bst-tip' + (parts ? ' bst-tip-l' : '') + '" hidden></div>';
    var svg = host.querySelector('svg'), cross = svg.querySelector('.bst-cross'), dot = svg.querySelector('.bst-dot'), tip = host.querySelector('.bst-tip');
    function show(e) {
      var rect = svg.getBoundingClientRect(), px = (e.clientX - rect.left) * W / rect.width;
      var k = Math.max(0, Math.min(n - 1, Math.floor((px - L) / step)));
      var cx = x(k), val = data[k];
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      if (line) { dot.setAttribute('cx', cx); dot.setAttribute('cy', y(val)); dot.removeAttribute('hidden'); }
      tip.innerHTML = '<span class="bst-tip-d">' + ymd(v.rows[k][0]) + '</span><b class="num">' + fmt(val) + '</b> ' + c.unit +
        (av && av[k] != null ? '<div>7日平均 <b class="num">' + fmtAvg(av[k]) + '</b> ' + c.unit + '</div>' : '') +
        (parts ? parts.map(function (p, i) { var q = v.rows[k][p.k]; return '<div><i class="bst-p' + i + '"></i>' + p.name + (p.per ? ' ' + fmt(q / p.per) + '人' : '') + '<b class="num">' + fmt(q) + '</b></div>'; }).reverse().join('') : '');
      tip.hidden = false;
      var tx = cx * rect.width / W, tw = tip.offsetWidth;
      // 内訳つきは背が高いので、棒を隠さないよう横に出す
      tip.style.left = Math.max(0, Math.min(rect.width - tw, parts ? (tx + 14 + tw <= rect.width ? tx + 14 : tx - 14 - tw) : tx - tw / 2)) + 'px';
    }
    function hide() { cross.setAttribute('hidden', ''); dot.setAttribute('hidden', ''); tip.hidden = true; }
    var hit = svg.querySelector('.bst-hit');
    hit.addEventListener('pointermove', show);
    hit.addEventListener('pointerdown', show);
    hit.addEventListener('pointerleave', hide);
    // 見出し横に期間の合計/最新値
    var sum = line ? data[n - 1] : data.reduce(function (a, b) { return a + b; }, 0);
    card.querySelector('.bst-sum').innerHTML = (line ? '現在 ' : c.sum || '期間の合計 ') + '<b class="num">' + fmt(sum) + '</b> ' + c.unit;
    if (parts) {   // 内訳ごとの期間の合計と割合
      card.querySelector('.bst-lg').innerHTML = parts.map(function (p, i) {
        var s = v.rows.reduce(function (a, r) { return a + r[p.k]; }, 0);
        return '<li><i class="bst-p' + i + '"></i>' + p.name + ' <b class="num">' + fmt(s) + '</b>（' + (sum ? Math.round(s / sum * 100) : 0) + '%）</li>';
      }).join('');
    }
    if (av) {
      var now = av.filter(function (a) { return a != null; }).pop();
      card.querySelector('.bst-avg-k').innerHTML = now == null ? '' : '<i></i>7日間の平均 <b class="num">' + fmtAvg(now) + '</b> ' + c.unit + '（昨日まで）';
    }
  }

  function table() {
    var v = view(), out = v.rows.slice().reverse();
    if (MARKET) {
      var pt = v.rows.length && v.rows[0].length > 11 ? CHARTS.filter(function (c) { return c.parts; })[0].parts : [];   // 配った PBC の内訳
      $('bst-table').innerHTML = '<table class="bst-tbl"><thead><tr><th>日付</th><th>流通量</th><th>財布</th><th>市場</th><th>出来高</th><th>取引</th><th>手数料</th><th>配った PBC</th>' + pt.map(function (p) { return '<th>' + p.name + '</th>'; }).join('') + '<th>人数</th>' +
        (layers ? layers.bands.map(function (x) { return '<th>' + x.name + '</th>'; }).join('') : '') +
        (leaders ? leaders.who.map(function (w) { return '<th>' + esc(w.name) + '</th>'; }).join('') : '') + '</tr></thead><tbody>' +
        out.map(function (r) {
          var day = function (q) { return q[0] === r[0]; }, lr = layers && layers.rows.filter(day)[0], ld = leaders && leaders.rows.filter(day)[0];
          return '<tr><td>' + ymd(r[0]) + '</td>' + [1, 7, 8, 2, 3, 4, 5].concat(pt.map(function (p) { return p.k; }), 6).map(function (k) { return '<td class="num">' + fmt(r[k]) + '</td>'; }).join('') +
            (layers ? layers.bands.map(function (x, i) { return '<td class="num">' + (lr ? fmt(lr[i + 1]) : '') + '</td>'; }).join('') : '') +
            (leaders ? leaders.who.map(function (w, i) { return '<td class="num">' + (ld && ld[i + 2] != null ? fmt(ld[i + 2]) : '') + '</td>'; }).join('') : '') + '</tr>';
        }).join('') + '</tbody></table>';
      return;
    }
    var tp = {}; if (top5) top5.rows.forEach(function (r) { tp[r[0]] = Math.round(r[1] / r[2] * 100) + '%'; });
    $('bst-table').innerHTML = '<table class="bst-tbl"><thead><tr><th>日付</th><th>レス</th><th>文字</th><th>画像</th><th>新スレ</th><th>ID数</th><th>レス累計</th><th>文字累計</th>' + (top5 ? '<th>上位' + top5.n + '人の割合</th>' : '') + '</tr></thead><tbody>' +
      out.map(function (r, i) {
        var c = v.cum[v.cum.length - 1 - i];
        return '<tr><td>' + ymd(r[0]) + '</td><td class="num">' + fmt(r[1]) + '</td><td class="num">' + fmt(r[2]) + '</td><td class="num">' + fmt(r[3]) +
          '</td><td class="num">' + fmt(r[4]) + '</td><td class="num">' + fmt(r[5]) + '</td><td class="num">' + fmt(c[1]) + '</td><td class="num">' + fmt(c[2]) + '</td>' + (top5 ? '<td class="num">' + (tp[r[0]] || '') + '</td>' : '') + '</tr>';
      }).join('') + '</tbody></table>';
  }

  /* ---- 予測市場だけのグラフ: 資産の層 / 市場ごとに入っている PBC ---- */
  var layers = null, leaders = null, flows = null, updated = 0;
  function esc(s) { return String(s).replace(/[&<>"']/g, function (ch) { return '&#' + ch.charCodeAt(0) + ';'; }); }

  // サーバーは細かい層で数えてくる。人のいない層と、人の少ない隣どうしをまとめて6つまでにする(資産が増えても境目が追いつく)
  function setLayers(L) {
    if (!L || !L.rows.length) return;
    var bs = [];
    for (var i = 0; i <= L.edges.length; i++) {
      var sum = L.rows.reduce(function (a, r) { return a + r[i + 1]; }, 0);
      bs.push({ a: i, b: i, sum: sum });
    }
    function join(k) { bs[k].b = bs[k + 1].b; bs[k].sum += bs[k + 1].sum; bs.splice(k + 1, 1); }
    while (bs.length > 1 && !bs[0].sum) join(0);
    while (bs.length > 1 && !bs[bs.length - 1].sum) join(bs.length - 2);
    while (bs.length > 6) {
      var m = 0;
      for (var k = 1; k < bs.length - 1; k++) if (bs[k].sum + bs[k + 1].sum < bs[m].sum + bs[m + 1].sum) m = k;
      join(m);
    }
    // 色は薄い→濃いの6段。層が少ない時は端から端まで使う
    bs.forEach(function (x, i) {
      var lo = x.a ? L.edges[x.a - 1] : 0, hi = x.b < L.edges.length ? L.edges[x.b] : 0;
      x.name = !lo && !hi ? 'すべて' : !lo ? fmt(hi) + '未満' : !hi ? fmt(lo) + '以上' : fmt(lo) + '〜' + fmt(hi - 1);
      x.c = bs.length > 1 ? Math.round(i * 5 / (bs.length - 1)) : 2;
    });
    layers = { bands: bs, rows: L.rows.map(function (r) {
      return [r[0]].concat(bs.map(function (x) { var n = 0; for (var i = x.a; i <= x.b; i++) n += r[i + 1]; return n; }));
    }) };
  }

  // 目盛り・日付つきの枠。show(k の位置) は呼び出し側で用意する
  function tipAt(svg, tip, cx, W, html) {
    tip.innerHTML = html; tip.hidden = false;
    var w = svg.getBoundingClientRect().width, tw = tip.offsetWidth;
    tip.style.left = Math.max(0, Math.min(w - tw, cx * w / W - tw / 2)) + 'px';
  }

  function drawLayers() {
    var box = $('bst-layers'); if (!box || !layers) return;
    var bs = layers.bands, rs = range ? layers.rows.slice(-range) : layers.rows, n = rs.length, last = rs[n - 1];
    var tot = function (r) { return r.slice(1).reduce(function (a, b) { return a + b; }, 0); };
    box.innerHTML = '<div class="bst-h"><h2>資産の層</h2><span class="bst-sum">現在 <b class="num">' + fmt(tot(last)) + '</b> 人</span></div>' +
      '<p class="bst-note">その日の終わりに、資産（財布と、持ち株を今の値段で数えた額）がどの層の人が何人いたか。毎日の受け取りの記録が残っていない過去の日は、一部推定です</p>' +
      '<ul class="bst-lg">' + bs.map(function (x, i) { return '<li><i class="bst-l' + x.c + '"></i>' + x.name + ' <b class="num">' + fmt(last[i + 1]) + '</b>人</li>'; }).join('') + '</ul><div class="bst-plot"></div>';
    box.hidden = false;
    var host = box.querySelector('.bst-plot'), W = Math.max(280, host.clientWidth), H = W < 520 ? 220 : 270;
    var L = 46, R = 10, T = 10, B = 26, pw = W - L - R, ph = H - T - B, step = pw / n;
    var mx = Math.max.apply(null, rs.map(tot)), tick = niceStep(mx / 4), hi = Math.max(tick * 2, Math.ceil(mx / tick) * tick);
    var y = function (v) { return T + ph - v / hi * ph; }, g = '', marks = '';
    for (var tv = 0; tv <= hi + tick / 2; tv += tick) {
      g += '<line class="bst-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(tv) + '" y2="' + y(tv) + '"/><text class="bst-ax" x="' + (L - 6) + '" y="' + (y(tv) + 4) + '" text-anchor="end">' + short(tv) + '</text>';
    }
    var every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 64))));
    for (var j = n - 1; j >= 0; j -= every) g += '<text class="bst-ax" x="' + (L + step * (j + 0.5)) + '" y="' + (H - 7) + '" text-anchor="middle">' + md(rs[j][0]) + '</text>';
    var bw = Math.min(64, Math.max(1, step - (step >= 12 ? 4 : step >= 4 ? 1 : 0))), gap = step >= 12 ? 2 : 0;
    rs.forEach(function (r, k) {
      var acc = 0, bx = L + step * (k + 0.5) - bw / 2;
      bs.forEach(function (x, i) {
        var v = r[i + 1]; if (!v) return;
        var y1 = y(acc), y0 = y(acc + v); acc += v;
        marks += '<rect class="bst-l' + x.c + '" x="' + bx.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0.8, y1 - y0 - gap).toFixed(1) + '"/>';
      });
    });
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="資産の層ごとの人数の推移">' + g + marks +
      '<line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/><line class="bst-cross" y1="' + T + '" y2="' + (T + ph) + '" hidden/>' +
      '<rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '"/></svg><div class="bst-tip bst-tip-l" hidden></div>';
    var svg = host.querySelector('svg'), tip = host.querySelector('.bst-tip'), cross = svg.querySelector('.bst-cross');
    hover(svg, function (px) {
      var k = Math.max(0, Math.min(n - 1, Math.floor((px - L) / step))), cx = L + step * (k + 0.5), r = rs[k];
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      tipAt(svg, tip, cx, W, '<span class="bst-tip-d">' + ymd(r[0]) + '</span><b class="num">' + fmt(tot(r)) + '</b> 人' +
        bs.map(function (x, i) { return '<div><i class="bst-l' + x.c + '"></i>' + x.name + '<b class="num">' + fmt(r[i + 1]) + '</b></div>'; }).reverse().join(''));
    }, function () { cross.setAttribute('hidden', ''); tip.hidden = true; }, W);
  }
  // 1位になったことがある人の資産。色は初めて1位になった順で固定
  function setLeaders(L) {
    if (!L || !L.names || !L.names.length) return;
    var anon = L.names.filter(function (n) { return !n; }).length, k = 0;
    leaders = { cut: L.cut, rows: L.rows, who: L.names.map(function (n, i) {
      return { name: n || '名無し' + (anon > 1 ? String.fromCharCode(65 + k++) : ''), days: L.rows.filter(function (r) { return r[1] === i; }).length };
    }) };
  }
  function drawLeaders() {
    var box = $('bst-leaders'); if (!box || !leaders) return;
    var who = leaders.who, rs = range ? leaders.rows.slice(-range) : leaders.rows, n = rs.length, last = rs[n - 1];
    var cur = who[last[1]];
    box.innerHTML = '<div class="bst-h"><h2>資産トップの移り変わり</h2><span class="bst-sum">' + (cur ? '現在の1位 <b>' + esc(cur.name) + '</b>' : '') + '</span></div>' +
      '<p class="bst-note">その日の終わりに1位だったことがある人の資産です' + (leaders.cut ? '（最近の' + who.length + '人）' : '') + '。丸が付いているのは、1位だった日。日の途中だけ1位だった人は入っていません</p>' +
      '<ul class="bst-lg bst-lg-n">' + who.map(function (w, i) { return '<li><i class="bst-s' + i + '"></i>' + esc(w.name) + ' <b class="num">' + (last[i + 2] == null ? '—' : fmt(last[i + 2])) + '</b> PBC・1位 ' + w.days + '日</li>'; }).join('') + '</ul><div class="bst-plot"></div>';
    box.hidden = false;
    var host = box.querySelector('.bst-plot'), W = Math.max(280, host.clientWidth), wide = W >= 620, H = wide ? 300 : 230;
    var L = 46, R = wide ? 150 : 12, T = 12, B = 26, pw = W - L - R, ph = H - T - B, step = pw / n;
    var mx = 1; rs.forEach(function (r) { for (var i = 2; i < r.length; i++) if (r[i] > mx) mx = r[i]; });
    var tick = niceStep(mx / 4), hi = Math.max(tick * 2, Math.ceil(mx / tick) * tick);
    var y = function (v) { return T + ph - Math.max(0, v) / hi * ph; }, x = function (k) { return L + step * (k + 0.5); }, g = '', lines = '', dots = '';
    for (var tv = 0; tv <= hi + tick / 2; tv += tick) {
      g += '<line class="bst-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(tv) + '" y2="' + y(tv) + '"/><text class="bst-ax" x="' + (L - 6) + '" y="' + (y(tv) + 4) + '" text-anchor="end">' + short(tv) + '</text>';
    }
    var every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 64))));
    for (var j = n - 1; j >= 0; j -= every) g += '<text class="bst-ax" x="' + x(j) + '" y="' + (H - 7) + '" text-anchor="middle">' + md(rs[j][0]) + '</text>';
    who.forEach(function (w, i) {
      var pts = [];
      rs.forEach(function (r, k) { if (r[i + 2] != null) pts.push(x(k).toFixed(1) + ',' + y(r[i + 2]).toFixed(1)); });
      if (pts.length) lines += '<path class="bst-ll bst-s' + i + '" d="M' + pts.join('L') + (pts.length === 1 ? 'h0' : '') + '"/>';
      rs.forEach(function (r, k) { if (r[1] === i) dots += '<circle class="bst-ld bst-s' + i + '" cx="' + x(k).toFixed(1) + '" cy="' + y(r[i + 2]).toFixed(1) + '" r="' + (step < 10 ? 3 : 5) + '"/>'; });
    });
    if (wide) {   // 右端に名前。近いものは上下にずらす
      var lb = who.map(function (w, i) { return { i: i, v: last[i + 2], y: y(last[i + 2] || 0) }; }).filter(function (o) { return o.v != null; }).sort(function (a, b) { return a.y - b.y; });
      for (var a = 1; a < lb.length; a++) lb[a].y = Math.max(lb[a].y, lb[a - 1].y + 16);
      for (var over = lb.length - 1, lim = T + ph; over >= 0; over--, lim -= 16) lb[over].y = Math.min(lb[over].y, lim);
      lb.forEach(function (o) {
        var ex = x(n - 1);
        g += '<path class="bst-lead-l" d="M' + (ex + 8) + ',' + y(o.v).toFixed(1) + 'L' + (W - R + 2) + ',' + o.y.toFixed(1) + '"/><text class="bst-nm" x="' + (W - R + 6) + '" y="' + (o.y + 4).toFixed(1) + '">' + esc(who[o.i].name) + '</text>';
      });
    }
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="1位になったことがある人の資産の推移">' + g +
      '<line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/><line class="bst-cross" y1="' + T + '" y2="' + (T + ph) + '" hidden/>' + lines + dots +
      '<rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '"/></svg><div class="bst-tip bst-tip-l" hidden></div>';
    var svg = host.querySelector('svg'), tip = host.querySelector('.bst-tip'), cross = svg.querySelector('.bst-cross');
    hover(svg, function (px) {
      var k = Math.max(0, Math.min(n - 1, Math.floor((px - L) / step))), cx = x(k), r = rs[k];
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      var ls = who.map(function (w, i) { return { i: i, v: r[i + 2] }; }).filter(function (o) { return o.v != null; }).sort(function (a, b) { return (r[1] === b.i) - (r[1] === a.i) || b.v - a.v; });
      tipAt(svg, tip, cx, W, '<span class="bst-tip-d">' + ymd(r[0]) + '</span>' + ls.map(function (o) {
        return '<div><i class="bst-s' + o.i + '"></i>' + esc(who[o.i].name) + (r[1] === o.i ? '（1位）' : '') + '<b class="num">' + fmt(o.v) + '</b></div>';
      }).join(''));
    }, function () { cross.setAttribute('hidden', ''); tip.hidden = true; }, W);
  }

  function hover(svg, show, hide, W) {
    var hit = svg.querySelector('.bst-hit'), f = function (e) { var r = svg.getBoundingClientRect(); show((e.clientX - r.left) * W / r.width); };
    hit.addEventListener('pointermove', f); hit.addEventListener('pointerdown', f); hit.addEventListener('pointerleave', hide);
  }

  // 市場ごとに入っている PBC。買うと上がり、売ると下がる(時は1時間単位)
  function drawFlows() {
    var box = $('bst-flows'); if (!box || !flows) return;
    if (!box.firstChild) {
      box.innerHTML = '<div class="bst-h"><h2>市場ごとに入っている PBC</h2></div>' +
        '<p class="bst-note">買うと上がり、売ると下がります。手数料は含みません。判定されると払い戻されて 0 になります。縦の目盛りは市場ごとに違います</p>' +
        '<div class="bst-fl">' + flows.map(function (m) {
          return '<div class="bst-f"><a href="/market/?m=' + encodeURIComponent(m.id) + '">' + esc(m.name) + '</a><div class="bst-f-v"></div><div class="bst-plot"></div></div>';
        }).join('') + '</div>';
      box.hidden = false;
    }
    var t1 = updated / 3600000, first = Math.min.apply(null, flows.map(function (m) { return m.flow[0][0]; }));
    var dayH = function (d) { return (d * DAY - OFF) / 3600000; };   // その日の0時(JST)
    var t0 = range ? Math.max(first, dayH(today - range + 1)) : first;
    t0 = dayH(Math.floor((t0 * 3600000 + OFF) / DAY)); t1 = Math.max(t1, t0 + 24);
    box.querySelectorAll('.bst-f').forEach(function (el, i) { drawFlow(el, flows[i], t0, t1, dayH); });
  }
  function drawFlow(el, m, t0, t1, dayH) {
    var valAt = function (t) { var v = 0; for (var i = 0; i < m.flow.length && m.flow[i][0] <= t; i++) v = m.flow[i][1]; return v; };
    var now = m.flow[m.flow.length - 1][1], d = now - valAt(dayH(today) - 0.001);
    el.querySelector('.bst-f-v').innerHTML = '<b class="num">' + fmt(now) + '</b> PBC<span>' + (m.done ? '判定済み' : '今日 ' + (d < 0 ? '−' : d > 0 ? '+' : '±') + fmt(Math.abs(d))) + '</span>';
    var host = el.querySelector('.bst-plot'), W = Math.max(220, host.clientWidth), H = 138, L = 40, R = 8, T = 8, B = 22, pw = W - L - R, ph = H - T - B;
    var seen = m.flow.filter(function (p) { return p[0] > t0; }), vals = [valAt(t0)].concat(seen.map(function (p) { return p[1]; }));
    var mn = Math.min.apply(null, vals.concat([0])), mx = Math.max.apply(null, vals.concat([1])), tick = niceStep((mx - mn) / 3);
    var lo = Math.floor(mn / tick) * tick, hi = Math.max(lo + tick, Math.ceil(mx / tick) * tick);
    var x = function (t) { return L + (Math.min(t, t1) - t0) / (t1 - t0) * pw; }, y = function (v) { return T + ph - (v - lo) / (hi - lo) * ph; }, g = '';
    for (var tv = lo; tv <= hi + tick / 2; tv += tick) g += '<line class="bst-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(tv) + '" y2="' + y(tv) + '"/><text class="bst-ax" x="' + (L - 6) + '" y="' + (y(tv) + 4) + '" text-anchor="end">' + (tv < 0 ? '−' : '') + short(Math.abs(tv)) + '</text>';
    var d0 = Math.round((t0 * 3600000 + OFF) / DAY), nd = today - d0 + 1, every = Math.max(1, Math.ceil(nd / Math.max(2, Math.floor(pw / 52))));
    for (var k = d0; k <= today; k += every) {
      var lx = x(dayH(k)); if (lx > W - R - 14) break;
      g += '<text class="bst-ax" x="' + lx + '" y="' + (H - 5) + '" text-anchor="' + (k === d0 ? 'start' : 'middle') + '">' + md(k) + '</text>';
    }
    // 段の線: 次の取引まで同じ高さ。この期間より後に始まった市場は、最初の取引から描く
    var born = m.flow[0][0], sx = x(Math.max(t0, born)), path = 'M' + sx.toFixed(1) + ',' + y(born > t0 ? 0 : vals[0]).toFixed(1);
    seen.forEach(function (p) { path += 'H' + x(p[0]).toFixed(1) + 'V' + y(p[1]).toFixed(1); });
    path += 'H' + x(t1).toFixed(1);
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(m.name) + ' に入っている PBC の推移">' + g +
      '<path class="bst-area" d="' + path + 'V' + y(0) + 'H' + sx.toFixed(1) + 'Z"/><line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(0) + '" y2="' + y(0) + '"/><path class="bst-line" d="' + path + '"/>' +
      '<line class="bst-cross" y1="' + T + '" y2="' + (T + ph) + '" hidden/><circle class="bst-dot" r="4" hidden/><rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '"/></svg><div class="bst-tip" hidden></div>';
    var svg = host.querySelector('svg'), tip = host.querySelector('.bst-tip'), cross = svg.querySelector('.bst-cross'), dot = svg.querySelector('.bst-dot');
    hover(svg, function (px) {
      var t = Math.floor(Math.max(t0, Math.min(t1, t0 + (px - L) / pw * (t1 - t0)))), v = valAt(t), cx = x(Math.max(t, t0)), j = new Date(t * 3600000 + OFF);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      dot.setAttribute('cx', cx); dot.setAttribute('cy', y(v)); dot.removeAttribute('hidden');
      tipAt(svg, tip, cx, W, '<span class="bst-tip-d">' + (j.getUTCMonth() + 1) + '/' + j.getUTCDate() + ' ' + j.getUTCHours() + '時台</span><b class="num">' + fmt(v) + '</b> PBC');
    }, function () { cross.setAttribute('hidden', ''); dot.setAttribute('hidden', ''); tip.hidden = true; }, W);
  }

  // 市場ごとの出来高(全期間、多い順)
  function markets(list) {
    var box = $('bst-markets'); if (!box || !list || !list.length) return;
    var mx = list[0].vol || 1;
    box.innerHTML = '<div class="bst-h"><h2>市場ごとの出来高</h2><span class="bst-sum">全期間</span></div><ol class="bst-mk">' + list.map(function (m) {
      return '<li><a href="/market/?m=' + encodeURIComponent(m.id) + '">' + esc(m.name) + '</a><span class="bst-mk-v"><b class="num">' + fmt(m.vol) + '</b> PBC・<span class="num">' + fmt(m.n) + '</span>回</span>' +
        '<i style="width:' + Math.max(0.5, m.vol / mx * 100).toFixed(1) + '%"></i></li>';
    }).join('') + '</ol>';
    box.hidden = false;
  }

  /* ---- 掲示板だけのグラフ: たくさん書いた上位5人が占める割合 ----
   * 1日の棒 = その日までの7日間。今日の棒だけは、今から7日前までの分 */
  var top5 = null;   // {n, days, posts, total, people, rows: [[日, 上位のレス, 全体のレス, 人数]]}
  function setTop(t) {
    if (!t || !t.total || t.people <= t.n) return;
    top5 = { n: t.n, days: t.days, posts: t.posts, total: t.total, people: t.people,
      rows: (t.hist || []).filter(function (r) { return r[2] > 0 && r[0] < today; }).concat([[today, t.posts, t.total, t.people]]) };
  }
  function drawTop() {
    var box = $('bst-top'), t = top5; if (!box || !t) return;
    var pct = function (r) { return Math.round(r[1] / r[2] * 100); }, now = pct([0, t.posts, t.total]);
    box.innerHTML = '<div class="bst-h"><h2>たくさん書いた上位' + t.n + '人の割合</h2><span class="bst-sum">直近' + t.days + '日間</span></div>' +
      '<p class="bst-top-v"><b class="num">' + now + '%</b>全体 <span class="num">' + fmt(t.total) + '</span> レスのうち <span class="num">' + fmt(t.posts) + '</span> レス</p>' +
      '<ul class="bst-lg bst-top-lg"><li><i class="bst-t0"></i>上位' + t.n + '人 <b class="num">' + now + '%</b></li><li><i class="bst-t1"></i>ほかの約' + fmt(t.people - t.n) + '人 <b class="num">' + (100 - now) + '%</b></li></ul>' +
      '<div class="bst-plot"></div>' +
      '<p class="bst-note bst-top-n">1日ごとの棒は、その日までの' + t.days + '日間の割合です。上位' + t.n + '人の顔ぶれは日によって変わります。同じ回線・トリップ・名前のレスを1人と数えた、おおよその数です</p>';
    box.hidden = false;
    var first = range ? today - range + 1 : 0, rs = t.rows.filter(function (r) { return r[0] >= first; }), d0 = rs[0][0], n = today - d0 + 1;
    var host = box.querySelector('.bst-plot'), W = Math.max(280, host.clientWidth), H = W < 520 ? 200 : 240;
    var L = 46, R = 10, T = 10, B = 26, pw = W - L - R, ph = H - T - B, step = pw / n;
    var y = function (v) { return T + ph - v * ph; }, x = function (d) { return L + step * (d - d0 + 0.5); }, g = '', marks = '';
    for (var q = 0; q <= 4; q++) g += '<line class="bst-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(q / 4) + '" y2="' + y(q / 4) + '"/><text class="bst-ax" x="' + (L - 6) + '" y="' + (y(q / 4) + 4) + '" text-anchor="end">' + q * 25 + '%</text>';
    var every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 64))));
    for (var d = today; d >= d0; d -= every) g += '<text class="bst-ax" x="' + x(d) + '" y="' + (H - 7) + '" text-anchor="middle">' + md(d) + '</text>';
    var bw = Math.min(64, Math.max(1, step - (step >= 6 ? 2 : step >= 3 ? 1 : 0)));
    rs.forEach(function (r) {
      var bx = (x(r[0]) - bw / 2).toFixed(1), my = y(r[1] / r[2]), w = '" width="' + bw.toFixed(1) + '" height="';
      marks += '<rect class="bst-t1" x="' + bx + '" y="' + T + w + Math.max(0, my - T - 2).toFixed(1) + '"/><rect class="bst-t0" x="' + bx + '" y="' + my.toFixed(1) + w + (T + ph - my).toFixed(1) + '"/>';
    });
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="上位' + t.n + '人が占める割合の推移">' + g + marks +
      '<line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/><line class="bst-cross" y1="' + T + '" y2="' + (T + ph) + '" hidden/>' +
      '<rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '"/></svg><div class="bst-tip bst-tip-l" hidden></div>';
    var svg = host.querySelector('svg'), tip = host.querySelector('.bst-tip'), cross = svg.querySelector('.bst-cross');
    var hide = function () { cross.setAttribute('hidden', ''); tip.hidden = true; };
    hover(svg, function (px) {
      var k = d0 + Math.max(0, Math.min(n - 1, Math.floor((px - L) / step))), r = rs.filter(function (z) { return z[0] === k; })[0];
      if (!r) return hide();
      cross.setAttribute('x1', x(k)); cross.setAttribute('x2', x(k)); cross.removeAttribute('hidden');
      var p = pct(r), m = Math.min(t.n, r[3]);
      tipAt(svg, tip, x(k), W, '<span class="bst-tip-d">' + ymd(k) + 'までの' + t.days + '日間</span>' +
        '<div><i class="bst-t1"></i>ほかの約' + fmt(r[3] - m) + '人<b class="num">' + (100 - p) + '%</b></div><div><i class="bst-t0"></i>上位' + m + '人<b class="num">' + p + '%</b></div>' +
        '<div>レス<b class="num">' + fmt(r[1]) + ' / ' + fmt(r[2]) + '</b></div>');
    }, hide, W);
  }

  function render() {
    tiles();
    document.querySelectorAll('#bst-charts .bst-card').forEach(function (card, i) { draw(card, CHARTS[i]); });
    drawLayers(); drawLeaders(); drawFlows(); drawTop();
    if ($('bst-tbl-wrap').open) table();
  }

  function build() {
    $('bst-charts').innerHTML = CHARTS.map(function (c) {
      return '<section class="bst-card"><div class="bst-h"><h2>' + c.title + '</h2><span class="bst-sum"></span></div>' +
        (c.note ? '<p class="bst-note">' + c.note + '</p>' : '') + (c.avg ? '<p class="bst-avg-k"></p>' : '') + (c.parts ? '<ul class="bst-lg"></ul>' : '') + '<div class="bst-plot"></div></section>';
    }).join('');
    $('bst-range').innerHTML = RANGES.map(function (r) {
      return '<button type="button" class="bst-rb' + (r.d === range ? ' on' : '') + '" data-d="' + r.d + '" aria-pressed="' + (r.d === range) + '">' + r.l + '</button>';
    }).join('');
    $('bst-range').addEventListener('click', function (e) {
      var b = e.target.closest('.bst-rb'); if (!b) return;
      range = +b.dataset.d;
      $('bst-range').querySelectorAll('.bst-rb').forEach(function (x) { var on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
      render();
    });
    $('bst-tbl-wrap').addEventListener('toggle', function () { if ($('bst-tbl-wrap').open) table(); });
    var rt = 0, lastW = window.innerWidth;
    window.addEventListener('resize', function () {
      if (window.innerWidth === lastW) return; lastW = window.innerWidth;
      clearTimeout(rt); rt = setTimeout(render, 120);
    });
  }

  fetch(API).then(function (r) { return r.json(); }).then(function (d) {
    if (!d || !d.days) throw 0;
    today = d.today || Math.floor((Date.now() + OFF) / DAY);
    rows = fill(d.days, d.cols);
    var acc = d.cols.map(function () { return 0; });
    cum = rows.map(function (r) { for (var i = 1; i < acc.length; i++) acc[i] += r[i]; return [r[0]].concat(acc.slice(1)); });
    if (rows.length <= 90) range = 0;
    var u = new Date(d.updated);
    $('bst-upd').textContent = '集計 ' + (u.getMonth() + 1) + '/' + u.getDate() + ' ' + ('0' + u.getHours()).slice(-2) + ':' + ('0' + u.getMinutes()).slice(-2) + '（' + (MARKET ? '30分' : '2時間') + 'ごとに更新）';
    $('bst-body').hidden = false; $('bst-load').hidden = true;
    if (MARKET) {
      updated = d.updated; setLayers(d.layers); setLeaders(d.leaders);
      flows = (d.markets || []).filter(function (m) { return m.flow && m.flow.length; }); if (!flows.length) flows = null;
    }
    else setTop(d.top);
    build(); render();
    if (MARKET) markets(d.markets);
  }).catch(function () {
    $('bst-load').textContent = '統計を読み込めませんでした。時間をおいて開き直してください。';
  });
})();
