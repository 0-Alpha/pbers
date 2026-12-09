/* PBers — channel detail page renderer (uses window.CH + window.CH_HISTORY) */
(function () {
  var CH = window.CH || {}, H = window.CH_HISTORY || { dates: [] };
  var gm = 'subs';
  var chRange = 'all';   // 表示期間: '7' / '30' / 'all'
  function inRange(pts) {   // 直近 N 日に絞る(pts は昇順・{d,...})
    if (chRange === 'all' || !pts.length) return pts;
    var days = +chRange, last = new Date(dayOf(pts[pts.length - 1].d));
    var cut = new Date(last); cut.setDate(cut.getDate() - (days - 1));
    return pts.filter(function (p) { return new Date(dayOf(p.d)) >= cut; });
  }
  var UNIT = { subs: '人', views: '回', videos: '本' };
  var WORD = { subs: '登録者数', views: '総再生数', videos: '投稿数' };
  var COLOR = { subs: '#33bb74', views: '#9b7bff', videos: '#eba864' };

  function fmt(n) { return n == null ? '—' : n.toLocaleString('en-US'); }
  function sig3(x) { var d = x < 10 ? 2 : (x < 100 ? 1 : 0); return parseFloat(x.toFixed(d)).toString(); }
  function jp(n) { if (n == null) return '—'; if (n >= 1e8) return sig3(n / 1e8) + '億'; if (n >= 1e4) return sig3(n / 1e4) + '万'; return fmt(n); }
  function shortDate(s) {
    if (!s) return '';
    s = String(s);
    var y = +s.slice(0, 4), mo = +s.slice(5, 7), da = +s.slice(8, 10);
    var t = s.length > 10 ? s.slice(11, 16) : '';
    if (t === '00:00') { var dt = new Date(y, mo - 1, da); dt.setDate(dt.getDate() - 1); return (dt.getMonth() + 1) + '/' + dt.getDate(); }
    return mo + '/' + da;
  }
  function dayOf(s) {
    s = String(s);
    if (s.length <= 10) return s;
    var t = s.slice(11, 16);
    if (t === '00:00') { var dt = new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)); dt.setDate(dt.getDate() - 1); return dt.toISOString().slice(0, 10); }
    return s.slice(0, 10);
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (m) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]; }); }

  // ヘッダ(名前・数値・説明・トグル・共有ボタン)はサーバー側で静的出力済み(SEO用)。
  // ここでは配色設定と、推移グラフの描画＋操作の紐付けだけを行う。
  var root = document.getElementById('ch-root'); if (!root) return;
  document.documentElement.style.setProperty('--accent', CH.color || 'var(--red)');

  function sgn(v) { return (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v)); }
  // グラフにマウスを乗せる(スマホはタップ)と、いちばん近い日の数値を出す。縦の補助線＋点＋吹き出し
  function hoverize(host, W, top, bottom, rows) {
    var svg = host.querySelector('svg'); if (!svg || !rows.length) return;
    var NS = 'http://www.w3.org/2000/svg';
    var guide = document.createElementNS(NS, 'line');
    guide.setAttribute('class', 'ch-guide'); guide.setAttribute('y1', top); guide.setAttribute('y2', bottom);
    var dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('class', 'ch-hdot'); dot.setAttribute('r', 5);
    guide.style.display = dot.style.display = 'none';
    svg.appendChild(guide); svg.appendChild(dot);
    var tip = document.createElement('div'); tip.className = 'ch-tip'; tip.hidden = true;
    host.style.position = 'relative'; host.appendChild(tip);
    var cur = -1;
    function show(ev) {
      var r = svg.getBoundingClientRect(); if (!r.width) return;
      var x = (ev.clientX - r.left) * W / r.width, best = 0, bd = Infinity;
      for (var i = 0; i < rows.length; i++) { var dd = Math.abs(rows[i].x - x); if (dd < bd) { bd = dd; best = i; } }
      var row = rows[best];
      if (best !== cur) {
        cur = best;
        guide.setAttribute('x1', row.x); guide.setAttribute('x2', row.x); guide.style.display = '';
        if (row.y != null) { dot.setAttribute('cx', row.x); dot.setAttribute('cy', row.y); dot.setAttribute('fill', row.color || 'currentColor'); dot.style.display = ''; }
        tip.innerHTML = row.html; tip.hidden = false;
      }
      var hr = host.getBoundingClientRect(), k = r.width / W;
      var px = r.left - hr.left + row.x * k, tw = tip.offsetWidth;
      var left = px + 14; if (left + tw > hr.width - 6) left = px - tw - 14;   // 右端では点の左側へ
      tip.style.left = Math.max(6, left) + 'px';
      tip.style.top = (r.top - hr.top + top * k) + 'px';
    }
    function hide() { cur = -1; tip.hidden = true; guide.style.display = dot.style.display = 'none'; }
    svg.addEventListener('pointermove', show);
    svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') hide(); });
    host._chHide = hide;
  }
  document.addEventListener('pointerdown', function (ev) {   // グラフの外をタップしたら吹き出しを閉じる(スマホ)
    ['ch-chart', 'ch-diff'].forEach(function (id) { var h = document.getElementById(id); if (h && h._chHide && !h.contains(ev.target)) h._chHide(); });
  });

  function renderChart() {
    var host = document.getElementById('ch-chart');
    var note = document.getElementById('ch-note');
    var dates = H.dates || [], vals = (H[gm] || []).slice();
    // drop leading nulls (channel may hide a metric)
    var pts = [];
    for (var i = 0; i < dates.length; i++) if (vals[i] != null) pts.push({ d: dates[i], v: vals[i] });
    pts = inRange(pts);   // 選択期間に絞る
    if (pts.length < 1) { host.innerHTML = '<div class="t-empty">この期間の記録はまだありません。</div>'; if (note) note.textContent = ''; return; }
    if (note) { var dset = {}; pts.forEach(function (p) { dset[dayOf(p.d)] = 1; }); note.textContent = Object.keys(dset).length + '日分（' + shortDate(pts[0].d) + '〜' + shortDate(pts[pts.length - 1].d) + '）'; }
    var W = Math.max(300, (host.clientWidth || 720) - 28), Hh = 240, padL = 54, padR = 16, padT = 18, padB = 30;
    var iW = W - padL - padR, iH = Hh - padT - padB, n = pts.length;
    var mn = Math.min.apply(null, pts.map(function (p) { return p.v; })), mx = Math.max.apply(null, pts.map(function (p) { return p.v; }));
    if (mn === mx) { mn = mn * 0.98; mx = mx * 1.02 || 1; }
    var pad = (mx - mn) * 0.15 || 1, yMin = mn - pad, yMax = mx + pad;
    function X(i) { return n === 1 ? padL + iW / 2 : padL + iW * i / (n - 1); }
    function Y(v) { return padT + iH * (1 - (v - yMin) / (yMax - yMin)); }
    var col = COLOR[gm];
    var d = '';   // 点を直線で結ぶ折れ線
    for (var k = 0; k < n; k++) { d += (k === 0 ? 'M' : ' L') + X(k) + ',' + Y(pts[k].v); }
    var grid = '', yl = '';
    [yMax, (yMax + yMin) / 2, yMin].forEach(function (gv) { var gy = Y(gv); grid += '<line class="t-grid" x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '"/>'; yl += '<text class="t-axis" x="' + (padL - 8) + '" y="' + (gy + 4) + '" text-anchor="end">' + jp(Math.round(gv)) + '</text>'; });
    var xl = '', step = Math.max(1, Math.ceil(n / 6));
    for (var j = 0; j < n; j++) if (j === n - 1 || (j % step === 0 && X(n - 1) - X(j) >= 46)) xl += '<text class="t-axis" x="' + X(j) + '" y="' + (Hh - 10) + '" text-anchor="middle">' + shortDate(pts[j].d) + '</text>';
    // 全期間は日数が多く点が線を覆うので、最新の1点だけ打つ
    var dots = '', dotFrom = chRange === 'all' ? n - 1 : 0;
    for (var m = dotFrom; m < n; m++) dots += '<circle class="t-dot" cx="' + X(m) + '" cy="' + Y(pts[m].v) + '" r="3.5" fill="' + col + '"/>';
    var last = '<text class="t-val" x="' + X(n - 1) + '" y="' + (Y(pts[n - 1].v) - 9) + '" text-anchor="end">' + jp(pts[n - 1].v) + UNIT[gm] + '</text>';
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" preserveAspectRatio="xMidYMid meet">' + grid + yl + xl + '<path class="t-line" d="' + d + '" stroke="' + col + '"/>' + dots + last + '</svg>';
    hoverize(host, W, padT, Hh - padB, pts.map(function (p, i) {
      var prev = i > 0 ? pts[i - 1].v : null;
      return { x: X(i), y: Y(p.v), color: col,
        html: '<div class="ch-tip-d">' + esc(shortDate(p.d)) + '</div><div class="ch-tip-v">' + fmt(p.v) + '<small>' + UNIT[gm] + '</small></div>' +
          (prev != null ? '<div class="ch-tip-s ' + (p.v > prev ? 'up' : p.v < prev ? 'down' : '') + '">前日比 ' + sgn(p.v - prev) + UNIT[gm] + '</div>' : '') };
    }));
    renderDiff();
  }

  // 1日ごとの増減(棒グラフ)。各日の最後の値どうしの差。記録が抜けた日は、次に記録がある日にまとめて出る
  function renderDiff() {
    var chart = document.getElementById('ch-chart'); if (!chart) return;
    var box = document.getElementById('ch-diff');
    if (!box) {
      box = document.createElement('div'); box.className = 'ch-diff-wrap';
      box.innerHTML = '<div class="ch-diff-h"><span class="ch-diff-t">1日ごとの増減</span><span class="ch-diff-s" id="ch-diff-s"></span></div><div class="trend ch-diff" id="ch-diff"></div>';
      chart.parentNode.insertBefore(box, chart.nextSibling);
      box = document.getElementById('ch-diff');
    }
    var sum = document.getElementById('ch-diff-s');
    var dates = H.dates || [], vals = H[gm] || [], byDay = {}, order = [];
    for (var i = 0; i < dates.length; i++) {
      if (vals[i] == null) continue;
      var dk = dayOf(dates[i]);
      if (!(dk in byDay)) order.push(dk);
      byDay[dk] = vals[i];
    }
    var all = [];
    for (var k = 1; k < order.length; k++) all.push({ d: order[k], v: byDay[order[k]] - byDay[order[k - 1]] });
    var pts = inRange(all);
    if (!pts.length) { box.innerHTML = '<div class="t-empty">増減は記録が2日分たまると表示されます。</div>'; if (sum) sum.textContent = ''; return; }
    var tot = pts.reduce(function (a, p) { return a + p.v; }, 0);
    var sg = sgn;
    if (sum) sum.textContent = '期間合計 ' + sg(tot) + UNIT[gm];
    var W = Math.max(300, (box.clientWidth || 720) - 28), Hh = 200, padL = 54, padR = 16, padT = 16, padB = 30;
    var iW = W - padL - padR, iH = Hh - padT - padB, n = pts.length;
    var hi = Math.max(0, Math.max.apply(null, pts.map(function (p) { return p.v; })));
    var lo = Math.min(0, Math.min.apply(null, pts.map(function (p) { return p.v; })));
    if (hi === lo) hi = 1;
    var span = hi - lo; hi += span * 0.08; if (lo < 0) lo -= span * 0.08;
    function Y(v) { return padT + iH * (hi - v) / (hi - lo); }
    var slot = iW / n, bw = Math.max(1, Math.min(28, slot * 0.72));
    function X(i) { return padL + slot * (i + 0.5); }
    var y0 = Y(0), up = COLOR[gm], down = '#e0554b';
    var grid = '<line class="t-grid" x1="' + padL + '" y1="' + y0 + '" x2="' + (W - padR) + '" y2="' + y0 + '" style="stroke:var(--muted-2)"/>';
    var yl = '<text class="t-axis" x="' + (padL - 8) + '" y="' + (y0 + 4) + '" text-anchor="end">0</text>';
    var tick = function (v) { var gy = Y(v); grid += '<line class="t-grid" x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '"/>'; yl += '<text class="t-axis" x="' + (padL - 8) + '" y="' + (gy + 4) + '" text-anchor="end">' + (v > 0 ? '+' : '−') + jp(Math.abs(Math.round(v))) + '</text>'; };
    var mxv = Math.max.apply(null, pts.map(function (p) { return p.v; })), mnv = Math.min.apply(null, pts.map(function (p) { return p.v; }));
    if (mxv > 0) tick(mxv);
    if (mnv < 0) tick(mnv);
    var bars = '';
    pts.forEach(function (p, i) {
      if (!p.v) return;
      var yv = Y(p.v), top = Math.min(yv, y0), h = Math.max(1, Math.abs(yv - y0));
      bars += '<rect x="' + (X(i) - bw / 2) + '" y="' + top + '" width="' + bw + '" height="' + h + '" rx="' + Math.min(2, bw / 3) + '" fill="' + (p.v > 0 ? up : down) + '"/>';
    });
    var xl = '', step = Math.max(1, Math.ceil(n / 6));
    for (var j = 0; j < n; j++) if (j === n - 1 || (j % step === 0 && X(n - 1) - X(j) >= 46)) xl += '<text class="t-axis" x="' + X(j) + '" y="' + (Hh - 10) + '" text-anchor="middle">' + shortDate(pts[j].d) + '</text>';
    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="1日ごとの' + WORD[gm] + 'の増減">' + grid + yl + bars + xl + '</svg>';
    hoverize(box, W, padT, Hh - padB, pts.map(function (p, i) {
      return { x: X(i), y: null,
        html: '<div class="ch-tip-d">' + esc(shortDate(p.d)) + '</div><div class="ch-tip-v ' + (p.v > 0 ? 'up' : p.v < 0 ? 'down' : '') + '">' + sg(p.v) + '<small>' + UNIT[gm] + '</small></div>' };
    }));
  }

  // toggle
  var tabs = [].slice.call(document.querySelectorAll('#ch-toggle .tg'));
  function moveInd() { var on = document.querySelector('#ch-toggle .tg.on'), ind = document.getElementById('ch-tind'); if (on && ind) { ind.style.left = on.offsetLeft + 'px'; ind.style.width = on.offsetWidth + 'px'; } }
  tabs.forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.gm === gm) return; gm = b.dataset.gm; tabs.forEach(function (x) { x.classList.toggle('on', x === b); }); moveInd(); renderChart(); if (numsOpen) renderNums(); }); });

  // 期間切替(1週間 / 1ヶ月 / 全期間)
  var rgs = [].slice.call(document.querySelectorAll('#ch-range .rg'));
  rgs.forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.days === chRange) return; chRange = b.dataset.days; rgs.forEach(function (x) { x.classList.toggle('on', x === b); }); renderChart(); if (numsOpen) renderNums(); }); });

  // 過去の実数値テーブル(日付 + 登録者/総再生/投稿。選択期間に連動・新しい順)
  var numsOpen = false;
  function renderNums() {
    var host = document.getElementById('ch-nums'); if (!host) return;
    var dates = H.dates || [], rows = [];
    for (var i = 0; i < dates.length; i++) rows.push({ d: dates[i], subs: (H.subs || [])[i], views: (H.views || [])[i], videos: (H.videos || [])[i] });
    rows = inRange(rows).slice().reverse();   // 新しい順
    if (!rows.length) { host.innerHTML = '<div class="t-empty">この期間の記録はまだありません。</div>'; return; }
    var html = '<table class="ch-table"><thead><tr><th>日付</th><th>登録者</th><th>総再生数</th><th>投稿</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr><td>' + esc(shortDate(r.d)) + '</td><td class="num">' + fmt(r.subs) + '</td><td class="num">' + fmt(r.views) + '</td><td class="num">' + fmt(r.videos) + '</td></tr>';
    });
    host.innerHTML = html + '</tbody></table>';
  }
  var numsBtn = document.getElementById('ch-nums-btn');
  if (numsBtn) numsBtn.addEventListener('click', function () {
    numsOpen = !numsOpen;
    var host = document.getElementById('ch-nums'); if (host) host.hidden = !numsOpen;
    numsBtn.textContent = numsOpen ? '数値を隠す ▴' : '数値で見る ▾';
    if (numsOpen) renderNums();
  });

  // share
  var shareUrl = location.origin + location.pathname;
  var shareText = CH.name + ' の登録者数は' + jp(CH.subs) + '人、総再生数は' + jp(CH.views) + '回、投稿数は' +
    (CH.videos == null ? '—' : fmt(CH.videos)) + '本です！ #ポーランドボール';
  var bx = document.getElementById('sh-x'); if (bx) bx.addEventListener('click', function () { window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(shareText) + '&url=' + encodeURIComponent(shareUrl), '_blank', 'noopener'); });
  var bc = document.getElementById('sh-copy'); if (bc) bc.addEventListener('click', function () { navigator.clipboard && navigator.clipboard.writeText(shareUrl).then(function () { bc.textContent = 'コピーしました'; setTimeout(function () { bc.textContent = 'リンクをコピー'; }, 1500); }); });

  renderChart(); moveInd();
  var _rz;
  window.addEventListener('resize', function () { moveInd(); clearTimeout(_rz); _rz = setTimeout(renderChart, 200); });
})();
