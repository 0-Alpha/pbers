/* PBers — subscribers / total-views modes, giant donut + vertical columns,
   per-channel colors, hover overlay, scroll-triggered (replaying) animations */
(function () {
  var GBASE = window.PBERS_BASE || '/';   // このエディションの基点("/" または "/global/")
  var ALL = (window.PBERS_DATA || []).slice();
  // 掲示板: 公開状態をWorkerに問い合わせ、公開 or 管理キー所持者のみタブを出す(デプロイ=即公開ではない)
  var BOARD_API = window.PBERS_BOARD_API || '';
  // 記事(新聞)API。掲示板と同じWorker。/api/board -> /api/articles
  var ARTICLES_API = window.PBERS_ARTICLES_API || BOARD_API.replace(/\/api\/board$/, '/api/articles');
  var boardMaint = !!window.PBERS_BOARD_MAINTENANCE;   // 整備中フラグ(trueならAPIを叩かず案内表示)
  var boardKey = '', boardPublic = false, boardEnabled = false, boardImgOn = false, boardTripOn = false, boardReportOn = false;
  var UPDATED = window.PBERS_UPDATED || '';
  var SENKYO_ON = false;   // 参院選は一旦取り下げ中。入口を出さず /senkyo/ はダッシュボードへ

  var METRICS = {
    subs:   { key: 'subs',   unit: '人', word: '登録者',   cap: '合計登録者数 / Total Subscribers', ccap: 'Subscribers' },
    views:  { key: 'views',  unit: '回', word: '総再生数', cap: '合計総再生数 / Total Views',        ccap: 'Total Views' },
    videos: { key: 'videos', unit: '本', word: '投稿数',   cap: '合計投稿数 / Total Videos',         ccap: 'Videos' }
  };
  var metric = 'subs';
  var viewMode = 'both';       // 総再生数の内訳: both/short/long(横)。総再生数のときだけ有効
  var hideBig = false;         // 登録者10万人以上を除外
  var BIG = 100000;
  var gmetric = 'subs';        // 成長タブの指標
  var tierMetric = 'subs';     // チャンネル一覧タブの指標
  var TIER_BANDS = {
    subs: [
      { t: '10万人以上', min: 100000 }, { t: '5万〜10万人', min: 50000, max: 100000 },
      { t: '3万〜5万人', min: 30000, max: 50000 }, { t: '2万〜3万人', min: 20000, max: 30000 },
      { t: '1万〜2万人', min: 10000, max: 20000 }, { t: '5000〜1万人', min: 5000, max: 10000 },
      { t: '5000人未満', min: 0, max: 5000 }
    ],
    views: [
      { t: '1億回以上', min: 100000000 }, { t: '3000万〜1億回', min: 30000000, max: 100000000 },
      { t: '1000万〜3000万回', min: 10000000, max: 30000000 }, { t: '500万〜1000万回', min: 5000000, max: 10000000 },
      { t: '100万〜500万回', min: 1000000, max: 5000000 }, { t: '100万回未満', min: 0, max: 1000000 }
    ],
    videos: [
      { t: '1000本以上', min: 1000 }, { t: '500〜1000本', min: 500, max: 1000 },
      { t: '300〜500本', min: 300, max: 500 }, { t: '100〜300本', min: 100, max: 300 },
      { t: '100本未満', min: 0, max: 100 }
    ]
  };
  var GROWTH = window.PBERS_GROWTH || { span: { days: 0 }, subs: [], views: [], videos: [] };
  var GDAYS = GROWTH.days || [];             // 全履歴の日別(昇順)
  var GCHAN = GROWTH.channels || [];         // 各チャンネルの日別値(スライダーで任意期間を計算)
  var growWindow = Math.min(7, Math.max(1, GDAYS.length - 1));   // 集計ウィンドウ(日数・小数可)。既定7日
  var GUNIT = { subs: '人', views: '回', videos: '本' };
  // 急上昇タブ(いつもの伸びの何倍か): 成長ランキングと同じ仕組みで、増減の代わりに倍率で並べる
  var riseMetric = 'subs';
  var riseWindow = Math.min(7, Math.max(1, GDAYS.length - 1));
  var riseZoom = 1;
  // 伸び率の足切り: 期間開始時の値がこれ未満のチャンネルは除外(小さな母数で率が暴れるのを防ぐ)
  var RISE_FLOOR = { subs: 300, views: 3000, videos: 2 };
  // 急上昇は「そのチャンネルのいつもの伸びの何倍か」で並べる。いつも = 期間の前の RISE_BASE_DAYS 日の1日あたりの伸び。
  // いつもがほぼ0のチャンネルで倍率が暴れないよう、両方に RISE_SMOOTH(1日あたり。[最低値, 今の値に対する割合])を足してから割る
  var RISE_BASE_DAYS = 28, RISE_MIN_BASE = 7;
  var RISE_SMOOTH = { subs: [5, 0.0005], views: [500, 0.0005], videos: [0.1, 0] };
  var RACE = window.PBERS_RACE || [];
  var GENRES = window.PBERS_GENRES || [];
  var genreOn = {}; GENRES.forEach(function (g) { genreOn[g.label] = !!g.on; });
  function genreVisible(x) { return x.genre == null || genreOn[x.genre] !== false; }
  var DATA = [];               // current sorted view
  var total = 0;

  /* ---- formatting ---- */
  function fmt(n) { return n.toLocaleString('en-US'); }
  // 3 significant figures: 1万〜10万 は小数2桁(例 2.34万), 10万〜100万 は1桁(例 38.4万)
  function sig3(x) { var dec = x < 10 ? 2 : (x < 100 ? 1 : 0); return parseFloat(x.toFixed(dec)).toString(); }
  function jp(n) {
    if (n == null) return '—';
    if (n >= 1e8) return sig3(n / 1e8) + '億';
    if (n >= 1e4) return sig3(n / 1e4) + '万';
    return fmt(n);
  }
  // 「リアル予測」モードでは円グラフ・棒グラフ・一覧は登録者ベースで描画する
  function bm() { return metric === 'predict' ? 'subs' : metric; }
  function val(d) {
    if (bm() === 'views' && viewMode !== 'both') return (viewMode === 'short' ? d.vShort : d.vLong) || 0;
    return d[bm()] || 0;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (m) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]; }); }
  function setText(id, t) { var e = document.getElementById(id); if (e) e.textContent = t; }
  // fit the donut-center number so long values (e.g. 総再生数) never hit the ring
  function fitNum(el, text) {
    el.textContent = text;
    var stage = document.querySelector('.donut-stage');
    var avail = (stage ? stage.clientWidth : 360) * 0.56;   // inner-hole usable width
    var fs = Math.min(42, Math.max(15, avail / (text.length * 0.62)));
    el.style.fontSize = fs + 'px';
  }

  setText('updated', UPDATED); setText('updated-foot', UPDATED);
  document.getElementById('ch-count').textContent = ALL.length;

  /* ---- static DOM refs ---- */
  var svg = document.getElementById('donut-svg');
  var legend = document.getElementById('legend');
  var cols = document.getElementById('cols');
  var grid = document.getElementById('grid');
  var dcName = document.getElementById('dc-name'), dcNum = document.getElementById('dc-num'),
      dcCap = document.getElementById('dc-cap'), dcPct = document.getElementById('dc-pct');

  var R = 76, SW = 30, C = 2 * Math.PI * R, GAP = 0.006 * C, MAXBAR = 250;
  var TOPD = 30, OTHER_COLOR = '#4c4c4c';   // donut shows top 30 + "その他"
  var circles = [], chips = [], colEls = [], colBars = [];
  var sliceStart = [], sliceFrac = [], donutSegs = [], otherSeg = null;

  /* ---- center overlay ---- */
  function showTotal() {
    dcName.textContent = '';
    fitNum(dcNum, jp(total) + METRICS[bm()].unit);
    dcNum.style.color = 'var(--text)';
    dcCap.textContent = 'Total ・ ' + DATA.length + 'ch';
    dcPct.textContent = '';
  }
  function showChannel(i) {
    var d = DATA[i];
    dcName.textContent = d.name;
    fitNum(dcNum, (val(d) ? fmt(val(d)) : '非公開'));
    dcNum.style.color = d.color;
    dcCap.textContent = METRICS[bm()].ccap;
    dcPct.textContent = total ? (val(d) / total * 100).toFixed(1) + '%' : '';
  }
  function showOther() {
    if (!otherSeg) return;
    dcName.textContent = 'その他';
    fitNum(dcNum, jp(otherSeg.value) + METRICS[bm()].unit);
    dcNum.style.color = '#c9c5c2';
    dcCap.textContent = otherSeg.count + ' channels';
    dcPct.textContent = total ? (otherSeg.value / total * 100).toFixed(1) + '%' : '';
  }

  /* ---- shared hover focus (i = index into DATA) ---- */
  function focus(i) {
    circles.forEach(function (c, k) {
      var s = donutSegs[k];
      var on = s.type === 'ch' ? s.idx === i : i >= TOPD;   // channel is its own slice, or inside "その他"
      c.style.opacity = on ? '1' : '0.25'; c.setAttribute('stroke-width', on ? SW + 8 : SW);
    });
    chips.forEach(function (ch, j) { ch.classList.toggle('dim', j !== i); });
    colEls.forEach(function (co, j) { co.style.opacity = j === i ? '1' : '0.4'; });
    showChannel(i);
  }
  function focusOther() {
    circles.forEach(function (c, k) {
      var on = donutSegs[k].type === 'other';
      c.style.opacity = on ? '1' : '0.25'; c.setAttribute('stroke-width', on ? SW + 8 : SW);
    });
    chips.forEach(function (ch, j) { ch.classList.toggle('dim', j < TOPD); });
    colEls.forEach(function (co, j) { co.style.opacity = j < TOPD ? '0.4' : '1'; });
    showOther();
  }
  function unfocus() {
    circles.forEach(function (c) { c.style.opacity = '1'; c.setAttribute('stroke-width', SW); });
    chips.forEach(function (ch) { ch.classList.remove('dim'); });
    colEls.forEach(function (co) { co.style.opacity = '1'; });
    showTotal();
  }

  /* ---- (re)build everything for current metric ---- */
  function build() {
    var base = ALL.filter(genreVisible);
    if (hideBig) base = base.filter(function (d) { return (d.subs || 0) < BIG; });
    DATA = base.slice().sort(function (a, b) { return val(b) - val(a); });
    total = DATA.reduce(function (s, d) { return s + val(d); }, 0);
    var max = val(DATA[0]) || 1;

    var capSuffix = (bm() === 'views' && viewMode !== 'both') ? (viewMode === 'short' ? '（ショート）' : '（横）') : '';
    setText('total-cap', METRICS[bm()].cap + capSuffix);
    setText('rank-title', METRICS[bm()].word + 'ランキング');
    document.getElementById('total').innerHTML = fmt(total) + '<span class="u">' + METRICS[bm()].unit + '</span>';
    document.getElementById('total-man').textContent = jp(total) + METRICS[bm()].unit;

    /* donut: top 30 individual + "その他" aggregate (hover via setupDonutHover) */
    svg.innerHTML = ''; circles = []; sliceStart = []; sliceFrac = []; donutSegs = []; otherSeg = null;
    var segs = [];
    DATA.slice(0, TOPD).forEach(function (d, i) { segs.push({ type: 'ch', idx: i, value: val(d), color: d.color, grad: d.grad }); });
    var rest = DATA.slice(TOPD);
    if (rest.length) {
      otherSeg = { type: 'other', value: rest.reduce(function (a, d) { return a + val(d); }, 0), color: OTHER_COLOR, count: rest.length };
      segs.push(otherSeg);
    }
    var acc = 0;
    segs.forEach(function (sg) {
      var frac = total ? sg.value / total : 0;
      var len = Math.max(frac * C - GAP, 0);
      var c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('cx', 100); c.setAttribute('cy', 100); c.setAttribute('r', R);
      var stroke = sg.color;
      if (sg.grad) {   // グラデ: 弧の始点→終点方向の線形グラデをこの円専用に定義
        var a0 = acc * 2 * Math.PI, a1 = (acc + frac) * 2 * Math.PI, gid = 'dg' + sg.idx;
        var lg = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
        lg.setAttribute('id', gid); lg.setAttribute('gradientUnits', 'userSpaceOnUse');
        lg.setAttribute('x1', 100 + R * Math.cos(a0)); lg.setAttribute('y1', 100 + R * Math.sin(a0));
        lg.setAttribute('x2', 100 + R * Math.cos(a1)); lg.setAttribute('y2', 100 + R * Math.sin(a1));
        lg.innerHTML = '<stop offset="0" stop-color="' + sg.grad[0] + '"/><stop offset="1" stop-color="' + sg.grad[1] + '"/>';
        svg.appendChild(lg); stroke = 'url(#' + gid + ')';
      }
      c.setAttribute('fill', 'none'); c.setAttribute('stroke', stroke); c.setAttribute('stroke-width', SW);
      c.setAttribute('stroke-dasharray', '0 ' + C); c.setAttribute('stroke-dashoffset', -acc * C);
      c.style.transition = 'stroke-dasharray .9s cubic-bezier(.22,1,.36,1), opacity .2s ease, stroke-width .2s ease';
      c.style.pointerEvents = 'none';
      c.dataset.len = len;
      svg.appendChild(c); circles.push(c); donutSegs.push(sg);
      sliceStart.push(acc); sliceFrac.push(frac); acc += frac;
    });

    /* legend: top 10 shown, the rest collapsed into a tappable "その他" */
    legend.innerHTML = ''; legend.classList.remove('expanded'); chips = [];
    var TOP = 10;
    var more = document.createElement('div'); more.className = 'legend-more';
    DATA.forEach(function (d, i) {
      var el = document.createElement('span');
      el.className = 'chip';
      el.innerHTML = '<span class="sw" style="background:' + fillOf(d) + '"></span>' +
        '<span class="cn">' + esc(d.name) + '</span>' +
        '<span class="cv">' + (val(d) ? jp(val(d)) : '—') + '</span>';
      el.addEventListener('mouseenter', function () { focus(i); });
      el.addEventListener('mouseleave', unfocus);
      chips.push(el);
      (i < TOP ? legend : more).appendChild(el);
    });
    if (DATA.length > TOP) {
      var tog = document.createElement('span');
      tog.className = 'chip more-toggle';
      tog.innerHTML = '<span class="sw"></span><span class="cn">その他 ' + (DATA.length - TOP) + 'ch</span><span class="arw">▾</span>';
      tog.addEventListener('click', function () {
        var open = more.classList.toggle('open');
        legend.classList.toggle('expanded', open);
      });
      legend.appendChild(tog);
      legend.appendChild(more);
    }

    /* columns */
    cols.innerHTML = ''; colEls = []; colBars = [];
    DATA.forEach(function (d, i) {
      var col = document.createElement('div');
      col.className = 'col' + (i < 3 ? ' top' : '');
      col.innerHTML =
        '<div class="col-bararea">' +
          '<div class="col-val" style="' + textGrad(d) + '">' + (val(d) ? jp(val(d)) : '—') + '</div>' +
          '<div class="col-bar" style="background:' + fillOf(d, 180) + '" data-frac="' + (max ? val(d) / max : 0) + '"></div>' +
        '</div>' +
        '<div class="col-foot"><div class="col-rank num">' + (i + 1) + '</div>' +
        '<div class="col-name">' + esc(d.name) + '</div></div>';
      col.addEventListener('mouseenter', function () { focus(i); });
      col.addEventListener('mouseleave', unfocus);
      // タップ/クリックで即そのチャンネルのページへ(横ドラッグ中は .col-scroll.drag が抑止)
      col.style.cursor = 'pointer';
      col.addEventListener('click', function () { location.href = GBASE + 'c/' + encodeURIComponent(d.slug || chId(d)) + '/'; });
      cols.appendChild(col); colEls.push(col); colBars.push(col.querySelector('.col-bar'));
    });

    /* directory: top 20 + "その他" card linking to the channel-list tab */
    grid.innerHTML = '';
    var DIRTOP = 20;
    DATA.slice(0, DIRTOP).forEach(function (d, i) { grid.appendChild(cardEl(d, i + 1)); });
    if (DATA.length > DIRTOP) {
      var more = document.createElement('a');
      more.className = 'card more-card'; more.href = '#';
      more.innerHTML = 'その他 ' + (DATA.length - DIRTOP) + '件を見る <span class="arrow">→</span>';
      more.addEventListener('click', function (e) { e.preventDefault(); switchTab('channels'); });
      grid.appendChild(more);
    }

    showTotal();
    if (metric === 'predict') enterPredictUI(); else exitPredictUI();
  }

  /* ---- リアル予測: サーバ側(gen_data)で算出したモデルから現在値を推定し自動カウントアップ ----
     モデルはチャンネル単位・過去7日・直近ほど加重・総再生数の減少は除外(名簿変更の影響を受けない)。 */
  var predictRAF = null, predictT0 = 0;
  var PREDICT_REVEAL = 1600;   // reveal(0→現在値)の時間(ms)
  var PREDICT = window.PBERS_PREDICT || { asOfMs: Date.now(), subs: { base: 0, rate: 0 }, views: { base: 0, rate: 0 } };
  function liveVal(key) {
    var m = PREDICT[key] || { base: 0, rate: 0 };
    return m.base + m.rate * (Date.now() - (PREDICT.asOfMs || Date.now()));
  }
  function predictFrame(now) {
    if (metric !== 'predict' || (VIEWS.dashboard && VIEWS.dashboard.hidden)) { predictRAF = null; return; }
    var e = Math.min(1, (now - predictT0) / PREDICT_REVEAL); e = 1 - Math.pow(1 - e, 3);   // easeOut
    var subsN = Math.round(liveVal('subs') * e);
    var viewsN = Math.round(liveVal('views') * e);
    var t = document.getElementById('total'); if (t) t.innerHTML = fmt(subsN) + '<span class="u">人</span>';
    var pv = document.getElementById('predict-views'); if (pv) pv.textContent = fmt(viewsN);
    predictRAF = requestAnimationFrame(predictFrame);
  }
  function enterPredictUI() {
    setText('total-cap', 'リアル予測 合計登録者数 / Live Estimate');
    var ts = document.querySelector('.total-sub'); if (ts) ts.hidden = true;
    var ps = document.getElementById('predict-sub'); if (ps) ps.hidden = false;
    if (!predictRAF) { predictT0 = performance.now(); predictRAF = requestAnimationFrame(predictFrame); }
  }
  function exitPredictUI() {
    if (predictRAF) { cancelAnimationFrame(predictRAF); predictRAF = null; }
    var ts = document.querySelector('.total-sub'); if (ts) ts.hidden = false;
    var ps = document.getElementById('predict-sub'); if (ps) ps.hidden = true;
  }

  /* ---- animations (replay on view + on metric change) ---- */
  function playDonut(on) {
    circles.forEach(function (c) { c.setAttribute('stroke-dasharray', on ? (c.dataset.len + ' ' + (C - c.dataset.len)) : ('0 ' + C)); });
  }
  function playCols(on) {
    var area = document.querySelector('.col-bararea');
    var avail = area ? Math.max(60, area.clientHeight - 30) : 220;   // fit whatever height CSS gives (desktop/mobile)
    colBars.forEach(function (b, k) {
      b.style.transitionDelay = on ? (k * 0.03) + 's' : '0s';
      b.style.height = on ? (parseFloat(b.dataset.frac) * avail) + 'px' : '0px';
    });
    colEls.forEach(function (co) { co.classList.toggle('shown', on); });
  }
  // replay() is only called from deliberate actions (metric/filter/genre change,
  // switching to the dashboard). Always play so the donut/columns are guaranteed
  // visible afterward — do NOT gate on scroll position (that could leave the arcs
  // stuck invisible on shorter/mobile viewports).
  function replay() {
    playDonut(false); playCols(false);
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      playDonut(true); playCols(true);
    }); });
  }
  function observe(el, play) {
    if (!el || !('IntersectionObserver' in window)) { play(true); return; }
    new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (e.isIntersecting) { requestAnimationFrame(function () { play(true); }); return; }
        var r = e.boundingClientRect;
        if (r.width || r.height) play(false);   // genuine scroll-out only; ignore tab-hidden (0-size) to avoid a stale false wiping the arcs
      });
    }, { threshold: 0.2 }).observe(el);
  }

  /* ---- toggle wiring ---- */
  var tgBtns = Array.prototype.slice.call(document.querySelectorAll('#toggle .tg'));
  var ind = document.getElementById('tg-ind');
  function moveInd(btn) { ind.style.left = btn.offsetLeft + 'px'; ind.style.width = btn.offsetWidth + 'px'; }
  tgBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (btn.dataset.metric === metric) return;
      metric = btn.dataset.metric;
      tgBtns.forEach(function (b) { b.classList.toggle('on', b === btn); });
      moveInd(btn);
      syncVType();
      build();
      replay();
    });
  });
  /* ---- 総再生数の内訳(両方/ショート/横)。総再生数選択時だけ表示 ---- */
  var vtypeWrap = document.getElementById('vtype');
  function syncVType() { if (vtypeWrap) vtypeWrap.hidden = (metric !== 'views'); }
  if (vtypeWrap) {
    vtypeWrap.querySelectorAll('.vt').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.vt === viewMode) return;
        viewMode = b.dataset.vt;
        vtypeWrap.querySelectorAll('.vt').forEach(function (x) { x.classList.toggle('on', x === b); });
        build();
        replay();
      });
    });
    syncVType();
  }

  /* ---- donut hover by angle (wide band, no dead gaps between slices) ---- */
  function setupDonutHover() {
    var stage = document.querySelector('.donut-stage');
    var TOL = 26;                 // px, widens the hoverable ring band
    var TAU = Math.PI * 2, cur = -1;
    function hitAt(px, py) {   // 座標から扇の index を返す(帯の外は -1)
      var r = stage.getBoundingClientRect();
      var scale = r.width / 200;
      var dx = px - (r.left + r.width / 2);
      var dy = py - (r.top + r.height / 2);
      var dist = Math.sqrt(dx * dx + dy * dy);
      var inner = (R - SW / 2) * scale - TOL, outer = (R + SW / 2) * scale + TOL;
      if (dist < inner || dist > outer) return -1;
      var ang = Math.atan2(dx, -dy); if (ang < 0) ang += TAU;   // 0 at top, clockwise
      var frac = ang / TAU;
      for (var i = 0; i < sliceFrac.length; i++) {
        if (sliceFrac[i] > 0 && frac >= sliceStart[i] && frac < sliceStart[i] + sliceFrac[i]) return i;
      }
      return -1;
    }
    function applyHit(hit) {
      if (hit === cur) return;
      cur = hit;
      if (hit === -1) unfocus();
      else if (donutSegs[hit].type === 'other') focusOther();
      else focus(donutSegs[hit].idx);
    }
    function goto(hit) {   // その扇の遷移先へ
      if (hit < 0) return false;
      if (donutSegs[hit].type === 'other') { switchTab('channels'); return true; }
      var d = DATA[donutSegs[hit].idx];
      if (d) { location.href = GBASE + 'c/' + encodeURIComponent(d.slug || chId(d)) + '/'; return true; }
      return false;
    }
    stage.addEventListener('mousemove', function (e) { applyHit(hitAt(e.clientX, e.clientY)); });
    stage.addEventListener('mouseleave', function () { cur = -1; unfocus(); });

    // タッチ: 1回目のタップ=詳細表示 / 同じ扇をもう一度タップ=そのページへ
    var lastTouchHit = -2, lastTouchTime = 0;
    stage.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches[0]; if (!t) return;
      lastTouchTime = Date.now();
      var hit = hitAt(t.clientX, t.clientY);
      if (hit >= 0 && hit === lastTouchHit) { if (goto(hit)) return; }
      lastTouchHit = hit;
      applyHit(hit);
    }, { passive: true });
    stage.addEventListener('touchmove', function (e) {
      var t = e.touches && e.touches[0]; if (!t) return;
      lastTouchHit = hitAt(t.clientX, t.clientY);
      applyHit(lastTouchHit);
    }, { passive: true });

    // マウス: クリックでそのページへ(タッチ由来の合成クリックは無視)
    stage.addEventListener('click', function (e) {
      if (Date.now() - lastTouchTime < 700) return;
      goto(hitAt(e.clientX, e.clientY));
    });
    stage.style.cursor = 'pointer';
  }

  /* ---- easier horizontal scroll for column-style charts (wheel + drag) ---- */
  function setupColScroll() { ['col-scroll', 'grow-scroll', 'rise-scroll'].forEach(function (id) { var el = document.getElementById(id); if (el) setupScroll(el); }); }
  function setupScroll(sc) {
    sc.addEventListener('wheel', function (e) {
      if (sc.scrollWidth <= sc.clientWidth) return;
      var d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (d) { sc.scrollLeft += d; e.preventDefault(); }
    }, { passive: false });
    var down = false, sx = 0, sl = 0, moved = 0;
    sc.addEventListener('pointerdown', function (e) {
      down = true; moved = 0; sx = e.clientX; sl = sc.scrollLeft; sc.setPointerCapture(e.pointerId);
    });
    sc.addEventListener('pointermove', function (e) {
      if (!down) return;
      var dx = e.clientX - sx; moved += Math.abs(dx);
      if (moved > 4) sc.classList.add('drag');
      sc.scrollLeft = sl - dx;
    });
    function end() { down = false; sc.classList.remove('drag'); }
    sc.addEventListener('pointerup', end);
    sc.addEventListener('pointercancel', end);
  }

  /* ---- channel card (used by directory + tier list) ---- */
  function chId(d) { return (d.url || '').split('/channel/')[1] || ''; }
  // YouTubeアバター(=s900 等)を表示サイズ相当に縮小してURLを返す。一覧の画像を軽くする用。
  function avSize(url, px) {
    if (!url) return url;
    return url.replace(/=s\d+/, '=s' + px).replace(/=w\d+-h\d+/, '=s' + px);
  }
  // 2色グラデーションのチャンネル(d.grad)は塗りをグラデに、それ以外は単色
  function fillOf(d, deg) { return d && d.grad ? 'linear-gradient(' + (deg || 135) + 'deg,' + d.grad[0] + ',' + d.grad[1] + ')' : (d && d.color); }
  function textGrad(d) {   // 文字をグラデ塗り(非対応環境は color の単色にフォールバック)
    return 'color:' + d.color + (d.grad ? ';background:' + fillOf(d, 90) + ';-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent' : '');
  }
  function avRing(d) {     // アイコン枠。グラデは border-box 背景で表現
    return d.grad ? 'border-color:transparent;background:' + fillOf(d) + ' border-box' : 'border-color:' + d.color;
  }
  function cardEl(d, rankNum) {
    var wrap = document.createElement('div');
    wrap.className = 'card';
    wrap.style.setProperty('--c', d.color);   // ホバー時の枠色(CSSの .card:hover が参照)
    wrap.innerHTML =
      '<a class="card-main" href="' + GBASE + 'c/' + encodeURIComponent(d.slug || chId(d)) + '/">' +
        '<span class="rk num">' + rankNum + '</span>' +
        '<img class="av" loading="lazy" width="48" height="48" src="' + avSize(d.avatar, 96) + '" alt="" style="' + avRing(d) + '" onerror="this.style.visibility=\'hidden\'">' +
        '<span class="meta"><span class="cn">' + esc(d.name) + '</span>' +
        '<span class="cstats">' +
          '<span class="cstat"><i>登録者</i>' + (d.subs != null ? jp(d.subs) + '人' : '非公開') + '</span>' +
          '<span class="cstat"><i>総再生</i>' + (d.views != null ? jp(d.views) + '回' : '非公開') + '</span>' +
          '<span class="cstat"><i>投稿数</i>' + (d.videos != null ? fmt(d.videos) + '本' : '—') + '</span>' +
        '</span></span>' +
        '<span class="go" aria-hidden="true">›</span>' +
      '</a>';
    return wrap;
  }

  /* ---- channels-by-tier view (subscriber bands) ---- */
  function moveTierInd() {
    var on = document.querySelector('#tier-toggle .tg.on'), ind = document.getElementById('ttg-ind');
    if (on && ind) { ind.style.left = on.offsetLeft + 'px'; ind.style.width = on.offsetWidth + 'px'; }
  }
  function setupTierToggle() {
    var tabs = [].slice.call(document.querySelectorAll('#tier-toggle .tg'));
    tabs.forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.tm === tierMetric) return;
        tierMetric = b.dataset.tm;
        tabs.forEach(function (x) { x.classList.toggle('on', x === b); });
        moveTierInd(); renderTiers();
      });
    });
    setupTierSearch();
  }
  // チャンネル一覧の検索。全角半角・大文字小文字・カタカナとひらがな・記号の違いを無視し、別名(MENTION_ALIAS)でも当てる
  var tierQuery = '';
  function tqNorm(s) {
    s = String(s == null ? '' : s);
    try { s = s.normalize('NFKC'); } catch (e) {}
    return s.toLowerCase().replace(/æ/g, 'ae')
      .replace(/[à-ɏ]/g, function (c) { return c.normalize('NFD').charAt(0); })
      .replace(/[ァ-ヶ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); })
      .replace(/[^\p{L}\p{N}ー]/gu, '');
  }
  function tierKey(d) {   // 検索の対象: 名前・別名・予備チャンネルの名前
    var al = (MENTION_ALIAS[d.name] || []).filter(function (a) { return typeof a === 'string'; });
    return [d.name].concat(al, (d.backup || []).map(function (b) { return b.name; })).map(tqNorm).join('|');
  }
  function setupTierSearch() {
    var tg = document.getElementById('tier-toggle'), host = document.getElementById('tiers'); if (!tg || !host) return;
    var box = document.createElement('div'); box.className = 'tier-search';
    box.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="M13.2 13.2 17 17"/></svg>' +
      '<input type="search" id="tier-q" placeholder="チャンネル名で探す" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="チャンネル名で探す">';
    tg.parentNode.appendChild(box);
    var msg = document.createElement('p'); msg.id = 'tier-msg'; msg.className = 'tier-msg'; msg.setAttribute('aria-live', 'polite');
    host.parentNode.insertBefore(msg, host);
    var input = box.querySelector('input');
    input.addEventListener('input', function () { tierQuery = input.value; filterTiers(); });
    input.addEventListener('keydown', function (e) {
      if (e.isComposing) return;   // 日本語の変換中のEnterでは動かさない
      if (e.key === 'Escape') { e.preventDefault(); input.value = tierQuery = ''; filterTiers(); }
      else if (e.key === 'Enter') {
        var hit = tqNorm(tierQuery) ? host.querySelectorAll('.card:not([hidden]) .card-main') : [];
        if (hit.length === 1) location.href = hit[0].href;   // 1つに絞れたらEnterで開く
        else input.blur();                                   // スマホではキーボードを閉じて結果を見せる
      }
    });
  }
  function filterTiers() {   // 描き直さず、当たらないカードと空の帯を隠す(順位は全体での順位のまま)
    var words = tierQuery.split(/[\s　]+/).map(tqNorm).filter(Boolean), hits = 0;
    var match = function (key) { return words.every(function (w) { return key.indexOf(w) >= 0; }); };
    document.querySelectorAll('#tiers .tier-band').forEach(function (band) {
      var n = 0;
      band.querySelectorAll('.card').forEach(function (c) {
        var ok = match(c._key);
        c.hidden = !ok; if (ok) n++;
      });
      band.hidden = !n; hits += n;
      band.querySelector('.cnt').textContent = n + ' ch';
    });
    var msg = document.getElementById('tier-msg'); if (!msg) return;
    msg.classList.toggle('none', !!words.length && !hits);
    if (!words.length) msg.textContent = '';
    else if (hits) msg.textContent = hits + 'チャンネル見つかりました';
    else {
      var jpEd = GBASE === '/';
      msg.innerHTML = '「' + esc(tierQuery.trim()) + '」に合うチャンネルは' + (jpEd ? '国内' : '海外') + 'の一覧にありません。' +
        '<a href="' + (jpEd ? '/global/channels/' : '/channels/') + '">' + (jpEd ? '海外' : '国内') + 'の一覧で探す</a>';
    }
    var off = words.length ? ALL.filter(function (d) { return !genreVisible(d) && match(tierKey(d)); }) : [];
    if (off.length) {   // 設定で消しているジャンルにいる時は、いないと誤解させない
      var one = off[0], tail = document.createElement('span');
      if (!hits) msg.textContent = '';
      tail.innerHTML = (hits ? '。ほかに' : '') + '<a href="' + GBASE + 'c/' + encodeURIComponent(one.slug || chId(one)) + '/">' + esc(one.name) + '</a>' +
        (off.length > 1 ? 'など' + off.length + '件' : '') + 'が、設定で表示していないジャンルにあります';
      msg.appendChild(tail);
    }
  }
  function renderTiers() {
    var host = document.getElementById('tiers'); if (!host) return;
    var m = tierMetric;
    var list = ALL.filter(genreVisible).sort(function (a, b) { return (b[m] || 0) - (a[m] || 0); });
    var rankOf = {}; list.forEach(function (d, i) { rankOf[d.url] = i + 1; });
    host.innerHTML = '';
    TIER_BANDS[m].forEach(function (b) {
      var inb = list.filter(function (d) { var s = d[m] || 0; return s >= b.min && (b.max == null || s < b.max); });
      if (!inb.length) return;
      var band = document.createElement('div'); band.className = 'tier-band';
      var h = document.createElement('h3');
      h.innerHTML = '<span class="bar"></span>' + b.t + '<span class="cnt">' + inb.length + ' ch</span>';
      var g = document.createElement('div'); g.className = 'grid';
      inb.forEach(function (d) { var c = cardEl(d, rankOf[d.url]); c._key = tierKey(d); g.appendChild(c); });
      band.appendChild(h); band.appendChild(g); host.appendChild(band);
    });
    if (BOARD_API && !boardMaint) {   // 載っていないチャンネルの掲載申請は掲示板へ(匿名で出せる)。設定の読み込みを待たずに出す
      var req = document.createElement('a'); req.className = 'ch-ed-cross keisai-cta'; req.href = keisaiUrl();
      req.innerHTML = '<span class="xed-lead">載っていないPBerを見つけたら</span><span class="xed-cta">掲示板で掲載を申請する <b>→</b></span>';
      host.appendChild(req);
    }
    if (tierQuery) filterTiers();   // 指標やジャンルを切り替えても検索は続ける
  }

  /* ---- growth ranking (increase over the available window) ---- */
  function shortDate(s) {
    if (!s) return '';
    s = String(s);
    var y = +s.slice(0, 4), mo = +s.slice(5, 7), da = +s.slice(8, 10);
    var t = s.length > 10 ? s.slice(11, 16) : '';
    if (t === '00:00') { var dt = new Date(y, mo - 1, da); dt.setDate(dt.getDate() - 1); return (dt.getMonth() + 1) + '/' + dt.getDate(); }
    return mo + '/' + da;
  }
  var BASE_GROW_H = 270, growZoom = 1;   // plot height (shared up+down range), zoom multiplier
  var GC = { UP: '#33bb74', DOWN: '#e0554b' };
  function _mean(a) { return a.length ? a.reduce(function (s, v) { return s + v; }, 0) / a.length : 0; }
  function _std(a) { if (!a.length) return 0; var m = _mean(a); return Math.sqrt(_mean(a.map(function (v) { return (v - m) * (v - m); }))); }

  // 指定ウィンドウの各チャンネル増減を算出し降順で返す。小数の位置は最寄りの整数日に丸める(近似)
  function growSeries(metric, win) {
    if (GDAYS.length < 2) return [];
    var w = Math.max(1, Math.round(win));       // 途中位置は近い方の日数へスナップ
    var end = GDAYS.length - 1, start = Math.max(0, end - w), out = [];
    GCHAN.filter(genreVisible).forEach(function (c) {
      var arr = c[metric] || [], a = null, b = null, cnt = 0;
      for (var i = start; i <= end; i++) {
        if (arr[i] != null) { if (a === null) a = arr[i]; b = arr[i]; cnt++; }
      }
      if (cnt < 2) return;                       // ウィンドウ内に2点以上ないと増減を出せない
      out.push({ name: c.name, color: c.color, delta: b - a });
    });
    out.sort(function (p, q) { return q.delta - p.delta; });
    return out;
  }
  // 固定ベースライン(上72% / 下28%)。ウィンドウが変わってもゼロ線は動かない=滑らかに伸縮
  var GHEAD_PX = 18;   // 矢じりの高さ(style.css の .ghead と揃える)
  function growLayout(list, zoom) {
    var z = zoom || growZoom;
    var H = Math.round(BASE_GROW_H * z);
    var PADV = Math.round(30 * z);
    var usable = Math.max(40, H - 2 * PADV);
    var upSpace = usable * 0.72, downSpace = usable * 0.28;
    var maxUp = 0, maxDown = 0;
    list.forEach(function (x) { if (x.delta > maxUp) maxUp = x.delta; if (-x.delta > maxDown) maxDown = -x.delta; });
    var cands = [];
    if (maxUp) cands.push(upSpace / maxUp);
    if (maxDown) cands.push(downSpace / maxDown);
    var perPx = cands.length ? Math.min.apply(null, cands) : 1;
    var baseFromBottom = PADV + downSpace;                  // 固定
    return { H: H, perPx: perPx, baseFromBottom: baseFromBottom, baseFromTop: H - (PADV + downSpace) };
  }
  // 成長/急上昇の棒 → 個別ページへの導線用: チャンネル名から slug / アバターを引く
  var SLUG_BY_NAME = {}, AV_BY_NAME = {};
  ALL.forEach(function (d) { SLUG_BY_NAME[d.name] = d.slug || chId(d); AV_BY_NAME[d.name] = d.avatar || ''; });
  // 掲示板の本文中に書かれたPBer名を検出 → 投稿の下に「言及」注釈として表示するための対応表
  // 完全一致ではなく「正規化」して照合する: 大文字小文字・全角/半角・カタカナ/ひらがな・
  // 中点/記号/絵文字/装飾を吸収し、英数・かな・漢字だけで比較する。さらに:
  //   ・末尾「ぼーる/ボール」は省略しても当たる(mnCoreで核キーも登録)
  //   ・漢字読みや通称など正規化で吸収できないものは MENTION_ALIAS で別名を追加
  // 1チャンネルにつき複数キーを持たせ、長いキー優先で照合。同一チャンネルは1回だけ表示。
  var MENTION = [];   // { key, name, slug, color, avatar } を key の長い順で保持
  var MENTION_ALIAS = {   // 登録名 → 追加で当てたい別名(読み・通称)。正規化で吸収できない分だけ手当て
    '田中MID': ['たなか', '田中'],
    'にこちPB': ['にこち'],
    // 正規表現 = かなを区別して元の文で照合(「だねオンライン」や、ネオンサイン等の普通の言葉に当てない)
    '【PB】ネオンボール': ['ねおんぼーる', /ネオン(?!サイン|テトラ|カラー|ライト|街|管)/]
  };
  function mnNorm(s) {
    s = String(s == null ? '' : s);
    // 互換分解 + 全角英数記号→半角(NFKC)。全角カナ↔半角カナも半角化される
    try { s = s.normalize('NFKC'); } catch (e) {}
    s = s.toLowerCase();
    // カタカナ→ひらがな (U+30A1..U+30F6)
    s = s.replace(/[ァ-ヶ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); });
    // 英数字・ひらがな・長音符「ー」・漢字だけ残す(記号/絵文字/中点/空白/装飾を全部除去)
    s = s.replace(/[^0-9a-z぀-ゟー一-鿿]/g, '');
    return s;
  }
  function mnCore(k) { return k.replace(/ぼーる$/, ''); }   // 末尾「ぼーる/ボール」を省いた核
  (function buildMentions() {
    var seenKey = {};
    function add(key, e, minLen) {
      if (!key || key.length < (minLen || 3)) return;   // 短すぎるキーは誤マッチ防止で除外
      if (seenKey[key]) return;                          // 同じキーは先勝ち(重複チャンネル対策)
      seenKey[key] = 1; MENTION.push({ key: key, name: e.name, slug: e.slug, color: e.color, avatar: e.avatar });
    }
    ALL.forEach(function (d) {
      if (!d.name) return;
      var e = { name: d.name, slug: d.slug || chId(d), color: d.color || '#8d8986', avatar: d.avatar || '' };
      var full = mnNorm(d.name); add(full, e);
      var core = mnCore(full); if (core !== full) add(core, e);   // ボール無しでも当てる
      var al = MENTION_ALIAS[d.name];
      if (al) al.forEach(function (a) {
        if (a instanceof RegExp) MENTION.push({ key: '', re: a, name: e.name, slug: e.slug, color: e.color, avatar: e.avatar });
        else add(mnNorm(a), e, 2);
      });  // 別名は2文字から許可(例:田中)
    });
    MENTION.sort(function (a, b) { return b.key.length - a.key.length; });   // 長いキー優先
  })();
  function mentionsIn(body) {   // 本文から言及されたチャンネルを重複なく抽出
    if (!MENTION.length || !body) return [];
    var hay = mnNorm(body); if (!hay) return [];
    var raw = String(body); try { raw = raw.normalize('NFKC'); } catch (e) {}
    var out = [], seenName = {};
    for (var i = 0; i < MENTION.length && out.length < 12; i++) {
      var e = MENTION[i];
      if (seenName[e.name]) continue;                    // 同一チャンネルは1回だけ
      if (e.re ? e.re.test(raw) : hay.indexOf(e.key) !== -1) { seenName[e.name] = 1; out.push(e); }
    }
    return out;
  }
  function postMentions(body) {   // 投稿の下に出す「言及」注釈(チップ)
    var ms = mentionsIn(body); if (!ms.length) return '';
    return '<div class="post-mentions"><span class="pm-label">言及</span>' + ms.map(function (e) {
      return '<a class="pm-chip" href="' + GBASE + 'c/' + encodeURIComponent(e.slug) + '/" style="--c:' + e.color + '">' +
        (e.avatar ? '<img loading="lazy" width="18" height="18" src="' + esc(avSize(e.avatar, 48)) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
        '<span>' + esc(e.name) + '</span></a>';
    }).join('') + '</div>';
  }
  function makeGrowCol(key) {
    var col = document.createElement('div');
    col.className = 'grow-col shown'; col.dataset.key = key;
    col.innerHTML =
      '<div class="grow-plot">' +
        '<div class="gbaseline"></div>' +
        '<div class="gbar up"><div class="ghead up"></div><div class="gshaft"></div></div>' +
        '<div class="gval up"></div>' +
      '</div>' +
      '<div class="grow-foot"><div class="grow-crank num"></div><div class="grow-cname"></div></div>';
    col.addEventListener('click', function () {   // クリックでそのチャンネルの個別ページへ
      var s = col.dataset.slug; if (s) location.href = GBASE + 'c/' + encodeURIComponent(s) + '/';
    });
    return col;
  }
  function setGrowCol(col, x, rank, L) {
    var bar = col.querySelector('.gbar'), val = col.querySelector('.gval'), head = col.querySelector('.ghead');
    var dir = x.delta > 0 ? 'up' : (x.delta < 0 ? 'down' : 'flat');
    var barPx = dir === 'flat' ? 0 : Math.max(GHEAD_PX, Math.abs(x.delta) * L.perPx);   // 矢じりより短いと基準線の反対側へはみ出す
    var sign = x.delta > 0 ? '+' : (x.delta < 0 ? '−' : '±');
    bar.className = 'gbar ' + (dir === 'down' ? 'down' : 'up');
    head.className = 'ghead ' + (dir === 'down' ? 'down' : 'up'); head.style.visibility = dir === 'flat' ? 'hidden' : '';   // 変化なしは矢じりを出さない
    if (dir === 'down') { bar.style.top = L.baseFromTop + 'px'; bar.style.bottom = ''; }
    else { bar.style.bottom = L.baseFromBottom + 'px'; bar.style.top = ''; }
    bar.style.transitionDelay = '0s';
    bar.style.height = barPx + 'px';
    val.className = 'gval ' + dir;
    val.textContent = sign + fmt(Math.abs(x.delta)) + GUNIT[gmetric];
    if (dir === 'down') { val.style.top = (L.baseFromTop + barPx + 6) + 'px'; val.style.bottom = ''; }
    else { val.style.bottom = (L.baseFromBottom + barPx + 6) + 'px'; val.style.top = ''; }
    col.querySelector('.grow-crank').textContent = rank;
  }
  // スライダー/トグルで呼ぶ描画。既存の棒は高さをトランジション、並び替えはFLIPで滑らかに動かす(再描画しない)
  function growRender(animate) {
    var host = document.getElementById('grow-list'); if (!host) return;
    var note = document.getElementById('growth-span');
    var rangeBox = document.getElementById('grow-range');
    var hint = document.getElementById('grow-hint');
    if (GDAYS.length < 2) {
      if (rangeBox) rangeBox.hidden = true;
      if (hint) hint.style.display = 'none';
      if (note) note.textContent = '';
      host.innerHTML = '<div class="grow-empty">成長ランキングは履歴が2日分たまると表示されます（明日以降に自動反映）。</div>';
      return;
    }
    if (rangeBox) rangeBox.hidden = false;
    if (hint) hint.style.display = '';
    var list = growSeries(gmetric, growWindow);
    var L = growLayout(list);
    var end = GDAYS.length - 1, wr = Math.max(1, Math.round(growWindow)), start = Math.max(0, end - wr);
    if (note) note.textContent = '過去' + (end - start) + '日間（' + shortDate(GDAYS[start]) + '→' + shortDate(GDAYS[end]) + '）の増減';
    host.style.gap = Math.round(12 * growZoom) + 'px';
    var colBasis = Math.round(46 * growZoom), colMax = Math.round(66 * growZoom);

    var oldLeft = {}, existing = {};
    [].forEach.call(host.children, function (c) {
      if (c.dataset && c.dataset.key != null) { oldLeft[c.dataset.key] = c.getBoundingClientRect().left; existing[c.dataset.key] = c; }
    });
    var used = {}, fresh = [];
    list.forEach(function (x, i) {
      var col = existing[x.name];
      if (!col) { col = makeGrowCol(x.name); fresh.push(col); }
      col.style.flex = '1 0 ' + colBasis + 'px'; col.style.maxWidth = colMax + 'px';
      col.querySelector('.grow-plot').style.height = L.H + 'px';
      col.querySelector('.gbaseline').style.bottom = L.baseFromBottom + 'px';
      col.querySelector('.grow-cname').textContent = x.name;
      col.dataset.slug = SLUG_BY_NAME[x.name] || '';
      setGrowCol(col, x, i + 1, L);
      host.appendChild(col);          // 正しい順序へ移動
      used[x.name] = true;
    });
    [].slice.call(host.children).forEach(function (c) {
      if (c.dataset && c.dataset.key != null && !used[c.dataset.key]) c.remove();
    });
    // 新規の棒は 0 から目標高さへ伸ばす(登場アニメ)
    fresh.forEach(function (c, k) {
      var bar = c.querySelector('.gbar'), h = bar.style.height;
      bar.style.height = '0px'; bar.offsetHeight;   // reflow
      bar.style.transitionDelay = animate ? (Math.min(k, 30) * 0.015) + 's' : '0s';
      bar.style.height = h;
    });
    // 既存の棒は位置ずれをFLIPで滑らかに(左右に流れて並び替わる)
    if (animate) {
      [].forEach.call(host.children, function (c) {
        var key = c.dataset.key; if (oldLeft[key] == null) return;
        var dx = oldLeft[key] - c.getBoundingClientRect().left;
        if (dx) {
          c.style.transition = 'none'; c.style.transform = 'translateX(' + dx + 'px)';
          requestAnimationFrame(function () { c.style.transition = 'transform .55s cubic-bezier(.22,1,.36,1)'; c.style.transform = ''; });
        }
      });
    }
  }
  function renderGrowth() { growRender(true); }
  function playGrowth() {
    var tog = document.getElementById('growth-toggle'), on = tog && tog.querySelector('.tg.on');
    var gind = document.getElementById('gtg-ind');
    if (on && gind) { gind.style.left = on.offsetLeft + 'px'; gind.style.width = on.offsetWidth + 'px'; }
    growRender(true);
  }
  function setupGrowthSlider() {
    var s = document.getElementById('grow-slider'); if (!s) return;
    var maxW = Math.max(1, GDAYS.length - 1);
    s.min = 1; s.max = maxW; s.step = 'any';       // 連続スライド(小数)。1日=右, 最長=左(CSS direction:rtl)
    if (growWindow > maxW) growWindow = maxW;
    s.value = growWindow;
    var lab = document.getElementById('grow-range-val');
    var lastW = Math.max(1, Math.round(growWindow));
    if (lab) lab.textContent = lastW + '日';
    var raf = null;
    s.addEventListener('input', function () {
      growWindow = parseFloat(s.value) || 1;
      var w = Math.max(1, Math.round(growWindow));
      if (lab) lab.textContent = w + '日';        // ラベルは毎回更新(軽い)
      if (w === lastW) return;                     // 丸めた日数が同じなら再描画しない(ドラッグ中の重さを解消)
      lastW = w;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function () { growRender(true); });
    });
  }
  /* ---- 界隈全体の推移（ステップ折れ線） ---- */
  var TREND_COLOR = { subs: '#33bb74', views: '#9b7bff', videos: '#eba864' };
  function renderTrend() {
    var host = document.getElementById('trend'); if (!host) return;
    var T = GROWTH.totals || { dates: [] };
    var dates = T.dates || [], vals = T[gmetric] || [];
    if (!dates.length || !vals.length) {
      host.innerHTML = '<div class="t-empty">推移データはまだありません（記録が増えると表示されます）。</div>';
      return;
    }
    // viewBox width = 実際のピクセル幅 → 文字・線が縮小されない（スマホでも読める）
    var W = Math.max(300, (host.clientWidth || 720) - 28), H = 240;
    var padL = 54, padR = 16, padT = 18, padB = 30;
    var innerW = W - padL - padR, innerH = H - padT - padB, n = dates.length;
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    if (min === max) { min = min * 0.98; max = max * 1.02 || 1; }
    var pad = (max - min) * 0.15 || 1; var yMin = min - pad, yMax = max + pad;
    function X(i) { return n === 1 ? padL + innerW / 2 : padL + innerW * i / (n - 1); }
    function Y(v) { return padT + innerH * (1 - (v - yMin) / (yMax - yMin)); }
    var col = TREND_COLOR[gmetric] || '#4db6e0';

    var d = '';   // 点を直線で結ぶ折れ線
    for (var i = 0; i < n; i++) { d += (i === 0 ? 'M' : ' L') + X(i) + ',' + Y(vals[i]); }
    var grid = '', yl = '';
    [yMax, (yMax + yMin) / 2, yMin].forEach(function (gv) {
      var gy = Y(gv);
      grid += '<line class="t-grid" x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '"/>';
      yl += '<text class="t-axis" x="' + (padL - 8) + '" y="' + (gy + 4) + '" text-anchor="end">' + jp(Math.round(gv)) + '</text>';
    });
    var xl = '', step = Math.max(1, Math.ceil(n / 6));
    for (var j = 0; j < n; j++) {
      if (j % step === 0 || j === n - 1) xl += '<text class="t-axis" x="' + X(j) + '" y="' + (H - 10) + '" text-anchor="middle">' + shortDate(dates[j]) + '</text>';
    }
    var dots = '';
    for (var k = 0; k < n; k++) dots += '<circle class="t-dot" cx="' + X(k) + '" cy="' + Y(vals[k]) + '" r="3.5" fill="' + col + '"/>';
    var last = '<text class="t-val" x="' + X(n - 1) + '" y="' + (Y(vals[n - 1]) - 9) + '" text-anchor="end">' + jp(vals[n - 1]) + GUNIT[gmetric] + '</text>';
    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' +
      grid + yl + xl + '<path class="t-line" d="' + d + '" stroke="' + col + '"/>' + dots + last + '</svg>';
  }

  function setupGrowthZoom() {
    var out = document.getElementById('gz-out'), inn = document.getElementById('gz-in'), val = document.getElementById('gz-val');
    function upd() { if (val) val.textContent = Math.round(growZoom * 100) + '%'; growRender(true); }
    if (out) out.addEventListener('click', function () { growZoom = Math.max(0.5, Math.round((growZoom - 0.25) * 100) / 100); upd(); });
    if (inn) inn.addEventListener('click', function () { growZoom = Math.min(2, Math.round((growZoom + 0.25) * 100) / 100); upd(); });
  }
  function setupGrowth() {
    var gtabs = [].slice.call(document.querySelectorAll('#growth-toggle .tg'));
    gtabs.forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.gm === gmetric) return;
        gmetric = b.dataset.gm;
        gtabs.forEach(function (x) { x.classList.toggle('on', x === b); });
        playGrowth(); renderTrend();     // playGrowth が赤インジケータ(#gtg-ind)を移動＋再描画
      });
    });
  }

  /* ---- 急上昇ランキング(いつもの伸びの何倍か) — 成長ランキングと同じ見た目でオレンジ系。基準線 = 1倍(いつも通り) ---- */
  function riseSeries(metric, win) {
    if (GDAYS.length < 2) return [];
    var w = Math.max(1, Math.round(win));       // 途中位置は近い方の日数へスナップ
    var end = GDAYS.length - 1, start = Math.max(0, end - w), bstart = Math.max(0, start - RISE_BASE_DAYS), out = [];
    var floor = RISE_FLOOR[metric] || 0, sm = RISE_SMOOTH[metric] || [0, 0];
    GCHAN.filter(genreVisible).forEach(function (c) {
      var arr = c[metric] || [], i0 = -1, i1 = -1, k0 = -1, i;
      for (i = start; i <= end; i++) if (arr[i] != null) { if (i0 < 0) i0 = i; i1 = i; }
      if (i0 < 0 || i1 === i0) return;                           // 期間内に2点ない
      for (i = bstart; i <= i0; i++) if (arr[i] != null) { k0 = i; break; }
      if (k0 < 0 || i0 - k0 < RISE_MIN_BASE) return;            // いつもの伸びを測れるだけの履歴がない
      var a = arr[i0];
      if (a <= 0 || a < floor) return;                           // 母数が小さすぎるものは除外
      // いつもの伸びは日ごとの増え分の平均。動画の削除などで減った日は0として数える(一度の削除を「いつも」にしない)
      var up = 0, prev = arr[k0];
      for (i = k0 + 1; i <= i0; i++) if (arr[i] != null) { up += Math.max(0, arr[i] - prev); prev = arr[i]; }
      var now = (arr[i1] - a) / (i1 - i0), base = up / (i0 - k0);
      var k = Math.max(sm[0], a * sm[1]);
      var score = now <= 0 ? 0 : (now + k) / (base + k);
      out.push({ name: c.name, color: c.color, score: score, delta: score - 1, now: now, base: base, abs: arr[i1] - a });
    });
    out.sort(function (p, q) { return q.score - p.score || q.now - p.now; });
    return out;
  }
  function perDay(v, metric) {   // 1日あたりの伸びの表示
    var r = Math.abs(v), t = metric === 'videos' ? (Math.round(r * 10) / 10).toLocaleString('ja-JP') : Math.round(r).toLocaleString('ja-JP');
    return (v < 0 ? '−' : '+') + t;
  }
  function setRiseCol(col, x, rank, L) {
    var bar = col.querySelector('.gbar'), val = col.querySelector('.gval'), head = col.querySelector('.ghead');
    var dir = x.delta > 0 ? 'up' : (x.delta < 0 ? 'down' : 'flat');
    var barPx = dir === 'flat' ? 0 : Math.max(GHEAD_PX, Math.abs(x.delta) * L.perPx);   // 矢じりより短いと基準線の反対側へはみ出す
    bar.className = 'gbar ' + (dir === 'down' ? 'down' : 'up');
    head.className = 'ghead ' + (dir === 'down' ? 'down' : 'up'); head.style.visibility = dir === 'flat' ? 'hidden' : '';   // 変化なしは矢じりを出さない
    if (dir === 'down') { bar.style.top = L.baseFromTop + 'px'; bar.style.bottom = ''; }
    else { bar.style.bottom = L.baseFromBottom + 'px'; bar.style.top = ''; }
    bar.style.transitionDelay = '0s';
    bar.style.height = barPx + 'px';
    val.className = 'gval ' + dir;
    val.textContent = (x.score >= 10 ? Math.round(x.score) : x.score.toFixed(1)) + '倍';
    if (dir === 'down') { val.style.top = (L.baseFromTop + barPx + 6) + 'px'; val.style.bottom = ''; }
    else { val.style.bottom = (L.baseFromBottom + barPx + 6) + 'px'; val.style.top = ''; }
    col.querySelector('.grow-crank').textContent = rank;
    var unit = riseMetric === 'subs' ? '人' : riseMetric === 'views' ? '回' : '本';
    col.title = x.name + '\nいつも 1日' + perDay(x.base, riseMetric) + unit + ' → 直近 1日' + perDay(x.now, riseMetric) + unit;
  }
  function riseRender(animate) {
    var host = document.getElementById('rise-list'); if (!host) return;
    var note = document.getElementById('rising-span');
    var rangeBox = document.getElementById('rise-range');
    var hint = document.getElementById('rise-hint');
    if (GDAYS.length < 2) {
      if (rangeBox) rangeBox.hidden = true;
      if (hint) hint.style.display = 'none';
      if (note) note.textContent = '';
      host.innerHTML = '<div class="grow-empty">急上昇ランキングは履歴が2日分たまると表示されます（明日以降に自動反映）。</div>';
      return;
    }
    if (rangeBox) rangeBox.hidden = false;
    if (hint) hint.style.display = '';
    var list = riseSeries(riseMetric, riseWindow);
    var L = growLayout(list, riseZoom);
    var end = GDAYS.length - 1, wr = Math.max(1, Math.round(riseWindow)), start = Math.max(0, end - wr);
    if (note) note.textContent = '直近' + (end - start) + '日（' + shortDate(GDAYS[start]) + '→' + shortDate(GDAYS[end]) + '）の伸びが、その前の' + RISE_BASE_DAYS + '日の伸びの何倍か';
    host.style.gap = Math.round(12 * riseZoom) + 'px';
    var colBasis = Math.round(46 * riseZoom), colMax = Math.round(66 * riseZoom);

    var oldLeft = {}, existing = {};
    [].forEach.call(host.children, function (c) {
      if (c.dataset && c.dataset.key != null) { oldLeft[c.dataset.key] = c.getBoundingClientRect().left; existing[c.dataset.key] = c; }
    });
    var used = {}, fresh = [];
    list.forEach(function (x, i) {
      var col = existing[x.name];
      if (!col) { col = makeGrowCol(x.name); col.classList.add('rise'); fresh.push(col); }
      col.style.flex = '1 0 ' + colBasis + 'px'; col.style.maxWidth = colMax + 'px';
      col.querySelector('.grow-plot').style.height = L.H + 'px';
      col.querySelector('.gbaseline').style.bottom = L.baseFromBottom + 'px';
      col.querySelector('.grow-cname').textContent = x.name;
      col.dataset.slug = SLUG_BY_NAME[x.name] || '';
      setRiseCol(col, x, i + 1, L);
      host.appendChild(col);
      used[x.name] = true;
    });
    [].slice.call(host.children).forEach(function (c) {
      if (c.dataset && c.dataset.key != null && !used[c.dataset.key]) c.remove();
    });
    fresh.forEach(function (c, k) {
      var bar = c.querySelector('.gbar'), h = bar.style.height;
      bar.style.height = '0px'; bar.offsetHeight;
      bar.style.transitionDelay = animate ? (Math.min(k, 30) * 0.015) + 's' : '0s';
      bar.style.height = h;
    });
    if (animate) {
      [].forEach.call(host.children, function (c) {
        var key = c.dataset.key; if (oldLeft[key] == null) return;
        var dx = oldLeft[key] - c.getBoundingClientRect().left;
        if (dx) {
          c.style.transition = 'none'; c.style.transform = 'translateX(' + dx + 'px)';
          requestAnimationFrame(function () { c.style.transition = 'transform .55s cubic-bezier(.22,1,.36,1)'; c.style.transform = ''; });
        }
      });
    }
  }
  function playRise() {
    var tog = document.getElementById('rising-toggle'), on = tog && tog.querySelector('.tg.on');
    var rind = document.getElementById('rtg-ind');
    if (on && rind) { rind.style.left = on.offsetLeft + 'px'; rind.style.width = on.offsetWidth + 'px'; }
    riseRender(true);
  }
  function setupRiseSlider() {
    var s = document.getElementById('rise-slider'); if (!s) return;
    var maxW = Math.max(1, GDAYS.length - 1 - RISE_MIN_BASE);   // いつもの伸びを測る日数を残す
    s.min = 1; s.max = maxW; s.step = 'any';
    if (riseWindow > maxW) riseWindow = maxW;
    s.value = riseWindow;
    var lab = document.getElementById('rise-range-val');
    var lastW = Math.max(1, Math.round(riseWindow));
    if (lab) lab.textContent = lastW + '日';
    var raf = null;
    s.addEventListener('input', function () {
      riseWindow = parseFloat(s.value) || 1;
      var w = Math.max(1, Math.round(riseWindow));
      if (lab) lab.textContent = w + '日';
      if (w === lastW) return;
      lastW = w;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function () { riseRender(true); });
    });
  }
  function setupRiseZoom() {
    var out = document.getElementById('rz-out'), inn = document.getElementById('rz-in'), val = document.getElementById('rz-val');
    function upd() { if (val) val.textContent = Math.round(riseZoom * 100) + '%'; riseRender(true); }
    if (out) out.addEventListener('click', function () { riseZoom = Math.max(0.5, Math.round((riseZoom - 0.25) * 100) / 100); upd(); });
    if (inn) inn.addEventListener('click', function () { riseZoom = Math.min(2, Math.round((riseZoom + 0.25) * 100) / 100); upd(); });
  }
  function setupRise() {
    var rtabs = [].slice.call(document.querySelectorAll('#rising-toggle .tg'));
    rtabs.forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.gm === riseMetric) return;
        riseMetric = b.dataset.gm;
        rtabs.forEach(function (x) { x.classList.toggle('on', x === b); });
        playRise();     // playRise がオレンジインジケータ(#rtg-ind)を移動＋再描画
      });
    });
  }
  // ダッシュボード: 今日の急上昇 TOP5(登録者の伸びが、いつもの何倍か)。棒タブへの入口＋個別ページへ流す
  function renderDashRise() {
    var host = document.getElementById('dash-rise-list'), sec = document.getElementById('dash-rise');
    if (!host || !sec) return;
    var pos = function (x) { return x.score > 1 && x.now > 0; };
    var list = riseSeries('subs', 1).filter(pos);                       // まず「今日(1日)」
    if (list.length < 5) list = riseSeries('subs', Math.min(7, Math.max(1, GDAYS.length - 1))).filter(pos);
    list = list.slice(0, 5);
    if (!list.length) { sec.hidden = true; return; }
    sec.hidden = false;
    host.innerHTML = list.map(function (x, i) {
      var slug = SLUG_BY_NAME[x.name] || '', av = AV_BY_NAME[x.name] || '';
      return '<a class="dr-item" href="' + GBASE + 'c/' + encodeURIComponent(slug) + '/">' +
        '<span class="dr-rank num">' + (i + 1) + '</span>' +
        (av ? '<img class="dr-av" loading="lazy" width="38" height="38" src="' + esc(avSize(av, 88)) + '" alt="" onerror="this.style.visibility=\'hidden\'">' : '<span class="dr-av"></span>') +
        '<span class="dr-name">' + esc(x.name) + '</span>' +
        '<span class="dr-rate num">' + x.score.toFixed(1) + '倍</span></a>';
    }).join('');
  }
  // ダッシュボード: 掲示板の新着スレッド(公開中のみ表示)。掲示板への入口
  function openBoardThread(id) {
    history.pushState({ view: 'board' }, '', pathOf('board') + '?t=' + id);
    switchTab('board', true);
  }
  function voteBanner(id) {   // 人気投票の入口。受付中だけ出す。締切は gen_data.py の NINKI_CLOSES と揃える
    var closes = Date.parse('2026-11-14T00:00:00+09:00'), now = Date.now();
    if (now >= closes + 14 * 86400000) return '';   // 受付が終わったら2週間だけ結果の入口にする
    var live = now < closes;
    return '<a class="bd-senkyo" id="' + id + '" href="' + GBASE + 'vote/"><b>PBers人気投票</b><span>' + (live ? '好きなPBerを3組まで選んで投票。開票速報は誰でも見られます' : '開票結果を公開しています') + '</span><em>' + (live ? '投票する' : '結果を見る') + '</em></a>';
  }
  function wireVoteBanner(id) {
    var a = document.getElementById(id);
    if (a) a.addEventListener('click', function (e) { e.preventDefault(); switchTab('vote'); });
  }
  // 掲示板タブ: 運営(レイアルファ)の動画枠。新作は7日間だけ最優先、それ以外は人気の横動画(PBERS_PROMO)を順番に出す。
  // 同じ人に同じ動画を出し続けない: 再生したら次、3日出して再生されなければ次。全部出し終えたら枠ごと消す(60日で忘れる)。
  // YouTube のプレーヤーを最初から置く(自動再生はしない)。サムネを押して autoplay=1 で始めると
  // 自動再生の扱いになり、再生数に入らない(YouTubeヘルプ 171780)ため、autoplay は付けないこと
  var FEAT_KEY = 'pbers_feat', FEAT_HOST = 'https://www.youtube-nocookie.com', FEAT_NEW = 7, FEAT_DAYS = 3, FEAT_FORGET = 60;
  function featDay() { return Math.floor((Date.now() + 9 * 3600000) / 86400000); }   // JSTの通し日
  function featLoad() {
    var s = {}, d = featDay();
    try { s = JSON.parse(localStorage.getItem(FEAT_KEY)) || {}; } catch (e) {}
    Object.keys(s).forEach(function (k) { if (!s[k] || !(d - s[k].d < FEAT_FORGET)) delete s[k]; });
    return s;
  }
  function featSave(s) { try { localStorage.setItem(FEAT_KEY, JSON.stringify(s)); } catch (e) {} }
  // 成績は月ごとに pageviews へ数える(/_promo/2027-01/<動画ID>/view|play|end|ch)。1人1日1回まで。手元の確認では数えない
  function featHit(vid, kind) {
    if (location.hostname !== 'pbers.com' || !window.PBERS_VIEWS_API) return;
    var m = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7), s = featLoad(), r = s[vid] || (s[vid] = { d: featDay(), n: 0 });
    var h = r.h || (r.h = {});
    if (h[kind] === featDay()) return;
    h[kind] = featDay(); featSave(s);
    fetch(window.PBERS_VIEWS_API + '?hit=1&page=' + encodeURIComponent('/_promo/' + m + '/' + vid + '/' + kind), { keepalive: true }).catch(function () {});
  }
  function featPick(list) {
    var cid = (window.PBERS_FEATURED || {}).cid, s = featLoad(), d = featDay(), out = [], seen = {};
    function add(v, isNew) {
      if (!v || !v.vid || seen[v.vid]) return; seen[v.vid] = 1;
      out.push({ vid: v.vid, title: v.title, published: isNew ? v.published : '', isNew: isNew, cid: cid });
    }
    (list || []).filter(function (v) { return v.cid === cid && !v.short; }).concat(window.PBERS_FEATURED || []).forEach(function (v) {
      if (Date.now() - (Date.parse(v.published) || 0) < FEAT_NEW * 86400000 && !/配信|生放送|ライブ/.test(v.title)) add(v, true);
    });
    (window.PBERS_PROMO || []).forEach(function (v) { add(v, false); });
    for (var i = 0; i < out.length; i++) {
      var r = s[out[i].vid];
      if (!r || (!r.p && (r.n < FEAT_DAYS || r.l === d))) return out[i];
    }
    return null;
  }
  function featInner(f) {
    var ch = chById(f.cid), name = ch ? ch.name : 'レイアルファ';
    return '<div class="bd-feat-h"><b>' + esc(name) + (f.isNew ? 'の新作' : 'の動画') + '</b>' +
        '<span>' + (f.isNew ? timeAgo(f.published) + '・' : '') + 'PBers運営のチャンネル</span></div>' +
      '<div class="bd-feat-frame"><img src="https://i.ytimg.com/vi/' + esc(f.vid) + '/hqdefault.jpg" alt=""></div>' +
      '<div class="bd-feat-b"><a class="bd-feat-t" href="https://www.youtube.com/watch?v=' + esc(f.vid) + '" target="_blank" rel="noopener">' + esc(f.title) + '</a>' +
        '<a class="bd-feat-c" href="https://www.youtube.com/channel/' + esc(f.cid) + '?sub_confirmation=1" target="_blank" rel="noopener">チャンネル登録</a></div>';
  }
  function featuredHTML() {   // 先に今ある情報で選んで場所を取る(あとから下がずれないように)
    var f = window.PBERS_FEATURED && featPick(VIDEOS_CACHE);
    return f ? '<section class="bd-feat" id="bd-feat">' + featInner(f) + '</section>' : '';
  }
  function wireFeatured() {
    var box = document.getElementById('bd-feat'); if (!box) return;
    var done = false;
    function mount(f) {   // どの動画を出すか決まってから1回だけ置く(再生中に差し替えないため)
      if (done || !box.isConnected) return; done = true;
      if (!f) { box.remove(); return; }
      box.innerHTML = featInner(f);
      var fr = document.createElement('iframe'), s = featLoad(), r = s[f.vid] || (s[f.vid] = { n: 0 });
      if (r.l !== featDay()) { r.l = r.d = featDay(); r.n = (r.n || 0) + 1; featSave(s); }
      fr.src = FEAT_HOST + '/embed/' + encodeURIComponent(f.vid) + '?rel=0&enablejsapi=1&origin=' + encodeURIComponent(location.origin);
      fr.title = f.title || 'YouTube';
      fr.loading = 'lazy';
      fr.allow = 'encrypted-media; picture-in-picture; fullscreen';
      fr.setAttribute('allowfullscreen', '');
      fr.addEventListener('load', function () {   // 再生の状態を送ってもらう(こちらから再生はしない)
        if (fr.contentWindow) fr.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1 }), FEAT_HOST);
      });
      window.addEventListener('message', function on(e) {
        if (!fr.isConnected) { window.removeEventListener('message', on); return; }
        if (e.source !== fr.contentWindow || e.origin !== FEAT_HOST) return;
        var d; try { d = JSON.parse(e.data); } catch (x) { return; }
        var st = d.event === 'infoDelivery' && d.info ? d.info.playerState : null;
        if (st === 1) {
          var s = featLoad(), r = s[f.vid] || (s[f.vid] = { n: 1, d: featDay() });
          if (!r.p) { r.p = 1; r.d = featDay(); featSave(s); }
          featHit(f.vid, 'play');
        } else if (st === 0) featHit(f.vid, 'end');
      });
      box.querySelector('.bd-feat-frame').appendChild(fr);
      box.querySelector('.bd-feat-c').addEventListener('click', function () { featHit(f.vid, 'ch'); });
      if (window.IntersectionObserver) {   // 画面に半分以上入った時だけ「表示」に数える
        var io = new IntersectionObserver(function (es) {
          if (es.some(function (x) { return x.isIntersecting; })) { io.disconnect(); featHit(f.vid, 'view'); }
        }, { threshold: 0.5 });
        io.observe(box.querySelector('.bd-feat-frame'));
      }
    }
    setTimeout(function () { mount(featPick(VIDEOS_CACHE)); }, 3000);   // 最新動画APIが遅い時は待たない
    loadVideos().then(function (list) { mount(featPick(list)); });
  }
  function renderDashVote() {
    var sec = document.getElementById('dash-vote'), html = voteBanner('dash-vote-link');
    if (!sec || !html) return;
    document.getElementById('dash-vote-body').innerHTML = html;
    sec.hidden = false;
    wireVoteBanner('dash-vote-link');
  }
  function renderDashBoard() {
    var sec = document.getElementById('dash-board'), host = document.getElementById('dash-board-list');
    if (!sec || !host) return;
    if (boardMaint || !boardEnabled || !BOARD_API) { sec.hidden = true; return; }   // 整備中は新着欄も隠す
    fetch(boardApi('/threads') + '?limit=5&srv=pb&tag=-zatsudan', { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {   // 5件だけ読む(D1読み取り節約)
      var ths = (d.threads || []).slice(0, 5);
      if (!ths.length) { sec.hidden = true; return; }
      sec.hidden = false;
      host.innerHTML = ths.map(function (t) {
        return '<a class="db-item" data-id="' + t.id + '" href="' + pathOf('board') + '?t=' + t.id + '">' +
          '<span class="db-title">' + esc(t.title) + '</span>' +
          '<span class="db-meta"><span class="num">' + t.posts + '</span> レス ・ ' + bWhen(t.bumped) + '</span></a>';
      }).join('');
      host.querySelectorAll('.db-item').forEach(function (el) {
        el.addEventListener('click', function (e) { e.preventDefault(); openBoardThread(+el.dataset.id); });
      });
    }).catch(function () { sec.hidden = true; });
  }

  /* ---- X フォロワー円グラフ(上位 XTOP + その他)。一覧の行は X のプロフィールへ ---- */
  function renderXDash() {
    var sec = document.getElementById('dash-x'), svgX = document.getElementById('xd-svg'), list = document.getElementById('xd-list');
    if (!sec || !svgX || !list) return;
    var seenX = {};   // 同一人物の複数チャンネルが同じXを持つので、二重に数えない
    var XS = (window.PBERS_X || []).filter(genreVisible).filter(function (x) {
      var k = x.handle.toLowerCase(), first = !seenX[k];
      seenX[k] = true;
      return first;
    });
    if (!XS.length) { sec.hidden = true; return; }
    sec.hidden = false;
    var XTOP = 12, LIST = 10;   // 円グラフは上位12+その他、一覧は上位10(残りは折りたたみ)
    var sum = XS.reduce(function (a, x) { return a + x.followers; }, 0);
    var segs = XS.slice(0, XTOP).map(function (x, i) { return { i: i, v: x.followers, color: x.color, grad: x.grad }; });
    var rest = XS.slice(XTOP);
    if (rest.length) segs.push({ i: -1, v: rest.reduce(function (a, x) { return a + x.followers; }, 0), color: OTHER_COLOR, n: rest.length });
    var nm = document.getElementById('xd-name'), num = document.getElementById('xd-num'),
        cap = document.getElementById('xd-cap'), pct = document.getElementById('xd-pct');
    function center(sg) {
      if (!sg) {
        nm.textContent = ''; num.textContent = jp(sum); num.style.color = 'var(--text)';
        cap.textContent = 'Total ・ ' + XS.length + ' accounts'; pct.textContent = ''; return;
      }
      nm.textContent = sg.i < 0 ? 'その他' : XS[sg.i].name;
      num.textContent = sg.i < 0 ? jp(sg.v) : fmt(sg.v); num.style.color = sg.i < 0 ? '#c9c5c2' : sg.color;
      cap.textContent = sg.i < 0 ? sg.n + ' accounts' : '@' + XS[sg.i].handle;
      pct.textContent = (sg.v / sum * 100).toFixed(1) + '%';
    }
    var cs = [];
    function hl(k) {   // k = segs の添字(-1 で解除)
      cs.forEach(function (c, j) { c.style.opacity = k < 0 || j === k ? '1' : '0.25'; c.setAttribute('stroke-width', j === k ? SW + 8 : SW); });
      list.querySelectorAll('.xd-row').forEach(function (r) {
        var j = +r.dataset.seg; r.classList.toggle('dim', k >= 0 && j !== k);
      });
      center(k < 0 ? null : segs[k]);
    }
    svgX.innerHTML = '';
    var acc = 0;
    segs.forEach(function (sg, k) {
      var frac = sg.v / sum, len = Math.max(frac * C - GAP, 0);
      var c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('cx', 100); c.setAttribute('cy', 100); c.setAttribute('r', R);
      var stroke = sg.color;
      if (sg.grad) {
        var a0 = acc * 2 * Math.PI, a1 = (acc + frac) * 2 * Math.PI, gid = 'xg' + k;
        var lg = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
        lg.setAttribute('id', gid); lg.setAttribute('gradientUnits', 'userSpaceOnUse');
        lg.setAttribute('x1', 100 + R * Math.cos(a0)); lg.setAttribute('y1', 100 + R * Math.sin(a0));
        lg.setAttribute('x2', 100 + R * Math.cos(a1)); lg.setAttribute('y2', 100 + R * Math.sin(a1));
        lg.innerHTML = '<stop offset="0" stop-color="' + sg.grad[0] + '"/><stop offset="1" stop-color="' + sg.grad[1] + '"/>';
        svgX.appendChild(lg); stroke = 'url(#' + gid + ')';
      }
      c.setAttribute('fill', 'none'); c.setAttribute('stroke', stroke); c.setAttribute('stroke-width', SW);
      c.setAttribute('stroke-dasharray', len + ' ' + C); c.setAttribute('stroke-dashoffset', -acc * C);
      c.addEventListener('mouseenter', function () { hl(k); });
      c.addEventListener('mouseleave', function () { hl(-1); });
      svgX.appendChild(c); cs.push(c); acc += frac;
    });
    list.innerHTML = XS.map(function (x, i) {
      var seg = i < XTOP ? i : segs.length - 1;
      return '<li' + (i >= LIST ? ' class="xd-more" hidden' : '') + '><a class="xd-row" data-seg="' + seg + '" href="https://x.com/' + encodeURIComponent(x.handle) + '" target="_blank" rel="noopener">' +
        '<span class="xd-rank num">' + (i + 1) + '</span>' +
        '<span class="xd-sw" style="background:' + fillOf(x) + '"></span>' +
        '<span class="xd-who"><span class="xd-nm">' + esc(x.name) + '</span><span class="xd-h">@' + esc(x.handle) + '</span></span>' +
        '<span class="xd-v num">' + fmt(x.followers) + '</span>' +
        '<span class="xd-p num">' + (x.followers / sum * 100).toFixed(1) + '%</span></a></li>';
    }).join('') +
      (XS.length > LIST ? '<li><button type="button" class="xd-toggle" id="xd-toggle">すべて表示(' + XS.length + ')▾</button></li>' : '');
    var tg = document.getElementById('xd-toggle');
    if (tg) tg.addEventListener('click', function () {
      var open = tg.dataset.open !== '1'; tg.dataset.open = open ? '1' : '';
      list.querySelectorAll('.xd-more').forEach(function (li) { li.hidden = !open; });
      tg.textContent = open ? '上位' + LIST + '件だけ表示 ▴' : 'すべて表示(' + XS.length + ')▾';
    });
    list.querySelectorAll('.xd-row').forEach(function (r) {
      r.addEventListener('mouseenter', function () { hl(+r.dataset.seg); });
      r.addEventListener('mouseleave', function () { hl(-1); });
    });
    setText('xd-note', XS.length + 'アカウント ・ 毎日更新');
    center(null);
  }

  /* ---- news (milestones over the last 7 days) ---- */
  function renderNews() {
    var wrap = document.getElementById('news-list');
    if (!wrap) return;
    var NEWS = window.PBERS_NEWS || [];
    wrap.innerHTML = '';
    NEWS.forEach(function (day) {
      var el = document.createElement('div');
      el.className = 'news-day';
      var dayItems = (day.items || []).filter(genreVisible);
      var items = dayItems.length
        ? dayItems.map(function (n) {
            return '<div class="news-item">' +
              (n.icon ? '<span class="ico">' + n.icon + '</span>' : '<span class="dot" style="background:' + n.color + '"></span>') +
              '<span class="ml"><span class="nm" style="color:' + n.color + '">' + esc(n.name) + '</span> が ' + esc(n.label) + '</span>' +
            '</div>';
          }).join('')
        : '<span class="news-none">特になし</span>';
      el.innerHTML = '<div class="news-date">' + esc(day.label) + '</div><div class="news-items">' + items + '</div>';
      wrap.appendChild(el);
    });
  }

  /* ---- 掲示板(board): スレッド + レス形式 ---- */
  var boardThreadId = null;
  var TS_KEY = window.PBERS_TURNSTILE_SITEKEY || '';   // Turnstileサイトキー(公開・任意)
  function boardName() { try { return localStorage.getItem('pbers_board_name') || ''; } catch (e) { return ''; } }
  function saveBoardName(v) { try { localStorage.setItem('pbers_board_name', v == null ? '' : v); } catch (e) {} }
  function boardSort() { try { var v = localStorage.getItem('pbers_board_sort'); return (v === 'new' || v === 'posts' || v === 'hot') ? v : 'bump'; } catch (e) { return 'bump'; } }
  function saveBoardSort(v) { try { localStorage.setItem('pbers_board_sort', v); } catch (e) {} }
  // 掲示板は Discord のように「サーバー」→「チャンネル」の2段。チャンネル = スレの種別タグ(Worker の TAG_SET と同じキー)。
  // サーバーはタグから決まる(雑談サーバーのタグ以外はすべてPBサーバー)。未指定・不明のタグは pb(#総合)扱い。
  //   PBサーバー = /board/   雑談サーバー = /zatsudan/   チャンネルは ?c=キー(無ければ「すべて」)
  var TAGS = {
    // 構成は直近14日のスレ(177本)のタイトルを分類して決めた(2026-12-07)
    'pb':        { label: '総合',            srv: 'pb' },
    'pb-news':   { label: '速報・ランキング', srv: 'pb', desc: '登録者の順位・記録・1位争いの話' },
    'pb-talk':   { label: 'PBer語り',        srv: 'pb', desc: '好き嫌い・ティア表・批評など。悪口・決めつけはほどほどに' },
    'pb-anka':   { label: '安価・企画',      srv: 'pb', desc: '安価で〇〇作ろう・クイズ・投票企画など(PB関係)' },
    'oekaki':    { label: '絵・画像',        srv: 'pb', desc: 'PBの絵・国旗・立ち絵など' },
    'shitsumon': { label: '質問・相談',      srv: 'pb', desc: 'PBのルール・おすすめPBer・投稿の相談など' },
    'pb-video':  { label: '動画',            srv: 'pb', desc: 'PBの動画を貼る・紹介する' },
    'zatsudan':  { label: '雑談',            srv: 'z' },
    'z-anka':    { label: '安価・企画',      srv: 'z', desc: '安価で国作ろ・新元号など(PB以外)' },
    'z-vs':      { label: '強さ比べ・VS',    srv: 'z', desc: '〇〇VS〇〇・強さ比べ' },
    'z-game':    { label: 'ゲーム',          srv: 'z' },
    'z-video':   { label: '動画・画像',      srv: 'z', desc: 'PB以外の動画・GIF・画像を貼る' },
    'z-sodo':    { label: '騒動・警視庁',    srv: 'z', desc: 'なりすまし・荒らし・特定の人をめぐる話はここへ。誹謗中傷・晒しは禁止' },
    'z-nsfw':    { label: '閲覧注意',   srv: 'z', desc: '淫夢・下ネタなど。苦手な人は見ないでね。エロ画像は禁止' },   // 開く前に確認。「すべてのスレ」・検索には出さない
    'unei':      { label: 'お知らせ',   srv: '' },   // 共通(どちらのサーバーからも見える)。管理人だけが立てられる
    'youbou':    { label: '要望・報告', srv: '', desc: 'チャンネルの掲載申請・サイトへの要望・不具合の報告' }
  };
  var SERVERS = {
    pb: { label: 'PB', name: 'PB', ic: 'PB', color: 'var(--red)', home: 'pb', view: 'board',
      chans: ['pb', 'pb-news', 'pb-talk', 'pb-anka', 'oekaki', 'shitsumon', 'pb-video'],
      note: 'ポーランドボール・PBerの話題はこちら。誰でもスレッドを立てて書き込めます。淫夢・下ネタは雑談の「#閲覧注意」へ。' },
    z: { label: '雑談', name: '雑談', ic: '雑', color: '#6a6663', home: 'zatsudan', view: 'zatsudan',
      chans: ['zatsudan', 'z-anka', 'z-vs', 'z-game', 'z-video', 'z-sodo', 'z-nsfw'],
      note: 'PBに関係ない話題はこちら。誰でもスレッドを立てて書き込めます。' }
  };
  var COMMON_CHANS = ['unei', 'youbou'];
  var SRV_ORDER = ['pb', 'z'];
  // 「お知らせ」は管理人のスレだけ(Worker 側でも一般の人の unei は youbou にする)。立てる時・移動で選べるチャンネル
  function pickTags(list) { return boardKey ? list : list.filter(function (k) { return k !== 'unei'; }); }
  function isBoardV(v) { return v === 'board' || v === 'zatsudan'; }
  function zMode() { return currentView === 'zatsudan'; }
  function curSrv() { return zMode() ? 'z' : 'pb'; }
  function boardView() { return SERVERS[curSrv()].view; }
  function tagKey(k) { return TAGS[k] ? k : 'pb'; }       // null/不明は pb
  function srvOf(k) { return TAGS[tagKey(k)].srv || 'pb'; }   // 共通チャンネルは一覧上PB側(Worker と同じ)
  var boardChan = '';   // 表示中のチャンネル(''=そのサーバーの代表チャンネル。PB=#総合 / 雑談=#雑談)
  function eChan() { return boardChan || SERVERS[curSrv()].home; }
  function chanOk(c) { return !!c && (SERVERS[curSrv()].chans.indexOf(c) >= 0 || COMMON_CHANS.indexOf(c) >= 0); }
  var NSFW = 'z-nsfw';   // 閲覧注意チャンネル: 「すべてのスレ」・検索に混ぜず、開く前に確認を出す(OKは端末に覚える)
  function inMode(t) { return tagKey(t.tag) === eChan(); }
  function inSrv(t) { return srvOf(t.tag) === curSrv() && (tagKey(t.tag) !== NSFW || eChan() === NSFW); }   // 検索はサーバー全体(閲覧注意は見ている時だけ)
  function nsfwOk() { try { return localStorage.getItem('pbers_nsfw_ok') === '1'; } catch (e) { return false; } }
  function nsfwGateHTML() {
    return '<div class="bd-gate"><div class="bd-gate-ic">⚠</div><div class="bd-gate-h">閲覧注意</div>' +
      '<p class="bd-gate-p">このチャンネルには、淫夢・下ネタなど人を選ぶ書き込みがあります。苦手な人は見ないでください。<br>' +
      '誹謗中傷・個人情報・グロ画像・エロ画像（イラスト・AI画像・リンクも）は、ここでも禁止です。</p>' +
      '<div class="bd-gate-acts"><button type="button" class="bd-gate-no">やめておく</button>' +
      '<button type="button" class="bd-gate-ok">理解して見る</button></div></div>';
  }
  function wireGate(scope, onOk, onNo) {
    var ok = scope.querySelector('.bd-gate-ok'), no = scope.querySelector('.bd-gate-no');
    if (ok) ok.addEventListener('click', function () { try { localStorage.setItem('pbers_nsfw_ok', '1'); } catch (e) {} onOk(); });
    if (no) no.addEventListener('click', onNo);
  }
  function chanColor(k) { if (tagKey(k) === NSFW) return '#b5832a'; var s = TAGS[tagKey(k)].srv; return s ? SERVERS[s].color : '#8d8986'; }
  function tagChip(k) { k = tagKey(k); return '<span class="th-tag" style="--tc:' + chanColor(k) + '">#' + TAGS[k].label + '</span>'; }
  function chanFull(k) {   // 「PB › #総合」(共通は「全体 › #お知らせ」)
    k = tagKey(k); var s = TAGS[k].srv;
    return '<span class="th-tag th-tag-full" style="--tc:' + chanColor(k) + '">' + (s ? SERVERS[s].name : '全体') + ' › #' + TAGS[k].label + '</span>';
  }
  // 広告枠プレビュー(管理者のみ): 0=なし / 3 / 5 枠。実広告ではなく配置イメージの確認用。
  function adPreview() { try { var v = parseInt(localStorage.getItem('pbers_board_adpreview'), 10); return (v === 3 || v === 5) ? v : 0; } catch (e) { return 0; } }
  function saveAdPreview(v) { try { localStorage.setItem('pbers_board_adpreview', String(v)); } catch (e) {} }
  // サイト全体の広告枠プレビュー(管理者のみ・全ページ): '' / 'rails'(左右) / 'banner'(上部) / 'both'
  function isAdminLS() { try { return !!localStorage.getItem('pbers_board_key'); } catch (e) { return false; } }
  function adSite() { try { var v = localStorage.getItem('pbers_ad_site'); return (v === 'rails' || v === 'banner' || v === 'both') ? v : ''; } catch (e) { return ''; } }
  function saveAdSite(v) { try { localStorage.setItem('pbers_ad_site', v || ''); } catch (e) {} }
  function applyAdPreview() {   // 左右レール/上部バナーの枠プレビューを body に出し入れ(実広告ではない)
    var mode = isAdminLS() ? adSite() : '';
    ['left', 'right'].forEach(function (side) {
      var id = 'adrail-' + side, el = document.getElementById(id), want = (mode === 'rails' || mode === 'both');
      if (want && !el) {
        el = document.createElement('div'); el.id = id; el.className = 'ad-rail ad-rail-' + side;
        el.innerHTML = '<div class="ad-rail-in"><b>広告</b><span>左右レール<br>プレビュー<br>管理者のみ</span></div>';
        document.body.appendChild(el);
      } else if (!want && el) { el.remove(); }
    });
    var bel = document.getElementById('adbanner'), wantB = (mode === 'banner' || mode === 'both');
    var tabs = document.querySelector('.tabs');
    if (wantB && !bel && tabs) {   // ヘッダ/タブを隠さないよう、タブ直下の通常フローに差し込む
      bel = document.createElement('div'); bel.id = 'adbanner'; bel.className = 'ad-banner';
      bel.innerHTML = '<span>広告スペース（上部バナー・プレビュー・管理者のみ表示）</span>';
      tabs.insertAdjacentElement('afterend', bel);
    } else if (!wantB && bel) { bel.remove(); }
    document.body.classList.toggle('ad-rails-on', mode === 'rails' || mode === 'both');
  }
  // 自己削除キー: 投稿した端末だけが自分のレスを消せるよう、サーバ発行のキーを端末に保存
  function delKeys() { try { return JSON.parse(localStorage.getItem('pbers_delkeys') || '{}'); } catch (e) { return {}; } }
  function saveDelKey(thread, no, token) { if (!token) return; try { var m = delKeys(); m[thread + ':' + no] = token; localStorage.setItem('pbers_delkeys', JSON.stringify(m)); } catch (e) {} }
  function delKeyOf(thread, no) { return delKeys()[thread + ':' + no] || ''; }
  // Turnstileは「公開中」かつ「非管理者」の時だけ出す(管理者はサーバ側で免除)
  function tsNeeded() { return !!TS_KEY && boardPublic && !boardKey; }
  function tsLoad() {
    if (!tsNeeded() || document.getElementById('cf-ts-api')) return;
    var s = document.createElement('script'); s.id = 'cf-ts-api';
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.async = true; s.defer = true;
    document.head.appendChild(s);
  }
  // 一度確認に通ると、サーバーが24時間有効の通行証を返す。持っている間は確認を出さない
  function tsPass() {
    try { var p = localStorage.getItem('pbers_ts_pass') || ''; return parseInt(p, 10) > Date.now() + 60000 ? p : ''; } catch (e) { return ''; }
  }
  function tsMount(form) {
    if (!tsNeeded()) return { get: function () { return ''; }, pass: function () { return ''; }, done: function () {} };
    var box = null, wid = null;
    function show() {
      if (box) return;
      box = document.createElement('div'); box.className = 'ts-box';
      form.insertBefore(box, form.querySelector('.bf-actions'));
      (function go() { if (window.turnstile) { try { wid = window.turnstile.render(box, { sitekey: TS_KEY, theme: 'dark' }); } catch (e) {} } else setTimeout(go, 250); })();
    }
    if (!tsPass()) show();
    return {
      get: function () { try { return (window.turnstile && wid != null) ? window.turnstile.getResponse(wid) : ''; } catch (e) { return ''; } },
      pass: tsPass,
      // 送信の結果を受け取る: 通行証を覚える / 通行証が効かなかった(回線が変わった等)なら捨てて確認を出す
      done: function (d) {
        try {
          if (d && d.pass) localStorage.setItem('pbers_ts_pass', d.pass);
          else if (d && d.error === 'captcha') localStorage.removeItem('pbers_ts_pass');
        } catch (e) {}
        if (d && d.error === 'captcha' && !box) { d.error = 'captcha_again'; show(); return; }
        try { if (window.turnstile && wid != null) window.turnstile.reset(wid); } catch (e) {}
      }
    };
  }
  function boardErr(code) {
    return ({ too_fast: '投稿の間隔があいていません（少し待ってね）', captcha: '認証に失敗しました', captcha_again: 'もう一度ロボットでないことの確認をお願いします（本文は残っています）',
      private: '現在は非公開です', db_unconfigured: '掲示板は準備中です', empty: '本文を入力してください',
      no_title: 'タイトルを入力してください', not_found: 'スレッドが見つかりません', forbidden: '権限がありません',
      voted: 'すでに投票済みです', closed: 'このアンケートは終了しました', no_poll: 'アンケートが見つかりません',
      no_post: 'このレスは削除されたか、見つかりません', edit_limit: 'このレスはこれ以上編集できません（20回まで）', edit_conflict: '先に別の編集が入っています。開き直してからもう一度どうぞ',
      no_choice: '選択してください', single_only: '1つだけ選択してください',
      locked: 'このスレはロックされているため書き込めません', full: 'このスレは1000レスに達したので書き込めません。次スレへどうぞ', bad_reason: '通報の理由を選んでください',
      name_taken: 'この名前はトリップ（◆）付きで登録されています。本人なら「名前#自分の合言葉」で書き込んでください。違う人は別の名前にしてください',
      weak_trip: 'その合言葉は説明文の例なので、誰が使っても同じ◆になります。自分だけの合言葉にしてください',
      bad_trip: '◆のあとの10文字を入れてください', bad_name: '名前を入れてください',
      img_big: '画像が大きすぎます（4MBまで）', img_type: 'この形式の画像は添付できません（PNG・JPEG・GIF・WebP）',
      img_many: '画像のアップロードが多すぎます。しばらく待ってからどうぞ', img_full: '今日の画像アップロード枠がいっぱいです。明日またどうぞ',
      img_unconfigured: '画像アップロードは準備中です', img_empty: '画像を読み込めませんでした', img_decode: 'この画像は読み込めませんでした',
      too_long: '本文が長すぎます（画像のぶんも含めて2000字まで）',
      url_spam: '同じURLが短時間に貼られすぎています。しばらく待つか、別の内容で投稿してください。', banned: '現在この回線からは投稿できません',
      flood: '同じ文字・絵文字の連投はできません。内容のある投稿をお願いします。' })[code]
      || '通信エラーが発生しました';
  }
  function tripSafe(n) { n = String(n || ''); return boardTripOn ? n : n.replace(/[#＃][\s\S]*$/, ''); }
  // 名前の表示。トリップ(◆以降)は別の色で出す
  // 公式PBer(Discord サーバーで「PBer」ロールを持つ人の書き込み。Worker が admin=2 で保存)。名前の文字ではなく印なので真似できない
  var OFFI_BADGE = '<span class="post-offi" title="Discord の PBer ロールで確認された公式の PBer です">' +
    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M12 1.5l2.7 2 3.3-.3 1 3.2 2.9 1.6-1.2 3.1 1.2 3.1-2.9 1.6-1 3.2-3.3-.3-2.7 2-2.7-2-3.3.3-1-3.2-2.9-1.6L3.3 12 2.1 8.9 5 7.3l1-3.2 3.3.3 2.7-2Z"/>' +
    '<path fill="#1d9bf0" d="m10.5 15.7-3.4-3.4 1.4-1.4 2 2 4.9-4.9 1.4 1.4-6.3 6.3Z"/></svg>公式PBer</span>';
  function nameHtml(n) {
    n = String(n || ''); var i = n.indexOf('◆');
    return i === -1 ? esc(n) : esc(n.slice(0, i)) + '<span class="post-trip">' + esc(n.slice(i)) + '</span>';
  }
  // ---- 通報 ----
  var REPORT_REASONS = [['attack', '誹謗中傷・特定の人への攻撃'], ['selfharm', '自殺・自傷をほのめかしている'], ['privacy', '個人情報・晒し'], ['spam', '荒らし・スパム・宣伝'], ['other', 'その他']];
  var REPORT_LABEL = {}; REPORT_REASONS.forEach(function (r) { REPORT_LABEL[r[0]] = r[1]; });
  function reportedAll() { try { return JSON.parse(localStorage.getItem('pbers_reported') || '{}') || {}; } catch (e) { return {}; } }
  function isReported(tid, no) { return !!reportedAll()[tid + ':' + no]; }
  function markReported(tid, no) {
    var m = reportedAll(), k = Object.keys(m);
    m[tid + ':' + no] = Date.now();
    if (k.length > 500) k.sort(function (a, b) { return m[a] - m[b]; }).slice(0, k.length - 500).forEach(function (x) { delete m[x]; });
    try { localStorage.setItem('pbers_reported', JSON.stringify(m)); } catch (e) {}
  }
  function openReportForm(post, tid, no, btn) {
    var old = post.querySelector('.rp-form'); if (old) { old.remove(); return; }
    var f = document.createElement('form'); f.className = 'rp-form';
    f.innerHTML = '<div class="rp-h">このレス（>>' + no + '）を運営に通報</div>' +
      '<div class="rp-opts">' + REPORT_REASONS.map(function (r) {
        return '<label class="rp-opt"><input type="radio" name="rp-reason" value="' + r[0] + '"> ' + r[1] + '</label>';
      }).join('') + '</div>' +
      '<textarea class="bf-in rp-note" maxlength="200" rows="2" placeholder="補足（任意・200字まで）"></textarea>' +
      '<div class="rp-acts"><span class="bf-msg rp-msg"></span>' +
        '<button type="button" class="rp-cancel">やめる</button><button type="submit" class="bf-send rp-send">通報する</button></div>' +
      '<div class="rp-hint">通報した人は他の人には分かりません。運営が確認して対応します。</div>';
    post.appendChild(f);
    f.querySelector('.rp-cancel').addEventListener('click', function () { f.remove(); });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var sel = f.querySelector('input[name="rp-reason"]:checked'), msg = f.querySelector('.rp-msg'), send = f.querySelector('.rp-send');
      if (!sel) { msg.textContent = '理由を選んでください'; return; }
      send.disabled = true; msg.textContent = '送信中…';
      fetch(boardApi('/report'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ thread: tid, no: no, reason: sel.value, note: f.querySelector('.rp-note').value }) })
        .then(function (r) { return r.json(); }).then(function (d) {
          if (d.ok) {
            markReported(tid, no);
            f.innerHTML = '<div class="rp-done">' + (d.dup ? 'このレスはすでに通報済みです。' : '通報しました。ありがとうございます。運営が確認します。') + '</div>';
            if (btn) { btn.textContent = '通報済み'; btn.disabled = true; }
            setTimeout(function () { f.remove(); }, 4000);
          } else { send.disabled = false; msg.textContent = boardErr(d.error); }
        }).catch(function () { send.disabled = false; msg.textContent = '通信に失敗しました'; });
    });
  }
  function boardHintHtml() {
    return (boardImgOn ? 'imgur の画像URL・YouTube のURLを貼っても表示されます。'
      : '画像は <b>imgur</b> のURL（例: https://i.imgur.com/xxxx.png）、動画は YouTube のURLを貼ると表示されます。') +
      (boardTripOn ? '<br>なりすまし防止: 名前欄に <b>名前#自分で決めた合言葉</b>（例: ボール太郎#mikan2026）と入れると「名前◆xxxxxxxxxx」になります。' +
        '◆付きで一度使った名前は、その合言葉を知っている人しか使えなくなります。合言葉は人に教えないでね。' : '');
  }
  function boardHeaders(extra) { var h = extra || {}; if (boardKey) h['X-Board-Key'] = boardKey; return h; }
  function boardApi(p) { return BOARD_API + p; }
  function bWhen(ms) {
    var t = new Date(ms), p2 = function (x) { return (x < 10 ? '0' : '') + x; };
    return (t.getMonth() + 1) + '/' + t.getDate() + ' ' + p2(t.getHours()) + ':' + p2(t.getMinutes());
  }
  function boardHead() {
    var note = document.getElementById('board-note'), status = document.getElementById('board-status');
    if (note) note.textContent = boardPublic
      ? SERVERS[curSrv()].note + '荒らし・誹謗中傷・個人情報・宣伝は禁止です。'
      : '非公開モード（管理者のみ表示・投稿）。公開すると誰でも書き込めます。';
    if (status) status.textContent = boardKey ? '管理モード' : '';
  }
  function boardSyncFromUrl() {
    var sp = new URLSearchParams(location.search), t = parseInt(sp.get('t'), 10);
    boardThreadId = t > 0 ? t : null;
    if (!boardThreadId) { var c = sp.get('c') || ''; boardChan = (chanOk(c) && c !== SERVERS[curSrv()].home) ? c : ''; }   // スレ表示中は一覧のチャンネルを覚えておく
    if (sp.get('req') === 'keisai' && !boardThreadId) { boardReq = 'keisai'; boardChan = 'youbou'; }   // 掲載申請のリンク(?req=keisai)
  }
  // 掲載申請: メールだと本名が出る人もいるので、掲示板(#要望・報告)で匿名で受け付ける。書式を入れた状態で立てる欄を開く
  var boardReq = '';
  var KEISAI_TPL = 'チャンネルURL: \nチャンネル名: \nジャンル(ポーランドボール / それ以外): \nひとこと(任意): ';
  function keisaiUrl() { return GBASE + 'board/?c=youbou&req=keisai'; }
  function boardListUrl() { return pathOf(boardView()) + (boardChan ? '?c=' + encodeURIComponent(boardChan) : ''); }
  function boardGo(threadId) {   // スレッドを開く/一覧へ戻る(URLに反映=戻る/共有に対応)
    boardThreadId = threadId || null;
    var u = boardThreadId ? pathOf(boardView()) + '?t=' + boardThreadId : boardListUrl();
    if (location.pathname + location.search !== u) history.pushState({ view: boardView() }, '', u);
    renderBoard();
  }
  // 読んだ位置(スレごとの最後に見たレス番号)。開き直した時に続きから読めるよう localStorage に覚える
  var READ_KEY = 'pbers_read_pos', READ_MAX = 300, boardThreadJump = false;
  function readPosAll() { try { return JSON.parse(localStorage.getItem(READ_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function readPosOf(id) { var r = readPosAll()[id]; return r ? r[0] : 0; }
  function saveReadPos(id, no) {
    var all = readPosAll();
    all[id] = [no, Date.now()];
    var ks = Object.keys(all);
    if (ks.length > READ_MAX) {   // 古く開いたスレから捨てる
      ks.sort(function (a, b) { return all[a][1] - all[b][1]; });
      ks.slice(0, ks.length - READ_MAX).forEach(function (k) { delete all[k]; });
    }
    try { localStorage.setItem(READ_KEY, JSON.stringify(all)); } catch (e) {}
  }
  function jumpToRead(host, target) {   // 続きの位置へ移動。上の画像が後から読み込まれてずれたら合わせ直す(自分で動かしたらやめる)
    var moved = false, stop = function () { moved = true; };
    var go = function () { if (!moved && document.body.contains(target)) target.scrollIntoView({ block: 'start', behavior: 'instant' }); };   // html の smooth を打ち消して一瞬で
    ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (ev) { window.addEventListener(ev, stop, { once: true, passive: true }); });
    go();
    var onLoad = function (e) { if (e.target && e.target.tagName === 'IMG') go(); };
    host.addEventListener('load', onLoad, true);
    setTimeout(function () {
      host.removeEventListener('load', onLoad, true);
      ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (ev) { window.removeEventListener(ev, stop); });
    }, 4000);
  }
  // 自分のスレ/レスに新着返信が付いたら知らせる(匿名なのでlocalStorageで「自分が関わったスレ」を記憶)
  var boardThreadsCache = [];
  function myThreads() { try { return JSON.parse(localStorage.getItem('pbers_my_threads') || '{}'); } catch (e) { return {}; } }
  function saveMyThreads(o) { try { localStorage.setItem('pbers_my_threads', JSON.stringify(o)); } catch (e) {} }
  function markMine(id, seenPosts) { var m = myThreads(); m[id] = { seen: seenPosts }; saveMyThreads(m); }
  function seenThread(id, posts) { var m = myThreads(); if (m[id]) { m[id].seen = posts; saveMyThreads(m); } }   // 閲覧=既読化
  function newFor(id, posts) { var m = myThreads(); return (m[id] && !m[id].off) ? Math.max(0, (posts || 0) - (m[id].seen || 0)) : 0; }
  // スレごとの通知オン/オフ。off:1 は「通知を外した」印(返信し直しても勝手に戻さない)。関わっていないスレもオンにできる
  function notifOn(id) { var m = myThreads(); return !!(m[id] && !m[id].off); }
  function setNotif(id, on, posts) {
    var m = myThreads();
    if (on) m[id] = { seen: posts || 0 };          // オンにした時点までは既読扱い
    else m[id] = { seen: (m[id] && m[id].seen) || posts || 0, off: 1 };
    saveMyThreads(m);
    if (on && !boardThreadsCache.some(function (x) { return x.id === id; })) boardThreadsCache.push({ id: id, posts: posts || 0 });
    updateBoardBadge(countNew(boardThreadsCache));
  }
  function notifBtnHtml(id) {
    var on = notifOn(id);
    return '<button type="button" class="th-notif' + (on ? ' on' : '') + '" id="th-notif" aria-pressed="' + on + '" title="' +
      (on ? 'このスレに新着レスが付いたら掲示板タブに件数を出します。押すと外します' : '押すと、このスレの新着レスを掲示板タブに件数で知らせます') + '">' +
      (on ? '🔔 新着通知オン' : '🔕 新着通知オフ') + '</button>';
  }
  function countNew(threads) { var t = 0; (threads || []).forEach(function (x) { t += newFor(x.id, x.posts); }); return t; }
  function updateBoardBadge(n) {
    var tab = document.getElementById('tab-board'); if (!tab) return;
    var b = tab.querySelector('.tab-badge');
    if (n > 0) { if (!b) { b = document.createElement('span'); b.className = 'tab-badge'; tab.appendChild(b); } b.textContent = n > 99 ? '99+' : n; }
    else if (b) { b.remove(); }
  }
  function wireHide(scope, refresh) {
    refresh = refresh || renderBoard;
    scope.querySelectorAll('.bc-hide').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation(); b.disabled = true;
        var payload = b.dataset.k === 'post'
          ? { kind: 'post', thread: +b.dataset.t, no: +b.dataset.no, hide: b.dataset.h === '1' }
          : { kind: 'thread', id: +b.dataset.id, hide: b.dataset.h === '1' };
        fetch(boardApi('/hide'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload) })
          .then(function (r) { return r.json(); }).then(function (d) { if (d.ok) refresh(); else b.disabled = false; })
          .catch(function () { b.disabled = false; });
      });
    });
  }
  // 管理者専用モデレーション: 完全削除(レス/スレ)・uid一括削除・IP ban
  function wireAdminMod(scope, refresh) {
    refresh = refresh || renderBoard;
    scope.querySelectorAll('.bc-del').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!confirm('このレスを完全削除しますか？（行ごと消去・取り消し不可）')) return;
        b.disabled = true;
        fetch(boardApi('/delete'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ thread: +b.dataset.t, no: +b.dataset.no, hard: true }) })
          .then(function (r) { return r.json(); }).then(function (d) { if (d.ok) refresh(); else { b.disabled = false; alert(boardErr(d.error)); } })
          .catch(function () { b.disabled = false; alert('通信に失敗しました'); });
      });
    });
    scope.querySelectorAll('.bc-delth').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!confirm('このスレを完全削除しますか？（全レス・投票も消去・取り消し不可）')) return;
        b.disabled = true;
        fetch(boardApi('/hide'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ kind: 'thread', id: +b.dataset.id, hard: true }) })
          .then(function (r) { return r.json(); }).then(function (d) { if (d.ok) boardGo(null); else { b.disabled = false; alert(boardErr(d.error)); } })
          .catch(function () { b.disabled = false; alert('通信に失敗しました'); });
      });
    });
    scope.querySelectorAll('.bc-purge').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var uid = b.dataset.uid;
        var contains = prompt('ID:' + uid + ' の投稿を一括削除します。\n特定の文字列を含むレスだけ消すならその文字列を入力（空欄＝このIDの全レス削除）。\n例: 荒らしリンクの一部', '');
        if (contains === null) return;
        if (!confirm('ID:' + uid + ' のレスを一括削除します。よろしいですか？（取り消し不可）')) return;
        fetch(boardApi('/purge'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ uid: uid, contains: contains }) })
          .then(function (r) { return r.json(); }).then(function (d) {
            if (d.ok) { alert(d.deleted + '件のレスを削除、' + d.hiddenThreads + '件のスレを非表示にしました'); refresh(); }
            else alert(boardErr(d.error));
          }).catch(function () { alert('通信に失敗しました'); });
      });
    });
    scope.querySelectorAll('.bc-ban').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var uid = b.dataset.uid;
        var days = prompt('ID:' + uid + ' のIPをbanします。\n何日間？（空欄=3日 / 0=無期限）\n※モバイルはIP使い回しがあるため、数日での自動失効を推奨。', '3');
        if (days === null) return;
        days = (days === '') ? 3 : (parseInt(days, 10) || 0);
        fetch(boardApi('/ban'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ uid: uid, on: true, days: days }) })
          .then(function (r) { return r.json(); }).then(function (d) { alert(d.ok ? ('banしました（' + (d.days ? d.days + '日で自動解除' : '無期限') + '）') : boardErr(d.error)); })
          .catch(function () { alert('通信に失敗しました'); });
      });
    });
  }
  // 忍者AdMax: 元タグは document.write を使いSPAで素挿入すると白紙化するため、非同期方式(config+s.js)で描画する。
  // 複数のバナーが同時期に読み込まれると window.admaxbanner を上書きし合って競合するため、
  // s.js の読み込みを「1件ずつ直列(前のs.jsのonload後に次)」で処理するキューにする。
  var ADS_ON = false;   // 広告はオフ。戻すときは true にして、AdSense の読み込みも HTML に戻す
  var _admaxQueue = [], _admaxBusy = false;
  function admaxEnqueue(item) { _admaxQueue.push(item); admaxPump(); }
  function admaxPump() {
    if (_admaxBusy || !_admaxQueue.length) return;
    _admaxBusy = true;
    var it = _admaxQueue.shift();
    try {
      if (it.banner) window.admaxbanner = it.banner;
      if (it.overlay) window.admaxoverlay = it.overlay;
      var s = document.createElement('script');
      s.src = 'https://adm.shinobi.jp/st/s.js'; s.async = true; s.charset = 'utf-8';
      s.onload = s.onerror = function () { _admaxBusy = false; setTimeout(admaxPump, 60); };
      document.body.appendChild(s);
    } catch (e) { _admaxBusy = false; }
  }
  // 掲示板のインライン広告(PC=728×90 / スマホ=320×100)＋スマホ下部オーバーレイ。
  // 枠(#board-ad)は #board-body の外なので、スレ一覧/表示の再描画では消えない。
  var _boardAdMounted = false;
  function mountBoardAd() {
    if (!ADS_ON || _boardAdMounted) return;
    var slot = document.getElementById('board-ad'); if (!slot) return;
    var mobile = !window.matchMedia || window.matchMedia('(max-width: 640px)').matches;
    var tag = mobile ? '20a942021ac638a96ebffdc419a46daf' : 'f3d43853a6cd1b6c280d8e74870c530a';
    var w = mobile ? 320 : 728, h = mobile ? 100 : 90;
    try {
      _boardAdMounted = true;
      var id = 'admax-board-ad';
      slot.innerHTML = '<div id="' + id + '" style="display:inline-block"></div>';
      slot.hidden = false;
      var item = { banner: { admax_id: id, tag_id: tag, type: 'b', width: w, height: h } };
      if (mobile) {   // スマホ: 下部追従オーバーレイ。被り回避用にbodyへ目印を付ける
        item.overlay = { tag_id: '1d3fdd6af38d554b2b67601b0a3d8714', type: 'o' };
        try { document.body.classList.add('admax-overlay-on'); } catch (e) {}
      }
      admaxEnqueue(item);
    } catch (e) {}
  }
  // スマホ専用・スレ一覧の5番目と6番目の間に入れるバナー(320×50)。
  // 一覧は並び替え/ページ送りの度に innerHTML で作り直すので、広告ノードは1つだけ作って毎回差し替え先へ移す。
  var _listAdNode = null;
  function placeListAd(scope) {
    var ph = scope.querySelector('.bd-list-ad-ph'); if (!ph) return;
    try {
      if (!_listAdNode) {
        _listAdNode = document.createElement('div');
        _listAdNode.className = 'bd-list-ad';
        _listAdNode.innerHTML = '<div id="admax-list-320x50" style="display:inline-block"></div>';
        ph.replaceWith(_listAdNode);
        admaxEnqueue({ banner: { admax_id: 'admax-list-320x50', tag_id: '3ee3c9b57480017760b9808e668cf598', type: 'b', width: 320, height: 50 } });
      } else {
        ph.replaceWith(_listAdNode);
      }
    } catch (e) {}
  }
  function boardTitle() {
    var h = document.getElementById('board-h');
    if (h) h.innerHTML = '掲示板 <span class="en">Board</span>';
  }
  // 左のナビ(Discord風): サーバーの切替 + そのサーバーのチャンネル一覧。スマホでは上に横並び
  function boardNavHTML() {
    var s = curSrv(), S = SERVERS[s];
    var chBtn = function (k) {
      return '<button type="button" class="bd-ch' + (eChan() === k ? ' on' : '') + '" data-ch="' + k + '">' +
        '<span class="bd-ch-hash">#</span>' + esc(TAGS[k].label) + (k === NSFW ? '<span class="bd-ch-warn" title="閲覧注意">⚠</span>' : '') + '<span class="bd-ch-n" hidden></span></button>';
    };
    return '<nav class="bd-nav" aria-label="掲示板のサーバーとチャンネル">' +
      '<div class="bd-srvs" role="tablist">' + SRV_ORDER.map(function (k) {
        var x = SERVERS[k];
        return '<button type="button" class="bd-srv' + (k === s ? ' on' : '') + '" data-srv="' + k + '" role="tab" aria-selected="' + (k === s) + '" style="--sc:' + x.color + '">' +
          '<span class="bd-srv-ic">' + x.ic + '</span><span class="bd-srv-n">' + x.name + '</span><span class="bd-ch-n" hidden></span></button>';
      }).join('') + '</div>' +
      '<div class="bd-chans">' +
        '<div class="bd-ch-h">' + esc(S.name) + ' のチャンネル</div>' +
        S.chans.map(chBtn).join('') +
        '<div class="bd-ch-h">全体</div>' +
        COMMON_CHANS.map(chBtn).join('') +
      '</div></nav>';
  }
  function chanHeadHTML() {   // 一覧の見出し(いま見ている場所)
    var S = SERVERS[curSrv()];
    var c = eChan(), t = '#' + TAGS[c].label;
    var sub = TAGS[c].desc || (TAGS[c].srv ? S.name + ' サーバー' : 'PB・雑談 共通');
    return '<div class="bd-chead"><span class="bd-chead-t">' + esc(t) + '</span><span class="bd-chead-s">' + esc(sub) + '</span>' +
      (c === 'youbou' ? '<button type="button" class="bd-req-btn" id="bd-req-btn">＋ チャンネルの掲載を申請する</button>' : '') + '</div>';
  }
  function boardSetChan(c) {   // チャンネルを切り替えて一覧を描き直す
    boardChan = (chanOk(c) && c !== SERVERS[curSrv()].home) ? c : '';
    boardThreadId = null;
    var u = boardListUrl();
    if (location.pathname + location.search !== u) history.pushState({ view: boardView() }, '', u);
    renderBoard();
  }
  function boardSetSrv(s) {   // サーバーを切り替える(URL は /board/ と /zatsudan/)
    if (!SERVERS[s] || s === curSrv()) return;
    boardChan = ''; boardThreadId = null;
    switchTab(SERVERS[s].view);
  }
  function wireBoardNav(scope) {
    var nav = scope.querySelector('.bd-nav'); if (!nav) return;
    nav.addEventListener('click', function (e) {
      var sv = e.target.closest('.bd-srv'); if (sv) { boardSetSrv(sv.dataset.srv); return; }
      var ch = e.target.closest('.bd-ch'); if (ch && ch.dataset.ch !== eChan()) boardSetChan(ch.dataset.ch);
    });
  }
  // ---- チャンネルの新着件数(Discord風のバッジ) ----
  // /api/board/chans = 直近7日に動いたスレの [id, 最終レス, レス数, タグ, 作成]。
  // 端末ごとに「スレごとに見た時のレス数(p)」「チャンネルを最後に開いた時刻(t)」を覚え、その差を新着レス数として出す。
  // 初めての人は今の状態を既読として始める(いきなり全部が新着にならないように)。
  var CHAN_SEEN_KEY = 'pbers_chan_seen', chanAct = null, chanActAt = 0, chanActP = null;
  function chanSeen() {
    try { var o = JSON.parse(localStorage.getItem(CHAN_SEEN_KEY) || 'null'); if (o && o.t && o.p) return o; } catch (e) {}
    return null;
  }
  function chanSeenSave(o) { try { localStorage.setItem(CHAN_SEEN_KEY, JSON.stringify(o)); } catch (e) {} }
  function loadChanAct(cb) {
    if (chanAct && Date.now() - chanActAt < 30000) { cb(chanAct); return; }
    if (!chanActP) chanActP = fetch(boardApi('/chans'), { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
      chanActP = null;
      if (d && d.ok && d.th) { chanAct = d; chanActAt = Date.now(); }
      return chanAct;
    }).catch(function () { chanActP = null; return null; });   // 旧Worker(未対応)ではバッジを出さない
    chanActP.then(function (d) { if (d) cb(d); });
  }
  function chanMark(d, tag) {   // tag のチャンネルを開いた = その中のスレを既読に(初回は全部を既読に)
    var o = chanSeen(), first = !o, keep = {};
    if (first) o = { t: {}, p: {} };
    d.th.forEach(function (r) {
      if (first || tagKey(r[3]) === tag) o.p[r[0]] = Math.max(o.p[r[0]] || 0, r[2]);
      if (o.p[r[0]] != null) keep[r[0]] = o.p[r[0]];
    });
    o.p = keep;   // 7日以上動いていないスレは忘れる(容量対策)
    if (first) Object.keys(TAGS).forEach(function (k) { o.t[k] = d.now; });
    if (tag) o.t[tag] = d.now;
    chanSeenSave(o);
  }
  function chanThreadSeen(id, posts) {   // スレを開いた = そのスレを既読に
    var o = chanSeen(); if (!o || !(posts > 0)) return;
    if (!(o.p[id] >= posts)) { o.p[id] = posts; chanSeenSave(o); }
  }
  function chanCounts(d) {
    var o = chanSeen(), c = {}; if (!o) return c;
    d.th.forEach(function (r) {
      var k = tagKey(r[3]), base = o.t[k] || 0, sp = o.p[r[0]];
      // 見たことのあるスレ = 増えたレス数 / 前回より後に立ったスレ = 全レス / 古いスレが動いた = 1件として数える
      var n = sp != null ? Math.max(0, r[2] - sp) : (r[4] > base ? r[2] : (r[1] > base ? 1 : 0));
      if (n) c[k] = (c[k] || 0) + n;
    });
    return c;
  }
  function paintChanBadges(scope) {
    var nav = scope.querySelector('.bd-nav'); if (!nav || !BOARD_API) return;
    loadChanAct(function (d) {
      if (!nav.isConnected) return;
      var cur = eChan();
      if (!chanSeen()) chanMark(d, '');
      if (!(cur === NSFW && !nsfwOk())) chanMark(d, cur);
      // 数字(赤)は「通知オンにしたスレ」の新着レスだけ。他の人のスレの動きは小さな点で「動きあり」とだけ出す
      // (以前は全部を数字で出していて、自分が知りたい通知が埋もれていた)
      var c = chanCounts(d), mine = {}, fmt = function (n) { return n > 99 ? '99+' : String(n); };
      d.th.forEach(function (r) { var n = newFor(r[0], r[2]); if (n) { var k = tagKey(r[3]); mine[k] = (mine[k] || 0) + n; } });
      var set = function (el, n, act, label) {
        var b = el.querySelector('.bd-ch-n'); if (!b) return;
        b.hidden = !n && !act; b.textContent = n ? fmt(n) : '';
        b.classList.toggle('bd-ch-dot', !n && !!act);
        el.setAttribute('aria-label', label + (n ? '（通知 ' + n + ' 件）' : act ? '（新しい書き込みあり）' : ''));
      };
      nav.querySelectorAll('.bd-ch[data-ch]').forEach(function (el) {
        var k = el.dataset.ch, here = k === cur;
        set(el, here ? 0 : (mine[k] || 0), here ? 0 : (c[k] || 0), '#' + TAGS[k].label);
      });
      nav.querySelectorAll('.bd-srv[data-srv]').forEach(function (el) {   // 開いていない側のサーバーは合計を出す
        var k = el.dataset.srv, n = 0, a = 0;
        if (k !== curSrv()) SERVERS[k].chans.forEach(function (ch) { n += mine[ch] || 0; a += c[ch] || 0; });
        set(el, n, a, SERVERS[k].name + ' サーバー');
      });
    });
  }
  // 一時停止のお知らせ(2026-12-07: D1の1日の読み取り上限を超えてAPIが止まった時)。読み込み失敗時だけ出す。期限後は通常の失敗表示
  var DISCORD_URL = 'https://discord.gg/qpE6TYEwZk';   // PBersのDiscordサーバー(掲示板の上・フッターに案内)
  var BOARD_OUTAGE_UNTIL = Date.UTC(2026, 11, 8, 3, 0);   // 12/8 12:00 JST まで
  function boardFailHTML() {
    if (Date.now() >= BOARD_OUTAGE_UNTIL) return '<div class="board-empty">読み込みに失敗しました。</div>';
    return '<div class="board-maint board-outage" role="status"><div class="board-maint-ico">⏸</div>' +
      '<div class="board-maint-h">掲示板は一時停止中です</div>' +
      '<div class="board-maint-p">利用が増えて、データベースの1日の利用上限に達しました。いまは表示も書き込みもできません。<br>' +
      '<b>12月8日(火) 朝9時ごろ</b>に自動で再開します。これまでの書き込みは消えていません。<br>' +
      '同じことが起きないよう、読み込み量を減らす修正も済ませました。ご迷惑をおかけしてすみません。</div></div>';
  }
  function renderBoard() {
    liveEnd();
    var host = document.getElementById('board-body'); if (!host) return;
    boardTitle();
    if (boardMaint) {   // 整備中: APIを叩かず案内のみ
      var note = document.getElementById('board-note'), status = document.getElementById('board-status');
      if (note) note.textContent = ''; if (status) status.textContent = '';
      host.innerHTML = '<div class="board-maint"><div class="board-maint-ico">🛠</div>' +
        '<div class="board-maint-h">掲示板は整備中です</div>' +
        '<div class="board-maint-p">より使いやすくするため一時的に停止しています。もうしばらくお待ちください。</div></div>';
      return;
    }
    boardHead();
    if (!boardEnabled) { host.innerHTML = '<div class="board-empty">準備中です。</div>'; return; }
    boardSyncFromUrl();
    mountBoardAd();   // 掲示板を開いた時だけ広告を1回ロード(他タブでは読み込まない)
    if (boardThreadId) { boardThreadJump = true; renderThread(host, boardThreadId); } else renderThreadList(host);
  }
  // スレ一覧の読み込み中に出す、ぼかしたスレ(本物と同じ枠なので、入れ替わる時に高さがずれない)。文字は飾り
  var SKEL = ['このあたりにスレッドの名前が入ります', 'みじかいスレ名です', 'すこし長めのスレッドの名前がここに入る予定です', 'スレの名前の場所', 'ここにはスレッドの名前が入ります', 'なまえの場所です', 'もうすぐスレッドの名前が出ます', 'ここもスレの名前'];
  function skelHTML() {
    return '<div class="bd-skel" role="status" aria-label="読み込み中">' + SKEL.map(function (t) {
      return '<div class="th" aria-hidden="true"><div class="th-main"><div class="th-title">' + t + '</div><div class="th-meta">00 レス ・ 最終 00/00 00:00</div></div></div>';
    }).join('') + '</div>';
  }
  var listMemo = {};   // 一度開いた一覧(チャンネル・並び順・ページごと)。次に開いた時はまずこれを出し、裏で最新にする
  // 誹謗中傷禁止の大きな注意。big = 一覧の一番上、なし = 書き込む欄のすぐ上
  function noHateHTML(big) {
    return '<div class="nohate' + (big ? ' nohate-big' : '') + '" role="note">' +
      '<p class="nohate-h">誹謗中傷は禁止</p>' +
      '<p class="nohate-p">' + (big
        ? '人への悪口、証拠のない犯罪者あつかい、個人情報や年齢の特定は消します。くり返す人は書き込めなくします。'
        : '書く前に、本人が読んでも平気か考えてください。') + '</p>' +
      (big ? '<p class="nohate-ok">動画の内容への意見や批判はOK。見つけたらそのレスの「通報」を押してください。</p>' : '') +
    '</div>';
  }
  function renderThreadList(host) {
    if (eChan() === NSFW && !nsfwOk()) {   // 閲覧注意: 確認するまで一覧を出さない(読み込みもしない)
      host.innerHTML = noHateHTML(true) + '<div class="bd-layout">' + boardNavHTML() + '<div class="bd-main">' + chanHeadHTML() + nsfwGateHTML() + '</div></div>';
      wireBoardNav(host); paintChanBadges(host);
      wireGate(host, function () { renderThreadList(host); }, function () { boardSetChan(''); });
      return;
    }
    var newTag0 = eChan();   // 立てる先の既定 = 見ているチャンネル
    if (pickTags([newTag0]).length === 0) newTag0 = 'youbou';
    host.innerHTML = noHateHTML(true) + '<div class="bd-layout">' + boardNavHTML() + '<div class="bd-main">' + chanHeadHTML() +
      '<div class="bd-links"><a class="bd-statlink" href="/board/stats/">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 20h16v2H2V4h2v16Zm3-3V10h3v7H7Zm5 0V5h3v12h-3Zm5 0v-5h3v5h-3Z"/></svg>' +
        '掲示板の統計（毎日のレス数・文字数）→</a>' +
        '<a class="bd-statlink bd-discord" href="' + DISCORD_URL + '" target="_blank" rel="noopener">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm8 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z"/></svg>' +
        'Discordサーバーもあります →</a></div>' +
      '<form class="bt-new bt-closed" id="bt-new" autocomplete="off">' +
        '<button type="button" class="bt-new-h" id="bt-new-h" aria-expanded="false"><span class="bt-new-plus">＋</span>' +
          '#' + esc(TAGS[eChan()].label) + ' にスレッドを立てる</button>' +
        noHateHTML() +
        '<input class="bf-in" id="bt-title" maxlength="60" placeholder="タイトル（60字まで）">' +
        '<div class="bt-tagsel" id="bt-tagsel"><span class="bt-tagsel-l">チャンネル</span>' +
          pickTags(SERVERS[curSrv()].chans.concat(COMMON_CHANS)).map(function (k) { return '<button type="button" class="bt-tg' + (k === newTag0 ? ' on' : '') + '" data-tag="' + k + '" style="--tc:' + chanColor(k) + '">#' + TAGS[k].label + '</button>'; }).join('') +
        '</div>' +
        '<input class="bf-in bf-name" id="bt-name" maxlength="90" placeholder="名前（任意）" autocomplete="off" spellcheck="false">' +
        '<textarea class="bf-in bf-body" id="bt-body" maxlength="2000" rows="3" placeholder="最初の書き込み…"></textarea>' + mdHelpHtml() +
        '<div class="bf-hint" id="bt-hint"></div>' +
        '<button type="button" class="bt-poll-toggle" id="bt-poll-toggle">＋ アンケートを作成</button>' +
        '<div class="bt-poll" id="bt-poll" hidden>' +
          '<input class="bf-in" id="bp-q" maxlength="140" placeholder="質問（例：一番好きなPBerは？）">' +
          '<div id="bp-opts">' +
            '<input class="bf-in bp-opt" maxlength="60" placeholder="選択肢1">' +
            '<input class="bf-in bp-opt" maxlength="60" placeholder="選択肢2">' +
          '</div>' +
          '<button type="button" class="bp-add" id="bp-add">＋ 選択肢を追加</button>' +
          '<div class="bp-opts-row">' +
            '<label class="bp-check"><input type="checkbox" id="bp-multi"> 複数回答を許可</label>' +
            '<label class="bp-check"><input type="checkbox" id="bp-hide"> 投票するまで結果を隠す</label>' +
          '</div>' +
          '<label class="bp-days">期間 <select id="bp-days">' +
            [1,2,3,5,7].map(function(n){return '<option value="'+n+'"'+(n===7?' selected':'')+'>'+n+'日</option>';}).join('') +
          '</select></label>' +
        '</div>' +
        '<button type="button" class="bt-poll-toggle" id="bt-sheet-toggle">＋ 表を作成</button>' +
        '<div class="bt-sheet" id="bt-sheet" hidden>' +
          '<div class="bs-ctrl">' +
            '<button type="button" class="bs-btn" id="bs-addrow">＋行</button>' +
            '<button type="button" class="bs-btn" id="bs-delrow">－行</button>' +
            '<button type="button" class="bs-btn" id="bs-addcol">＋列</button>' +
            '<button type="button" class="bs-btn" id="bs-delcol">－列</button>' +
          '</div>' +
          '<div class="bs-pal" id="bs-pal"></div>' +
          '<div class="bs-grid-wrap"><table class="bs-grid" id="bs-grid"></table></div>' +
          '<div class="bf-hint">セルに文字・数値を入力できます。セルを選んでから上の色をクリックすると背景色が付きます（「なし」で消去）。</div>' +
        '</div>' +
        '<div class="bf-actions"><span class="bf-msg" id="bt-msg"></span>' +
          '<button type="submit" class="bf-send" id="bt-send">スレッドを作成</button></div>' +
      '</form>' +
      '<div class="bd-search-wrap"><input class="bf-in bd-search" id="bd-search" maxlength="100" placeholder="🔍 スレ・書き込みを検索">' +
        '<button type="button" class="bd-sclear" id="bd-sclear" aria-label="クリア" hidden>×</button></div>' +
      (eChan() === 'pb' ? featuredHTML() : '') +
      '<div class="bd-sort" id="bd-sort" role="tablist">' +
        '<button type="button" class="bd-sort-b" data-sort="bump">最終レス順</button>' +
        '<button type="button" class="bd-sort-b" data-sort="new">新着順</button>' +
        '<button type="button" class="bd-sort-b" data-sort="posts">レス数順</button>' +
        '<button type="button" class="bd-sort-b" data-sort="hot">勢い順</button>' +
      '</div>' +
      (boardKey ? '<div class="bd-admin"><button type="button" class="bd-stats-btn" id="bd-stats-btn">📊 書き込み統計（管理者）</button>' +
        '<button type="button" class="bd-stats-btn" id="bd-bans-btn">🚫 ban一覧・解除（管理者）</button>' +
        '<button type="button" class="bd-stats-btn" id="bd-reports-btn">🚩 通報一覧<span class="rpt-n" id="rpt-n"></span></button>' +
        '<button type="button" class="bd-stats-btn" id="bd-names-btn">🔑 名前の登録（トリップ）</button>' +
        '<span class="bd-adctl" id="bd-adctl">広告プレビュー: ' +
          '<button type="button" class="bd-adb" data-ad="0">なし</button>' +
          '<button type="button" class="bd-adb" data-ad="3">3枠</button>' +
          '<button type="button" class="bd-adb" data-ad="5">5枠</button>' +
        '</span>' +
        '<div class="bd-stats" id="bd-stats" hidden></div><div class="bd-stats" id="bd-bans" hidden></div><div class="bd-stats" id="bd-reports" hidden></div><div class="bd-stats" id="bd-names" hidden></div></div>' : '') +
      '<div class="board-list" id="board-threads"></div>' +
      '</div></div>';
    document.getElementById('bt-name').value = boardName();
    wireBoardNav(host); paintChanBadges(host);
    document.getElementById('bt-new-h').addEventListener('click', function () {   // 立てる欄は押したら開く(一覧を上に出すため)
      var f = document.getElementById('bt-new'), open = f.classList.toggle('bt-closed') === false;
      this.setAttribute('aria-expanded', open);
      if (open) document.getElementById('bt-title').focus();
    });
    // 立てる先のチャンネル(既定は見ているチャンネル)
    var tagSel = document.getElementById('bt-tagsel'), newTag = newTag0;
    if (tagSel) tagSel.addEventListener('click', function (e) {
      var b = e.target.closest('.bt-tg'); if (!b) return;
      newTag = b.dataset.tag;
      tagSel.querySelectorAll('.bt-tg').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    function openKeisai() {   // 掲載申請の書式を入れて、立てる欄を開く
      var f = document.getElementById('bt-new'), ti = document.getElementById('bt-title'), bo = document.getElementById('bt-body');
      f.classList.remove('bt-closed'); document.getElementById('bt-new-h').setAttribute('aria-expanded', 'true');
      if (!ti.value) ti.value = '【掲載申請】';
      if (!bo.value) bo.value = KEISAI_TPL;
      newTag = 'youbou';
      if (tagSel) tagSel.querySelectorAll('.bt-tg').forEach(function (x) { x.classList.toggle('on', x.dataset.tag === 'youbou'); });
      try { f.scrollIntoView({ block: 'start' }); window.scrollBy(0, -130); } catch (e) {}
      ti.focus(); try { ti.setSelectionRange(ti.value.length, ti.value.length); } catch (e) {}
    }
    var reqBtn = document.getElementById('bd-req-btn');
    if (reqBtn) reqBtn.addEventListener('click', openKeisai);
    if (boardReq === 'keisai' && eChan() === 'youbou') {
      boardReq = '';
      try { history.replaceState(history.state, '', boardListUrl()); } catch (e) {}   // 再読み込みで二重に開かないよう ?req を消す
      setTimeout(openKeisai, 0);
    }
    var tsNew = tsMount(document.getElementById('bt-new'));
    var attNew = attachMount(document.getElementById('bt-new'), document.getElementById('bt-body'), document.getElementById('bt-msg'));
    document.getElementById('bt-hint').innerHTML = boardHintHtml();
    // アンケート入力欄: 開閉・選択肢の追加(最大10)
    var pollWrap = document.getElementById('bt-poll'), pollToggle = document.getElementById('bt-poll-toggle');
    pollToggle.addEventListener('click', function () {
      pollWrap.hidden = !pollWrap.hidden;
      pollToggle.textContent = pollWrap.hidden ? '＋ アンケートを作成' : '－ アンケートを閉じる';
    });
    document.getElementById('bp-add').addEventListener('click', function () {
      var opts = document.getElementById('bp-opts'), n = opts.querySelectorAll('.bp-opt').length;
      if (n >= 10) { this.disabled = true; return; }
      var inp = document.createElement('input');
      inp.className = 'bf-in bp-opt'; inp.maxLength = 60; inp.placeholder = '選択肢' + (n + 1);
      opts.appendChild(inp); inp.focus();
      if (n + 1 >= 10) this.disabled = true;
    });
    function collectPoll() {   // 入力があれば poll オブジェクトを返す。無効なら null
      if (pollWrap.hidden) return null;
      var q = document.getElementById('bp-q').value.trim();
      var options = [].slice.call(pollWrap.querySelectorAll('.bp-opt'))
        .map(function (i) { return i.value.trim(); }).filter(Boolean).slice(0, 10);
      if (!q || options.length < 2) return null;
      return { question: q, options: options,
        multi: document.getElementById('bp-multi').checked,
        hide: document.getElementById('bp-hide').checked,
        days: parseInt(document.getElementById('bp-days').value, 10) || 7 };
    }
    // 表(スプレッドシート風)入力: 開閉・行列の増減・セル着色(固定16色パレットのindexを保持)
    var sheetWrap = document.getElementById('bt-sheet'), sheetToggle = document.getElementById('bt-sheet-toggle');
    var sheetGrid = document.getElementById('bs-grid');
    var bsRows = 3, bsCols = 3, bsMaxRows = 12, bsMaxCols = 8, bsSelected = null;
    function bsRenderPalette() {
      var pal = document.getElementById('bs-pal'); if (!pal) return;
      var h = '<button type="button" class="bs-sw bs-sw-none" data-ci="-1" title="なし">×</button>';
      for (var i = 0; i < SHEET_PALETTE.length; i++) h += '<button type="button" class="bs-sw" data-ci="' + i + '" style="background:' + SHEET_PALETTE[i] + '"></button>';
      pal.innerHTML = h;
      pal.querySelectorAll('.bs-sw').forEach(function (b) {
        b.addEventListener('click', function () {
          if (!bsSelected) return;
          var ci = parseInt(b.dataset.ci, 10);
          bsSelected.dataset.ci = ci;
          bsSelected.style.background = ci >= 0 ? (SHEET_PALETTE[ci] + '55') : '';
        });
      });
    }
    function bsBuild() {
      if (!sheetGrid) return;
      var prev = {};   // 作り直し前に既存の値・色を退避
      sheetGrid.querySelectorAll('input[data-rc]').forEach(function (i) { prev[i.dataset.rc] = { v: i.value, c: i.dataset.ci }; });
      var html = '';
      for (var r = 0; r < bsRows; r++) {
        html += '<tr>';
        for (var c = 0; c < bsCols; c++) {
          var key = r + ',' + c, p = prev[key] || {}, ci = (p.c == null ? -1 : parseInt(p.c, 10));
          if (!(ci >= 0 && ci <= 15)) ci = -1;
          var bg = ci >= 0 ? (' style="background:' + SHEET_PALETTE[ci] + '55"') : '';
          html += '<td><input class="bs-cell" data-rc="' + key + '" data-ci="' + ci + '" maxlength="50" value="' + esc(p.v || '') + '"' + bg + '></td>';
        }
        html += '</tr>';
      }
      sheetGrid.innerHTML = html;
      sheetGrid.querySelectorAll('input.bs-cell').forEach(function (i) {
        i.addEventListener('focus', function () {
          if (bsSelected) bsSelected.classList.remove('bs-sel');
          bsSelected = i; i.classList.add('bs-sel');
        });
      });
    }
    if (sheetToggle) {
      sheetToggle.addEventListener('click', function () {
        sheetWrap.hidden = !sheetWrap.hidden;
        sheetToggle.textContent = sheetWrap.hidden ? '＋ 表を作成' : '－ 表を閉じる';
        if (!sheetWrap.hidden && sheetGrid && !sheetGrid.children.length) { bsRenderPalette(); bsBuild(); }
      });
      document.getElementById('bs-addrow').addEventListener('click', function () { if (bsRows < bsMaxRows) { bsRows++; bsBuild(); } });
      document.getElementById('bs-delrow').addEventListener('click', function () { if (bsRows > 1) { bsRows--; bsBuild(); } });
      document.getElementById('bs-addcol').addEventListener('click', function () { if (bsCols < bsMaxCols) { bsCols++; bsBuild(); } });
      document.getElementById('bs-delcol').addEventListener('click', function () { if (bsCols > 1) { bsCols--; bsBuild(); } });
    }
    function collectSheet() {   // 入力があれば sheet を返す。中身が空ならnull
      if (!sheetWrap || sheetWrap.hidden || !sheetGrid) return null;
      var grid = [], has = false;
      for (var r = 0; r < bsRows; r++) {
        var row = [];
        for (var c = 0; c < bsCols; c++) {
          var inp = sheetGrid.querySelector('input[data-rc="' + r + ',' + c + '"]');
          var v = inp ? inp.value.trim() : '';
          var ci = inp ? parseInt(inp.dataset.ci, 10) : -1; if (!(ci >= 0 && ci <= 15)) ci = -1;
          if (v) has = true;
          row.push({ v: v, c: ci });
        }
        grid.push(row);
      }
      if (!has) return null;
      return { rows: bsRows, cols: bsCols, grid: grid };
    }
    document.getElementById('bt-new').addEventListener('submit', function (e) {
      e.preventDefault();
      var title = document.getElementById('bt-title').value.trim();
      var body = document.getElementById('bt-body').value.trim();
      var name = tripSafe(document.getElementById('bt-name').value);
      var msg = document.getElementById('bt-msg'), send = document.getElementById('bt-send');
      if (!title) { msg.textContent = 'タイトルを入力してください'; return; }
      if (attNew.busy()) { msg.textContent = '画像をアップロード中です。少し待ってね'; return; }
      body = withAttach(body, attNew);
      if (body === null) { msg.textContent = boardErr('too_long'); return; }
      if (!body) { msg.textContent = '本文を入力してください'; return; }
      var poll = collectPoll();
      if (!pollWrap.hidden && !poll) { msg.textContent = 'アンケートは質問と選択肢2つ以上が必要です'; return; }
      send.disabled = true; msg.textContent = '作成中…';
      var payload = { title: title, name: name, body: body, token: tsNew.get(), pass: tsNew.pass(), tag: newTag };
      if (poll) payload.poll = poll;
      var sheet = collectSheet();
      if (sheet) payload.sheet = sheet;
      fetch(boardApi('/threads'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload) })
        .then(function (r) { return r.json(); }).then(function (d) {
          send.disabled = false; tsNew.done(d);
          if (d.ok) { saveBoardName(name); markMine(d.id, 1); saveDelKey(d.id, 1, d.del); boardGo(d.id); } else msg.textContent = boardErr(d.error);
        }).catch(function () { send.disabled = false; tsNew.done(); msg.textContent = '送信に失敗しました'; });
    });
    var box = document.getElementById('board-threads');
    var PAGE_SIZE = 50, boardPage = 0, curList = [], curIsSearch = false, curQ = '';
    // srvPaged: サーバー側ページ送り(1ページ50件だけ読む=D1節約)。旧Workerの全件応答ならクライアント側ページ送りに戻る
    var srvPaged = false, srvMore = false;
    function adBox(label) {   // 広告枠プレビュー(管理者のみ表示・実広告ではない)
      return '<div class="ad-slot"><span class="ad-slot-tag">広告スペース（プレビュー・管理者のみ表示）</span>' +
        '<span class="ad-slot-sub">' + label + '</span></div>';
    }
    function withAds(rows, isSearch) {   // rows(HTML配列)に広告枠プレビューを差し込む。トップ+記事内(n-2)+ボトム
      var n = (boardKey && !isSearch) ? adPreview() : 0;
      if (!n) return rows.join('');
      var infeed = Math.max(0, n - 2);
      var step = infeed > 0 ? Math.max(1, Math.floor(rows.length / (infeed + 1))) : rows.length + 1;
      var out = [adBox('トップ')], inserted = 0;
      rows.forEach(function (r, i) {
        out.push(r);
        if (infeed > 0 && (i + 1) % step === 0 && inserted < infeed && i < rows.length - 1) { out.push(adBox('記事内')); inserted++; }
      });
      out.push(adBox('ボトム'));
      return out.join('');
    }
    var LOCK_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2Zm-7-2a2 2 0 0 1 4 0v2h-4V7Zm3 10.7V19h-2v-1.3a2 2 0 1 1 2 0Z"/></svg>';
    function threadRow(t, isSearch) {
      var nn = newFor(t.id, t.posts);
      var snT = isSearch && t.snippet ? String(t.snippet).replace(OWN_IMG_RE, '[画像]') : '';
      var sn = snT ? '<div class="th-snip">' + esc(snT.slice(0, 80)) + (snT.length > 80 ? '…' : '') + '</div>' : '';
      return '<div class="th' + (t.hidden ? ' bc-off' : '') + '" data-id="' + t.id + '">' +
        '<div class="th-main"><div class="th-title">' + (t.locked ? '<span class="th-lock" title="ロック中（書き込み不可）">' + LOCK_SVG + '</span>' : '') + esc(t.title) +
          (t.admin == 1 ? ' <span class="th-badge">★管理人</span>' : t.admin == 2 ? ' ' + OFFI_BADGE.replace('post-offi', 'post-offi th-offi') : '') +
          (nn > 0 ? ' <span class="th-new">新着' + nn + '</span>' : '') + '</div>' + sn +
          '<div class="th-meta"><span class="num">' + t.posts + '</span> レス ・ ' +
            (!isSearch && curSort === 'hot' ? '<span class="th-hot">勢い ' + (t.hot != null ? t.hot : '—') + '</span> ・ 最終 ' + bWhen(t.bumped)
             : !isSearch && curSort === 'new' ? '作成 ' + bWhen(t.created)
             : '最終 ' + bWhen(t.bumped)) + '</div></div>' +
        (isSearch ? tagChip(t.tag) : '') +   // 一覧は1チャンネルなので札は検索結果だけ
        (boardKey ? '<button type="button" class="bc-hide" data-k="thread" data-id="' + t.id + '" data-h="' + (t.hidden ? 0 : 1) + '">' + (t.hidden ? '表示' : '非表示') + '</button>' : '') +
        (boardKey ? '<button type="button" class="bmod bc-delth" data-id="' + t.id + '">完全削除</button>' : '') +
      '</div>';
    }
    function renderList() {   // 現在のスレ一覧を50件/ページで描画(サーバー側ページ送り。旧応答時はクライアント側で分割・絞り込み)
      var isSearch = curIsSearch, q = curQ, srv = !isSearch && srvPaged;
      var ths = curList.filter(isSearch ? inSrv : inMode);   // 掲示板=雑談以外 / 雑談=雑談だけ(旧Workerで混ざって来ても弾く)
      if (!ths.length) {
        box.innerHTML = '<div class="board-empty">' +
          (isSearch ? '「' + esc(q) + '」に一致するスレッドはありません。'
           : srv && boardPage > 0 ? 'このページにスレッドはありません。'
           : '#' + esc(TAGS[eChan()].label) + ' にはまだスレッドがありません。最初のスレッドを立ててみよう。') + '</div>';
        return;
      }
      var pages = srv ? boardPage + (srvMore ? 2 : 1) : Math.ceil(ths.length / PAGE_SIZE);
      if (!srv && boardPage >= pages) boardPage = pages - 1;
      if (boardPage < 0) boardPage = 0;
      var slice = srv ? ths : ths.slice(boardPage * PAGE_SIZE, boardPage * PAGE_SIZE + PAGE_SIZE);
      var head = isSearch ? '<div class="bd-sresult">「' + esc(q) + '」の結果 ' + ths.length + '件</div>' : '';
      var rows = slice.map(function (t) { return threadRow(t, isSearch); });
      var listAd = ADS_ON && rows.length > 5 && window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
      if (listAd) rows.splice(5, 0, '<div class="bd-list-ad-ph"></div>');   // スマホ: 5番目と6番目の間に広告
      var pager = pages > 1 ? '<div class="bd-pager">' +
          '<button type="button" class="bd-pg" data-pg="prev"' + (boardPage <= 0 ? ' disabled' : '') + '>← 前</button>' +
          '<span class="bd-pg-info">' + (srv ? (boardPage + 1) + 'ページ目' : (boardPage + 1) + ' / ' + pages + 'ページ（' + ths.length + 'スレ）') + '</span>' +
          '<button type="button" class="bd-pg" data-pg="next"' + (boardPage >= pages - 1 ? ' disabled' : '') + '>次 →</button>' +
        '</div>' : '';
      box.innerHTML = head + withAds(rows, isSearch) + pager;
      if (listAd) placeListAd(box);
      box.querySelectorAll('.th').forEach(function (el) {
        el.querySelector('.th-main').addEventListener('click', function () { boardGo(+el.dataset.id); });
      });
      if (boardKey) { wireHide(box); wireAdminMod(box, function () { renderThreadList(host); }); }
      box.querySelectorAll('.bd-pg').forEach(function (b) {
        b.addEventListener('click', function () {
          if (b.disabled) return;
          boardPage += (b.dataset.pg === 'next' ? 1 : -1);
          box.scrollIntoView({ block: 'start' });
          if (srv) loadAll(boardPage); else renderList();
        });
      });
    }
    function mergeMine(ths) {   // 表示中ページのうち自分のスレだけ新着バッジ用キャッシュへ反映
      var m = myThreads();
      (ths || []).forEach(function (t) {
        if (!m[t.id]) return;
        var f = null; boardThreadsCache.forEach(function (x) { if (x.id === t.id) f = x; });
        if (f) f.posts = t.posts; else boardThreadsCache.push({ id: t.id, posts: t.posts });
      });
    }
    function paint(ths, isSearch, q, d, old) {   // old = 前に開いた時の一覧(新着バッジの計算には使わない)
      var paged = !!(d && d.paged);
      if (!isSearch && !old) {
        if (paged) mergeMine(ths); else boardThreadsCache = ths;
        updateBoardBadge(countNew(boardThreadsCache));
      }
      curList = ths || []; curIsSearch = !!isSearch; curQ = q || '';
      if (!isSearch) { srvPaged = paged; srvMore = !!(d && d.more); }
      boardPage = paged ? (d.page || 0) : 0;
      renderList();
    }
    var sortBar = document.getElementById('bd-sort');
    var curSort = boardSort();
    function markSort() {
      sortBar.querySelectorAll('.bd-sort-b').forEach(function (b) { b.classList.toggle('on', b.dataset.sort === curSort); });
    }
    var loadSeq = 0;
    function loadAll(page) {   // page: 0始まり。1ページ分(50件)だけ取得
      var q = '?page=' + (page || 0) +
        (curSort && curSort !== 'bump' ? '&sort=' + encodeURIComponent(curSort) : '') +
        '&tag=' + encodeURIComponent(eChan());   // 1チャンネルずつ
      var seq = ++loadSeq, memo = listMemo[q];
      if (memo) paint(memo.threads, false, '', memo, true); else box.innerHTML = skelHTML();
      fetch(boardApi('/threads') + q, { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
        if (seq !== loadSeq) return;   // 待っている間に並び替え・検索をした
        if (d.error) { delete listMemo[q]; box.innerHTML = '<div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; return; }
        d.threads = d.threads || [];
        listMemo[q] = d;
        if (memo && JSON.stringify(memo) === JSON.stringify(d)) { mergeMine(d.threads); updateBoardBadge(countNew(boardThreadsCache)); return; }   // 変わっていなければ描き直さない
        var y = window.scrollY;
        paint(d.threads, false, '', d);
        if (memo) { if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' }); }
        else { box.classList.remove('bd-in'); void box.offsetWidth; box.classList.add('bd-in'); }
      }).catch(function () { if (seq === loadSeq) box.innerHTML = boardFailHTML(); });
    }
    markSort();
    sortBar.addEventListener('click', function (e) {
      var b = e.target.closest('.bd-sort-b'); if (!b || b.dataset.sort === curSort) return;
      curSort = b.dataset.sort; saveBoardSort(curSort); markSort(); loadAll();
    });
    // 管理者専用: 広告枠プレビュー(なし/3枠/5枠)
    var adCtl = document.getElementById('bd-adctl');
    if (adCtl) {
      var markAd = function () { adCtl.querySelectorAll('.bd-adb').forEach(function (b) { b.classList.toggle('on', +b.dataset.ad === adPreview()); }); };
      markAd();
      adCtl.addEventListener('click', function (e) {
        var b = e.target.closest('.bd-adb'); if (!b) return;
        saveAdPreview(+b.dataset.ad); markAd(); renderList();
      });
    }
    // 管理者専用: 書き込み統計(24h/3日/7日, ip_hash別=同一人物の寡占チェック)
    var statsBtn = document.getElementById('bd-stats-btn');
    if (statsBtn) statsBtn.addEventListener('click', function () {
      var panel = document.getElementById('bd-stats');
      if (!panel.hidden) { panel.hidden = true; return; }   // トグル
      panel.hidden = false; panel.innerHTML = '<div class="board-empty">集計中…</div>';
      fetch(boardApi('/stats'), { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d.ok) { panel.innerHTML = '<div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; return; }
        var T = d.totals, rows = d.rows || [];
        var top7 = rows.length && T.d7 ? Math.round(rows[0].c7 / T.d7 * 100) : 0;
        var head = '<div class="bs-sum">7日 <b>' + T.d7 + '</b>件 / 3日 <b>' + T.d3 + '</b>件 / 24h <b>' + T.h24 + '</b>件 ・ 投稿者(IP) <b>' + d.uniq + '</b>人' +
          (top7 ? ' ・ 最多の1人が7日で <b>' + top7 + '%</b>' : '') + '</div>';
        var body = rows.slice(0, 50).map(function (r, i) {
          var sh = T.d7 ? Math.round(r.c7 / T.d7 * 100) : 0;
          return '<tr' + (sh >= 40 ? ' class="bs-hot"' : '') + '><td class="num">' + (i + 1) + '</td>' +
            '<td class="bs-ip">' + esc(r.ip) + (r.admin ? ' <span class="bs-adm">運営</span>' : '') + '</td>' +
            '<td class="num">' + r.c24 + '</td><td class="num">' + r.c3 + '</td><td class="num">' + r.c7 + '</td>' +
            '<td class="num">' + sh + '%</td>' +
            '<td class="bs-uids">' + r.uids.slice(0, 6).map(esc).join(' ') + (r.uids.length > 6 ? ' +' + (r.uids.length - 6) : '') + '</td></tr>';
        }).join('');
        panel.innerHTML = head +
          '<div class="bs-tablewrap"><table class="bs-table"><thead><tr><th>#</th><th>ID(IP)</th><th>24h</th><th>3日</th><th>7日</th><th>7日比</th><th>使用ID(uid)</th></tr></thead><tbody>' +
          body + '</tbody></table></div>' +
          '<div class="bs-note">※ IP由来のハッシュで同一人物を推定（日替りIDは別集計）。40%以上は色付き。</div>';
      }).catch(function () { panel.innerHTML = '<div class="board-empty">通信に失敗しました。</div>'; });
    });
    // 管理者専用: ban一覧と解除。IPは出さず、そのIPの最後の書き込み(ID・名前・スレ)で誰か判断する
    var namesBtn = document.getElementById('bd-names-btn');   // 管理者: 名前とトリップの登録(なりすまし防止)
    if (namesBtn) {
      var namesPost = function (body) {
        return fetch(boardApi('/names'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) }).then(function (r) { return r.json(); });
      };
      var loadNames = function () {
        var panel = document.getElementById('bd-names');
        panel.hidden = false; panel.innerHTML = '<div class="board-empty">読み込み中…</div>';
        fetch(boardApi('/names'), { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
          if (!d.ok) { panel.innerHTML = '<div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; return; }
          var list = d.names || [];
          panel.innerHTML = '<div class="bs-sum">登録 <b>' + list.length + '</b>件。◆付きで一度使われた名前は、その◆でしか書き込めません（4文字以上の名前は「その名前で始まる名前」も保護）。</div>' +
            '<form class="nm-add" id="nm-add"><input class="bf-in" name="n" maxlength="40" placeholder="名前（肩書きは不要）">' +
              '<input class="bf-in" name="t" maxlength="11" placeholder="◆のあとの10文字"><button type="submit" class="bmod">登録・◆を追加</button></form>' +
            '<div class="bn-list">' + list.map(function (r) {
              return '<div class="bn-row" data-n="' + esc(r.core) + '"><div class="bn-main">' +
                '<div class="bn-top"><b class="nm-core">' + esc(r.core) + '</b>' + (r.seed ? '<span class="bn-why">初期登録</span>' : '<span class="bn-why">' + bWhen(r.created) + ' 登録</span>') + '</div>' +
                '<div class="nm-trips">' + String(r.trips).split(',').map(function (t) {
                  return '<span class="nm-trip num">◆' + esc(t) + '<button type="button" class="nm-x" data-t="' + esc(t) + '" aria-label="この◆を外す">×</button></span>';
                }).join('') + '</div></div>' +
                '<button type="button" class="bmod nm-del">登録を消す</button></div>';
            }).join('') + '</div>';
          panel.querySelector('#nm-add').addEventListener('submit', function (e) {
            e.preventDefault();
            var f = e.target;
            namesPost({ name: f.n.value, trip: f.t.value, action: 'add' }).then(function (r) { if (r.ok) loadNames(); else alert(boardErr(r.error)); });
          });
          panel.querySelectorAll('.nm-x').forEach(function (x) {
            x.addEventListener('click', function () {
              var n = x.closest('.bn-row').dataset.n;
              if (!confirm(n + ' から ◆' + x.dataset.t + ' を外しますか？')) return;
              namesPost({ name: n, trip: x.dataset.t, action: 'remove' }).then(function (r) { if (r.ok) loadNames(); else alert(boardErr(r.error)); });
            });
          });
          panel.querySelectorAll('.nm-del').forEach(function (x) {
            x.addEventListener('click', function () {
              var n = x.closest('.bn-row').dataset.n;
              if (!confirm('「' + n + '」の登録を消しますか？（誰でもこの名前を使えるようになり、次に◆付きで書いた人が持ち主になります）')) return;
              namesPost({ name: n, action: 'delete' }).then(function (r) { if (r.ok) loadNames(); else alert(boardErr(r.error)); });
            });
          });
        }).catch(function () { panel.innerHTML = '<div class="board-empty">読み込みに失敗しました</div>'; });
      };
      namesBtn.addEventListener('click', function () {
        var panel = document.getElementById('bd-names');
        if (!panel.hidden) { panel.hidden = true; return; }
        loadNames();
      });
    }
    var repBtn = document.getElementById('bd-reports-btn');
    if (repBtn) {
      var loadReports = function (show) {
        var panel = document.getElementById('bd-reports');
        if (show) { panel.hidden = false; panel.innerHTML = '<div class="board-empty">読み込み中…</div>'; }
        fetch(boardApi('/reports'), { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
          var list = (d && d.reports) || [];
          var nEl = document.getElementById('rpt-n'); if (nEl) nEl.textContent = list.length ? list.length : '';
          if (!show) return;
          if (!d.ok) { panel.innerHTML = '<div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; return; }
          if (!list.length) { panel.innerHTML = '<div class="board-empty">未対応の通報はありません。</div>'; return; }
          panel.innerHTML = '<div class="bs-sum">未対応 <b>' + list.length + '</b>件（通報の多い順）</div><div class="bn-list">' + list.map(function (r) {
            var cnt = {}; String(r.reasons || '').split(',').forEach(function (k) { if (k) cnt[k] = (cnt[k] || 0) + 1; });
            var tags = Object.keys(cnt).map(function (k) { return '<span class="rpt-tag rpt-' + k + '">' + esc(REPORT_LABEL[k] || k) + (cnt[k] > 1 ? ' ×' + cnt[k] : '') + '</span>'; }).join('');
            return '<div class="bn-row" data-t="' + r.thread_id + '" data-no="' + r.no + '">' +
              '<div class="bn-main">' +
                '<div class="bn-top"><span class="bn-exp' + (r.n >= 3 ? ' bn-forever' : '') + '">通報 ' + r.n + '人</span>' + tags +
                  '<span class="bn-why">最新 ' + bWhen(r.last) + '</span></div>' +
                '<a class="bn-th" href="' + pathOf('board') + '?t=' + r.thread_id + '">' + esc(r.title || 'スレ#' + r.thread_id) + ' &gt;&gt;' + r.no + '</a>' +
                '<div class="bn-who"><b>' + nameHtml(r.name || '名無し') + '</b>' + (r.uid ? ' <span class="num">ID:' + esc(r.uid) + '</span>' : '') +
                  (r.hidden ? ' ・ <b>非表示中</b>' : '') + (r.body === '' ? ' ・ 本文は削除済み' : r.body == null ? ' ・ レスは完全削除済み' : '') + '</div>' +
                (r.body ? '<div class="rpt-body">' + esc(r.body) + '</div>' : '') +
                (r.notes ? '<div class="rpt-notes">補足: ' + esc(r.notes).replace(/\n/g, ' ／ ') + '</div>' : '') +
              '</div>' +
              '<div class="rpt-acts">' +
                (r.body && !r.hidden ? '<button type="button" class="bmod rpt-hide">非表示にして対応済み</button>' : '') +
                '<button type="button" class="bmod rpt-done">対応済み</button></div></div>';
          }).join('') + '</div><div class="bs-note">※ 通報だけでは自動で消えません。「対応済み」は通報を一覧から外すだけで、レスはそのままです。</div>';
          panel.querySelectorAll('.bn-th').forEach(function (a) {
            a.addEventListener('click', function (e) {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
              e.preventDefault(); boardGo(+a.getAttribute('href').split('?t=')[1]);
            });
          });
          panel.querySelectorAll('.rpt-hide, .rpt-done').forEach(function (btn) {
            btn.addEventListener('click', function () {
              var row = btn.closest('.bn-row'), t = +row.dataset.t, no = +row.dataset.no, hide = btn.classList.contains('rpt-hide');
              row.querySelectorAll('button').forEach(function (x) { x.disabled = true; });
              var post = function (path, body) { return fetch(boardApi(path), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) }).then(function (r) { return r.json(); }); };
              (hide ? post('/hide', { kind: 'post', thread: t, no: no, hide: true }) : Promise.resolve({ ok: true })).then(function (r1) {
                if (!r1.ok) throw r1;
                return post('/reports/resolve', { thread: t, no: no });
              }).then(function (r2) {
                if (!r2.ok) throw r2;
                row.classList.add('bn-done'); btn.textContent = hide ? '非表示にしました' : '対応済み';
                var nEl = document.getElementById('rpt-n'); if (nEl) nEl.textContent = Math.max(0, (+nEl.textContent || 1) - 1) || '';
              }).catch(function (e) { row.querySelectorAll('button').forEach(function (x) { x.disabled = false; }); alert(boardErr(e && e.error)); });
            });
          });
        }).catch(function () { if (show) panel.innerHTML = '<div class="board-empty">読み込みに失敗しました</div>'; });
      };
      loadReports(false);   // 件数だけ先に出す
      repBtn.addEventListener('click', function () {
        var panel = document.getElementById('bd-reports');
        if (!panel.hidden) { panel.hidden = true; return; }
        loadReports(true);
      });
    }
    var bansBtn = document.getElementById('bd-bans-btn');
    if (bansBtn) bansBtn.addEventListener('click', function () {
      var panel = document.getElementById('bd-bans');
      if (!panel.hidden) { panel.hidden = true; return; }
      panel.hidden = false; panel.innerHTML = '<div class="board-empty">読み込み中…</div>';
      fetch(boardApi('/bans'), { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d.ok) { panel.innerHTML = '<div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; return; }
        var bans = d.bans || [];
        if (!bans.length) { panel.innerHTML = '<div class="board-empty">banされている回線はありません。</div>'; return; }
        var forever = bans.filter(function (b) { return !b.exp; }).length;
        panel.innerHTML = '<div class="bs-sum">ban中 <b>' + bans.length + '</b>回線（うち無期限 <b>' + forever + '</b>）</div>' +
          '<div class="bn-list">' + bans.map(function (b) {
            var L = b.last, m = b.meta || {};
            var why = m.r === 'auto' ? '自動（名前）' : m.r === 'manual' ? '手動' : '';
            return '<div class="bn-row" data-iph="' + esc(b.iph) + '">' +
              '<div class="bn-main">' +
                '<div class="bn-top"><span class="bn-exp' + (b.exp ? '' : ' bn-forever') + '">' + (b.exp ? bWhen(b.exp) + ' まで' : '無期限') + '</span>' +
                  (why ? '<span class="bn-why">' + why + (m.t ? ' ・ ' + bWhen(m.t) : '') + '</span>' : '') + '</div>' +
                (L ? '<div class="bn-who">最後の書き込み: <b>' + esc(L.name || '名無し') + '</b>' + (L.uid ? ' <span class="num">ID:' + esc(L.uid) + '</span>' : '') +
                      ' ・ ' + bWhen(L.created) + ' ・ 計' + L.cnt + '件</div>' +
                     '<a class="bn-th" href="' + pathOf('board') + '?t=' + L.thread_id + '">' + esc(L.title || 'スレ#' + L.thread_id) + ' &gt;&gt;' + L.no + '</a>' +
                     (L.body ? '<div class="bn-body">' + esc(L.body) + '</div>' : '')
                   : '<div class="bn-who">このIPの書き込みは残っていません</div>') +
              '</div>' +
              '<button type="button" class="bmod bn-un">解除</button></div>';
          }).join('') + '</div>' +
          '<div class="bs-note">※ banは回線(IP)単位。表示しているのはそのIPから最後に書かれたレス。</div>';
        panel.querySelectorAll('.bn-un').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var row = btn.closest('.bn-row');
            if (!confirm('このbanを解除しますか？')) return;
            btn.disabled = true;
            fetch(boardApi('/ban'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ iph: row.dataset.iph, on: false }) })
              .then(function (r) { return r.json(); }).then(function (r) {
                if (r.ok) { row.classList.add('bn-done'); btn.textContent = '解除しました'; }
                else { btn.disabled = false; alert(boardErr(r.error)); }
              }).catch(function () { btn.disabled = false; alert('通信に失敗しました'); });
          });
        });
        panel.querySelectorAll('.bn-th').forEach(function (a) {
          a.addEventListener('click', function (e) {
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
            e.preventDefault(); boardGo(+a.getAttribute('href').split('?t=')[1]);
          });
        });
      }).catch(function () { panel.innerHTML = '<div class="board-empty">通信に失敗しました。</div>'; });
    });
    function doSearch(q) {
      loadSeq++;
      box.innerHTML = '<div class="board-empty">検索中…</div>';
      fetch(boardApi('/search') + '?q=' + encodeURIComponent(q), { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
        if (d.error) { box.innerHTML = '<div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; return; }
        paint(d.threads || [], true, q);
        if (d.recent) box.insertAdjacentHTML('afterbegin', '<div class="bd-snote">スレタイと、直近' + (d.days || 14) + '日の書き込みから探しています。</div>');
      }).catch(function () { box.innerHTML = '<div class="board-empty">検索に失敗しました。</div>'; });
    }
    wireFeatured();
    var si = document.getElementById('bd-search'), sc = document.getElementById('bd-sclear'), sTimer = null;
    si.addEventListener('input', function () {
      var q = si.value.trim(); sc.hidden = !q; sortBar.hidden = !!q;   // 検索中は並び替えを隠す
      clearTimeout(sTimer); sTimer = setTimeout(function () { if (q) doSearch(q); else loadAll(); }, 700);   // 検索は全レスを走査するので打鍵中は待つ
    });
    sc.addEventListener('click', function () { si.value = ''; sc.hidden = true; sortBar.hidden = false; loadAll(); si.focus(); });
    loadAll();
  }
  // 本文中の >>N (全角＞＞も) をアンカーリンク化。esc後の文字列に対して掛ける(> は &gt; になっている)
  function linkAnchors(s) {
    return s.replace(/(?:&gt;&gt;|＞＞)(\d+)/g, function (m, n) {
      return '<a class="anchor" data-no="' + n + '">&gt;&gt;' + n + '</a>';
    });
  }
  // 本文中の http(s):// URL を新規タブで開くリンクに変換する。
  // esc() 済みの文字列に掛ける前提(< が無いので [^\s<] で URL 端を判定)。
  // 末尾の句読点・閉じ括弧はリンクから除外する。ユーザー投稿なので rel に nofollow/noopener を付与。
  function linkUrls(s) {
    // URLに使える文字だけを食う(日本語や空白で止まる)。&amp; 等の実体参照は & や ; がクラス内なので拾える。
    return s.replace(/https?:\/\/[\w\-.~:/?#\[\]@!$&'()*+,;=%]+/gi, function (u) {
      // 末尾の句読点・閉じ括弧・実体参照(&gt;等)はリンクから除外する
      var tail = '', m = u.match(/(?:&gt;|&lt;|&quot;|&amp;|[)\]}.,!?;:'"]+)+$/);
      if (m) { tail = u.slice(u.length - m[0].length); u = u.slice(0, u.length - m[0].length); }
      if (!u) return tail;
      return '<a class="post-link" href="' + u + '" target="_blank" rel="noopener noreferrer nofollow">' + u + '</a>' + tail;
    });
  }
  /* ---- 書き込みの装飾(Discord の Markdown と同じ書き方) ----
   * 太字 ** / 斜体 * _ / 下線 __ / 打ち消し ~~ / ネタバレ || / コード ` ``` / 引用 > >>> / 見出し # ## ### / 小さい字 -# /
   * 箇条書き - * 1. / [文字](URL) / <URL>(埋め込みなし) / <t:秒:R>(日時) / \ で記号をそのまま。
   * Discord と変えてある所: 顔文字 (*^^*) _(._.)_ (´∀`) と AA は崩さない。[文字](URL) は行き先のドメインを必ず見せる。
   * 本文は保存した時のまま(書き込み済みのレスにも効く)。文字は必ず esc() を通してから出す */
  var MD_FENCE = /```(?:([a-z0-9_+\-.#]+)\n+)?\n*([\s\S]+?)\n*```/i, MD_SPOIL = /\|\|([\s\S]+?)\|\|/;
  var MD_WORD = /[0-9A-Za-zＡ-Ｚａ-ｚ０-９ぁ-ゖァ-ヺ一-鿿々ｦ-ｯｱ-ﾝ가-힣À-ɏ]/;   // 顔文字の中身と、ふつうの言葉を見分ける
  function mdText(t) { return linkAnchors(esc(t)); }
  function mdHtml(src) {
    var s = String(src || '').replace(/\r\n?/g, '\n');
    var aa = s.split('\n').filter(function (l) { return /[ 　]{6}|　{3}/.test(l); }).length >= 3;   // AA は記号も空白も絵の一部
    return mdBlocks(s, { aa: aa, depth: 0, quote: false }, true);
  }
  function mdBlocks(s, st, sol) {   // sol = s の先頭が行の先頭か
    if (st.depth > 8) return mdText(s).replace(/\n/g, '<br>');
    var out = '', guard = 0;
    while (s && guard++ < 200) {
      // 行をまたぐもの(コード・以降ぜんぶ引用・複数行のネタバレ)のうち、いちばん先に出てくるものから処理する
      var f = MD_FENCE.exec(s), q = st.quote || st.aa ? null : /(^|\n) *>>> ([\s\S]*)$/.exec(s), sp = mdFindSpoil(s), best = null;
      if (q && !q[1] && !sol) q = null;
      if (f && s[f.index - 1] === '\\') f = null;
      [[f, 'f'], [q, 'q'], [sp, 's']].forEach(function (x) { if (x[0] && (!best || x[0].index < best[0].index)) best = x; });
      if (!best) { out += mdLines(s, st, sol, false); break; }
      var m = best[0], before = s.slice(0, m.index), after = s.slice(m.index + m[0].length), sub = { aa: st.aa, depth: st.depth + 1, quote: st.quote };
      if (best[1] === 's') {
        if (before) out += mdLines(before, st, sol, false);
        out += mdSpoil(mdBlocks(m[1], sub, true)); s = after; sol = false; continue;
      }
      if (best[1] === 'q') {
        sub.quote = true;
        if (before) out += mdLines(before, st, sol, true);
        out += '<blockquote class="md-q">' + mdBlocks(m[2], sub, true) + '</blockquote>'; break;
      }
      before = before.replace(/\n$/, '');
      if (before) out += mdLines(before, st, sol, true);
      out += mdCode(m[1], m[2]); s = after.replace(/^\n/, ''); sol = true;
    }
    return out;
  }
  function mdFindSpoil(s) {
    var from = 0, m;
    while ((m = MD_SPOIL.exec(s.slice(from)))) {
      m.index += from;
      if (s[m.index - 1] !== '\\' && m[1].trim() && m[1].indexOf('\n') !== -1) return m;   // 1行のものは行の中で処理する
      from = m.index + (s[m.index - 1] === '\\' ? 1 : m[0].length);
    }
    return null;
  }
  function mdSpoil(html) { return '<span class="md-sp" role="button" tabindex="0" aria-expanded="false" title="ネタバレ(押すと見える)">' + html + '</span>'; }
  function mdCode(lang, code) {
    var h = esc(code);
    if (/^diff$/i.test(lang || '')) h = h.split('\n').map(function (l) { return /^\+/.test(l) ? '<span class="md-add">' + l + '</span>' : /^-/.test(l) ? '<span class="md-rem">' + l + '</span>' : l; }).join('\n');
    return '<pre class="md-pre"><code>' + h + '</code></pre>';
  }
  function mdLines(s, st, sol, blockNext) {
    if (st.aa) return mdText2(s).replace(/\n/g, '<br>') + (blockNext && /\n$/.test(s) ? '<br>' : '');
    var L = s.split('\n'), out = '', buf = [], i = 0, m;
    function flush(next) {
      if (!buf.length) return;
      out += mdInline(buf.join('\n'), st) + (next && buf[buf.length - 1] === '' ? '<br>' : ''); buf = [];
    }
    while (i < L.length) {
      var l = L[i], sub = { aa: false, depth: st.depth + 1, quote: true };
      if (i === 0 && !sol) { buf.push(l); i++; continue; }
      if (!st.quote && /^ *> /.test(l)) {
        var qs = []; while (i < L.length && /^ *> /.test(L[i])) qs.push(L[i++].replace(/^ *> /, ''));
        flush(true); out += '<blockquote class="md-q">' + mdBlocks(qs.join('\n'), sub, true) + '</blockquote>'; continue;
      }
      if ((m = /^(#{1,3}) +(.*\S)/.exec(l))) { flush(true); out += '<span class="md-h md-h' + m[1].length + '" role="heading" aria-level="' + (m[1].length + 2) + '">' + mdInline(m[2], st) + '</span>'; i++; continue; }
      if ((m = /^-# +(.*\S)/.exec(l))) { flush(true); out += '<small class="md-sub">' + mdInline(m[1], st) + '</small>'; i++; continue; }
      if (/^ *(?:[-*]|\d{1,9}\.) +\S/.test(l)) {
        var it = []; while (i < L.length && (m = /^( *)([-*]|\d{1,9}\.) +(.*\S)/.exec(L[i]))) { it.push({ d: m[1].length, n: m[2], t: m[3] }); i++; }
        flush(true); out += mdList(it, st); continue;
      }
      buf.push(l); i++;
    }
    flush(blockNext);
    return out;
  }
  function mdList(it, st) {   // 字下げの深さで入れ子にする。番号は書いた数字から始まる
    var pos = 0;
    function level(d, deep) {
      var ol = /\d/.test(it[pos].n), h = ol ? '<ol class="md-l" start="' + parseInt(it[pos].n, 10) + '">' : '<ul class="md-l">';
      while (pos < it.length && it[pos].d >= d && /\d/.test(it[pos].n) === ol) {
        h += '<li>' + mdInline(it[pos++].t, st);
        while (pos < it.length && it[pos].d > d && deep < 10) h += level(it[pos].d, deep + 1);
        h += '</li>';
      }
      return h + (ol ? '</ol>' : '</ul>');
    }
    var out = ''; while (pos < it.length) out += level(it[pos].d, 0);
    return out;
  }
  function mdText2(s) { return linkAnchors(linkUrls(esc(s))); }   // 装飾なし(今までと同じ見せ方)
  function mdInline(s, st) {
    if (st.depth > 12) return mdText2(s).replace(/\n/g, '<br>');
    var out = '', buf = '', i = 0, m, sub = { aa: st.aa, depth: st.depth + 1, quote: st.quote };
    function put(h, n) { if (buf) { out += mdText(buf); buf = ''; } out += h; i += n; }
    function wrap(tag, body) { return '<' + tag + '>' + mdInline(body, sub) + '</' + tag + '>'; }
    while (i < s.length) {
      var c = s[i], r = s.slice(i), prev = s[i - 1] || '';
      if (c === '¯' && r.indexOf('¯\\_(ツ)_/¯') === 0) { buf += '¯\\_(ツ)_/¯'; i += 9; continue; }
      if (c === '\\') {
        m = /^\\([*_~`#>\[\]<-]|\|(?=\\?\|))/.exec(r) || (prev === '|' ? /^\\(\|)/.exec(r) : null);
        if (m) { buf += m[1]; i += 2; continue; }
      } else if (c === '`') {
        m = /^(`+)([^\n]*?[^`\n])\1(?!`)/.exec(r);
        if (m && s.slice(Math.max(0, i - 9), i).indexOf('´') === -1) { put('<code class="md-c">' + esc(m[2].replace(/^ (?=`)|(`) $/g, '$1')) + '</code>', m[0].length); continue; }   // (´∀`) は顔文字
      } else if (c === '|' && r[1] === '|') {
        m = /^\|\|([\s\S]+?)\|\|/.exec(r);
        if (m && m[1].trim()) { put(mdSpoil(mdInline(m[1], sub)), m[0].length); continue; }
      } else if (c === '*' || c === '_' || c === '~') {
        var run = /^(\*+|_+|~+)/.exec(r)[0].length;
        if (run > (c === '~' ? 2 : 3)) { buf += r.slice(0, run); i += run; continue; }   // ＿＿＿や****は飾り線・伏せ字
        m = null;
        if (c === '~') { if ((m = /^~~(?=\S)([\s\S]*?\S)~~(?!_)/.exec(r))) m.tag = 's'; }
        else if (c === '*') {
          if ((m = /^\*\*((?:\\[\s\S]|[^\\])+?)\*\*(?!\*)/.exec(r))) m.tag = 'strong';
          else if (run !== 2 && (m = /^\*(?=\S)((?:\*\*|\\[\s\S]|\s+(?:\\[\s\S]|[^\s*\\]|\*\*)|[^\s*\\])+?)\*(?!\*)/.exec(r))) m.tag = 'em';
        } else {
          if ((m = /^__((?:\\[\s\S]|[^\\])+?)__(?!_)/.exec(r))) m.tag = 'u';
          else if (run === 1 && !/[\w\u{1D400}-\u{1D7FF}]/u.test(Array.from(s.slice(Math.max(0, i - 2), i)).pop() || '') && (m = /^_(?=\S)((?:__|\\[\s\S]|[^\\_])*?\S)_(?!\w)/.exec(r))) m.tag = 'em';
        }
        if (m && m.tag === 'em' && m[1].indexOf('\n') !== -1) m = null;   // 「DECO*27」が2行に出てくるだけで斜体になるのを防ぐ
        if (m && MD_WORD.test(m[1])) { put(wrap(m.tag, m[1]), m[0].length); continue; }
        buf += r.slice(0, run); i += run; continue;
      } else if (c === '[') {
        m = /^\[((?:\\[\s\S]|[^\[\]\\\n])+)\]\( *<?(https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))+)>?(?: +"[^"\n]*")? *\)/i.exec(r);
        var host = m && mdHost(m[2]);
        if (host && !/https?:|www\.|[a-z0-9-]\.[a-z]{2,}/i.test(m[1])) {   // 文字のほうがURLに見えるものは、別の行き先にだませるので変換しない
          put('<a class="post-link md-a" href="' + esc(m[2]) + '" target="_blank" rel="noopener noreferrer nofollow">' + mdInline(m[1], sub) + '</a>' + (/(^|\.)pbers\.com$/.test(host) ? '' : '<span class="md-host">(' + esc(host) + ')</span>'), m[0].length); continue;
        }
      } else if (c === '<') {
        if ((m = /^<(https?:\/\/[^\s<>]+)>/i.exec(r))) { put(linkUrls(esc(m[1])), m[0].length); continue; }
        if ((m = /^<t:(-?\d{1,12})(?::([tTdDfFsSR]))?>/.exec(r))) { var w = mdTime(+m[1], m[2] || 'f'); if (w) { put(w, m[0].length); continue; } }
      } else if ((c === 'h' || c === 'H') && (m = /^https?:\/\/[\w\-.~:/?#\[\]@!$&'()*+,;=%]+/i.exec(r))) { put(linkUrls(esc(m[0])), m[0].length); continue; }
      buf += c; i++;
    }
    put('', 0);
    return out.replace(/\n/g, '<br>');
  }
  function mdHost(u) { try { return new URL(u).hostname; } catch (e) { return ''; } }
  function mdTime(sec, k) {
    var d = new Date(sec * 1000); if (isNaN(d)) return '';
    var o = { t: { timeStyle: 'short' }, T: { timeStyle: 'medium' }, d: { dateStyle: 'short' }, D: { dateStyle: 'long' }, f: { dateStyle: 'long', timeStyle: 'short' }, F: { dateStyle: 'full', timeStyle: 'short' }, s: { dateStyle: 'short', timeStyle: 'short' }, S: { dateStyle: 'short', timeStyle: 'medium' } };
    var full = d.toLocaleString('ja-JP', o.F), x;
    if (k === 'R') {
      var v = sec - Date.now() / 1000, a = Math.abs(v), u = a < 60 ? ['second', 1] : a < 3600 ? ['minute', 60] : a < 86400 ? ['hour', 3600] : a < 2592000 ? ['day', 86400] : a < 31536000 ? ['month', 2592000] : ['year', 31536000];
      x = new Intl.RelativeTimeFormat('ja', { numeric: 'always' }).format(Math.round(v / u[1]), u[0]);
    } else x = d.toLocaleString('ja-JP', o[k]);
    return '<time class="md-t" title="' + esc(full) + '">' + esc(x) + '</time>';
  }
  // 埋め込み(動画・画像)や「言及」を作る元の文。コードの中・ネタバレの中・<URL> からは作らない(隠した中身が下に出てしまうため)
  function mdPlain(body) {
    return String(body || '').replace(new RegExp(MD_FENCE.source, 'gi'), ' ').replace(/`[^`\n]+`/g, function (m, i, s) { return s.slice(Math.max(0, i - 9), i).indexOf('´') === -1 ? ' ' : m; })
      .replace(new RegExp('(\\\\)?' + MD_SPOIL.source, 'g'), function (m, e) { return e ? m : ' '; }).replace(/<https?:\/\/[^\s<>]+>/gi, ' ');
  }
  function mdToggle(e) {      // ネタバレ: 1回目は見せるだけ(中のリンクは、見えてから押せる)
    var t = e.target.closest && e.target.closest('.md-sp:not(.on)'); if (!t) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault(); e.stopPropagation(); t.classList.add('on'); t.setAttribute('aria-expanded', 'true'); t.removeAttribute('title');
  }
  document.addEventListener('click', mdToggle, true); document.addEventListener('keydown', mdToggle, true);
  /* ---- 装飾ここまで ---- */
  var MD_HELP = [['**太字**'], ['*斜体*'], ['__下線__'], ['~~打ち消し~~'], ['||ネタバレ||', '押すまで隠れます'], ['`コード`'], ['# 見出し', '#を2つ・3つにすると小さくなります'], ['-# 小さい字'], ['> 引用', '>>> なら、そこから最後まで引用'], ['- 箇条書き', '先頭に空白を入れると1段下がります'], ['1. 番号つき'], ['[文字](https://pbers.com/)'], ['```\n何行もの\nコード\n```', '記号がそのまま出ます']];
  function mdHelpHtml() {
    return '<details class="md-help"><summary>文字の飾り方</summary><div class="md-help-b"><p>Discordと同じ書き方が使えます。記号をそのまま出したいときは、前に \\ を付けます。</p><table><tr><th>書き方</th><th>見え方</th></tr>' +
      MD_HELP.map(function (x) { return '<tr><td><code>' + esc(x[0]).replace(/\n/g, '<br>') + '</code></td><td><div class="post-body">' + mdHtml(x[0]) + '</div>' + (x[1] ? '<small>' + esc(x[1]) + '</small>' : '') + '</td></tr>'; }).join('') + '</table></div></details>';
  }
  function jumpToPost(no) {
    var el = document.getElementById('post-' + no); if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('post-hl'); void el.offsetWidth; el.classList.add('post-hl');   // 再クリックでも光る
  }
  // 本文からYouTubeの動画IDを抽出(最大3件)。ID(11文字)は英数-_のみなので埋め込みは安全
  function ytIds(text) {
    var ids = [], seen = {}, m;
    var re = /(?:youtube\.com\/(?:watch\?(?:[^\s"']*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/g;
    while ((m = re.exec(text)) && ids.length < 3) { if (!seen[m[1]]) { seen[m[1]] = 1; ids.push(m[1]); } }
    return ids;
  }
  // サイト内で再生できるのは PBers に登録されたチャンネルの動画だけ(判定は Worker の /ytok)。
  // それ以外はサムネを「YouTubeで開く」リンクにする(学校などのフィルタの抜け道にしない)。判定は動画ごとにページ内で覚える
  var ytOkMemo = {};
  function ytCheck(ids) {
    var need = ids.filter(function (id) { return !(id in ytOkMemo); });
    var waits = ids.map(function (id) { return ytOkMemo[id]; }).filter(function (x) { return x && typeof x.then === 'function'; });
    if (need.length) {
      var p = fetch(boardApi('/ytok?v=' + need.join(','))).then(function (r) { return r.json(); })
        .then(function (d) { need.forEach(function (id) { if (d && d.v && id in d.v) ytOkMemo[id] = !!d.v[id]; else delete ytOkMemo[id]; }); })
        .catch(function () { need.forEach(function (id) { delete ytOkMemo[id]; }); });
      need.forEach(function (id) { ytOkMemo[id] = p; });
      waits.push(p);
    }
    return Promise.all(waits);
  }
  function ytToLink(el) {
    var a = document.createElement('a');
    a.className = 'yt-lite yt-ext';
    a.href = 'https://www.youtube.com/watch?v=' + el.dataset.id;
    a.target = '_blank'; a.rel = 'noopener';
    a.title = 'PBersに登録されたチャンネル以外の動画は、YouTubeで見てください';
    a.style.backgroundImage = el.style.backgroundImage;
    a.innerHTML = '<span class="yt-ext-l">YouTubeで開く</span>';
    el.replaceWith(a);
  }
  function ytPlay(el) {
    var f = document.createElement('iframe');
    f.className = 'yt-frame';
    f.src = 'https://www.youtube-nocookie.com/embed/' + el.dataset.id + '?autoplay=1';
    f.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    f.setAttribute('allowfullscreen', '');
    el.replaceWith(f);
  }
  function wireYtEmbeds(host) {
    var els = [].slice.call(host.querySelectorAll('div.yt-lite'));
    if (!els.length) return;
    var settle = function () { els.forEach(function (el) { if (el.isConnected && ytOkMemo[el.dataset.id] === false) ytToLink(el); }); };
    ytCheck(els.map(function (el) { return el.dataset.id; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).slice(0, 40)).then(settle);
    els.forEach(function (el) {
      el.addEventListener('click', function () {
        var id = el.dataset.id;
        ytCheck([id]).then(function () {
          if (!el.isConnected) return;
          if (ytOkMemo[id] === true) ytPlay(el);
          else { ytToLink(el); window.open('https://www.youtube.com/watch?v=' + id, '_blank', 'noopener'); }
        });
      });
    });
  }
  // Discord風: サムネ+再生ボタン。クリックで初めてiframe読込(=軽い) / nocookieでプライバシー配慮
  function ytEmbeds(body) {
    var ids = ytIds(String(body || '')); if (!ids.length) return '';
    return '<div class="yt-embeds">' + ids.map(function (id) {
      return '<div class="yt-lite" data-id="' + id + '" style="background-image:url(https://i.ytimg.com/vi/' + id + '/hqdefault.jpg)">' +
        '<button type="button" class="yt-play" aria-label="再生"></button></div>';
    }).join('') + '</div>';
  }
  // 掲示板にアップロードされた画像(R2)。配信元はカスタムドメインかWorker。名前は推測不能な16文字
  var OWN_IMG_RE = /https:\/\/(?:img\.pbers\.com\/b|pbers-cron\.myray0629\.workers\.dev\/api\/board\/img)\/[A-Za-z0-9_-]{16}\.(?:webp|png|jpg|gif)/g;
  function ownImgUrls(text) {
    var out = [], seen = {};
    (String(text || '').match(OWN_IMG_RE) || []).forEach(function (u) { if (!seen[u] && out.length < 4) { seen[u] = 1; out.push(u); } });
    return out;
  }
  function stripOwnImgs(text) {   // 添付画像のURLは本文に出さない(画像として下に出る)
    return String(text || '').replace(OWN_IMG_RE, '').replace(/\|\|\s*\|\|/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // 本文中の imgur 画像URL(最大4件)を直リンクに正規化。信頼できる imgur のみ許可。
  function imgurUrls(text) {
    var re = /https?:\/\/(?:i\.)?imgur\.com\/(?!a\/|gallery\/|t\/|user\/)([A-Za-z0-9]{5,12})(\.(?:jpe?g|png|gif|gifv|webp))?/gi;
    var out = [], seen = {}, m;
    while ((m = re.exec(String(text || ''))) && out.length < 4) {
      var id = m[1]; if (seen[id]) continue; seen[id] = 1;
      var ext = (m[2] || '.jpg').toLowerCase().replace('.jpeg', '.jpg').replace('.gifv', '.gif');
      out.push('https://i.imgur.com/' + id + ext);
    }
    return out;
  }
  // Discord風: imgur画像をインライン表示(遅延読込・高さ制限、クリックで原寸を新規タブ)。
  function imgEmbeds(body) {
    var pl = mdPlain(body), own = ownImgUrls(body), us = own.concat(imgurUrls(pl)).slice(0, 4); if (!us.length) return '';
    return '<div class="img-embeds">' + us.map(function (u) {
      var mine = own.indexOf(u) !== -1, hid = pl.indexOf(u) === -1;   // ||画像URL|| はぼかして出す
      return '<span class="img-wrap"><a class="img-embed' + (hid ? ' md-sp md-spi' : '') + '" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' +
        '<img loading="lazy" src="' + esc(u) + '" alt="" onerror="this.closest(\'.img-wrap\').style.display=\'none\'"></a>' +
        (mine && boardKey ? '<button type="button" class="bmod img-del" data-url="' + esc(u) + '">画像削除</button>' : '') + '</span>';
    }).join('') + '</div>';
  }
  // ---- 画像の添付(Cloudflare R2 へ直接アップロード) ----
  // ブラウザで描き直してから送る: EXIF(撮影場所など)が消え、長辺2048pxに縮む。GIFはアニメを残すためそのまま
  var IMG_SIDE = 2048, IMG_LIMIT = 4 * 1024 * 1024, IMG_PER_POST = 4;
  function imgCanvasBlob(c, type, q) {
    return new Promise(function (ok) { c.toBlob(function (b) { ok(b); }, type, q); });
  }
  function imgDecode(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); }).catch(function () { return imgDecodeTag(file); });
    }
    return imgDecodeTag(file);
  }
  function imgDecodeTag(file) {
    return new Promise(function (ok, ng) {
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function () { ok(im); setTimeout(function () { URL.revokeObjectURL(u); }, 0); };
      im.onerror = function () { URL.revokeObjectURL(u); ng('img_decode'); };
      im.src = u;
    });
  }
  function prepImage(file) {
    if (file.type === 'image/gif') return file.size <= IMG_LIMIT ? Promise.resolve(file) : Promise.reject('img_big');
    return imgDecode(file).then(function (bm) {
      var w = bm.width || bm.naturalWidth, h = bm.height || bm.naturalHeight;
      if (!w || !h) throw 'img_decode';
      var k = Math.min(1, IMG_SIDE / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
      var x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(bm, 0, 0, c.width, c.height);
      if (bm.close) bm.close();
      // PNG(絵・ドット絵が多い)は劣化させない。重い時だけ WebP に
      var first = file.type === 'image/png' ? imgCanvasBlob(c, 'image/png') : Promise.resolve(null);
      return first.then(function (b) {
        if (b && b.size <= 1.5 * 1024 * 1024) return b;
        return imgCanvasBlob(c, 'image/webp', 0.88).then(function (b2) {
          if (b2 && b2.type === 'image/webp' && b2.size <= IMG_LIMIT) return b2;
          var j = document.createElement('canvas'); j.width = c.width; j.height = c.height;   // WebP非対応ブラウザ: 白背景でJPEG
          var jx = j.getContext('2d'); jx.fillStyle = '#fff'; jx.fillRect(0, 0, j.width, j.height); jx.drawImage(c, 0, 0);
          return imgCanvasBlob(j, 'image/jpeg', 0.86);
        });
      });
    }).then(function (b) {
      if (!b) throw 'img_decode';
      if (b.size > IMG_LIMIT) throw 'img_big';
      return b;
    });
  }
  // 投稿欄に添付ボタン・サムネ列を付ける。貼り付け(Ctrl+V)・ドラッグ&ドロップでも追加できる
  // init: 編集の時、すでに付いている画像のURL
  function attachMount(form, ta, msgEl, init) {
    var items = (init || []).map(function (u) { return { prev: u, url: u }; });
    var api = {
      urls: function () { return items.filter(function (it) { return it.url; }).map(function (it) { return it.url; }); },
      busy: function () { return items.some(function (it) { return !it.url && !it.err; }); },
      clear: function () { items = []; draw(); }
    };
    if (!boardImgOn) return api;
    var box = document.createElement('div'); box.className = 'bf-att';
    box.innerHTML = '<div class="bf-att-list"></div>' +
      '<div class="bf-att-row"><button type="button" class="bf-att-btn">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M19 5v14H5V5h14m0-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm-4.86 8.86-3 3.87L9 13.14 6 17h12l-3.86-5.14Z"/></svg>' +
        '<span>画像を添付</span></button>' +
      '<span class="bf-att-note">' + IMG_PER_POST + '枚まで・貼り付けやドラッグでもOK</span>' +
      '<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden></div>';
    ta.insertAdjacentElement('afterend', box);
    var list = box.querySelector('.bf-att-list'), inp = box.querySelector('input'), btn = box.querySelector('.bf-att-btn');
    function draw() {
      list.innerHTML = items.map(function (it, i) {
        return '<span class="bf-att-it' + (it.url ? '' : it.err ? ' err' : ' up') + '">' +
          '<img src="' + it.prev + '" alt="">' +
          (it.url || it.err ? '' : '<span class="bf-att-sp" aria-label="アップロード中"></span>') +
          '<button type="button" class="bf-att-x" data-i="' + i + '" aria-label="この画像を外す">×</button></span>';
      }).join('');
      list.hidden = !items.length;
      btn.disabled = items.length >= IMG_PER_POST;
    }
    function add(files) {
      files = [].slice.call(files || []).filter(function (f) { return /^image\//.test(f.type); });
      if (!files.length) return;
      var room = IMG_PER_POST - items.length;
      if (files.length > room) { msgEl.textContent = '画像は1回の書き込みに' + IMG_PER_POST + '枚までです'; files = files.slice(0, Math.max(0, room)); }
      files.forEach(function (f) {
        var it = { prev: URL.createObjectURL(f) };
        items.push(it); draw();
        prepImage(f).then(function (blob) {
          return fetch(boardApi('/upload'), { method: 'POST', headers: boardHeaders({ 'Content-Type': blob.type }), body: blob })
            .then(function (r) { return r.json(); });
        }).then(function (d) {
          if (d && d.ok && d.url) { it.url = d.url; }
          else { it.err = 1; msgEl.textContent = boardErr(d && d.error); }
          draw();
        }).catch(function (e) {
          it.err = 1; msgEl.textContent = typeof e === 'string' ? boardErr(e) : '画像の送信に失敗しました'; draw();
        });
      });
    }
    btn.addEventListener('click', function () { inp.click(); });
    inp.addEventListener('change', function () { add(inp.files); inp.value = ''; });
    list.addEventListener('click', function (e) {
      var x = e.target.closest('.bf-att-x'); if (!x) return;
      var it = items.splice(+x.dataset.i, 1)[0];
      if (it) URL.revokeObjectURL(it.prev);
      draw();
    });
    ta.addEventListener('paste', function (e) {
      var fs = e.clipboardData && e.clipboardData.files;
      if (fs && fs.length) { e.preventDefault(); add(fs); }
    });
    form.addEventListener('dragover', function (e) {
      if (e.dataTransfer && [].indexOf.call(e.dataTransfer.types || [], 'Files') !== -1) { e.preventDefault(); form.classList.add('bf-drop'); }
    });
    form.addEventListener('dragleave', function (e) { if (!form.contains(e.relatedTarget)) form.classList.remove('bf-drop'); });
    form.addEventListener('drop', function (e) {
      form.classList.remove('bf-drop');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); add(e.dataTransfer.files); }
    });
    draw();
    return api;
  }
  // 本文と添付画像URLをまとめる。戻り値 null は長すぎ
  function withAttach(body, att) {
    var us = att.urls(); if (!us.length) return body;
    var out = (body ? body + '\n' : '') + us.join('\n');
    return out.length > 2000 ? null : out;
  }
  // 編集用: 本文の最後に並んだ添付画像のURLを、文と分ける(withAttach の逆)
  function splitAttach(body) {
    var ls = String(body || '').split('\n'), us = [];
    while (boardImgOn && ls.length && us.length < IMG_PER_POST && (ls[ls.length - 1].match(OWN_IMG_RE) || [])[0] === ls[ls.length - 1]) us.unshift(ls.pop());
    return { text: ls.join('\n'), urls: us };
  }
  // imgurアルバム(/a/・/gallery/)の代表画像(1枚目)。CORSで直接取れないのでWorkerに解決させ、後で埋める。
  function imgurAlbumIds(text) {
    var re = /https?:\/\/(?:m\.|www\.)?imgur\.com\/(?:a|gallery)\/([A-Za-z0-9]{4,12})/gi, out = [], seen = {}, m;
    while ((m = re.exec(String(text || ''))) && out.length < 3) { if (!seen[m[1]]) { seen[m[1]] = 1; out.push(m[1]); } }
    return out;
  }
  function imgAlbumEmbeds(body) {
    var ids = imgurAlbumIds(body); if (!ids.length) return '';
    return '<div class="img-embeds">' + ids.map(function (id) {
      return '<a class="img-embed" href="https://imgur.com/a/' + esc(id) + '" target="_blank" rel="noopener noreferrer" data-imgalb="' + esc(id) + '" hidden>' +
        '<img loading="lazy" alt=""></a>';
    }).join('') + '</div>';
  }
  function resolveImgAlbums(scope) {   // 描画後にアルバムの代表画像を取得して埋める
    scope.querySelectorAll('[data-imgalb]').forEach(function (el) {
      var id = el.dataset.imgalb;
      fetch(boardApi('/imgur') + '?a=' + encodeURIComponent(id)).then(function (r) { return r.json(); }).then(function (d) {
        if (d && d.img) {
          var img = el.querySelector('img');
          img.onerror = function () { el.hidden = true; };
          img.src = d.img; el.hidden = false;
        }
      }).catch(function () {});
    });
  }
  function pollRemain(closes) {   // 残り時間の短い表記
    var ms = closes - Date.now(); if (ms <= 0) return '';
    var d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000);
    if (d >= 1) return 'あと' + d + '日' + (h ? h + '時間' : '');
    if (h >= 1) return 'あと' + h + '時間';
    return 'まもなく終了';
  }
  // 表(スプレッドシート風)の固定16色パレット。保存されるのはこの配列のindex(0-15)のみ。描画時に背景色へ使う。
  var SHEET_PALETTE = ['#ef4444','#f97316','#f59e0b','#eab308','#84cc16','#22c55e','#10b981','#14b8a6','#06b6d4','#3b82f6','#6366f1','#8b5cf6','#a855f7','#ec4899','#78716c','#1f2937'];
  function sheetHtml(sheet) {
    if (!sheet || !sheet.grid || !sheet.grid.length) return '';
    var rows = sheet.grid.map(function (row) {
      return '<tr>' + (row || []).map(function (cell) {
        var ci = (cell && typeof cell.c === 'number') ? cell.c : -1;   // 色はindexのみ。パレット外は無色(=CSSインジェクション不可)
        var bg = (ci >= 0 && ci < SHEET_PALETTE.length) ? ' style="background:' + SHEET_PALETTE[ci] + '55"' : '';
        return '<td' + bg + '>' + esc((cell && cell.v) || '') + '</td>';   // セル文字はエスケープ
      }).join('') + '</tr>';
    }).join('');
    return '<div class="sheet-wrap"><table class="sheet">' + rows + '</table></div>';
  }
  // アンケート表示。canVote時は選択UI+投票ボタン、そうでなければ結果バー。合計投票数は常に表示。
  function pollHtml(poll) {
    if (!poll) return '';
    var opts = poll.options || [], total = poll.votes || 0;
    var canVote = !poll.voted && !poll.closed, showRes = poll.counts != null;
    var rows = opts.map(function (o, i) {
      var mine = poll.myChoices && poll.myChoices.indexOf(i) !== -1;
      var c = showRes ? ((poll.counts && poll.counts[i]) || 0) : 0;
      var pct = (showRes && total > 0) ? Math.round(c / total * 100) : 0;
      if (canVote) {
        return '<label class="poll-opt"><input type="' + (poll.multi ? 'checkbox' : 'radio') + '" name="poll-c" value="' + i + '">' +
          '<span class="poll-opt-t">' + esc(o) + '</span>' +
          (showRes ? '<span class="poll-opt-n num">' + c + '票 ' + pct + '%</span>' : '') + '</label>';
      }
      return '<div class="poll-res' + (mine ? ' mine' : '') + '">' +
        '<div class="poll-res-top"><span class="poll-opt-t">' + esc(o) + (mine ? ' ✓' : '') + '</span>' +
        '<span class="poll-res-n num">' + c + '票 (' + pct + '%)</span></div>' +
        '<div class="poll-bar"><span style="clip-path:inset(0 ' + (100 - Math.max(pct, 1)) + '% 0 0 round 999px)"></span></div></div>';
    }).join('');
    var status = poll.closed ? '終了しました' : pollRemain(poll.closes);
    var foot = '<div class="poll-foot">' +
      (canVote ? '<button type="button" class="poll-vote" id="poll-vote">投票する</button>'
               : '<span class="poll-done">' + (poll.voted ? '✓ 投票済み' : '') + '</span>') +
      '<span class="poll-total num">計 ' + total + '票' + (status ? ' ・ ' + status : '') + '</span></div>';
    var note = (canVote && !showRes) ? '<div class="poll-note">投票すると結果が表示されます' + (poll.multi ? '（複数選択可）' : '') + '</div>'
             : (canVote && poll.multi ? '<div class="poll-note">複数選択できます</div>' : '');
    return '<div class="poll" id="poll" data-multi="' + (poll.multi ? 1 : 0) + '">' +
      '<div class="poll-q">📊 ' + esc(poll.question) + '</div>' +
      '<div class="poll-opts">' + rows + '</div>' + note + foot + '</div>';
  }
  var thPost = {}, thShut = false, thLocked = false;   // 開いているスレのレス(編集で元の文が要る)と、書き込めるかどうか
  function postHtml(id, p, shut) {   // レス1件
    thPost[p.no] = p;
    var del = !p.body;                                   // 本文が空=削除済み
    var canDel = !del && !!delKeyOf(id, p.no);           // 自分の投稿(削除キーを持っている)なら削除可
    return '<div class="post' + (p.hidden ? ' bc-off' : '') + (p.admin == 1 ? ' post-adm' : p.admin == 2 ? ' post-pber' : '') + (del ? ' post-del' : '') + '" id="post-' + p.no + '">' +
      '<div class="post-head"><span class="post-no num">' + p.no + '</span>' +
        '<span class="post-name">' + nameHtml(p.name) + '</span>' +
        (p.admin == 1 ? '<span class="post-badge">★管理人</span>' : p.admin == 2 ? OFFI_BADGE : '') +
        (p.uid ? '<span class="post-id num">ID:' + esc(p.uid) + '</span>' : '') +
        '<span class="post-time num">' + bWhen(p.created) + '</span>' +
        (p.edited && !del ? '<button type="button" class="post-edited" data-no="' + p.no + '" aria-expanded="false" title="最後の編集 ' + bWhen(p.edited) + '・押すと前の文が見られます">編集済み</button>' : '') +
        '<span class="post-acts">' +
        (del || shut ? '' : '<button type="button" class="post-re" data-no="' + p.no + '">返信</button>') +
        (boardReportOn && !boardKey && !del && p.admin != 1
          ? (isReported(id, p.no) ? '<button type="button" class="post-rep" disabled>通報済み</button>'
                                  : '<button type="button" class="post-rep" data-no="' + p.no + '" title="運営に通報">通報</button>') : '') +
        (canDel && (!thLocked || boardKey) ? '<button type="button" class="post-ed-btn" data-no="' + p.no + '">編集</button>' : '') +
        (canDel ? '<button type="button" class="post-del-btn" data-no="' + p.no + '">削除</button>' : '') +
        (boardKey ? '<button type="button" class="bc-hide" data-k="post" data-t="' + id + '" data-no="' + p.no + '" data-h="' + (p.hidden ? 0 : 1) + '">' + (p.hidden ? '表示' : '非表示') + '</button>' : '') +
        (boardKey ? '<button type="button" class="bmod bc-del" data-t="' + id + '" data-no="' + p.no + '">完全削除</button>' +
          (p.uid ? '<button type="button" class="bmod bc-purge" data-uid="' + esc(p.uid) + '">ID一括</button><button type="button" class="bmod bc-ban" data-uid="' + esc(p.uid) + '">ban</button>' : '') : '') +
      '</span></div>' +
      (del ? '<div class="post-body post-del-body">削除されました</div>'
           : (stripOwnImgs(p.body) ? '<div class="post-body">' + mdHtml(stripOwnImgs(p.body)) + '</div>' : '') +
             ytEmbeds(mdPlain(p.body)) + imgEmbeds(p.body) + imgAlbumEmbeds(mdPlain(p.body)) + postMentions(mdPlain(p.body))) +
    '</div>';
  }
  // 自分のレスを編集する欄。レスの中身と入れ替えて出す
  function openEditForm(host, id, no) {
    var post = document.getElementById('post-' + no), p = thPost[no]; if (!post || !p || post.querySelector('.ed-form')) return;
    var parts = splitAttach(p.body), f = document.createElement('form'); f.className = 'rp-form ed-form'; f.autocomplete = 'off';
    f.innerHTML = '<textarea class="bf-in bf-body ed-ta" maxlength="2000" aria-label="レスを編集"></textarea>' +
      '<div class="rp-acts"><span class="bf-msg" role="status"></span><button type="button" class="rp-cancel">やめる</button><button type="submit" class="bf-send rp-send">保存する</button></div>' +
      '<div class="rp-hint">前の文は「編集済み」を押すと誰でも見られます。見られたくないことを書いた時は、編集ではなく「削除」してください（履歴も消えます）。</div>';
    var ta = f.querySelector('.ed-ta'), msg = f.querySelector('.bf-msg'), send = f.querySelector('.rp-send');
    ta.value = parts.text; post.appendChild(f); post.classList.add('post-editing');
    var att = attachMount(f, ta, msg, parts.urls);
    function fit() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 420) + 'px'; }
    ta.addEventListener('input', fit); fit(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    function close() { f.remove(); post.classList.remove('post-editing'); }
    f.querySelector('.rp-cancel').addEventListener('click', close);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (att.busy()) { msg.textContent = '画像をアップロード中です。少し待ってね'; return; }
      var body = withAttach(ta.value.trim(), att);
      if (body === null) { msg.textContent = boardErr('too_long'); return; }
      if (!body) { msg.textContent = '本文を空にはできません。消す時は「削除」を押してください'; return; }
      if (body === p.body) { close(); return; }
      send.disabled = true; msg.textContent = '保存中…';
      fetch(boardApi('/edit'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ thread: id, no: no, body: body, token: delKeyOf(id, no) }) })
        .then(function (r) { return r.json(); }).then(function (d) {
          if (!d.ok) { send.disabled = false; msg.textContent = d.error === 'too_fast' ? '続けて編集する時は、10秒ほどあけてください' : boardErr(d.error); return; }
          p.body = d.body; if (d.edited) p.edited = d.edited;
          var t = document.createElement('div'); t.innerHTML = postHtml(id, p, thShut);   // このレスだけ描き直す(見ている位置は動かない)
          resolveImgAlbums(t); wirePosts(t, host, id); post.replaceWith(t.firstChild);
        }).catch(function () { send.disabled = false; msg.textContent = '通信に失敗しました'; });
    });
  }
  // 「編集済み」を押すと、前の文を新しい順に出す。もう一度押すと閉じる
  function toggleHistory(host, id, no, b) {
    var post = b.closest('.post'), old = post.querySelector('.post-hist');
    if (old) { old.remove(); b.setAttribute('aria-expanded', 'false'); return; }
    var box = document.createElement('div'); box.className = 'post-hist'; box.innerHTML = '<div class="post-hist-t">履歴を読み込み中…</div>';
    post.appendChild(box); b.setAttribute('aria-expanded', 'true');
    fetch(boardApi('/edits') + '?thread=' + id + '&no=' + no, { headers: boardHeaders(), cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      if (d.error) { box.innerHTML = '<div class="post-hist-t">' + esc(boardErr(d.error)) + '</div>'; return; }
      var vs = d.versions || [];
      box.innerHTML = '<div class="post-hist-h">編集前の文</div>' + vs.map(function (v, i) {
        return '<div class="post-hist-i"><div class="post-hist-t">' + (i ? i + '回目の編集' : '最初の文') + ' <span class="num">' + bWhen(v.at) + '</span></div>' +
          (stripOwnImgs(v.body) ? '<div class="post-body">' + mdHtml(stripOwnImgs(v.body)) + '</div>' : '') + imgEmbeds(v.body) + '</div>';
      }).reverse().join('');
      wirePosts(box, host, id);
    }).catch(function () { box.innerHTML = '<div class="post-hist-t">履歴を読み込めませんでした。もう一度押してください</div>'; });
  }
  function fullHtml(next) {
    return '<div class="th-locked th-full" id="th-full">' +
      '<span><b>このスレは1000レスに達しました</b>これ以上は書き込めません。続きは次スレでどうぞ。</span>' +
      (next ? '<a class="th-next" href="' + pathOf('board') + '?t=' + next + '" data-id="' + next + '">次スレへ →</a>'
            : '<span class="th-next-wait">次スレを準備中です。少ししてから開き直してください</span>') + '</div>';
  }
  function wireNext(scope) {   // 次スレへ(ページ遷移せず掲示板内で開く)
    scope.querySelectorAll('.th-next').forEach(function (a) {
      a.addEventListener('click', function (e) { e.preventDefault(); boardThreadJump = true; boardGo(+a.dataset.id); });
    });
  }
  // レスの中のボタン・埋め込みを動かす。スレを開いた時は全体、自動更新では足したレスだけに使う
  function wirePosts(scope, host, id) {
    if (boardKey) { var redo = function () { renderThread(host, id, true); }; wireHide(scope, redo); wireAdminMod(scope, redo); }
    scope.querySelectorAll('.img-del').forEach(function (b) {   // 管理者: アップロード画像だけ消す(レスは残る)
      b.addEventListener('click', function () {
        if (!confirm('この画像をサーバーから削除しますか？（取り消せません）')) return;
        b.disabled = true;
        fetch(boardApi('/img/delete'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ url: b.dataset.url }) })
          .then(function (r) { return r.json(); }).then(function (r) {
            if (r.ok) b.closest('.img-wrap').remove(); else { b.disabled = false; alert(boardErr(r.error)); }
          }).catch(function () { b.disabled = false; alert('通信に失敗しました'); });
      });
    });
    scope.querySelectorAll('.anchor').forEach(function (a) {
      a.addEventListener('click', function () { jumpToPost(a.dataset.no); });
    });
    scope.querySelectorAll('.post-re').forEach(function (b) {   // 「返信」で >>N を返信欄に挿入
      b.addEventListener('click', function () {
        var rb = document.getElementById('rp-body'), cur = rb.value;
        rb.value = (cur && !/\n$/.test(cur) ? cur + '\n' : cur) + '>>' + b.dataset.no + '\n';
        document.getElementById('bt-reply').scrollIntoView({ block: 'center' });
        rb.focus();
      });
    });
    scope.querySelectorAll('.post-rep[data-no]').forEach(function (b) {   // 通報フォームを開く
      b.addEventListener('click', function () { openReportForm(b.closest('.post'), id, +b.dataset.no, b); });
    });
    scope.querySelectorAll('.post-ed-btn').forEach(function (b) { b.addEventListener('click', function () { openEditForm(host, id, +b.dataset.no); }); });
    scope.querySelectorAll('.post-edited').forEach(function (b) { b.addEventListener('click', function () { toggleHistory(host, id, +b.dataset.no, b); }); });
    scope.querySelectorAll('.post-del-btn').forEach(function (b) {   // 自分のレスの本文を削除(番号は残る)
      b.addEventListener('click', function () {
        var no = +b.dataset.no, token = delKeyOf(id, no);
        if (!token) return;
        if (!confirm('このレスの本文を削除しますか？（レス番号は残り、「削除されました」と表示されます。取り消せません）')) return;
        b.disabled = true;
        fetch(boardApi('/delete'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ thread: id, no: no, token: token }) })
          .then(function (r) { return r.json(); }).then(function (dd) {
            if (dd.ok) renderThread(host, id, true); else { b.disabled = false; alert(boardErr(dd.error)); }
          }).catch(function () { b.disabled = false; alert('通信に失敗しました'); });
      });
    });
    wireYtEmbeds(scope);
  }
  /* ---- スレの自動更新: 開いている間、新しいレスだけを取って下に足す ----
   * 次に聞くまでの秒数はサーバーが決める(盛り上がっているスレは短く)。別のタブを見ている間と、しばらく操作がない時は止める。 */
  var LIVE_IDLE = 15 * 60e3, liveOff = null;
  function liveEnd() { if (liveOff) { liveOff(); liveOff = null; } }
  function liveStart(host, id, lastNo, shut, onSeen) {
    liveEnd();
    var box = host.querySelector('.posts'), form = document.getElementById('bt-reply'), pill = document.getElementById('th-pill');
    if (!box || !pill) return;
    var timer = 0, wait = 10, at = Date.now(), busy = false, dead = false, act = Date.now(), firstNew = null, unseen = 0, n = lastNo, lastEl = null, wasBelow = false, raf = 0;
    var EV = ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'keydown'];   // scroll は自動で動かした時も出るので数えない
    function alive() { return !dead && box.isConnected && boardThreadId === id && isBoardV(currentView); }
    function paused() { return document.hidden || Date.now() - act > LIVE_IDLE; }
    function arm(sec) { clearTimeout(timer); timer = 0; if (!dead) timer = setTimeout(tick, sec * 1000 * (0.95 + Math.random() * 0.1)); }
    function tick() {
      timer = 0;
      if (!alive()) { liveEnd(); return; }
      if (busy || paused()) return;   // 止まっている間は予約もしない(戻った時に wake が動かす)
      busy = true; at = Date.now();
      fetch(boardApi('/new') + '?id=' + id + '&after=' + lastNo, { headers: boardHeaders(), cache: 'no-store' })
        .then(function (r) { return r.json(); }).then(function (d) {
          busy = false; if (!alive()) return;
          if (d.error) { if (d.error === 'not_found') liveEnd(); else arm(120); return; }
          if (d.posts && d.posts.length) add(d.posts, d.n);
          if (d.full) { finish(d.next); return; }
          wait = Math.max(2, +d.wait || 60); arm(wait);
        }).catch(function () { busy = false; arm(120); });
    }
    function wake() {   // タブに戻った・また触り始めた: 間が空いていればすぐ聞く
      if (dead || busy || timer || document.hidden) return;
      arm(Math.max(0.2, wait - (Date.now() - at) / 1000));
    }
    function vis() { if (!document.hidden) { act = Date.now(); wake(); onScroll(); } }
    function touch() { var slept = Date.now() - act > LIVE_IDLE; act = Date.now(); if (slept) wake(); }
    // 中身を足しても、見ている場所・書いている返信欄が動かないようにする。
    // 最後のレスが見えている人には新しいレスがそのまま出て、途中を読んでいる人には「新着○件」を出す
    function add(list, total) {
      list = list.filter(function (p) { return p.no > lastNo; }); if (!list.length) return;
      n = Math.max(total || 0, list[list.length - 1].no);
      var tmp = document.createElement('div');
      tmp.innerHTML = list.map(function (p) { return postHtml(id, p, shut); }).join('');
      resolveImgAlbums(tmp); wirePosts(tmp, host, id);
      var els = [].slice.call(tmp.children), vh = window.innerHeight;
      var bottom = box.getBoundingClientRect().bottom, ta = document.getElementById('rp-body');
      var typing = form && !form.hidden && (form.contains(document.activeElement) || (ta && ta.value.trim()));
      var root = document.documentElement; root.style.overflowAnchor = 'none';
      els.forEach(function (el) { el.classList.add('post-hl'); box.appendChild(el); });
      var grew = box.getBoundingClientRect().bottom - bottom;
      if (bottom < vh && (typing || grew < vh * 0.6)) window.scrollBy({ top: grew, behavior: 'instant' });
      requestAnimationFrame(function () { root.style.overflowAnchor = ''; });
      lastNo = list[list.length - 1].no; unseen += list.length;
      if (!firstNew) { firstNew = els[0]; wasBelow = false; }
      lastEl = els[els.length - 1]; look();
    }
    // 新着の頭が見えたら「新着」を消し、最後まで見たら既読にする(スクロールのたびに1フレーム1回だけ見る)
    function look() {
      raf = 0; if (dead && !firstNew) return;
      var vh = window.innerHeight, r = firstNew && firstNew.getBoundingClientRect();
      if (r) {
        var below = r.top > vh - 40, above = r.bottom < 60;
        if ((!below && !above) || (above && wasBelow)) { firstNew = null; unseen = 0; pill.hidden = true; }
        else { wasBelow = below; pill.hidden = false; pill.textContent = (below ? '↓' : '↑') + ' 新着 ' + unseen + '件'; }
      }
      if (lastEl && !firstNew && !document.hidden && lastEl.getBoundingClientRect().top < vh - 40) { lastEl = null; onSeen(lastNo, n); }
    }
    function onScroll() { if ((firstNew || lastEl) && !raf) raf = requestAnimationFrame(look); }
    function finish(next) {   // 1000レスに達した: 次スレへの案内を出して終わる
      if (form && !form.hidden && !document.getElementById('th-full')) {
        var t = document.createElement('div'); t.innerHTML = fullHtml(next); wireNext(t);
        box.insertAdjacentElement('afterend', t.firstChild);
        document.getElementById('rp-send').disabled = true;
      }
      var note = document.getElementById('th-live'); if (note) note.hidden = true;
      clearTimeout(timer); dead = true;   // 「新着」ボタンは残す
    }
    function jump() {
      if (!firstNew) return;
      var el = firstNew;
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
      el.classList.remove('post-hl'); void el.offsetWidth; el.classList.add('post-hl');
    }
    pill.addEventListener('click', jump);
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('scroll', onScroll, { passive: true });
    EV.forEach(function (ev) { window.addEventListener(ev, touch, { passive: true }); });
    liveOff = function () {
      dead = true; firstNew = null; clearTimeout(timer);
      document.removeEventListener('visibilitychange', vis); window.removeEventListener('scroll', onScroll);
      EV.forEach(function (ev) { window.removeEventListener(ev, touch); });
    };
    arm(wait);
  }
  // keep: 開いているスレの描き直し(返信・投票・削除の後)。今の画面を残したまま新しい中身に入れ替え、見ている位置を保つ。
  //   true = 同じ位置のまま / 数字 = そのレス(いま書いたレス)を見せる
  function renderThread(host, id, keep) {
    if (!keep) { liveEnd(); host.innerHTML = '<div class="board-empty">読み込み中…</div>'; }
    var back = function () {
      host.querySelectorAll('.th-back').forEach(function (b) { b.addEventListener('click', function () { boardGo(null); }); });
    };
    fetch(boardApi('/thread') + '?id=' + id, { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
      if (keep && (boardThreadId !== id || !isBoardV(currentView))) return;   // 待っている間に別の画面へ移った
      var keepY = window.scrollY; liveEnd();
      if (d.error) { host.innerHTML = '<button class="th-back">← スレ一覧</button><div class="board-empty">' + esc(boardErr(d.error)) + '</div>'; back(); return; }
      var posts = d.posts || [];
      if (d.thread) chanThreadSeen(id, d.thread.posts);   // チャンネルの新着件数から外す
      var jump = boardThreadJump; boardThreadJump = false;   // 一覧/URLから開いた時だけ続きへ移動(返信・投票後の再描画では動かさない)
      var lastNo = posts.length ? posts[posts.length - 1].no : 0;
      var prevNo = jump ? readPosOf(id) : 0;
      var newFrom = (prevNo && lastNo > prevNo) ? prevNo : 0;   // これより後ろが前回以降の新着
      var tSrv = TAGS[tagKey(d.tag)].srv;   // スレのチャンネルが属するサーバーの側で開く(移動後も追従)。共通チャンネルは今の側のまま
      var wantV = tSrv ? SERVERS[tSrv].view : boardView();
      if (wantV !== currentView) boardChan = '';
      if (wantV !== currentView && isBoardV(currentView)) {
        currentView = wantV; markTabs(wantV); boardTitle(); boardHead();
        history.replaceState({ view: wantV }, '', pathOf(wantV) + '?t=' + id);
      }
      if (tagKey(d.tag) === NSFW && !nsfwOk()) {   // 閲覧注意のスレを直接開いた時も先に確認
        host.innerHTML = '<button class="th-back">← スレ一覧</button><div class="th-where">' + chanFull(d.tag) + '</div>' + nsfwGateHTML();
        back(); wireGate(host, function () { renderThread(host, id); }, function () { boardGo(null); });
        return;
      }
      seenThread(id, d.thread.posts);                         // 閲覧=このスレは既読に
      var thPosts = d.thread.posts;
      var shut = (d.locked && !d.admin) || d.full;             // 書き込めないスレ(ロック中・1000レス到達)
      thPost = {}; thShut = shut; thLocked = !!d.locked;        // 1000レスに達したスレでも編集はできる。ロック中はできない
      updateBoardBadge(countNew(boardThreadsCache));          // タブの新着バッジを更新
      var backLbl = esc('#' + TAGS[eChan()].label);
      // 戻るボタンは上に貼り付く(長いスレの下の方からでもチャンネルへ戻れる)。スレ名が隠れたらバーにスレ名を出す
      host.innerHTML = '<div class="th-bar" id="th-bar"><button class="th-back">← ' + backLbl + '</button>' +
          '<span class="th-bar-t">' + esc(d.thread.title) + '</span></div>' +
        '<div class="th-where">' + chanFull(d.tag) + '</div>' +
        '<h3 class="th-h" id="th-h">' + esc(d.thread.title) + '</h3>' +
        '<div class="th-notif-row">' + notifBtnHtml(id) + '</div>' +
        ((boardKey || delKeyOf(id, 1)) ? '<details class="th-tagedit" id="th-tagedit"><summary class="th-tagedit-l">チャンネルを移動（スレ主のみ）</summary>' +   // スレ主=1レス目の削除キー所持者
          SRV_ORDER.map(function (sk) { return { n: SERVERS[sk].name, ks: SERVERS[sk].chans }; }).concat([{ n: '全体', ks: COMMON_CHANS }]).map(function (g) {
            var ks = pickTags(g.ks); if (!ks.length) return '';
            return '<div class="th-tagrow"><span class="th-tagrow-l">' + g.n + '</span>' + ks.map(function (k) {
              return '<button type="button" class="th-tagb' + (tagKey(d.tag) === k ? ' on' : '') + '" data-tag="' + k + '" style="--tc:' + chanColor(k) + '">#' + TAGS[k].label + '</button>';
            }).join('') + '</div>';
          }).join('') +
          '<span class="th-tagedit-msg" id="th-tagedit-msg"></span></details>' : '') +
        (boardKey ? '<div class="bmod-bar"><button type="button" class="bmod bc-lock" data-id="' + id + '" data-l="' + (d.locked ? 0 : 1) + '">' + (d.locked ? 'ロックを解除' : 'スレをロック') + '</button>' +
          '<button type="button" class="bmod bc-delth" data-id="' + id + '">スレを完全削除</button></div>' : '') +
        pollHtml(d.poll) +
        sheetHtml(d.sheet) +
        '<div class="posts">' + posts.map(function (p) {
          var mark = (newFrom && p.no > newFrom) ? '<div class="post-newmark" id="post-newmark"><span>ここから新着 ' + (lastNo - newFrom) + '件</span></div>' : '';
          if (mark) newFrom = 0;   // 区切りは最初の1回だけ
          return mark + postHtml(id, p, shut);
        }).join('') + '</div>' +
        (d.full ? '' : '<p class="th-live" id="th-live">新しいレスは自動で出ます</p>') +
        (d.locked ? '<div class="th-locked" id="th-locked">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2Zm-7-2a2 2 0 0 1 4 0v2h-4V7Zm3 10.7V19h-2v-1.3a2 2 0 1 1 2 0Z"/></svg>' +
          '<span><b>このスレはロックされています</b>運営の判断で新しい書き込みを止めています。読むことはできます。' + (d.admin ? '（管理者は書き込めます）' : '') + '</span></div>' : '') +
        (d.full ? fullHtml(d.next) : '') +
        '<form class="bt-reply" id="bt-reply" autocomplete="off"' + (shut ? ' hidden' : '') + '>' +
          noHateHTML() +
          '<div class="bf-hint" id="rp-hint"></div>' +
          '<input class="bf-in bf-name" id="rp-name" maxlength="90" placeholder="名前（任意）" autocomplete="off" spellcheck="false">' +
          '<textarea class="bf-in bf-body" id="rp-body" maxlength="2000" rows="3" placeholder="返信を書く…"></textarea>' + mdHelpHtml() +
          '<div class="bf-actions"><span class="bf-msg" id="rp-msg"></span>' +
            '<button type="submit" class="bf-send" id="rp-send">返信する</button></div>' +
        '</form>' +
        '<button type="button" class="th-back th-back-end">← ' + backLbl + ' の一覧へ戻る</button>' +
        '<button type="button" class="th-pill" id="th-pill" hidden></button>' +
        '<div class="th-jump"><button type="button" class="th-jb" id="th-jump-up" aria-label="一番上へ" title="一番上へ">▲</button>' +
          '<button type="button" class="th-jb" id="th-jump-dn" aria-label="最新レス・返信へ" title="最新レス・返信へ">▼</button></div>';
      back();
      (function () {   // スレ名(見出し)が画面外に出たら、上のバーにスレ名を出す
        var bar = document.getElementById('th-bar'), h = document.getElementById('th-h');
        if (!bar || !h || !window.IntersectionObserver) return;
        new IntersectionObserver(function (es) { bar.classList.toggle('th-bar-on', !es[0].isIntersecting && es[0].boundingClientRect.top < 0); },
          { rootMargin: '-120px 0px 0px 0px' }).observe(h);
      })();
      (function () {   // レス数が多い時用: 一番上/最新(返信欄)へワンタップで移動
        var ju = document.getElementById('th-jump-up'), jd = document.getElementById('th-jump-dn');
        if (ju) ju.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
        if (jd) jd.addEventListener('click', function () {
          var f = document.getElementById('bt-reply');
          if (f && f.hidden) f = document.getElementById('th-full') || document.getElementById('th-locked');
          if (f) f.scrollIntoView({ behavior: 'smooth', block: 'end' });
          else window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
        });
      })();
      resolveImgAlbums(host);   // imgurアルバムの代表画像を後から埋める
      if (lastNo) saveReadPos(id, Math.max(lastNo, readPosOf(id)));
      if (keep) {
        var mineEl = keep === true ? null : document.getElementById('post-' + keep);
        if (mineEl) { mineEl.scrollIntoView({ block: 'center', behavior: 'instant' }); mineEl.classList.add('post-hl'); }
        else window.scrollTo({ top: keepY, behavior: 'instant' });
      }
      if (jump && prevNo) {   // 前に開いたスレ: 新着があればその頭へ、無ければ最後のレスへ
        var tgt = document.getElementById('post-newmark') || document.getElementById('post-' + Math.min(prevNo, lastNo));
        if (tgt) jumpToRead(host, tgt);
      }
      wirePosts(host, host, id); wireNext(host);
      if (!d.full) liveStart(host, id, lastNo, shut, function (no, total) {   // 足したレスを見た = 読んだ位置と既読を進める
        saveReadPos(id, Math.max(no, readPosOf(id))); seenThread(id, total); chanThreadSeen(id, total); thPosts = Math.max(thPosts, total);
      });
      host.querySelectorAll('.bc-lock').forEach(function (b) {   // 管理者: スレのロック/解除
        b.addEventListener('click', function () {
          var lock = b.dataset.l === '1';
          if (!confirm(lock ? 'このスレをロックしますか？（一般の人は書き込めなくなります。読むことはできます）' : 'ロックを解除しますか？')) return;
          b.disabled = true;
          fetch(boardApi('/lock'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ thread: id, lock: lock }) })
            .then(function (r) { return r.json(); }).then(function (r) {
              if (r.ok) renderThread(host, id, true); else { b.disabled = false; alert(boardErr(r.error)); }
            }).catch(function () { b.disabled = false; alert('通信に失敗しました'); });
        });
      });
      var notifRow = host.querySelector('.th-notif-row');
      if (notifRow) notifRow.addEventListener('click', function (e) {   // このスレの新着通知を付け外し(この端末だけ)
        if (!e.target.closest('.th-notif')) return;
        setNotif(id, !notifOn(id), thPosts);
        notifRow.innerHTML = notifBtnHtml(id);
      });
      var tagEdit = document.getElementById('th-tagedit');
      if (tagEdit) tagEdit.addEventListener('click', function (e) {   // スレのタグ変更(スレ主/管理者)
        var b = e.target.closest('.th-tagb'); if (!b || b.classList.contains('on') || b.disabled) return;
        var msg = document.getElementById('th-tagedit-msg'); msg.textContent = '変更中…';
        tagEdit.querySelectorAll('.th-tagb').forEach(function (x) { x.disabled = true; });
        fetch(boardApi('/tag'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ thread: id, tag: b.dataset.tag, token: delKeyOf(id, 1) }) })
          .then(function (r) { return r.json(); }).then(function (r) {
            if (r.ok) { renderThread(host, id, true); return; }
            msg.textContent = boardErr(r.error);
            tagEdit.querySelectorAll('.th-tagb').forEach(function (x) { x.disabled = false; });
          }).catch(function () { msg.textContent = '通信に失敗しました'; tagEdit.querySelectorAll('.th-tagb').forEach(function (x) { x.disabled = false; }); });
      });
      var voteBtn = document.getElementById('poll-vote');   // アンケート投票
      if (voteBtn) voteBtn.addEventListener('click', function () {
        var checked = [].slice.call(host.querySelectorAll('input[name="poll-c"]:checked')).map(function (i) { return +i.value; });
        if (!checked.length) { voteBtn.textContent = '選択してください'; return; }
        voteBtn.disabled = true; voteBtn.textContent = '送信中…';
        fetch(boardApi('/poll/vote'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ thread: id, choices: checked }) })
          .then(function (r) { return r.json(); }).then(function (d) {
            if (d.ok) { renderThread(host, id, true); }   // 再描画して結果を表示(投票済み状態に)
            else { voteBtn.disabled = false; voteBtn.textContent = '投票する'; alert(boardErr(d.error)); }
          }).catch(function () { voteBtn.disabled = false; voteBtn.textContent = '投票する'; alert('送信に失敗しました'); });
      });
      document.getElementById('rp-name').value = boardName();
      var tsRep = tsMount(document.getElementById('bt-reply'));
      var attRep = attachMount(document.getElementById('bt-reply'), document.getElementById('rp-body'), document.getElementById('rp-msg'));
      document.getElementById('rp-hint').innerHTML = boardHintHtml();
      document.getElementById('bt-reply').addEventListener('submit', function (e) {
        e.preventDefault();
        var body = document.getElementById('rp-body').value.trim();
        var name = tripSafe(document.getElementById('rp-name').value);
        var msg = document.getElementById('rp-msg'), send = document.getElementById('rp-send');
        if (attRep.busy()) { msg.textContent = '画像をアップロード中です。少し待ってね'; return; }
        body = withAttach(body, attRep);
        if (body === null) { msg.textContent = boardErr('too_long'); return; }
        if (!body) { msg.textContent = '本文を入力してください'; return; }
        send.disabled = true; msg.textContent = '送信中…';
        fetch(boardApi('/posts'), { method: 'POST', headers: boardHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ thread: id, name: name, body: body, token: tsRep.get(), pass: tsRep.pass() }) })
          .then(function (r) { return r.json(); }).then(function (d2) {
            send.disabled = false; tsRep.done(d2);
            if (d2.ok) { saveBoardName(name); if (!myThreads()[id]) markMine(id, 0); saveDelKey(id, d2.no, d2.del);
              document.getElementById('rp-body').value = ''; attRep.clear(); msg.textContent = ''; renderThread(host, id, d2.no); }   // 返信したスレも自分のスレとして追跡
            else if (d2.error === 'full') {   // 書いている間に1000に達した: 本文は消さずに次スレへの道を出す(コピーして持っていける)
              msg.textContent = boardErr('full') + ' ';
              if (d2.next) { var nx = document.createElement('a'); nx.href = pathOf('board') + '?t=' + d2.next; nx.textContent = '次スレへ →';
                nx.addEventListener('click', function (e) { e.preventDefault(); boardThreadJump = true; boardGo(d2.next); }); msg.appendChild(nx); }
              send.disabled = true;
            }
            else msg.textContent = boardErr(d2.error);
          }).catch(function () { send.disabled = false; tsRep.done(); msg.textContent = '送信に失敗しました'; });
      });
    }).catch(function () {
      if (keep) return;   // 描き直せなくても今の画面を残す(新しいレスは自動更新で出る)
      host.innerHTML = '<button class="th-back">← スレ一覧</button>' + boardFailHTML(); back();
    });
  }
  // テーマ切替(ブラック標準/ホワイト)。headの先読みスクリプトが初期適用済み、ここは切替と表示更新。
  function currentTheme() { try { return localStorage.getItem('pbers_theme') === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; } }
  function applyTheme(t) { if (t === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme'); }
  function setupTheme() {
    var btn = document.getElementById('theme-tg'); if (!btn) return;
    function refresh() {
      var t = currentTheme();
      btn.textContent = t === 'light' ? '🌙' : '☀';   // 切替先を示すアイコン
      var label = t === 'light' ? 'ブラックモードに切替' : 'ホワイトモードに切替';
      btn.setAttribute('aria-label', label); btn.title = label;
    }
    refresh();
    btn.addEventListener('click', function () {
      var t = currentTheme() === 'light' ? 'dark' : 'light';
      try { localStorage.setItem('pbers_theme', t); } catch (e) {}
      applyTheme(t); refresh();
    });
  }
  function showZatsudanMenu() {}   // 雑談は掲示板の中のサーバー切替に移したので「その他」には出さない
  function setupBoard() {
    if (!VIEWS.board || GBASE !== '/') return;   // 海外版では無効
    if (boardMaint) {   // 整備中: タブは出す(クリックで案内表示)がAPIは一切叩かない
      boardEnabled = true;
      var tb = document.getElementById('tab-board'); if (tb) tb.hidden = false;
      window.addEventListener('popstate', function () { if (isBoardV(currentView) && viewOf() === currentView) renderBoard(); });
      showZatsudanMenu();
      if (isBoardV(viewOf()) && currentView !== viewOf()) switchTab(viewOf(), true);
      return;
    }
    if (!BOARD_API) return;   // API未設定では無効
    try {   // ?boardkey=... で管理解錠。localStorageに保存しURLからは消す
      var q = new URLSearchParams(location.search);
      if (q.get('boardkey')) {
        localStorage.setItem('pbers_board_key', q.get('boardkey'));
        q.delete('boardkey');
        history.replaceState(history.state, '', location.pathname + (q.toString() ? '?' + q.toString() : '') + location.hash);
      }
      boardKey = localStorage.getItem('pbers_board_key') || '';
    } catch (e) { boardKey = ''; }
    var tabBtn = document.getElementById('tab-board');
    boardEnabled = !!boardKey;                          // 管理キー所持なら即有効(同期)
    if (boardEnabled && tabBtn) { tabBtn.hidden = false; showZatsudanMenu(); }
    window.addEventListener('popstate', function () { if (isBoardV(currentView) && viewOf() === currentView) renderBoard(); });
    fetch(boardApi('/config')).then(function (r) { return r.json(); }).then(function (c) {
      boardPublic = !!(c && c.public);
      boardImgOn = !!(c && c.img);
      boardTripOn = !!(c && c.trip);
      boardReportOn = !!(c && c.report);   // Workerが通報に対応している時だけ「通報」ボタンを出す   // Workerがトリップ対応の時だけ「#合言葉」を送る(未対応だと合言葉がそのまま表示されるため)   // Worker に R2(BOARD_IMG) が付いている時だけ画像添付を出す
      boardEnabled = boardPublic || !!boardKey;
      tsLoad();   // 公開・非管理者ならTurnstileスクリプトを読み込む
      if (boardEnabled && tabBtn) { tabBtn.hidden = false; showZatsudanMenu(); }
      renderDashBoard();   // 公開中ならダッシュボードに新着スレッドを表示
      // 自分が関わったスレがあれば、読込時に新着返信を背後でチェックしてタブにバッジを出す
      var myT = myThreads();
      var mineIds = Object.keys(myT).filter(function (k) { return +k > 0 && !myT[k].off; }).slice(-50);   // 自分のスレだけ照会(全件取得しない)
      if (boardEnabled && mineIds.length) {
        fetch(boardApi('/threads') + '?ids=' + mineIds.join(','), { headers: boardHeaders() }).then(function (r) { return r.json(); })
          .then(function (d) { boardThreadsCache = d.threads || []; updateBoardBadge(countNew(boardThreadsCache)); }).catch(function () {});
      }
      if (boardEnabled && isBoardV(viewOf()) && currentView !== viewOf()) switchTab(viewOf(), true);
    }).catch(function () {});
  }

  /* ---- exclude-big filter ---- */
  var fbtn = document.getElementById('filter-big');
  if (fbtn) fbtn.addEventListener('click', function () {
    hideBig = !hideBig;
    fbtn.setAttribute('aria-pressed', hideBig ? 'true' : 'false');
    build();
    replay();
  });

  /* ---- top tabs (dashboard / growth / channels) ---- */
  var VIEWS = {
    dashboard: document.getElementById('view-dashboard'),
    growth:    document.getElementById('view-growth'),
    rising:    document.getElementById('view-rising'),
    news:      document.getElementById('view-news'),
    paper:     document.getElementById('view-paper'),
    race:      document.getElementById('view-race'),
    game:      document.getElementById('view-game'),
    videos:    document.getElementById('view-videos'),
    channels:  document.getElementById('view-channels'),
    board:     document.getElementById('view-board'),
    zatsudan:  document.getElementById('view-board'),   // 雑談 = 掲示板と同じ画面を雑談スレだけで表示
    senkyo:    document.getElementById('view-senkyo'),
    vote:      document.getElementById('view-vote'),
    market:    document.getElementById('view-market'),
    analysis:  document.getElementById('view-analysis')
  };
  var currentView = 'dashboard';
  function pathOf(v) { return v === 'dashboard' ? GBASE : GBASE + v + '/'; }   // dashboard=/ , 他は /growth/ (実体ディレクトリに一致)
  function viewOf() {
    var p = location.pathname;
    if (GBASE !== '/' && p.indexOf(GBASE) === 0) p = p.slice(GBASE.length);   // /global/ を剥がす
    var seg = p.replace(/^\/+|\/+$/g, '');   // '/growth/' -> 'growth'
    if (!seg && location.hash) seg = location.hash.replace(/^#/, '');   // 旧 #growth 形式の共有リンク互換
    if (seg === 'live') seg = 'race';   // 旧名の後方互換
    return VIEWS[seg] ? seg : 'dashboard';
  }
  function markTabs(v) {
    document.querySelectorAll('.tab').forEach(function (x) { x.classList.toggle('on', x.dataset.view === v); });
    var moreBtn = document.getElementById('tab-more-btn');   // 新聞/ニュース/雑談は「その他」内なので親を強調
    if (moreBtn) moreBtn.classList.toggle('on', v === 'news' || v === 'paper' || v === 'vote' || v === 'market' || v === 'analysis');
    var tb = document.getElementById('tab-board'); if (tb && v === 'zatsudan') tb.classList.add('on');   // 雑談サーバーも掲示板の中
  }
  function switchTab(v, noPush) {
    if (v === 'live') v = 'race';   // 旧リンクの後方互換
    if (!VIEWS[v]) v = 'dashboard';
    if (isBoardV(v) && !boardEnabled) v = 'dashboard';   // 非公開かつ管理キー無しは掲示板に入れない
    if (v === 'senkyo' && (!SENKYO_ON || GBASE !== '/')) v = 'dashboard';   // 参院選は日本版だけ
    currentView = v;
    markTabs(v);
    Object.keys(VIEWS).forEach(function (k) { if (VIEWS[k]) VIEWS[k].hidden = (VIEWS[k] !== VIEWS[v]); });   // board と zatsudan は同じ要素
    if (!noPush && location.pathname !== pathOf(v)) history.pushState({ view: v }, '', pathOf(v));   // 実URLに反映(戻る/共有/計測)
    if (window.pbersTrackView) window.pbersTrackView(pathOf(v));   // タブごとの表示回数を計上
    window.scrollTo(0, 0);
    // タブの見た目切替は上で完了。重い描画(SVG生成等)は「描画後」に回してINP(反応速度)を確保。
    // ダブル requestAnimationFrame = タブ強調＋ビュー切替が一度ペイントされた後に実行される。
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      if (currentView !== v) return;   // 連打時は最後に選ばれたタブだけ描画
      if (v === 'dashboard') { replay(); if (metric === 'predict') enterPredictUI(); }
      else if (v === 'growth') { renderTrend(); playGrowth(); }
      else if (v === 'rising') { playRise(); }
      else if (v === 'news') renderNewsFeed();
      else if (v === 'paper') renderPaper();
      else if (v === 'race') { renderBarRace(); renderRace(); }
      else if (v === 'game') renderGame();
      else if (v === 'videos') renderVideos();
      else if (v === 'channels') moveTierInd();
      else if (isBoardV(v)) renderBoard();
      else if (v === 'market' && window.PBERS_PM) {
        // 市場の問いに出てくるチャンネルの今の登録者数と推移(チャンネルIDで引く)
        var pmChan = function (id) {
          var row = ALL.filter(function (r) { return (r.url || '').indexOf(id) >= 0; })[0] || null;
          var ch = row ? GCHAN.filter(function (c) { return c.name === row.name; })[0] : null;
          return row ? { row: row, series: ch ? { days: GDAYS, subs: ch.subs, views: ch.views } : null } : null;
        };
        window.PBERS_PM.mount(document.getElementById('market-body'), BOARD_API, { chan: pmChan, boardKey: boardKey });
      }
      else if (v === 'analysis' && window.PBERS_ANALYSIS) window.PBERS_ANALYSIS.mount(document.getElementById('analysis-body'));
      else if (v === 'vote' && window.PBERS_NINKI) window.PBERS_NINKI.mount(document.getElementById('vote-body'), BOARD_API);
      else if (v === 'senkyo' && window.PBERS_SENKYO) window.PBERS_SENKYO.mount(document.getElementById('senkyo-body'), BOARD_API, GBASE, boardKey);
    }); });
  }
  function setupTabs() {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { switchTab(t.dataset.view); });
    });
    // ダッシュボード内の「詳細を見る →」等、#view へのリンクもタブ遷移に変換
    document.querySelectorAll('a.more-link[href^="#"]').forEach(function (a) {
      var mv = a.getAttribute('href').slice(1);
      if (VIEWS[mv]) a.addEventListener('click', function (e) { e.preventDefault(); switchTab(mv); });
    });
    window.addEventListener('popstate', function () {   // 戻る/進む
      var v = viewOf();
      if (v !== currentView) switchTab(v, true);
    });
    var skBack = document.getElementById('sk-back');
    if (skBack) skBack.addEventListener('click', function (e) { e.preventDefault(); switchTab('board'); });
    var initial = viewOf();   // 直アクセス/旧ハッシュ共有リンクからの復元
    // URLをクリーンなパスに正規化(#growth → /growth)。掲示板の ?t=<id>(スレ直リンク)は保持する
    history.replaceState({ view: initial }, '', pathOf(initial) + (isBoardV(initial) ? location.search : ''));
    if (initial !== 'dashboard') switchTab(initial, true);
  }

  /* ---- news feed (animated: 3D milestone bars + crossing overtakes) ---- */
  var NF_OBS = null;
  var MWORD = { subs: '登録者数', views: '総再生数', videos: '投稿数' };
  var ZMAI_JS = { 2: '二枚抜き', 3: '三枚抜き', 4: '四枚抜き', 5: '五枚抜き', 6: '六枚抜き', 7: '七枚抜き', 8: '八枚抜き', 9: '九枚抜き', 10: '十枚抜き' };
  function zmai(n) { return ZMAI_JS[n] || (n + '枚抜き'); }
  // 二枚抜き・三枚抜き専用の演出: heroが下から最上位へ上昇し、被追越を一気に抜く
  function movHTML(n) {
    var opps = n.opps || [], N = opps.length, rowH = 44, gap = 6;
    var rows = '<div class="mov-row hero" style="--t0:' + (N * rowH) + 'px;--t1:0px;height:' + (rowH - gap) + 'px">' +
      '<img src="' + esc(avSize(n.avatar, 96)) + '" onerror="this.style.visibility=\'hidden\'">' +
      '<span class="rn" style="color:' + n.color + '">' + esc(n.name) + '</span>' +
      '<span class="mov-tag" style="color:' + n.color + '">▲ ' + N + '人抜き</span></div>';
    opps.forEach(function (o, i) {
      rows += '<div class="mov-row" style="--t0:' + (i * rowH) + 'px;--t1:' + ((i + 1) * rowH) + 'px;height:' + (rowH - gap) + 'px">' +
        '<img src="' + esc(avSize(o.avatar, 96)) + '" onerror="this.style.visibility=\'hidden\'">' +
        '<span class="rn">' + esc(o.name) + '</span></div>';
    });
    return '<div class="mov" style="--c:' + n.color + '">' +
      '<div class="mov-top"><span class="mov-badge">' + zmai(N) + '</span>' +
        '<span class="mov-metric">' + MWORD[n.kind] + '</span></div>' +
      '<div class="mov-stack" style="height:' + (rowH * (N + 1) - gap) + 'px">' + rows + '</div>' +
      '<div class="mov-cap"><b style="color:' + n.color + '">' + esc(n.name) + '</b> が ' + N + 'チャンネルを一気に追い越し</div>' +
    '</div>';
  }
  function shade(hex, amt) {
    var h = (hex || '#888888').replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    var r = parseInt(h.substr(0, 2), 16), g = parseInt(h.substr(2, 2), 16), b = parseInt(h.substr(4, 2), 16);
    function f(x) { return Math.max(0, Math.min(255, Math.round(amt >= 0 ? x + (255 - x) * amt : x * (1 + amt)))); }
    return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')';
  }
  function bigNum(kind, v) {
    if (kind === 'subs') return { n: (v / 1e4) + '', u: '万人' };
    if (kind === 'videos') return { n: v + '', u: '本' };
    if (v >= 1e8) return { n: (Math.round(v / 1e8 * 10) / 10) + '', u: '億回' };
    return { n: (v / 1e4) + '', u: '万回' };
  }
  function buildOvChart(el) {
    var W = Math.max(300, el.clientWidth || 620), H = 210, pad = 24, iconR = 24;
    var xL = pad + iconR, xR = W - pad - iconR, yT = pad + iconR, yB = H - pad - iconR;
    var cA = el.dataset.a, cB = el.dataset.b, ai = el.dataset.ai, bi = el.dataset.bi, id = el.dataset.clip;
    function cubic(x0, y0, x1, y1) { var dx = (x1 - x0) * 0.4; return 'M' + x0 + ',' + y0 + ' C' + (x0 + dx) + ',' + y0 + ' ' + (x1 - dx) + ',' + y1 + ' ' + x1 + ',' + y1; }
    var pA = cubic(xL, yB, xR, yT), pB = cubic(xL, yT, xR, yB);
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' +
      '<defs><clipPath id="ca' + id + '"><circle cx="' + xR + '" cy="' + yT + '" r="' + iconR + '"/></clipPath>' +
      '<clipPath id="cb' + id + '"><circle cx="' + xR + '" cy="' + yB + '" r="' + iconR + '"/></clipPath></defs>' +
      '<path class="ov-line" d="' + pB + '" stroke="' + cB + '"/>' +
      '<path class="ov-line" d="' + pA + '" stroke="' + cA + '"/>' +
      '<image href="' + bi + '" x="' + (xR - iconR) + '" y="' + (yB - iconR) + '" width="' + (iconR * 2) + '" height="' + (iconR * 2) + '" clip-path="url(#cb' + id + ')" preserveAspectRatio="xMidYMid slice"/>' +
      '<circle cx="' + xR + '" cy="' + yB + '" r="' + iconR + '" fill="none" stroke="' + cB + '" stroke-width="3"/>' +
      '<image href="' + ai + '" x="' + (xR - iconR) + '" y="' + (yT - iconR) + '" width="' + (iconR * 2) + '" height="' + (iconR * 2) + '" clip-path="url(#ca' + id + ')" preserveAspectRatio="xMidYMid slice"/>' +
      '<circle cx="' + xR + '" cy="' + yT + '" r="' + iconR + '" fill="none" stroke="' + cA + '" stroke-width="3"/>' +
      '</svg>';
    el.querySelectorAll('.ov-line').forEach(function (p) { var L = p.getTotalLength(); p.style.strokeDasharray = L; p.style.strokeDashoffset = L; });
  }
  /* ================= 予想ゲーム(localStorageで完結・自動採点) ================= */
  var GAME_KEY = 'pbers_game_v1', GAME_DAYS = 7, GAME_DMS = GAME_DAYS * 86400000;
  function gLoad() { try { return JSON.parse(localStorage.getItem(GAME_KEY)) || {}; } catch (e) { return {}; } }
  function gSave(s) { try { localStorage.setItem(GAME_KEY, JSON.stringify(s)); } catch (e) {} }
  function gCand(d) { return { id: chId(d), name: d.name, color: d.color, avatar: d.avatar, subs: d.subs || 0, views: d.views || 0 }; }
  function gCurrent(id) { for (var i = 0; i < ALL.length; i++) { if (chId(ALL[i]) === id) return ALL[i]; } return null; }
  var gDraft = null;   // 未確定の問題セット
  function gGenerate() {
    var pool = ALL.filter(genreVisible).filter(function (d) { return d.subs; });
    var bs = pool.slice().sort(function (a, b) { return (b.subs || 0) - (a.subs || 0); });
    var bv = pool.slice().sort(function (a, b) { return (b.views || 0) - (a.views || 0); });
    var q = [];
    q.push({ type: 'grow', metric: 'subs', title: '今後' + GAME_DAYS + '日で「登録者」が一番のびるのは?', candidates: bs.slice(0, 6).map(gCand) });
    q.push({ type: 'grow', metric: 'views', title: '今後' + GAME_DAYS + '日で「総再生数」が一番のびるのは?', candidates: bv.slice(0, 6).map(gCand) });
    var top = bs.slice(0, 15), best = null;   // 接戦の隣接ペアで追い越し問題
    for (var i = 1; i < top.length; i++) {
      var hi = top[i - 1].subs || 0, lo = top[i].subs || 0;
      if (hi > 0) { var gp = (hi - lo) / hi; if (gp > 0 && (!best || gp < best.gp)) best = { gp: gp, a: top[i - 1], b: top[i] }; }
    }
    if (best) q.push({ type: 'overtake', a: gCand(best.a), b: gCand(best.b) });
    return { id: 'c' + Date.now(), questions: q, sel: {} };
  }
  function gGrowLeader(cq) {   // 現在の暫定リーダー(基準値からの増加が最大)
    var win = null, bd = -Infinity;
    cq.candidates.forEach(function (c) {
      var cur = gCurrent(c.id); var now = cur ? (cur[cq.metric] || 0) : c[cq.metric];
      var d = now - (c[cq.metric] || 0); if (d > bd) { bd = d; win = c; }
    });
    return { winner: win, delta: bd };
  }
  function gOverStatus(cq) {   // B が A を上回っているか
    var a = gCurrent(cq.a.id), b = gCurrent(cq.b.id);
    return (b ? b.subs : cq.b.subs) > (a ? a.subs : cq.a.subs);
  }
  function gScore(active) {
    var correct = 0, total = 0, detail = [];
    active.questions.forEach(function (cq, i) {
      total++;
      if (cq.type === 'grow') {
        var L = gGrowLeader(cq); var ok = L.winner && active.sel[i] === L.winner.id;
        if (ok) correct++; detail.push({ i: i, winnerId: L.winner && L.winner.id, ok: ok });
      } else {
        var yes = gOverStatus(cq); var ans = yes ? 'yes' : 'no'; var ok = active.sel[i] === ans;
        if (ok) correct++; detail.push({ i: i, answer: ans, ok: ok });
      }
    });
    return { correct: correct, total: total, detail: detail };
  }
  function gCountdown(ms) {
    var s = Math.max(0, ms - Date.now()); var d = Math.floor(s / 86400000), h = Math.floor((s % 86400000) / 3600000);
    return d > 0 ? (d + '日' + h + '時間') : (h + '時間');
  }
  function gOptHTML(cq, i, selVal, mode) {
    // mode: 'pick'(選択可) / 'lock'(確定表示) / 'result'(採点表示)
    if (cq.type === 'grow') {
      var lead = (mode !== 'pick') ? gGrowLeader(cq) : null;
      return '<div class="gq"><div class="gq-title">' + esc(cq.title) + '</div><div class="gq-opts">' +
        cq.candidates.map(function (c) {
          var on = selVal === c.id;
          var cls = 'gopt' + (on ? ' sel' : '') + (mode === 'result' && lead && lead.winner && lead.winner.id === c.id ? ' win' : '');
          var badge = (mode !== 'pick' && on) ? '<span class="gopt-you">あなた</span>' : '';
          return '<button class="' + cls + '" data-q="' + i + '" data-opt="' + esc(c.id) + '"' + (mode !== 'pick' ? ' disabled' : '') + ' style="--c:' + c.color + '">' +
            badge + '<img src="' + avSize(c.avatar, 96) + '" alt="" onerror="this.style.visibility=\'hidden\'"><span class="nm">' + esc(c.name) + '</span></button>';
        }).join('') + '</div>' +
        (mode === 'lock' && lead && lead.winner ? '<div class="g-prov">暫定トップ: <b style="color:' + lead.winner.color + '">' + esc(lead.winner.name) + '</b>(+' + fmt(Math.max(0, lead.delta)) + (cq.metric === 'subs' ? '人' : '回') + ')</div>' : '') +
        (mode === 'result' && lead && lead.winner ? '<div class="g-prov">正解: <b style="color:' + lead.winner.color + '">' + esc(lead.winner.name) + '</b></div>' : '') +
        '</div>';
    }
    // overtake
    var title = '<b style="color:' + cq.b.color + '">' + esc(cq.b.name) + '</b> は <b style="color:' + cq.a.color + '">' + esc(cq.a.name) + '</b> を' + GAME_DAYS + '日以内に追い越す?';
    var yes = selVal === 'yes', no = selVal === 'no';
    var st = (mode !== 'pick') ? gOverStatus(cq) : null;
    return '<div class="gq"><div class="gq-title">' + title + '</div><div class="gq-yn">' +
      '<button class="gyn' + (yes ? ' sel' : '') + (mode === 'result' && st ? ' win' : '') + '" data-q="' + i + '" data-opt="yes"' + (mode !== 'pick' ? ' disabled' : '') + '>する</button>' +
      '<button class="gyn' + (no ? ' sel' : '') + (mode === 'result' && !st ? ' win' : '') + '" data-q="' + i + '" data-opt="no"' + (mode !== 'pick' ? ' disabled' : '') + '>しない</button>' +
      '</div>' +
      (mode === 'lock' ? '<div class="g-prov">現在: ' + (st ? '追い越し済み' : 'まだ') + '</div>' : '') +
      (mode === 'result' ? '<div class="g-prov">結果: ' + (st ? '追い越した' : '追い越さなかった') + '</div>' : '') +
      '</div>';
  }
  function gStatsBar(st) {
    if (!st || !st.played) return '';
    var rate = Math.round(st.correct / (st.played * 3) * 100);
    return '<div class="g-stats"><span>参加 ' + st.played + '回</span><span>的中率 ' + rate + '%</span><span>連続全問正解 ' + (st.streak || 0) + '</span></div>';
  }
  var gameMode = 'drop';   // 最初は PBドロップ。'cards'(カードバトル) / 'drop'(PBドロップ) / 'predict'(7日予想) / 'quiz'(その場でわかるクイズ)
  // PBドロップ: 落ち物パズル(元は !tool/pb-merge)。重いので選んだときだけ読み込む
  var pbdLoading = null;
  function loadPBDrop() {
    if (window.PBDropGame) return Promise.resolve();
    if (pbdLoading) return pbdLoading;
    function add(src) { return new Promise(function (ok, ng) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = ng; document.head.appendChild(s); }); }
    pbdLoading = add('/assets/pbdrop-render.js?v=270103a').then(function () { return add('/assets/pbdrop.js?v=270103a'); });
    pbdLoading.catch(function () { pbdLoading = null; });
    return pbdLoading;
  }
  // ランキング: Worker の /api/drop/*(drop_ テーブル)。端末ごとの鍵で区別し、名前は登録のたびに上書き
  var DROP_API = BOARD_API ? BOARD_API.replace(/\/api\/board$/, '/api/drop') : '';
  var dropRun = null, dropPeriod = 'day', dropSeq = 0;
  function dropKey() {
    var k = ''; try { k = localStorage.getItem('pbers_drop_key') || ''; } catch (e) {}
    if (/^[0-9a-f]{32}$/.test(k)) return k;
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    k = [].map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    try { localStorage.setItem('pbers_drop_key', k); } catch (e) {}
    return k;
  }
  function dropFetch(path, body) {
    var h = { 'X-Drop-Key': dropKey() };
    if (boardKey) h['X-Board-Key'] = boardKey;
    try { var pk = localStorage.getItem('pbers_pm_key'); if (pk) h['X-PM-Key'] = pk; } catch (e) {}   // ごほうびの PBC を送る先(予測市場)
    if (body) h['Content-Type'] = 'application/json';
    return fetch(DROP_API + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw j; return j; }); });
  }
  function dropTierName(t) {
    var T = window.PBDropGame && window.PBDropGame.TIERS;
    if (!T) return '';
    return t >= T.length ? 'ダブル' + T[T.length - 1].name : (T[t] ? T[t].name : '');
  }
  // 3000点で200、4000点で500 PBC(予測市場のコイン)。1日1回、ランキングに登録した時に受け取る
  var DROP_PBC = [[4000, 500], [3000, 200]];
  function dropPbcFor(score) { var x = DROP_PBC.filter(function (r) { return score >= r[0]; })[0]; return x ? x[1] : 0; }
  function dropPbcLine(p) {
    if (!p) return '';
    var mk = '<a href="' + GBASE + 'market/">予測</a>';
    if (p.ok) return '<div class="pbd-pbc">' + mk + 'の PBC <b>+' + fmt(p.add) + '</b>(残高 ' + fmt(Math.floor(p.bal)) + ')</div>';
    if (p.error === 'no_user') return '<div class="pbd-pbc off">' + mk + 'で「はじめる」を押すと、次から ' + fmt(p.want) + ' PBC を受け取れます</div>';
    if (p.error === 'done') return '<div class="pbd-pbc off">今日のごほうびは受け取り済みです</div>';
    if (p.error === 'net_limit') return '<div class="pbd-pbc off">この回線からは今日はもうごほうびを受け取れません</div>';
    return '';
  }
  function dropMeLine(me) {
    if (!me) return '';
    var p = [];
    if (me.day) p.push('今日 <b>' + me.day.rank + '位</b>(' + fmt(me.day.best) + '点)');
    if (me.all) p.push('歴代 <b>' + me.all.rank + '位</b>(' + fmt(me.all.best) + '点)');
    return p.join(' ・ ');
  }
  function renderDropRank() {
    var box = document.getElementById('pbd-rank'); if (!box) return;
    box.innerHTML =
      '<div class="pbr-head"><h3 class="pbr-h">ランキング</h3>' +
        '<div class="pbr-tabs"><button type="button" data-p="day"' + (dropPeriod === 'day' ? ' class="on"' : '') + '>今日</button>' +
        '<button type="button" data-p="all"' + (dropPeriod === 'all' ? ' class="on"' : '') + '>歴代</button></div></div>' +
      '<ol class="pbr-list"><li class="pbr-empty">読み込み中…</li></ol><div class="pbr-me"></div>' +
      '<p class="pbr-pbc">ごほうび(1日1回): 3,000点で <b>200 PBC</b>、4,000点で <b>500 PBC</b>。<a href="' + GBASE + 'market/">予測</a>で使えます</p>';
    [].forEach.call(box.querySelectorAll('.pbr-tabs button'), function (b) {
      b.addEventListener('click', function () { if (b.dataset.p !== dropPeriod) { dropPeriod = b.dataset.p; renderDropRank(); } });
    });
    var seq = ++dropSeq;
    dropFetch('/rank?p=' + dropPeriod).then(function (d) {
      if (seq !== dropSeq || !box.isConnected) return;
      var ol = box.querySelector('.pbr-list');
      ol.innerHTML = d.rows.length ? d.rows.map(function (r, i) {
        return '<li class="' + (r.me ? 'me' : '') + '"><span class="pbr-n">' + (i + 1) + '</span><span class="pbr-name">' + esc(r.name) +
          '<small>' + esc(dropTierName(r.tier)) + 'まで</small></span><span class="pbr-sc">' + fmt(r.score) + '</span>' +
          (r.uid ? '<button type="button" class="pbr-del" data-uid="' + esc(r.uid) + '" title="この人の記録を消す">✕</button>' : '') + '</li>';
      }).join('') : '<li class="pbr-empty">' + (dropPeriod === 'day' ? '今日はまだ誰も登録していません' : 'まだ誰も登録していません') + '</li>';
      box.querySelector('.pbr-me').innerHTML = dropMeLine(d.me);
      [].forEach.call(ol.querySelectorAll('.pbr-del'), function (b) {
        b.addEventListener('click', function () {
          if (!confirm('この人のドロップの記録をすべて消します。よろしいですか?')) return;
          dropFetch('/delete', { uid: b.dataset.uid }).then(renderDropRank, function () { alert('消せませんでした'); });
        });
      });
    }, function () {
      if (seq !== dropSeq || !box.isConnected) return;
      box.querySelector('.pbr-list').innerHTML = '<li class="pbr-empty">ランキングを読み込めませんでした</li>';
    });
  }
  function dropOnStart() {
    dropRun = null;
    if (!DROP_API) return;
    dropFetch('/start', {}).then(function (d) { dropRun = d.run; }, function () {});
  }
  function dropOnOver(res, slot) {
    if (!DROP_API || !(res.score > 0)) return;
    var run = dropRun; dropRun = null;
    if (!run) { slot.innerHTML = '<div class="pbd-msg">通信できなかったので、今回はランキングに登録できません</div>'; return; }
    var name = ''; try { name = localStorage.getItem('pbers_drop_name') || ''; } catch (e) {}
    slot.innerHTML = '<label class="pbd-name-l">ランキングに載せる名前<input class="pbd-name" maxlength="12" placeholder="名無しのボール" value="' + esc(name) + '"></label>' +
      '<button type="button" class="pbd-btn pbd-send">ランキングに登録' + (dropPbcFor(res.score) ? 'して ' + dropPbcFor(res.score) + ' PBC' : '') + '</button><div class="pbd-msg"></div>';
    var btn = slot.querySelector('.pbd-send'), inp = slot.querySelector('.pbd-name'), msg = slot.querySelector('.pbd-msg');
    inp.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Enter') btn.click(); });
    btn.addEventListener('click', function () {
      var nm = inp.value.trim();
      try { localStorage.setItem('pbers_drop_name', nm); } catch (e) {}
      btn.disabled = true; msg.textContent = '登録中…';
      dropFetch('/score', { run: run, score: res.score, drops: res.drops, tier: res.tier, name: nm }).then(function (d) {
        slot.innerHTML = '<div class="pbd-msg">登録しました!<br>' + dropMeLine(d.me) + '</div>' + dropPbcLine(d.pbc);
        renderDropRank();
      }, function (e) {
        btn.disabled = false;
        var why = e && e.error;
        msg.textContent = why === 'bad_name' ? 'その名前は使えません' : why === 'used_run' ? 'このゲームはもう登録済みです' :
          why === 'rejected' ? 'この記録は登録できませんでした' : '登録できませんでした。もう一度押してください';
        if (why === 'used_run' || why === 'rejected') btn.hidden = true;
      });
    });
  }
  function renderDrop() {
    var host = document.getElementById('game-body'); if (!host) return;
    host.innerHTML = '<div class="g-note">読み込み中…</div>';
    loadPBDrop().then(function () {
      if (gameMode !== 'drop' || !host.isConnected) return;
      host.innerHTML = '<div class="pbd-layout"><div class="pbd-main"></div>' + (DROP_API ? '<aside class="pbr" id="pbd-rank"></aside>' : '') + '</div>';
      window.PBDropGame.mount(host.querySelector('.pbd-main'), {
        base: '/assets/drop/', store: 'pbers_drop_best', reserveH: 230,
        onStart: dropOnStart, onOver: dropOnOver,
        debug: /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
      });
      renderDropRank();
    }, function () { host.innerHTML = '<div class="g-note">読み込めませんでした。ページを再読み込みしてください。</div>'; });
  }
  function renderGame() {
    var host = document.getElementById('game-root'); if (!host) return;
    host.innerHTML =
      '<div class="toggle" id="game-mode" style="margin-bottom:20px">' +
        '<button class="tg' + (gameMode === 'drop' ? ' on' : '') + '" data-gmode="drop">ドロップ</button>' +
        '<button class="tg' + (gameMode === 'cards' ? ' on' : '') + '" data-gmode="cards">カードバトル</button>' +
        '<button class="tg' + (gameMode === 'predict' ? ' on' : '') + '" data-gmode="predict">予想</button>' +
        '<button class="tg' + (gameMode === 'quiz' ? ' on' : '') + '" data-gmode="quiz">クイズ</button>' +
        '<span class="tg-ind" id="game-mode-ind"></span>' +
      '</div><div id="game-body"></div>';
    var tabs = [].slice.call(host.querySelectorAll('#game-mode .tg'));
    function moveInd() { var on = host.querySelector('#game-mode .tg.on'), ind = document.getElementById('game-mode-ind'); if (on && ind) { ind.style.left = on.offsetLeft + 'px'; ind.style.width = on.offsetWidth + 'px'; } }
    tabs.forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.gmode === gameMode) return; gameMode = b.dataset.gmode; renderGame(); }); });
    moveInd();
    if (gameMode === 'quiz') renderQuiz();
    else if (gameMode === 'drop') renderDrop();
    else if (gameMode === 'cards') window.PBERS_CB.mount(document.getElementById('game-body'), ALL.filter(genreVisible));
    else renderPredict();
  }

  /* ---- 予想(7日後に自動採点) ---- */
  function renderPredict() {
    var host = document.getElementById('game-body'); if (!host) return;
    var s = gLoad();
    if (s.active && s.active.picked && Date.now() >= s.active.resolve && !s.active.scored) {
      var sc = gScore(s.active);
      s.stats = s.stats || { played: 0, correct: 0, streak: 0, best: 0 };
      s.stats.played++; s.stats.correct += sc.correct;
      if (sc.correct === sc.total) { s.stats.streak = (s.stats.streak || 0) + 1; if (s.stats.streak > (s.stats.best || 0)) s.stats.best = s.stats.streak; } else s.stats.streak = 0;
      s.active.scored = true; s.active.result = sc; s.last = s.active; s.active = null; gSave(s);
    }
    var html = '<div class="game-head"><h3 class="g-h3">🎯 7日予想 <span class="fc-en">Prediction</span></h3>' +
      '<div class="fc-lead">データを見て予想 → ' + GAME_DAYS + '日後に自動で答え合わせ。</div></div>' + gStatsBar(s.stats);
    if (s.active && s.active.picked) {
      html += '<div class="g-count">結果発表まで あと <b>' + gCountdown(s.active.resolve) + '</b></div>';
      html += s.active.questions.map(function (cq, i) { return gOptHTML(cq, i, s.active.sel[i], 'lock'); }).join('');
      html += '<div class="g-note">締切まで暫定トップが変わります。また見に来てね。</div>';
    } else if (s.last && s.last.result) {
      var r = s.last.result;
      html += '<div class="g-score"><b>' + r.correct + '</b> / ' + r.total + ' 的中!</div>';
      html += s.last.questions.map(function (cq, i) { return gOptHTML(cq, i, s.last.sel[i], 'result'); }).join('');
      html += '<div class="g-actions"><button class="g-btn" id="g-again">もう一度 予想する</button>' +
        '<button class="g-btn g-x" id="g-share">𝕏 で結果をシェア</button></div>';
    } else {
      if (!gDraft) gDraft = gGenerate();
      html += gDraft.questions.map(function (cq, i) { return gOptHTML(cq, i, gDraft.sel[i], 'pick'); }).join('');
      var done = gDraft.questions.every(function (cq, i) { return gDraft.sel[i] != null; });
      html += '<div class="g-actions"><button class="g-btn g-confirm" id="g-confirm"' + (done ? '' : ' disabled') + '>この予想で確定する</button></div>';
    }
    host.innerHTML = html;
    host.querySelectorAll('.gopt:not([disabled]),.gyn:not([disabled])').forEach(function (b) {
      b.addEventListener('click', function () { if (!gDraft) return; gDraft.sel[+b.dataset.q] = b.dataset.opt; renderPredict(); });
    });
    var conf = host.querySelector('#g-confirm');
    if (conf) conf.addEventListener('click', function () { var s2 = gLoad(); gDraft.picked = true; gDraft.resolve = Date.now() + GAME_DMS; gDraft.scored = false; s2.active = gDraft; gSave(s2); gDraft = null; renderPredict(); });
    var again = host.querySelector('#g-again');
    if (again) again.addEventListener('click', function () { var s2 = gLoad(); s2.last = null; gSave(s2); gDraft = null; renderPredict(); });
    var sh = host.querySelector('#g-share');
    if (sh) sh.addEventListener('click', function () {
      var s2 = gLoad(); var r2 = (s2.last && s2.last.result) || { correct: 0, total: 3 };
      var t = 'PBersの予想ゲームで ' + r2.correct + '/' + r2.total + ' 的中！ ポーランドボーラー界隈を予想しよう #ポーランドボール';
      window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(t) + '&url=' + encodeURIComponent(location.origin + location.pathname + '#game'), '_blank', 'noopener');
    });
  }

  /* ---- クイズ(その場でわかる) ---- */
  var QUIZ_N = 7;
  var quizQs = null, quizIdx = 0, quizScore = 0, quizAnswered = false, quizPick = null, quizBest = null;
  function qShuffle(a) { for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function quizGen() {
    var pool = ALL.filter(genreVisible).filter(function (d) { return d.subs; });
    var byV = pool.filter(function (d) { return d.views; });
    var qs = [], guard = 0;
    while (qs.length < QUIZ_N && guard++ < 200) {
      var kind = Math.floor(Math.random() * 3);
      var m = Math.random() < 0.5 ? 'subs' : 'views';
      var src = m === 'views' ? byV : pool;
      if (src.length < 4) { m = 'subs'; src = pool; }
      var mw = m === 'subs' ? '登録者数' : '総再生数', unit = m === 'subs' ? '人' : '回';
      var pick = qShuffle(src.slice());
      if (kind === 0) {   // どっちが多い?
        var a = pick[0], b = pick[1]; if (!a || !b || (a[m] || 0) === (b[m] || 0)) continue;
        qs.push({ t: mw + 'が多いのは?', opts: qShuffle([a, b]).map(function (d) { return { label: d.name, avatar: d.avatar, color: d.color, correct: d === (a[m] > b[m] ? a : b) }; }) });
      } else if (kind === 1) {   // 4択で一番多いのは?
        var four = pick.slice(0, 4); if (four.length < 4) continue;
        var top = four.slice().sort(function (x, y) { return (y[m] || 0) - (x[m] || 0); })[0];
        qs.push({ t: 'この中で' + mw + 'が一番多いのは?', opts: four.map(function (d) { return { label: d.name, avatar: d.avatar, color: d.color, correct: d === top }; }) });
      } else {   // 数値当て
        var ch = pick[0]; var real = ch[m] || 0; if (real <= 0) continue;
        var facts = qShuffle([0.55, 0.7, 1.35, 1.7, 2.2]); var vals = [real];
        for (var f = 0; f < facts.length && vals.length < 4; f++) { var v = Math.round(real * facts[f]); if (v > 0 && vals.indexOf(v) < 0 && jp(v) !== jp(real)) vals.push(v); }
        if (vals.length < 4) continue;
        qs.push({ t: ch.name + ' の' + mw + 'は?', opts: qShuffle(vals).map(function (v) { return { label: jp(v) + unit, color: ch.color, correct: v === real }; }) });
      }
    }
    return qs;
  }
  function renderQuiz() {
    var host = document.getElementById('game-body'); if (!host) return;
    if (!quizQs) { quizQs = quizGen(); quizIdx = 0; quizScore = 0; quizAnswered = false; quizPick = null; }
    var html = '<div class="game-head"><h3 class="g-h3">⚡ その場でクイズ <span class="fc-en">Quiz</span></h3>' +
      '<div class="fc-lead">全' + quizQs.length + '問・答えたその場で正解が出ます。</div></div>';
    if (quizIdx >= quizQs.length) {
      if (quizBest == null || quizScore > quizBest) quizBest = quizScore;
      html += '<div class="g-score"><b>' + quizScore + '</b> / ' + quizQs.length + ' 正解!</div>' +
        (quizBest != null ? '<div class="g-stats" style="justify-content:center"><span>自己ベスト ' + quizBest + '/' + quizQs.length + '</span></div>' : '') +
        '<div class="g-actions"><button class="g-btn" id="q-again">もう一度</button>' +
        '<button class="g-btn g-x" id="q-share">𝕏 でスコアをシェア</button></div>';
      host.innerHTML = html;
      var qa = host.querySelector('#q-again'); if (qa) qa.addEventListener('click', function () { quizQs = null; renderQuiz(); });
      var qsh = host.querySelector('#q-share'); if (qsh) qsh.addEventListener('click', function () {
        var t = 'PBersのポーランドボーラー・クイズで ' + quizScore + '/' + quizQs.length + ' 正解！ あなたは何問わかる? #ポーランドボール';
        window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(t) + '&url=' + encodeURIComponent(location.origin + location.pathname + '#game'), '_blank', 'noopener');
      });
      return;
    }
    var q = quizQs[quizIdx];
    html += '<div class="q-prog"><span>第 ' + (quizIdx + 1) + ' / ' + quizQs.length + ' 問</span><span>正解 ' + quizScore + '</span></div>';
    html += '<div class="gq"><div class="gq-title">' + esc(q.t) + '</div><div class="' + (q.opts[0].avatar ? 'gq-opts' : 'gq-vals') + '">' +
      q.opts.map(function (o, i) {
        var cls = (q.opts[0].avatar ? 'gopt' : 'qval');
        if (quizAnswered) { if (o.correct) cls += ' win'; else if (i === quizPick) cls += ' bad'; }
        var inner = o.avatar
          ? '<img src="' + avSize(o.avatar, 96) + '" alt="" onerror="this.style.visibility=\'hidden\'" style="border-color:' + o.color + '"><span class="nm">' + esc(o.label) + '</span>'
          : esc(o.label);
        return '<button class="' + cls + '" data-i="' + i + '"' + (quizAnswered ? ' disabled' : '') + ' style="--c:' + (o.color || '#888') + '">' + inner + '</button>';
      }).join('') + '</div>' +
      (quizAnswered ? '<div class="g-actions" style="margin-top:14px"><button class="g-btn" id="q-next">' + (quizIdx + 1 >= quizQs.length ? '結果を見る' : '次の問題へ') + '</button></div>' : '') +
      '</div>';
    host.innerHTML = html;
    host.querySelectorAll('.gopt:not([disabled]),.qval:not([disabled])').forEach(function (b) {
      b.addEventListener('click', function () {
        if (quizAnswered) return;
        quizAnswered = true; quizPick = +b.dataset.i;
        if (q.opts[quizPick].correct) quizScore++;
        renderQuiz();
      });
    });
    var nx = host.querySelector('#q-next');
    if (nx) nx.addEventListener('click', function () { quizIdx++; quizAnswered = false; quizPick = null; renderQuiz(); });
  }

  // 投稿数追い越し: 積み上がる16:9の箱スタック(1列 = 1チャンネル)
  function vovStack(ch, count, isWinner) {
    var col = ch.color || '#888';
    var boxes = '';
    for (var k = 0; k < count; k++) {
      boxes += '<div class="vov-box" style="--i:' + k + ';background:' + col + '"></div>';
    }
    return '<div class="vov-stack' + (isWinner ? ' win' : '') + '">' +
      '<div class="vov-boxes">' + boxes + '</div>' +
      '<img class="vov-av" src="' + avSize(ch.avatar || '', 96) + '" alt="" onerror="this.style.visibility=\'hidden\'" style="border-color:' + col + '">' +
      '<div class="vov-nm" style="color:' + col + '">' + esc(ch.name || '') + '</div>' +
    '</div>';
  }
  // 突破(土/月): 左下→右上に伸びる矢印。根元に ||| の躍動線、先端にアイコン
  function buildArrow(el) {
    var W = Math.max(280, el.clientWidth || 620), H = 210, pad = 26, r = 30;
    var c = el.dataset.c, cl = el.dataset.cl, ai = el.dataset.ai, id = el.dataset.clip, lb = el.dataset.lb || '';
    var iconX = W - pad - r, iconY = pad + r;                    // アイコン中心(右上)
    var rootX = pad + 30, rootY = H - pad - 4;
    var ang = Math.atan2(iconY - rootY, iconX - rootX);         // 上向き(負)
    var ux = Math.cos(ang), uy = Math.sin(ang);                 // 矢印方向の単位ベクトル
    var px = -uy, py = ux;                                      // 直交ベクトル
    // 矢じりの先端はアイコンの手前で止める(被り防止)
    var gap = 14, tipX = iconX - (r + gap) * ux, tipY = iconY - (r + gap) * uy;
    var ah = 30;                                               // 矢じりの長さ
    function pt(x, y) { return x.toFixed(1) + ',' + y.toFixed(1); }
    var shaft = 'M' + pt(rootX, rootY) + ' L' + pt(tipX, tipY);
    var h1 = 'M' + pt(tipX - ah * Math.cos(ang - 0.5), tipY - ah * Math.sin(ang - 0.5)) + ' L' + pt(tipX, tipY);
    var h2 = 'M' + pt(tipX - ah * Math.cos(ang + 0.5), tipY - ah * Math.sin(ang + 0.5)) + ' L' + pt(tipX, tipY);
    // 躍動線 |||: 根元寄りに矢印と平行な短い線を3本、直交方向にずらして配置
    var speed = '';
    var offs = [-18, 0, 18], seg = 34, back = 6;
    var dx = (30 * ux).toFixed(1), dy = (30 * uy).toFixed(1);
    for (var i = 0; i < offs.length; i++) {
      var bx = rootX - ux * back + px * offs[i], by = rootY - uy * back + py * offs[i];
      speed += '<line class="ar-speed" x1="' + bx.toFixed(1) + '" y1="' + by.toFixed(1) +
        '" x2="' + (bx + ux * seg).toFixed(1) + '" y2="' + (by + uy * seg).toFixed(1) + '"' +
        ' stroke="' + cl + '" style="--dx:' + dx + 'px;--dy:' + dy + 'px;animation-delay:' + (i * 0.12) + 's"/>';
    }
    // 突破ライン: アイコンの高さに水平な薄い線＋値ラベル
    var mline = '<line class="ms-gline" x1="0" y1="' + iconY + '" x2="' + W + '" y2="' + iconY + '"/>' +
      (lb ? '<text class="ms-glabel" x="4" y="' + (iconY - 7) + '">' + lb + '</text>' : '');
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' +
      '<defs><clipPath id="' + id + '"><circle cx="' + iconX + '" cy="' + iconY + '" r="' + r + '"/></clipPath></defs>' +
      mline + speed +
      '<path class="ar-shaft" d="' + shaft + '" stroke="' + c + '"/>' +
      '<path class="ar-head" d="' + h1 + '" stroke="' + c + '"/>' +
      '<path class="ar-head" d="' + h2 + '" stroke="' + c + '"/>' +
      '<image class="ar-icon" href="' + ai + '" x="' + (iconX - r) + '" y="' + (iconY - r) + '" width="' + (r * 2) + '" height="' + (r * 2) + '" clip-path="url(#' + id + ')" preserveAspectRatio="xMidYMid slice"/>' +
      '<circle class="ar-icon" cx="' + iconX + '" cy="' + iconY + '" r="' + r + '" fill="none" stroke="' + c + '" stroke-width="3"/>' +
      '</svg>';
    var sh = el.querySelector('.ar-shaft'); var L = sh.getTotalLength(); sh.style.strokeDasharray = L; sh.style.strokeDashoffset = L;
  }
  function renderNewsFeed() {
    var host = document.getElementById('news-feed'); if (!host) return;
    var NEWS = window.PBERS_NEWS || [];
    host.className = 'news-feed'; host.innerHTML = '';
    var any = false, clip = 0;
    NEWS.forEach(function (day) {
      var items = (day.items || []).filter(genreVisible);
      if (!items.length) return;
      any = true;
      var sep = document.createElement('div'); sep.className = 'nf-daysep'; sep.textContent = day.label; host.appendChild(sep);
      // 曜日を求める（土=6 / 月=1 は突破を矢印演出にする）
      var wd = -1;
      if (day.date) { var dp = day.date.split('-'); wd = new Date(+dp[0], (+dp[1]) - 1, +dp[2]).getDay(); }
      var arrowDay = (wd === 6 || wd === 1);
      items.forEach(function (n) {
        var st = document.createElement('div'); st.className = 'nf-story ' + n.type;
        if (n.type === 'milestone') {
          var bn = bigNum(n.kind, n.value);
          var lb = bn.n + bn.u;   // 突破ラインのラベル(例 300万回)
          var stage = arrowDay
            ? '<div class="ms-arrow" data-c="' + n.color + '" data-cl="' + shade(n.color, .42) + '" data-ai="' + esc(n.avatar) + '" data-lb="' + esc(lb) + '" data-clip="ar' + (clip++) + '"></div>'
            : '<div class="mbar-stage" style="--c:' + n.color + ';--cl:' + shade(n.color, .42) + ';--h:210px">' +
                '<div class="ms-line" style="bottom:210px"><span class="ms-line-lb">' + esc(lb) + '</span></div>' +
                '<div class="mbar"></div>' +
                '<img class="mbar-icon" src="' + avSize(n.avatar, 96) + '" alt="" onerror="this.style.visibility=\'hidden\'">' +
              '</div>';
          st.innerHTML =
            '<div class="ms">' +
              '<div class="ms-metric">' + MWORD[n.kind] + ' 突破</div>' +
              '<div class="ms-num" style="color:' + n.color + '">' + esc(bn.n) + '<small>' + bn.u + '</small></div>' +
              stage +
              '<div class="ms-name" style="color:' + n.color + '">' + esc(n.name) + '</div>' +
            '</div>';
        } else if (n.type === 'multi_overtake') {
          st.innerHTML = movHTML(n);
        } else {
          var opp = n.opp || { name: '', color: '#888', avatar: '' };
          var title = '<div class="ov-title"><b style="color:' + n.color + '">' + esc(n.name) + '</b> が <b style="color:' + opp.color + '">' + esc(opp.name) + '</b> を ' + MWORD[n.kind] + 'で追い越し</div>';
          if (n.kind === 'videos') {
            // 投稿数の追い越し: 16:9の箱を積み上げ、追い越した方が1つ多い（全曜日この演出）
            st.innerHTML = '<div class="ov">' + title +
              '<div class="vov">' + vovStack(n, 5, true) + vovStack(opp, 4, false) + '</div></div>';
          } else {
            st.innerHTML = '<div class="ov">' + title +
              '<div class="ov-chart" data-a="' + n.color + '" data-b="' + opp.color + '" data-ai="' + esc(n.avatar) + '" data-bi="' + esc(opp.avatar) + '" data-clip="' + (clip++) + '"></div>' +
            '</div>';
          }
        }
        host.appendChild(st);
      });
    });
    if (!any) { host.innerHTML = '<div class="nf-none">まだニュースがありません（記録が2日分たまると出はじめます）。</div>'; return; }
    host.querySelectorAll('.ov-chart').forEach(buildOvChart);
    host.querySelectorAll('.ms-arrow').forEach(buildArrow);
    if (NF_OBS) NF_OBS.disconnect();
    if ('IntersectionObserver' in window) {
      NF_OBS = new IntersectionObserver(function (es) { es.forEach(function (e) { e.target.classList.toggle('in', e.isIntersecting); }); }, { threshold: 0.3 });
      host.querySelectorAll('.nf-story').forEach(function (s) { NF_OBS.observe(s); });
    } else {
      host.querySelectorAll('.nf-story').forEach(function (s) { s.classList.add('in'); });
    }
  }

  /* ---- 新聞(記事一覧)タブ ---- */
  function npDate(ms) {
    try { var d = new Date(Number(ms) + 9 * 3600e3); return d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日'; } catch (e) { return ''; }
  }
  function hasWriteKey() { try { return !!(localStorage.getItem('pbers_write_key') || localStorage.getItem('pbers_board_key')); } catch (e) { return false; } }
  function renderPaper() {
    var host = document.getElementById('paper-list'); if (!host) return;
    var wl = document.getElementById('paper-write'); if (wl) wl.hidden = !hasWriteKey();   // 書く導線は鍵所持者のみ
    if (!ARTICLES_API) { host.innerHTML = '<div class="nf-none">新聞は準備中です。</div>'; return; }
    host.innerHTML = '<div class="nf-none">読み込み中…</div>';
    fetch(ARTICLES_API + '/list?view=paper', { headers: boardHeaders() }).then(function (r) { return r.json(); }).then(function (d) {
      var items = d.items || [];
      if (!items.length) {
        host.innerHTML = '<div class="nf-none">' + (d.gated ? '新聞は現在準備中です。公開までもうしばらくお待ちください。' : 'まだ記事がありません。') + '</div>';
        return;
      }
      host.innerHTML = '<div class="art-list np-list">' + items.map(function (a) {
        var tags = (a.tags || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        return '<a class="art-card" href="/articles/' + encodeURIComponent(a.slug) + '/">' +
          '<div class="art-date">' + npDate(a.created) + (a.author ? ' ・ 文: ' + esc(a.author) : '') + '</div>' +
          '<h2>' + esc(a.title) + '</h2>' +
          (a.description ? '<p>' + esc(a.description) + '</p>' : '') +
          '<div class="art-tags">' + tags.map(function (t) { return '<span class="art-tag">' + esc(t) + '</span>'; }).join('') + '</div>' +
          '</a>';
      }).join('') + '</div>';
    }).catch(function () { host.innerHTML = '<div class="nf-none">読み込みに失敗しました。</div>'; });
  }
  /* ---- 「その他」タブメニュー(新聞 / ニュース) ---- */
  (function () {
    var btn = document.getElementById('tab-more-btn'), menu = document.getElementById('tab-more-menu');
    if (!btn || !menu) return;
    // .tabs は backdrop-filter を持ち fixed の基準になってしまうので、メニューを body 直下へ出す
    document.body.appendChild(menu);
    function close() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!menu.hidden) { close(); return; }
      menu.hidden = false;   // ボタンの左下に付け、画面外に出る分だけ内側へ寄せる
      var r = btn.getBoundingClientRect();
      var mw = menu.offsetWidth || 150;
      var left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
      menu.style.left = left + 'px';
      menu.style.right = 'auto';
      menu.style.top = (r.bottom + 2) + 'px';
      btn.setAttribute('aria-expanded', 'true');
    });
    menu.querySelectorAll('.tmi').forEach(function (b) { b.addEventListener('click', function () { close(); switchTab(b.dataset.view); }); });
    document.addEventListener('click', function (e) { if (e.target !== btn && !btn.contains(e.target) && !menu.contains(e.target)) close(); });
  })();

  /* ---- race: close-race subscriber trends ---- */
  function buildRaceChart(el) {
    var race = RACE[+el.dataset.gi]; if (!race) return;
    var m = race.members;
    var dset = {}; m.forEach(function (x) { (x.history || []).forEach(function (p) { dset[p.d] = 1; }); });
    var ds = Object.keys(dset).sort();
    if (ds.length < 1) { el.innerHTML = '<div class="race-empty">推移データがまだありません（記録が増えると表示されます）。</div>'; return; }
    var W = Math.max(300, el.clientWidth || 620), H = 200, padL = 54, padR = 34, padT = 16, padB = 28;
    var vals = []; m.forEach(function (x) { (x.history || []).forEach(function (p) { vals.push(p.s); }); });
    var mn = Math.min.apply(null, vals), mx = Math.max.apply(null, vals);
    if (mn === mx) { mn = mn * 0.999; mx = mx * 1.001 || 1; }
    var pad = (mx - mn) * 0.2 || 1, yMin = mn - pad, yMax = mx + pad, n = ds.length;
    var di = {}; ds.forEach(function (d, i) { di[d] = i; });
    function X(i) { return n === 1 ? padL + (W - padL - padR) / 2 : padL + (W - padL - padR) * i / (n - 1); }
    function Y(v) { return padT + (H - padT - padB) * (1 - (v - yMin) / (yMax - yMin)); }
    var grid = '', yl = '';
    [yMax, (yMax + yMin) / 2, yMin].forEach(function (gv) { var gy = Y(gv); grid += '<line class="t-grid" x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '"/>'; yl += '<text class="t-axis" x="' + (padL - 8) + '" y="' + (gy + 4) + '" text-anchor="end">' + jp(Math.round(gv)) + '</text>'; });
    var xl = '', step = Math.max(1, Math.ceil(n / 6));
    ds.forEach(function (d, i) { if (i % step === 0 || i === n - 1) xl += '<text class="t-axis" x="' + X(i) + '" y="' + (H - 8) + '" text-anchor="middle">' + shortDate(d) + '</text>'; });
    var lines = '', icons = '', clip = '', gi = el.dataset.gi;
    m.forEach(function (x, mi) {
      var dd = ''; (x.history || []).forEach(function (p) { dd += (dd === '' ? 'M' : ' L') + X(di[p.d]) + ',' + Y(p.s); });
      if (!dd) return;
      lines += '<path class="race-line" d="' + dd + '" stroke="' + x.color + '"/>';
      var last = x.history[x.history.length - 1], lx = X(di[last.d]), ly = Y(last.s);
      clip += '<clipPath id="lc' + gi + '_' + mi + '"><circle cx="' + lx + '" cy="' + ly + '" r="13"/></clipPath>';
      icons += '<image href="' + avSize(x.avatar, 96) + '" x="' + (lx - 13) + '" y="' + (ly - 13) + '" width="26" height="26" clip-path="url(#lc' + gi + '_' + mi + ')" preserveAspectRatio="xMidYMid slice"/>' +
               '<circle cx="' + lx + '" cy="' + ly + '" r="13" fill="none" stroke="' + x.color + '" stroke-width="2.5"/>';
    });
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet"><defs>' + clip + '</defs>' + grid + yl + xl + lines + icons + '</svg>';
  }
  /* ---- バーチャートレース(レースタブ上部)。barrace.json はタブを開いた時だけ読み込む ----
     日ごとの値を線形補間してバーを伸ばし、順位の入れ替わりは表示位置を目標順位へ指数的に寄せて動かす。
     実績の後ろに予測の日付と値を足す。最初は現在で止まり、過去から再生しても現在で一度止まる。 */
  var BCR = null, bcrLoading = false;
  var bcr = { metric: 'subs', n: 12, skip: 0, pos: 0, playing: false, speed: 1, rows: {}, ticks: {}, raf: 0, last: 0, exKey: '' };
  var BCR_SPEEDS = [1, 2, 4], BCR_DPS = 2, BCR_FC_DPS = 4;   // 1x = 実績は1秒で2日、予測は1秒で4日進む
  var BCR_RM = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var BCR_ICON = {
    play: '<svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
    replay: '<svg viewBox="0 0 24 24"><path d="M12 5V1.5L7 6l5 4.5V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg>'
  };
  function bcrN() { return bcr.n; }
  function bcrH() {   // 表示数が多いほど1行を詰める
    var sm = window.innerWidth <= 560;
    return bcr.n >= 100 ? (sm ? 17 : 20) : bcr.n >= 50 ? (sm ? 20 : 24) : bcr.n >= 30 ? (sm ? 24 : 28) : bcr.n >= 20 ? (sm ? 28 : 34) : (sm ? 34 : 42);
  }
  function bcrNote() {
    var d0 = BCR.dates[0].split('-'), d1 = BCR.dates[bcr.now].split('-'), d2 = BCR.dates[bcrLast()].split('-');
    setText('bcr-note', (+d0[1]) + '/' + (+d0[2]) + ' 〜 ' + (+d1[1]) + '/' + (+d1[2]) + (bcrLast() > bcr.now ? '(' + (+d2[1]) + '/' + (+d2[2]) + ' まで予測)' : '') + ' ・ 上位' + bcrN() + (bcr.skip ? '(上位' + bcr.skip + 'を除外)' : '') + ' ・ 毎日更新');
  }
  function bcrLast() { return BCR.dates.length - 1; }
  function bcrFmt(v) { return bcr.metric === 'views' ? jp(Math.round(v)) : fmt(Math.round(v)); }
  function bcrNice(x) {   // 目盛り間隔を 1/2/5 × 10^n に丸める
    var p = Math.pow(10, Math.floor(Math.log10(x))), m = x / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }
  function bcrBtn() {
    var b = document.getElementById('bcr-play'); if (!b) return;
    var end = BCR && bcr.pos >= bcrLast();
    b.innerHTML = bcr.playing ? BCR_ICON.pause : (end ? BCR_ICON.replay : BCR_ICON.play);
    b.setAttribute('aria-label', bcr.playing ? '一時停止' : end ? '最初から再生' : bcr.pos >= bcr.now ? '予測を再生' : '再生');
  }
  function bcrMoveInd() {
    var on = document.querySelector('#bcr-toggle .tg.on'), ind = document.getElementById('bcr-ind');
    if (on && ind) { ind.style.left = on.offsetLeft + 'px'; ind.style.width = on.offsetWidth + 'px'; }
  }
  function bcrToNow() {   // 初期状態は現在で停止
    bcr.pos = bcr.now; bcr.playing = false;
    document.getElementById('bcr-seek').value = bcr.pos;
    bcrBtn(); bcrKick();
  }
  function bcrForecast() {   // 実績の後ろに予測を足す。今後の伸び = 傾き × Σ 減衰^t + 急な伸び × Σ 速い減衰^t
    bcr.now = BCR.dates.length - 1;
    var fc = BCR.fc; if (!fc || !fc.days) return;
    var t0 = Date.parse(BCR.dates[bcr.now] + 'T00:00:00Z');
    for (var t = 1; t <= fc.days; t++) BCR.dates.push(new Date(t0 + t * 864e5).toISOString().slice(0, 10));
    ['subs', 'views', 'videos'].forEach(function (m) {
      var phi = fc.phi[m], slope = fc.slope[m], phi2 = fc.phi2 || 0, surge = (fc.surge && fc.surge[m]) || [];
      BCR[m].forEach(function (arr, k) {
        var base = arr[bcr.now], sum = 0, p = 1, sum2 = 0, p2 = 1, sg = surge[k] || 0;
        for (var t = 1; t <= fc.days; t++) {
          p *= phi; sum += p; p2 *= phi2; sum2 += p2;
          arr.push(base == null ? null : Math.max(base + slope[k] * sum + sg * sum2, 0));
        }
      });
    });
  }
  function bcrKick() { if (!bcr.raf) { bcr.last = 0; bcr.raf = requestAnimationFrame(bcrFrame); } }
  function bcrFrame(now) {
    bcr.raf = 0;
    if (currentView !== 'race') { bcr.playing = false; bcrBtn(); return; }
    var dt = bcr.last ? Math.min((now - bcr.last) / 1000, 0.1) : 0; bcr.last = now;
    if (bcr.playing) {
      var next = Math.min(bcr.pos + dt * (bcr.pos < bcr.now ? BCR_DPS : BCR_FC_DPS) * bcr.speed, bcrLast());
      var atNow = bcr.pos < bcr.now && next >= bcr.now;   // 過去からの再生は現在で一度止まる
      bcr.pos = atNow ? bcr.now : next;
      if (atNow || bcr.pos >= bcrLast()) { bcr.playing = false; bcrBtn(); }
      document.getElementById('bcr-seek').value = bcr.pos;
    }
    var moving = bcrDraw(dt);
    if (bcr.playing || moving) bcr.raf = requestAnimationFrame(bcrFrame);
  }
  // 上位除外: 「現在」の日付で選んだ指標の上位 skip 組を外す(再生中に顔ぶれが入れ替わらないよう固定)
  function bcrExclude() {
    var arr = BCR[bcr.metric], vis = BCR.ch.map(function (c) { return genreVisible(c) ? 1 : 0; }).join('');
    var key = bcr.metric + '|' + bcr.skip + '|' + vis;
    if (key === bcr.exKey) return bcr.ex;
    bcr.exKey = key; bcr.ex = {};
    var names = [];
    if (bcr.skip) {
      BCR.ch.map(function (c, k) { return { k: k, v: genreVisible(c) ? arr[k][bcr.now] : null }; })
        .filter(function (t) { return t.v != null; })
        .sort(function (x, y) { return y.v - x.v; })
        .slice(0, bcr.skip).forEach(function (t) { bcr.ex[t.k] = 1; names.push(BCR.ch[t.k].name); });
    }
    var el = document.getElementById('bcr-ex');
    if (el) { el.hidden = !names.length; el.textContent = names.length ? '除外中: ' + names.join('、') : ''; }
    return bcr.ex;
  }
  function bcrDraw(dt) {
    var N = bcrN(), H = bcrH(), L = bcrLast(), ex = bcrExclude();
    var i = Math.min(Math.floor(bcr.pos), L), j = Math.min(i + 1, L), f = bcr.pos - i, arr = BCR[bcr.metric];
    var list = [];
    BCR.ch.forEach(function (c, k) {
      if (!genreVisible(c)) return;
      var a = arr[k][i], b = arr[k][j];
      if (a == null) { if (b == null || f < 0.5) return; a = b; }   // 記録開始日の途中から登場
      if (b == null) b = a;
      list.push({ k: k, v: a + (b - a) * f });
    });
    list.sort(function (x, y) { return y.v - x.v; });
    var rank = {};   // 順位の数字は除外前の本当の順位で出す
    list.forEach(function (t, r) { rank[t.k] = r + 1; });
    list = list.filter(function (t) { return !ex[t.k]; });
    var max = list.length ? list[0].v : 1, vm = {}, want = {};
    list.forEach(function (t, r) { vm[t.k] = t.v; if (r < N) want[t.k] = r; });
    var bars = document.getElementById('bcr-bars'), rows = bcr.rows;
    bars.style.height = (N * H) + 'px'; bars.style.setProperty('--h', H + 'px');
    bars.classList.toggle('dense', N > 12);
    bars.classList.toggle('xdense', N >= 50);
    Object.keys(want).forEach(function (k) {
      if (rows[k]) return;
      var c = BCR.ch[k], el = document.createElement('a');
      el.className = 'bcr-row'; el.href = GBASE + 'c/' + encodeURIComponent(c.slug) + '/';
      el.innerHTML = '<span class="bcr-rk num"></span><span class="bcr-lab"></span>' +
        '<span class="bcr-track"><span class="bcr-bar"><i class="bcr-gain"></i></span>' +
        (c.avatar ? '<img class="bcr-av" src="' + avSize(c.avatar, 96) + '" alt="" onerror="this.style.visibility=\'hidden\'">' : '') +
        '<span class="bcr-val num"></span></span>';
      el.querySelector('.bcr-lab').textContent = c.name;
      el.querySelector('.bcr-bar').style.background = fillOf(c, 90);
      el.querySelector('.bcr-av') && (el.querySelector('.bcr-av').style.borderColor = c.color);
      bars.appendChild(el);
      rows[k] = { el: el, y: dt ? N : want[k], v: vm[k], rk: el.querySelector('.bcr-rk'), val: el.querySelector('.bcr-val') };
    });
    var ease = dt && !BCR_RM ? 1 - Math.exp(-dt * 8) : 1, moving = false;
    Object.keys(rows).forEach(function (k) {
      var r = rows[k], inTop = k in want, target = inTop ? want[k] : N + 0.6;
      if (vm[k] != null) r.v = vm[k];
      r.y += (target - r.y) * ease;
      if (Math.abs(target - r.y) < 0.004) r.y = target; else moving = true;
      if (!inTop && r.y >= N + 0.5) { r.el.remove(); delete rows[k]; return; }
      r.el.style.transform = 'translateY(' + (r.y * H).toFixed(1) + 'px)';
      r.el.style.opacity = inTop ? '' : Math.max(0, Math.min(1, N + 0.5 - r.y)).toFixed(2);
      r.el.style.setProperty('--f', Math.max(r.v / max, 0.004).toFixed(4));
      var base = bcr.pos > bcr.now ? arr[k][bcr.now] : null;   // 現在から伸びた分を濃くする
      r.el.style.setProperty('--g', base != null && r.v > base ? ((r.v - base) / r.v).toFixed(4) : '0');
      r.rk.textContent = inTop ? rank[k] : '';
      r.val.textContent = bcrFmt(r.v);
    });
    // 目盛り(最大値に合わせて間隔が変わる)
    var axis = document.getElementById('bcr-axis'), step = bcrNice(max / 4), keep = {};
    for (var v = step; v <= max * 1.0001 && v / step <= 8; v += step) {
      var key = String(Math.round(v)); keep[key] = 1;
      var tk = bcr.ticks[key];
      if (!tk) { tk = document.createElement('div'); tk.className = 'bcr-tick'; tk.innerHTML = '<span class="num"></span>'; axis.appendChild(tk); bcr.ticks[key] = tk; }
      tk.style.left = (v / max * 100).toFixed(3) + '%';
      tk.firstChild.textContent = bcr.metric === 'videos' ? fmt(Math.round(v)) : jp(Math.round(v));
    }
    Object.keys(bcr.ticks).forEach(function (key) { if (!keep[key]) { bcr.ticks[key].remove(); delete bcr.ticks[key]; } });
    document.getElementById('bcr-date').textContent = (bcr.pos > bcr.now ? '予測 ' : '') + BCR.dates[Math.round(bcr.pos)].replace(/-/g, '.');
    return moving;
  }
  function bcrSetup() {
    var seek = document.getElementById('bcr-seek'), mark = document.getElementById('bcr-now'), hasFc = bcrLast() > bcr.now;
    seek.max = bcrLast();
    mark.hidden = !hasFc;
    mark.style.left = 'calc(' + (bcr.now / bcrLast() * 100) + '% + ' + (8 - bcr.now / bcrLast() * 16) + 'px)';   // つまみの幅の分だけずらす
    document.getElementById('bcr-fc-note').hidden = !hasFc;
    bcrNote();
    document.querySelectorAll('#bcr-n .vt').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('#bcr-n .vt').forEach(function (x) { x.classList.toggle('on', x === b); });
        bcr.n = +b.dataset.n; bcrNote(); bcrKick();   // 再生位置はそのまま、行の高さと本数だけ変える
      });
    });
    document.querySelectorAll('#bcr-skip .vt').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('#bcr-skip .vt').forEach(function (x) { x.classList.toggle('on', x === b); });
        bcr.skip = +b.dataset.skip; bcrNote(); bcrKick();
      });
    });
    seek.addEventListener('input', function () { bcr.pos = +seek.value; bcr.playing = false; bcrBtn(); bcrKick(); });
    document.getElementById('bcr-play').addEventListener('click', function () {
      if (bcr.playing) bcr.playing = false;
      else { if (bcr.pos >= bcrLast()) bcr.pos = 0; bcr.playing = true; }
      bcrBtn(); bcrKick();
    });
    var sp = document.getElementById('bcr-speed');
    sp.addEventListener('click', function () {
      bcr.speed = BCR_SPEEDS[(BCR_SPEEDS.indexOf(bcr.speed) + 1) % BCR_SPEEDS.length];
      sp.textContent = bcr.speed + 'x';
    });
    document.querySelectorAll('#bcr-toggle .tg').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.bm === bcr.metric) return;
        document.querySelectorAll('#bcr-toggle .tg').forEach(function (x) { x.classList.toggle('on', x === b); });
        bcr.metric = b.dataset.bm; bcrMoveInd(); bcrToNow();
      });
    });
    window.addEventListener('resize', function () { if (BCR) { bcrMoveInd(); bcrKick(); } });
  }
  function renderBarRace() {
    var sec = document.getElementById('bcr'); if (!sec) return;
    if (BCR) { bcrMoveInd(); bcrToNow(); return; }
    if (bcrLoading) return; bcrLoading = true;
    fetch(GBASE + 'assets/barrace.json?v=' + encodeURIComponent(window.PBERS_UPDATED || ''))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        bcrLoading = false;
        if (!d || !d.dates || d.dates.length < 2) { sec.hidden = true; return; }
        BCR = d; bcrForecast(); bcrSetup();
        if (currentView === 'race') { bcrMoveInd(); bcrToNow(); }
      })
      .catch(function () { bcrLoading = false; sec.hidden = true; });
  }

  function renderRace() {
    var host = document.getElementById('race-list'); if (!host) return;
    if (!RACE.length) { host.innerHTML = '<div class="race-empty">いま接戦中の組はありません（記録が増えると表示されます）。</div>'; return; }
    host.innerHTML = '';
    RACE.forEach(function (race, gi) {
      var m = race.members;
      var subs = m.map(function (x) { return x.subs || 0; });
      var gap = Math.max.apply(null, subs) - Math.min.apply(null, subs);
      var title = race.special ? '<div class="race-title">👑 ' + esc(race.title || '首位争い TOP3') + '</div>' : '';
      var head = '<div class="race-head">' + m.map(function (x, mi) {
        var rk = race.special ? '<span class="race-rank">' + (mi + 1) + '</span>' : '';
        return '<div class="race-ch" style="--c:' + x.color + '">' + rk + '<img src="' + avSize(x.avatar, 96) + '" alt="" onerror="this.style.visibility=\'hidden\'">' +
          '<div><div class="ln" style="color:' + x.color + '">' + esc(x.name) + '</div><div class="ls">' + jp(x.subs) + '人</div></div></div>';
      }).join('') + '<span class="race-gap">差 ' + fmt(gap) + '人</span></div>';
      var card = document.createElement('div'); card.className = 'race-card' + (race.special ? ' race-special' : '');
      card.innerHTML = title + head + '<div class="race-chart" data-gi="' + gi + '"></div>';
      host.appendChild(card);
    });
    host.querySelectorAll('.race-chart').forEach(buildRaceChart);
  }

  /* ---- settings: genre visibility ---- */
  function applyGenre() { if (BCR) bcrKick(); build(); renderTiers(); renderGrowth(); renderNews(); renderXDash(); replay(); playGrowth(); riseRender(false); renderDashRise(); }
  function updateGenreCounts() {
    var counts = {}; ALL.forEach(function (d) { counts[d.genre] = (counts[d.genre] || 0) + 1; });
    document.querySelectorAll('.g-count').forEach(function (el) { el.textContent = (counts[el.dataset.genre] || 0) + ' ch'; });
  }
  function setupSettings() {
    var gear = document.getElementById('gear');
    var panel = document.getElementById('settings');
    var listEl = document.getElementById('genre-list');
    if (!gear || !panel || !listEl) return;
    GENRES.forEach(function (g) {
      var it = document.createElement('div');
      it.className = 'genre-item' + (genreOn[g.label] ? ' on' : '');
      it.innerHTML = '<span class="box"></span><span class="g-label">' + esc(g.label) + '</span>' +
        '<span class="g-count" data-genre="' + esc(g.label) + '"></span>';
      it.addEventListener('click', function () {
        genreOn[g.label] = !genreOn[g.label];
        it.classList.toggle('on', genreOn[g.label]);
        applyGenre();
      });
      listEl.appendChild(it);
    });
    updateGenreCounts();
    if (isAdminLS()) {   // 管理者のみ: サイト全体の広告枠プレビュー(左右/上部)
      var ad = document.createElement('div'); ad.className = 'settings-ad';
      ad.innerHTML = '<div class="settings-title" style="margin-top:14px">広告プレビュー（管理者）</div>' +
        '<div class="sad-row" id="sad-row">' +
          '<button type="button" class="sad-b" data-adsite="">なし</button>' +
          '<button type="button" class="sad-b" data-adsite="rails">左右</button>' +
          '<button type="button" class="sad-b" data-adsite="banner">上部</button>' +
          '<button type="button" class="sad-b" data-adsite="both">左右＋上部</button>' +
        '</div><div class="sad-note">全ページに枠イメージを表示（実広告ではありません）</div>';
      panel.appendChild(ad);
      var row = ad.querySelector('#sad-row');
      var markAdSite = function () { row.querySelectorAll('.sad-b').forEach(function (b) { b.classList.toggle('on', (b.dataset.adsite || '') === adSite()); }); };
      markAdSite();
      row.addEventListener('click', function (e) { var b = e.target.closest('.sad-b'); if (!b) return; saveAdSite(b.dataset.adsite || ''); markAdSite(); applyAdPreview(); });
    }
    gear.addEventListener('click', function (e) {
      e.stopPropagation();
      var willOpen = panel.hidden; panel.hidden = !willOpen;
      gear.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', function (e) {
      if (!panel.hidden && !panel.contains(e.target) && e.target !== gear) {
        panel.hidden = true; gear.setAttribute('aria-expanded', 'false');
      }
    });
  }

  /* ---- share (X / copy) ---- */
  function shareText() {
    var vis = ALL.filter(genreVisible);
    var ss = vis.reduce(function (s, d) { return s + (d.subs || 0); }, 0);
    var vv = vis.reduce(function (s, d) { return s + (d.views || 0); }, 0);
    return '現在のポーランドボーラー界隈の合計登録者数は' + jp(ss) + '人、総再生数は' + jp(vv) + '回です！ #ポーランドボール';
  }
  function setupShare() {
    var url = location.origin + location.pathname;
    var x = document.querySelector('#share-home [data-share="x"]');
    var c = document.querySelector('#share-home [data-share="copy"]');
    if (x) x.addEventListener('click', function () { window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(shareText()) + '&url=' + encodeURIComponent(url), '_blank', 'noopener'); });
    if (c) c.addEventListener('click', function () { if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { c.textContent = 'コピーしました'; setTimeout(function () { c.textContent = 'リンクをコピー'; }, 1500); }); });
  }

  /* ---- latest videos (WebSub) ---- */
  function timeAgo(iso) {
    var t = Date.parse(iso); if (!t) return '';
    var s = (Date.now() - t) / 1000;
    if (s < 3600) return Math.max(1, Math.floor(s / 60)) + '分前';
    if (s < 86400) return Math.floor(s / 3600) + '時間前';
    return Math.floor(s / 86400) + '日前';
  }
  function chById(cid) { for (var i = 0; i < ALL.length; i++) { if (chId(ALL[i]) === cid) return ALL[i]; } return null; }
  var VIDEOS_CACHE = null, VIDEOS_TS = 0;
  function loadVideos(force) {
    var api = window.PBERS_VIDEOS_API; if (!api) return Promise.resolve([]);
    if (!force && VIDEOS_CACHE && (Date.now() - VIDEOS_TS < 45000)) return Promise.resolve(VIDEOS_CACHE);
    return fetch(api).then(function (r) { return r.ok ? r.json() : []; }).then(function (list) {
      list = (list || []).filter(function (v) { return v.title && v.title !== 'YouTube video feed' && chById(v.cid); })   // 掲載中のチャンネルのみ(引退・削除は除外)
                         .sort(function (a, b) { return (Date.parse(b.published) || 0) - (Date.parse(a.published) || 0); });
      VIDEOS_CACHE = list; VIDEOS_TS = Date.now(); return list;
    }).catch(function () { return VIDEOS_CACHE || []; });
  }
  function vidCard(v) {
    var ch = chById(v.cid), name = ch ? ch.name : '', color = ch ? ch.color : '#8d8986', av = ch ? ch.avatar : '';
    return '<a class="vid' + (v.short ? ' short' : '') + '" href="' + v.url + '" target="_blank" rel="noopener">' +
      '<div class="vid-thumb"><img loading="lazy" src="' + v.thumb + '" alt="" onerror="this.style.visibility=\'hidden\'"></div>' +
      '<div class="vid-meta"><div class="vid-title">' + esc(v.title) + '</div>' +
      '<div class="vid-ch">' + (av ? '<img src="' + av + '" alt="" onerror="this.style.display=\'none\'">' : '') +
      '<span class="vid-nm" style="color:' + color + '">' + esc(name) + '</span>' +
      '<span class="vid-ago">' + timeAgo(v.published) + '</span></div></div></a>';
  }
  function renderVideos() {   // 最新動画タブ: 横動画/ショートを分けて全件
    var host = document.getElementById('videos-root'); if (!host) return;
    if (!window.PBERS_VIDEOS_API) { host.innerHTML = '<div class="fc-empty">最新動画は準備中です。</div>'; return; }
    loadVideos().then(function (list) {
      if (!list.length) { host.innerHTML = '<div class="fc-empty">まだ新着がありません。</div>'; return; }
      var longs = list.filter(function (v) { return !v.short; });
      var shorts = list.filter(function (v) { return v.short; });
      host.innerHTML =
        '<div class="fc-h3">横動画 <span class="fc-en">Videos</span> <span class="v-count">' + longs.length + '</span></div>' +
        '<div class="vid-grid">' + (longs.length ? longs.map(vidCard).join('') : '<div class="fc-empty">なし</div>') + '</div>' +
        '<div class="fc-h3" style="margin-top:34px">ショート <span class="fc-en">Shorts</span> <span class="v-count">' + shorts.length + '</span></div>' +
        '<div class="vid-grid short">' + (shorts.length ? shorts.map(vidCard).join('') : '<div class="fc-empty">なし</div>') + '</div>';
    });
  }

  /* ---- init ---- */
  // 日本/海外の切替トグル: 現在のエディションをハイライト
  document.querySelectorAll('.edsw-opt').forEach(function (a) {
    a.classList.toggle('on', a.getAttribute('data-ed') === GBASE);
  });
  if (!ALL.length) {
    // 空ロスター(海外向けの準備中など): データ描画はスキップし、ページを壊さない。タブ操作は有効。
    var _cap = document.getElementById('total-cap'); if (_cap) _cap.textContent = '準備中 / Coming soon';
    var _tot = document.getElementById('total'); if (_tot) _tot.textContent = '—';
    var _sub = document.getElementById('total-sub'); if (_sub) _sub.textContent = 'まもなくチャンネルが追加されます';
    setupTabs();
    setupSettings();
    return;
  }
  build();
  renderNews();
  renderXDash();
  // 最新動画タブを定期的に自動更新(開きっぱなしでもライブ反映)
  if (window.PBERS_VIDEOS_API) {
    setInterval(function () {
      loadVideos(true).then(function () {
        if (VIEWS.videos && !VIEWS.videos.hidden) renderVideos();
      });
    }, 60000);
  }
  setupShare();
  renderTiers();
  setupTierToggle();
  setupSettings();
  renderGrowth();
  renderTrend();
  setupGrowth();
  setupGrowthZoom();
  setupGrowthSlider();
  riseRender(false);
  setupRise();
  setupRiseZoom();
  setupRiseSlider();
  renderDashVote();
  renderDashRise();
  setupBoard();
  setupTheme();
  applyAdPreview();
  setupTabs();
  setupDonutHover();
  setupColScroll();
  moveInd(document.querySelector('#toggle .tg.on'));
  var _rz;
  window.addEventListener('resize', function () {
    moveInd(document.querySelector('#toggle .tg.on')); showTotal();
    clearTimeout(_rz); _rz = setTimeout(function () {
      if (!VIEWS.growth.hidden) renderTrend();
      if (VIEWS.news && !VIEWS.news.hidden) document.querySelectorAll('#news-feed .ov-chart').forEach(buildOvChart);
      if (VIEWS.race && !VIEWS.race.hidden) document.querySelectorAll('#race-list .race-chart').forEach(buildRaceChart);
    }, 200);
  });
  observe(document.querySelector('.donut-stage'), playDonut);
  observe(document.getElementById('col-scroll'), playCols);   // observe the viewport-width container, not the wide flex
})();
