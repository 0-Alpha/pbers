/* 統計ページ。日ごとの集計を読んで SVG で描く。
 *   /board/stats/  掲示板   … Worker の /api/board/activity
 *   /market/stats/ 予測市場 … Worker の /api/pm/stats(.bst-page の data-stats="market") */
(function () {
  var MARKET = !!document.querySelector('.bst-page[data-stats="market"]');
  var API = (window.PBERS_BOARD_API || '');
  API = MARKET ? API.replace(/\/board\/?$/, '') + '/pm/stats' : API + '/activity';
  var DAY = 86400000, OFF = 9 * 3600000;
  // kind: bar = 日ごとの量 / cum = 日ごとの量の累計 / level = その日の終わりの値(流通量)
  var CHARTS = MARKET ? [
    { k: 1, kind: 'level', title: '流通量', unit: 'PBC', note: 'みんなの財布と、市場に入っている PBC の合計です' },
    { k: 2, kind: 'bar', title: '毎日の出来高', unit: 'PBC', note: '買った額と売った額の合計です' },
    { k: 3, kind: 'bar', title: '毎日の取引回数', unit: '回' },
    { k: 4, kind: 'bar', title: '毎日の手数料', unit: 'PBC', note: '誰にも渡らずに消えた PBC です' },
    { k: 5, kind: 'bar', title: '毎日の配った PBC', unit: 'PBC', note: 'はじめての人の1,000、毎日の受け取り、ドロップのごほうびの合計です' },
    { k: 6, kind: 'bar', title: '毎日の取引した人数', unit: '人', sum: '期間ののべ ' }
  ] : [
    { k: 1, kind: 'bar', title: '毎日のレス数', unit: 'レス' },
    { k: 2, kind: 'bar', title: '毎日の文字数', unit: '字' },
    { k: 1, kind: 'cum', title: 'レスの累計', unit: 'レス' },
    { k: 2, kind: 'cum', title: '文字の累計', unit: '字' },
    { k: 5, kind: 'bar', title: '毎日の書き込み人数（ID数）', unit: '人', note: 'IDは日替わりなので、その日に書き込んだ回線のおおよその数です' },
    { k: 4, kind: 'bar', title: '毎日の新しいスレッド', unit: 'スレ' }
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
      { l: '1日あたりのレス', v: avg >= 10 ? fmt(avg) : (Math.round(avg * 10) / 10).toFixed(1), s: (range ? '直近' + RANGES.filter(function (r) { return r.d === range; })[0].l : '全期間') + 'の平均' }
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
      data.forEach(function (val, k) {
        if (!val) return;
        var top = y(val), h = T + ph - top, bx = L + step * k + gap / 2;
        if (h < rr) { marks += '<rect class="bst-bar" x="' + bx + '" y="' + top + '" width="' + bw + '" height="' + Math.max(1, h) + '"/>'; return; }
        // 上だけ角丸(基線側は四角)
        marks += '<path class="bst-bar" d="M' + bx + ',' + (T + ph) + 'V' + (top + rr) + 'Q' + bx + ',' + top + ' ' + (bx + rr) + ',' + top +
          'H' + (bx + bw - rr) + 'Q' + (bx + bw) + ',' + top + ' ' + (bx + bw) + ',' + (top + rr) + 'V' + (T + ph) + 'Z"/>';
      });
    } else {
      var pts = data.map(function (val, k) { return x(k).toFixed(1) + ',' + y(val).toFixed(1); });
      marks = '<path class="bst-area" d="M' + x(0).toFixed(1) + ',' + (T + ph) + 'L' + pts.join('L') + 'L' + x(n - 1).toFixed(1) + ',' + (T + ph) + 'Z"/>' +
        '<path class="bst-line" d="M' + pts.join('L') + '"/>';
    }
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + c.title + '">' +
      g + '<line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/>' + marks +
      '<line class="bst-cross" y1="' + T + '" y2="' + (T + ph) + '" hidden/><circle class="bst-dot" r="4" hidden/>' +
      '<rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '"/></svg><div class="bst-tip" hidden></div>';
    var svg = host.querySelector('svg'), cross = svg.querySelector('.bst-cross'), dot = svg.querySelector('.bst-dot'), tip = host.querySelector('.bst-tip');
    function show(e) {
      var rect = svg.getBoundingClientRect(), px = (e.clientX - rect.left) * W / rect.width;
      var k = Math.max(0, Math.min(n - 1, Math.floor((px - L) / step)));
      var cx = x(k), val = data[k];
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      if (line) { dot.setAttribute('cx', cx); dot.setAttribute('cy', y(val)); dot.removeAttribute('hidden'); }
      tip.innerHTML = '<span class="bst-tip-d">' + ymd(v.rows[k][0]) + '</span><b class="num">' + fmt(val) + '</b> ' + c.unit;
      tip.hidden = false;
      var tx = cx * rect.width / W, tw = tip.offsetWidth;
      tip.style.left = Math.max(0, Math.min(rect.width - tw, tx - tw / 2)) + 'px';
    }
    function hide() { cross.setAttribute('hidden', ''); dot.setAttribute('hidden', ''); tip.hidden = true; }
    var hit = svg.querySelector('.bst-hit');
    hit.addEventListener('pointermove', show);
    hit.addEventListener('pointerdown', show);
    hit.addEventListener('pointerleave', hide);
    // 見出し横に期間の合計/最新値
    var sum = line ? data[n - 1] : data.reduce(function (a, b) { return a + b; }, 0);
    card.querySelector('.bst-sum').innerHTML = (line ? '現在 ' : c.sum || '期間の合計 ') + '<b class="num">' + fmt(sum) + '</b> ' + c.unit;
  }

  function table() {
    var v = view(), out = v.rows.slice().reverse();
    if (MARKET) {
      $('bst-table').innerHTML = '<table class="bst-tbl"><thead><tr><th>日付</th><th>流通量</th><th>財布</th><th>市場</th><th>出来高</th><th>取引</th><th>手数料</th><th>配った PBC</th><th>人数</th></tr></thead><tbody>' +
        out.map(function (r) {
          return '<tr><td>' + ymd(r[0]) + '</td>' + [1, 7, 8, 2, 3, 4, 5, 6].map(function (k) { return '<td class="num">' + fmt(r[k]) + '</td>'; }).join('') + '</tr>';
        }).join('') + '</tbody></table>';
      return;
    }
    $('bst-table').innerHTML = '<table class="bst-tbl"><thead><tr><th>日付</th><th>レス</th><th>文字</th><th>画像</th><th>新スレ</th><th>ID数</th><th>レス累計</th><th>文字累計</th></tr></thead><tbody>' +
      out.map(function (r, i) {
        var c = v.cum[v.cum.length - 1 - i];
        return '<tr><td>' + ymd(r[0]) + '</td><td class="num">' + fmt(r[1]) + '</td><td class="num">' + fmt(r[2]) + '</td><td class="num">' + fmt(r[3]) +
          '</td><td class="num">' + fmt(r[4]) + '</td><td class="num">' + fmt(r[5]) + '</td><td class="num">' + fmt(c[1]) + '</td><td class="num">' + fmt(c[2]) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  // 市場ごとの出来高(全期間、多い順)
  function markets(list) {
    var box = $('bst-markets'); if (!box || !list || !list.length) return;
    var mx = list[0].vol || 1;
    box.innerHTML = '<div class="bst-h"><h2>市場ごとの出来高</h2><span class="bst-sum">全期間</span></div><ol class="bst-mk">' + list.map(function (m) {
      var nm = String(m.name).replace(/[&<>"']/g, function (ch) { return '&#' + ch.charCodeAt(0) + ';'; });
      return '<li><a href="/market/?m=' + encodeURIComponent(m.id) + '">' + nm + '</a><span class="bst-mk-v"><b class="num">' + fmt(m.vol) + '</b> PBC・<span class="num">' + fmt(m.n) + '</span>回</span>' +
        '<i style="width:' + Math.max(0.5, m.vol / mx * 100).toFixed(1) + '%"></i></li>';
    }).join('') + '</ol>';
    box.hidden = false;
  }

  function render() {
    tiles();
    document.querySelectorAll('#bst-charts .bst-card').forEach(function (card, i) { draw(card, CHARTS[i]); });
    if ($('bst-tbl-wrap').open) table();
  }

  function build() {
    $('bst-charts').innerHTML = CHARTS.map(function (c) {
      return '<section class="bst-card"><div class="bst-h"><h2>' + c.title + '</h2><span class="bst-sum"></span></div>' +
        (c.note ? '<p class="bst-note">' + c.note + '</p>' : '') + '<div class="bst-plot"></div></section>';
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
    build(); render();
    if (MARKET) markets(d.markets);
  }).catch(function () {
    $('bst-load').textContent = '統計を読み込めませんでした。時間をおいて開き直してください。';
  });
})();
