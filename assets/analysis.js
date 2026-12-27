/* 動画分析(/analysis/)。assets/analysis.json(analyze.py が毎日作る)を円グラフ・棒グラフで見せる。
 * app.js から window.PBERS_ANALYSIS.mount(要素) で呼ばれる。見た目の部品は統計ページ(.bst-*)と共通。 */
window.PBERS_ANALYSIS = (function () {
  var VER = (((document.currentScript || {}).src || '').split('?')[1] || '').replace('v=', '');
  var host, D, Y, year, by = 'views', group = '', openBars = false, openCards = false, wired = false;
  var WD = ['月', '火', '水', '木', '金', '土', '日'];
  var NONE;   // 「型が分からない」の番号(最後)

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function fmt(n) { return Math.round(n).toLocaleString('ja-JP'); }
  function big(n) {   // 1.2億 / 345万
    if (n >= 1e8) return (n / 1e8).toFixed(n >= 1e9 ? 1 : 2) + '億';
    if (n >= 1e4) return n >= 1e5 ? fmt(n / 1e4) + '万' : (n / 1e4).toFixed(1) + '万';
    return fmt(n);
  }
  function val(n) { return by === 'views' ? big(n) + '回' : fmt(n) + '本'; }
  function pct(a, b) { var p = b ? a / b * 100 : 0; return (p && p < 10 ? p.toFixed(1) : Math.round(p)) + '%'; }
  function sum(a) { return a.reduce(function (x, y) { return x + y; }, 0); }
  function gi(id) { for (var i = 0; i < D.groups.length; i++) if (D.groups[i][0] === id) return i; return NONE; }
  function gname(i) { return D.groups[i][1]; }

  /* ---- 円グラフ。parts = [{v, cls, name}]。すき間は背景色の線 ---- */
  function donut(parts, center, label) {
    var tot = sum(parts.map(function (p) { return p.v; })), a = -Math.PI / 2, R = 100, r = 62, s = '';
    parts.forEach(function (p, i) {
      if (!p.v) return;
      var w = p.v / tot * Math.PI * 2, b = a + Math.min(w, Math.PI * 2 - 1e-4), lg = w > Math.PI ? 1 : 0;
      var P = function (rad, t) { return (rad * Math.cos(t)).toFixed(2) + ',' + (rad * Math.sin(t)).toFixed(2); };
      s += '<path class="an-sl ' + p.cls + '" data-i="' + i + '" d="M' + P(R, a) + 'A100,100 0 ' + lg + ' 1 ' + P(R, b) + 'L' + P(r, b) + 'A62,62 0 ' + lg + ' 0 ' + P(r, a) + 'Z"/>';
      if (w > 0.36) { var m = a + w / 2; s += '<text class="an-slt" x="' + (81 * Math.cos(m)).toFixed(1) + '" y="' + (81 * Math.sin(m) + 4).toFixed(1) + '">' + Math.round(p.v / tot * 100) + '%</text>'; }
      a += w;
    });
    return '<div class="an-donut"><svg viewBox="-102 -102 204 204" role="img" aria-label="' + esc(label) + '">' + s + '</svg><div class="an-mid">' + center + '</div></div>';
  }
  // 円とその凡例を結びつける。なぞった項目を中央に出し、他は薄くする
  function wireDonut(box, parts, show) {
    var mid = box.querySelector('.an-mid'), base = mid.innerHTML, tot = sum(parts.map(function (p) { return p.v; }));
    var els = box.querySelectorAll('[data-i]');
    function on(i) {
      els.forEach(function (e) { e.classList.toggle('dim', +e.dataset.i !== i); });
      mid.innerHTML = '<span>' + esc(parts[i].name) + '</span><b class="num">' + pct(parts[i].v, tot) + '</b><span>' + show(parts[i].v) + '</span>';
    }
    function off() { els.forEach(function (e) { e.classList.remove('dim'); }); mid.innerHTML = base; }
    els.forEach(function (e) {
      e.addEventListener('pointerenter', function () { on(+e.dataset.i); });
      e.addEventListener('pointerdown', function () { on(+e.dataset.i); });
      e.addEventListener('pointerleave', off);
    });
  }

  function drawGroups() {
    var v = by === 'views' ? Y.gv : Y.gn, tot = sum(v), box = $('an-groups');
    var parts = D.groups.map(function (g, i) { return { v: v[i], cls: 'an-g' + i, name: g[1] }; });
    box.innerHTML = '<div class="an-dwrap">' + donut(parts, '<span>' + (by === 'views' ? '合計再生' : '合計') + '</span><b class="num">' + (by === 'views' ? big(tot) : fmt(tot)) + '</b><span>' + (by === 'views' ? '回' : '本') + '</span>', '動画の種類ごとの割合') +
      '<ul class="an-lg">' + parts.map(function (p, i) {
        return '<li data-i="' + i + '"><i class="an-g' + i + '"></i><span>' + esc(p.name) + '</span><b class="num">' + pct(p.v, tot) + '</b><em class="num">' + val(p.v) + '</em></li>';
      }).join('') + '</ul></div>';
    wireDonut(box, parts, val);
  }
  function drawForm() {
    var f = Y.form, box = $('an-form');
    box.innerHTML = [['本数', 0, fmt, '本'], ['再生数', 1, big, '回']].map(function (c) {
      var t = f.short[c[1]] + f.long[c[1]];
      return '<div class="an-f">' + donut([{ v: f.short[c[1]], cls: 'an-c0', name: 'ショート' }, { v: f.long[c[1]], cls: 'an-c1', name: 'ロング' }],
        '<span>' + c[0] + '</span><b class="num">' + c[2](t) + '</b><span>' + c[3] + '</span>', 'ショートとロングの' + c[0]) + '</div>';
    }).join('');
    var ds = box.querySelectorAll('.an-f');
    wireDonut(ds[0], [{ v: f.short[0], name: 'ショート' }, { v: f.long[0], name: 'ロング' }], function (n) { return fmt(n) + '本'; });
    wireDonut(ds[1], [{ v: f.short[1], name: 'ショート' }, { v: f.long[1], name: 'ロング' }], function (n) { return big(n) + '回'; });
    var per = function (k) { return big(f[k][1] / Math.max(1, f[k][0])); };
    $('an-form-n').innerHTML = '<span><i class="an-c0"></i>ショート 1本平均 <b class="num">' + per('short') + '</b>回</span><span><i class="an-c1"></i>ロング 1本平均 <b class="num">' + per('long') + '</b>回</span>';
  }

  /* ---- 型ごとの横棒 ---- */
  function sorted() {
    var k = by === 'views' ? 'views' : 'n';
    return Y.types.slice().sort(function (a, b) { return b[k] - a[k]; });
  }
  function drawBars() {
    var k = by === 'views' ? 'views' : 'n', list = sorted(), mx = list[0][k], show = openBars ? list : list.slice(0, 15);
    $('an-bars-h').textContent = by === 'views' ? 'よく見られた型' : 'よく作られた型';
    $('an-bars').innerHTML = '<ol class="an-hb">' + show.map(function (t, i) {
      return '<li><span class="an-hn"><em class="num">' + (i + 1) + '</em>' + esc(t.name) + '</span><span class="an-ht"><i class="an-g' + gi(t.g) + '" style="width:' + Math.max(0.6, t[k] / mx * 100).toFixed(1) + '%"></i></span>' +
        '<b class="num">' + val(t[k]) + '</b><small>' + (by === 'views' ? fmt(t.n) + '本' : big(t.views) + '回') + '・' + t.ch + 'ch</small></li>';
    }).join('') + '</ol>' + more(openBars, list.length, 'bars');
  }
  function more(open, n, id) { return '<button type="button" class="an-more" data-more="' + id + '">' + (open ? '閉じる' : 'すべて見る（' + n + '種類）') + '</button>'; }

  /* ---- 伸びやすさ: 普段の何倍か。対数の目盛りに点で置く(1倍 = 普段どおり) ---- */
  function drawRatio() {
    var list = Y.types.filter(function (t) { return t.ratio; }).sort(function (a, b) { return b.ratio - a.ratio; });
    if (!list.length) { $('an-ratio-card').hidden = true; return; }
    list = list.slice(0, 15);
    var ticks = [1, 2, 5, 10, 20, 50, 100], top = list[0].ratio;
    ticks = ticks.filter(function (t, i) { return i === 0 || ticks[i - 1] < top; });
    var hi = Math.log(ticks[ticks.length - 1]), lo = Math.log(Math.min(1, list[list.length - 1].ratio));
    var x = function (v) { return ((Math.log(v) - lo) / (hi - lo) * 100).toFixed(2) + '%'; };
    var grid = ticks.map(function (t) { return '<u style="left:' + x(t) + '"></u>'; }).join('');
    $('an-ratio').innerHTML = '<ol class="an-hb an-rb">' + list.map(function (t) {
      return '<li><span class="an-hn">' + esc(t.name) + '</span><span class="an-ht">' + grid + '<s class="an-g' + gi(t.g) + '" style="width:' + x(t.ratio) + '"></s><i class="an-g' + gi(t.g) + '" style="left:' + x(t.ratio) + '"></i></span>' +
        '<b class="num">' + (t.ratio >= 10 ? Math.round(t.ratio) : t.ratio.toFixed(1)) + '倍</b><small>' + t.rc + 'chで比べた</small></li>';
    }).join('') + '<li class="an-rx" aria-hidden="true"><span></span><span class="an-ht">' + ticks.map(function (t) { return '<em class="num" style="left:' + x(t) + '">' + t + '倍</em>'; }).join('') + '</span><b></b></li></ol>';
  }

  /* ---- 縦棒(共通)。cols = [{l: 目盛り, t: 吹き出し, seg: [{v, cls, name}]}] ---- */
  function columns(box, cols, o) {
    var W = Math.max(260, box.clientWidth), H = o.h || (W < 520 ? 190 : 230), L = 38, R = 4, T = 10, B = 24, pw = W - L - R, ph = H - T - B, step = pw / cols.length;
    var tot = cols.map(function (c) { return sum(c.seg.map(function (s) { return s.v; })); }), mx = o.share ? 1 : Math.max.apply(null, tot.concat([1]));
    var tk = o.share ? 0.25 : nice(mx / 4), hi = o.share ? 1 : Math.ceil(mx / tk) * tk, y = function (v) { return T + ph - v / hi * ph; }, g = '', m = '';
    for (var v = 0; v <= hi + tk / 2; v += tk) g += '<line class="bst-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text class="bst-ax" x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + (o.share ? Math.round(v * 100) + '%' : fmt(v)) + '</text>';
    var bw = Math.min(o.bw || 40, Math.max(2, o.link ? step * 0.5 : step - Math.max(2, step * 0.22))), pos = [], rb = '', ln = '';
    cols.forEach(function (c, i) {
      var acc = 0, cx = L + step * (i + 0.5), bx = cx - bw / 2, last = -1, at = pos[i] = [];
      c.seg.forEach(function (s, q) { if (s.v) last = q; });
      m += '<g class="an-col" data-k="' + i + '">';
      c.seg.forEach(function (s, q) {
        at[q] = [y(acc), y(acc)];   // 帯の端。0の月は、その位置で細くなって消える
        if (!s.v) return;
        var h0 = acc, h1 = acc + s.v / (o.share ? tot[i] : 1); acc = h1;
        var y0 = y(h1), y1 = y(h0), gap = q === last || o.link ? 0 : 2, rr = q === last && !o.link ? Math.min(4, bw / 2, y1 - y0) : 0, tp = o.link ? y0 : Math.min(y0 + gap, y1 - 0.8);
        at[q] = [tp, y1];
        m += '<path class="' + s.cls + '" d="M' + bx.toFixed(1) + ',' + y1.toFixed(1) + 'V' + (tp + rr).toFixed(1) + (rr ? 'q0,-' + rr + ' ' + rr + ',-' + rr : '') + 'H' + (bx + bw - rr).toFixed(1) + (rr ? 'q' + rr + ',0 ' + rr + ',' + rr : '') + 'V' + y1.toFixed(1) + 'Z"/>';
      });
      m += '</g>';
      if (i % (o.every || 1) === 0) g += '<text class="bst-ax" x="' + cx.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + c.l + '</text>';
    });
    // 隣の月の同じ種類どうしを、棒と同じ色の帯で直線に結ぶ(継ぎ目が見えないよう棒に0.5ずつ重ねる)
    if (o.link) for (var k = 0; k + 1 < cols.length; k++) {
      var xa = L + step * (k + 0.5) + bw / 2 - 0.5, xb = xa + step - bw + 1;
      rb += '<g class="an-rib" data-k="' + k + '">' + cols[k].seg.map(function (s, q) {
        var a = pos[k][q], b = pos[k + 1][q], n = function (v) { return v.toFixed(1); };
        if (!s.v && !cols[k + 1].seg[q].v) return '';
        return '<path class="' + s.cls + '" d="M' + n(xa) + ',' + n(a[0]) + 'L' + n(xb) + ',' + n(b[0]) + 'V' + n(b[1]) + 'L' + n(xa) + ',' + n(a[1]) + 'Z"/>';
      }).join('') + '</g>';
    }
    // 色の境目は、すき間ではなく線で引く(すき間だと傾いた所だけ細く見える)
    if (o.link) for (var e = 0; e + 1 < cols[0].seg.length; e++) {
      ln += '<path class="an-edge" d="M' + pos.map(function (p, i) { var c = L + step * (i + 0.5), v = p[e][0].toFixed(1); return (c - bw / 2).toFixed(1) + ',' + v + 'L' + (c + bw / 2).toFixed(1) + ',' + v; }).join('L') + '"/>';
    }
    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(o.label) + '">' + g + rb + m + ln +
      '<line class="bst-base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/><rect class="bst-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + (ph + B) + '"/></svg><div class="bst-tip bst-tip-l" hidden></div>';
    var svg = box.querySelector('svg'), tip = box.querySelector('.bst-tip'), hit = svg.querySelector('.bst-hit'), gs = svg.querySelectorAll('.an-col'), rs = svg.querySelectorAll('.an-rib');
    function show(e) {
      var r = svg.getBoundingClientRect(), k = Math.max(0, Math.min(cols.length - 1, Math.floor(((e.clientX - r.left) * W / r.width - L) / step)));
      gs.forEach(function (n, i) { n.classList.toggle('dim', i !== k); });
      rs.forEach(function (n) { n.classList.add('dim'); });
      tip.innerHTML = o.tip(cols[k], tot[k]); tip.hidden = false;
      var cx = (L + step * (k + 0.5)) * r.width / W, tw = tip.offsetWidth, off = o.share ? bw / 2 + 10 : -tw / 2;
      if (o.share && cx + off + tw > r.width) off = -off - tw;
      tip.style.left = Math.max(0, Math.min(r.width - tw, cx + off)) + 'px';
    }
    hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show);
    hit.addEventListener('pointerleave', function () { [gs, rs].forEach(function (l) { l.forEach(function (n) { n.classList.remove('dim'); }); }); tip.hidden = true; });
  }
  function nice(v) { if (!(v > 1)) return 1; var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }

  function drawMonths() {
    var src = by === 'views' ? Y.mv : Y.mn, cols = [], tight = $('an-months').clientWidth < 420;
    src.forEach(function (row, m) {
      if (!sum(Y.mn[m])) return;
      cols.push({ l: (m + 1) + (tight ? '' : '月'), t: (m + 1) + '月', seg: row.slice(0, NONE).map(function (v, i) { return { v: v, cls: 'an-g' + i, name: gname(i) }; }) });
    });
    columns($('an-months'), cols, { share: 1, link: 1, h: 320, bw: 48, label: '月ごとの種類の割合', tip: function (c, t) {
      return '<span class="bst-tip-d">' + c.t + '</span>' + c.seg.map(function (s) { return '<div><i class="' + s.cls + '"></i>' + esc(s.name) + '<b class="num">' + pct(s.v, t) + '</b></div>'; }).reverse().join('');
    } });
    $('an-months-lg').innerHTML = D.groups.slice(0, NONE).map(function (g, i) { return '<li><i class="an-g' + i + '"></i>' + esc(g[1]) + '</li>'; }).join('');
  }
  function drawWhen() {
    var tip = function (c, t) { return '<span class="bst-tip-d">' + c.t + '</span><b class="num">' + fmt(t) + '</b> 本'; };
    var one = function (v) { return [{ v: v, cls: 'bst-bar' }]; };
    columns($('an-hours'), Y.hours.map(function (v, h) { return { l: h + '時', t: h + '時台', seg: one(v) }; }), { every: $('an-hours').clientWidth < 420 ? 6 : 3, label: '投稿の時間帯', tip: tip });
    columns($('an-wdays'), Y.wdays.map(function (v, i) { return { l: WD[i], t: WD[i] + '曜日', seg: one(v) }; }), { label: '投稿の曜日', tip: tip });
  }

  /* ---- 型の図鑑: 見本のサムネ3本つき ---- */
  function drawCards() {
    var list = sorted().filter(function (t) { return !group || t.g === group; }), show = openCards || group ? list : list.slice(0, 12);
    $('an-pills').innerHTML = [['', 'すべて']].concat(D.groups.slice(0, NONE)).map(function (g) {
      return '<button type="button" class="an-pill' + (g[0] === group ? ' on' : '') + '" data-g="' + g[0] + '" aria-pressed="' + (g[0] === group) + '">' + (g[0] ? '<i class="an-g' + gi(g[0]) + '"></i>' : '') + esc(g[1]) + '</button>';
    }).join('');
    $('an-cards').innerHTML = show.map(function (t) {
      return '<article class="an-card"><h3><i class="an-g' + gi(t.g) + '"></i>' + esc(t.name) + '</h3><p><b class="num">' + fmt(t.n) + '</b>本・<b class="num">' + t.ch + '</b>ch・<b class="num">' + big(t.views) + '</b>回</p><div class="an-ths">' +
        t.top.map(function (v) {
          return '<a href="https://www.youtube.com/' + (v[4] ? 'shorts/' : 'watch?v=') + esc(v[0]) + '" target="_blank" rel="noopener" title="' + esc(v[1]) + '"><img src="https://i.ytimg.com/vi/' + esc(v[0]) + (v[4] ? '/hqdefault.jpg' : '/mqdefault.jpg') + '" alt="' + esc(v[1]) + '" loading="lazy" decoding="async">' +
            '<span>' + esc(v[2]) + '</span><em class="num">' + big(v[3]) + '回</em></a>';
        }).join('') + '</div></article>';
    }).join('');
    $('an-cards-more').innerHTML = group || list.length <= 12 ? '' : more(openCards, list.length, 'cards');
  }
  function drawTable() {
    $('an-table').innerHTML = '<table class="bst-tbl"><thead><tr><th>型</th><th>種類</th><th>本数</th><th>チャンネル</th><th>再生数</th><th>1本平均</th><th>普段の何倍</th></tr></thead><tbody>' + sorted().map(function (t) {
      return '<tr><td>' + esc(t.name) + '</td><td>' + esc(gname(gi(t.g))) + '</td><td class="num">' + fmt(t.n) + '</td><td class="num">' + t.ch + '</td><td class="num">' + fmt(t.views) + '</td><td class="num">' + fmt(t.views / t.n) + '</td><td class="num">' + (t.ratio ? t.ratio.toFixed(2) : '—') + '</td></tr>';
    }).join('') + '</tbody></table>';
  }

  function drawBy() {   // 再生数 / 本数 の切り替えで変わるもの
    host.querySelectorAll('[data-by]').forEach(function (b) { b.classList.toggle('on', b.dataset.by === by); b.setAttribute('aria-pressed', b.dataset.by === by); });
    drawGroups(); drawBars(); drawMonths(); drawCards(); drawTable();
  }
  function drawAll() {
    Y = D.years[year];
    var f = Y.form, u = D.updated.split('-');
    host.querySelectorAll('[data-y]').forEach(function (b) { b.classList.toggle('on', b.dataset.y === year); });
    $('an-lead').innerHTML = year + '年に投稿された動画を、題名から「型」に分けて数えました。国内と海外の両方です。<span class="bst-nb">' + (+u[1]) + '月' + (+u[2]) + '日時点</span>';
    $('an-tiles').innerHTML = [['動画', fmt(Y.n), '本・' + Y.ch + 'チャンネル'], ['合計再生', big(Y.views), '回'], ['見つかった型', Y.types.length, '種類'],
      ['ショートの割合', pct(f.short[0], Y.n), '再生数では ' + pct(f.short[1], Y.views)]].map(function (t) {
      return '<div class="bst-tile"><div class="bst-tl">' + t[0] + '</div><div class="bst-tv num">' + t[1] + '</div><div class="bst-ts">' + t[2] + '</div></div>';
    }).join('');
    drawForm(); drawRatio(); drawWhen(); drawBy();
  }

  function shell() {
    var ys = Object.keys(D.years).sort().reverse();
    function card(cls, h, note, body, id) { return '<section class="bst-card ' + cls + '"' + (id ? ' id="' + id + '"' : '') + '><div class="bst-h"><h2>' + h + '</h2></div>' + (note ? '<p class="bst-note">' + note + '</p>' : '') + body + '</section>'; }
    host.innerHTML = '<div class="bst-page an-page"><p class="bst-lead" id="an-lead"></p><div class="bst-tiles" id="an-tiles"></div>' +
      '<div class="an-ctl">' + (ys.length > 1 ? '<div class="bst-range" role="group" aria-label="年">' + ys.map(function (y) { return '<button type="button" class="bst-rb" data-y="' + y + '">' + y + '年</button>'; }).join('') + '</div>' : '') +
      '<div class="bst-range" role="group" aria-label="何で比べるか"><button type="button" class="bst-rb" data-by="views">再生数で見る</button><button type="button" class="bst-rb" data-by="n">本数で見る</button></div></div>' +
      '<div class="an-grid">' +
      card('an-w3', 'どんな動画が多い？', '型を9つの種類にまとめた割合です', '<div id="an-groups"></div>') +
      card('an-w2', 'ショートとロング', '', '<div class="an-forms" id="an-form"></div><p class="an-fn" id="an-form-n"></p>') +
      card('an-w5', '<span id="an-bars-h"></span>', '棒の色は上の円グラフの種類と同じです', '<div id="an-bars"></div>') +
      card('an-w5', '伸びやすい型', 'そのチャンネルの普段の再生数（中央値）の何倍になったか。1倍が普段どおりです。5チャンネル以上で比べられた型だけで、目盛りは右へ行くほど詰まっています', '<div id="an-ratio"></div>', 'an-ratio-card') +
      card('an-w5', '月ごとの移り変わり', '型が分かった動画だけの割合です', '<ul class="bst-lg" id="an-months-lg"></ul><div class="bst-plot" id="an-months"></div>') +
      card('an-w3', '投稿の時間帯', '日本時間', '<div class="bst-plot" id="an-hours"></div>') +
      card('an-w2', '投稿の曜日', '', '<div class="bst-plot" id="an-wdays"></div>') +
      '</div><h2 class="an-h">型の図鑑</h2><p class="bst-lead an-sub">サムネはその型でよく見られた動画です。押すとYouTubeで開きます。</p><div class="an-pills" id="an-pills" role="group" aria-label="種類でしぼる"></div><div class="an-cards" id="an-cards"></div><div id="an-cards-more"></div>' +
      '<details class="bst-tbl-wrap"><summary>型ごとの表</summary><div class="bst-tblbox" id="an-table"></div></details>' +
      '<p class="bst-foot">題名の言葉から機械的に分けているので、数は目安です。題名だけでは分からない動画は「型が分からない」に入れています。1本の動画は1つの型だけに数えます。' +
      '「棒グラフの上にボール」だけは、画面を見て確かめた動画を数えています。再生数は今の合計で、消えた動画と非公開の動画は入りません。</p></div>';
  }

  function onClick(e) {
    var b = e.target.closest('button'); if (!b || !D) return;
    if (b.dataset.by) { by = b.dataset.by; drawBy(); }
    else if (b.dataset.y) { year = b.dataset.y; drawAll(); }
    else if (b.dataset.g != null) { group = b.dataset.g; drawCards(); }
    else if (b.dataset.more === 'bars') { openBars = !openBars; drawBars(); if (!openBars) $('an-bars').closest('section').scrollIntoView({ block: 'nearest' }); }
    else if (b.dataset.more === 'cards') { openCards = !openCards; drawCards(); if (!openCards) $('an-pills').scrollIntoView({ block: 'center' }); }
  }

  function mount(el) {
    host = el;
    if (!wired) {
      wired = true;
      host.addEventListener('click', onClick);
      var tm = 0, w = window.innerWidth;
      window.addEventListener('resize', function () {
        if (window.innerWidth === w) return; w = window.innerWidth;   // スマホの縦スクロールで出る高さだけの変化では描き直さない
        clearTimeout(tm); tm = setTimeout(function () { if (D && host.offsetParent) { drawMonths(); drawWhen(); } }, 150);
      });
    }
    if (D) { drawMonths(); drawWhen(); return; }
    host.innerHTML = '<div class="bst-load">読み込み中…</div>';
    fetch('/assets/analysis.json?v=' + encodeURIComponent(VER + '-' + (window.PBERS_UPDATED || ''))).then(function (r) { if (!r.ok) throw new Error('load'); return r.json(); }).then(function (d) {
      D = d; NONE = d.groups.length - 1; year = Object.keys(d.years).sort().pop();
      shell(); drawAll();
    }).catch(function () { D = null; host.innerHTML = '<div class="bst-load">読み込めませんでした。時間をおいて開き直してください。</div>'; });
  }
  return { mount: mount };
})();
