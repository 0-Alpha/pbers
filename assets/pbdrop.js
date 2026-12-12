/* PBドロップ: 同じ国どうしがくっつくと1段上の国になる落ち物パズル。
 * 物理は自前の Verlet(円だけ)。描画は render.js(YMM4 と同じ組み方のPBボール)。
 * 使い方: PBDropGame.mount(要素, { base: 素材フォルダ, store: ベストの保存キー, reserveH: 画面の高さから引く分,
 *   onStart(), onOver({score, drops, tier}, slot) … slot はおしまい画面の中の空き場所(ランキング登録などを入れる),
 *   debug: window.PBDrop(確認用の操作)を出すか })
 * pbers へは render.js → assets/pbdrop-render.js、game.js → assets/pbdrop.js、pbdrop.css → style.css の末尾、assets/ → assets/drop/ にコピーする */
(function () {
  'use strict';

  // ── 盤面(world 座標。1 = CSS で約1px) ──
  var W = 420, BOX_H = 600, TOP = 110, H = TOP + BOX_H;   // 上の TOP は手持ちのボールと次のボールの場所
  var LINE_Y = TOP + 24;          // これより上にはみ出したまま OVER_SEC 秒でおしまい
  var OVER_SEC = 2.5;
  var G = 1500, SUB = 8, DT = 1 / 60, VMAX = 3.5;
  var MU_BALL = 0.25, MU_WALL = 0.2, MU_FLOOR = 0.5, E = 0.12;   // E: 反発係数(0 = 跳ねない)   // 摩擦(すべりを1回でどれだけ減らすか)   // VMAX: 1サブステップで動ける最大(≈1700/秒)

  // 段(小さい順)。flagW は顔空間での国旗の幅、flagY は国旗の上下位置(元のテンプレは Y40〜43)
  // 大きさは本家の比率(小さい順に 24,32,40,56,64,72,84,96,128,160,192 / 箱の幅640)を箱の幅420に合わせたもの
  var TIERS = [
    { key: 'nl', name: 'オランダ', r: 15.75 },
    { key: 'kr', name: '韓国', r: 21 },
    { key: 'it', name: 'イタリア', r: 26.25 },
    { key: 'fr', name: 'フランス', r: 36.75 },
    { key: 'de', name: 'ドイツ', r: 42 },
    { key: 'ja', name: '日本', r: 47.25 },
    { key: 'uk', name: 'イギリス', r: 55.1 },
    { key: 'cn', name: '中国', r: 63 },
    { key: 'ru', name: 'ロシア', r: 84 },
    { key: 'us', name: 'アメリカ', r: 105 },
    { key: 'pl', name: 'ポーランド', r: 126 }
  ];
  // 国旗(顔空間)。w = 画像全体の幅、x/y = 中心の位置。テンプレの拡大率に合わせた
  //   ロシアなど 1920×143.6%、ドイツ 158.8%、イタリア/フランス 173.6%、日本2 3840×84.9%、イギリス 130%
  //   アメリカ 3840×82.1%・右へ(過去の動画 42Project の位置)。サングラスも 42Project と同じ位置
  //   韓国は余白を足した画像(太極が約8割の大きさ)。中国は左に赤を3割足した画像を右へ寄せて星を見せる
  var FLAGS = {
    nl: { w: 2757, y: 43.1 }, kr: { w: 2757, y: 43.1 }, it: { w: 3333, y: 43.1 }, fr: { w: 3333, y: 43.1 },
    de: { w: 3049, y: 43.1 }, ja: { w: 3260, y: 43.1 },
    uk: { w: 2496, y: 43.1, acc: { key: 'glasses', x: -113.6, y: 91.2, zoom: 1.957 } },   // メガネはテンプレの位置(X-64.6)から、目を中央にそろえた分(-49)だけ左へ
    cn: { w: 3584, x: 6, y: 43.1 },   // 中身の中心は +420(右へ)
    ru: { w: 2757, y: 43.1 },
    us: { w: 3152, x: 300, y: 50, acc: { key: 'sunglasses', x: 3, y: 100.8, zoom: 1.8 } },   // サングラスは 42Project より大きく(レンズの位置は同じ)
    pl: { w: 2940, y: 43.1 }
  };
  var ROLL_VIEW = 0.5;   // 見た目の回転は物理の半分(ボール2は真円でないので、速く回ると違和感が出る)
  var DROP_TIERS = 5;             // 落とすボールは下から5段まで
  var FACE_MAX_X = 100, FACE_MAX_Y = 45;   // 顔(国旗+目)を動かせる量(顔空間)。大きいと反対側の黒いボールが見える

  var EYES = ['normal', 'blink', 'joy', 'squeeze', 'smile', 'surprise', 'shock', 'angry', 'rage', 'cry', 'side', 'smirk', 'hate'];

  function mount(root, opts) {
  opts = opts || {};
  var BASE = opts.base || 'assets/', STORE = opts.store || 'pbdrop_best', RESERVE_H = opts.reserveH || 150;
  root.innerHTML =
    '<div class="pbd">' +
      '<div class="pbd-head"><div class="pbd-sc"><span>スコア<b class="pbd-score">0</b></span><span>ベスト<b class="pbd-best">0</b></span></div>' +
        '<button type="button" class="pbd-btn pbd-restart">やり直す</button></div>' +
      '<div class="pbd-wrap"><div class="pbd-box"></div><div class="pbd-line"></div><canvas class="pbd-stage"></canvas>' +
        '<div class="pbd-banner" hidden></div>' +
        '<div class="pbd-over" hidden><div class="pbd-over-t">おしまい</div><div class="pbd-over-sc"></div><div class="pbd-slot"></div><button type="button" class="pbd-btn pbd-again">もう一回</button></div></div>' +
      '<div class="pbd-ladder">同じ国がくっつくと1段上の国になる<ol class="pbd-ladder-ol"></ol></div>' +
      '<p class="pbd-hint">クリック / タップで落とす(← → と Space でも)</p><p class="pbd-err"></p>' +
    '</div>';
  function q(c) { return root.querySelector('.' + c); }
  var canvas = q('pbd-stage');
  var renderer;
  try { renderer = new PBRender.Renderer(canvas); }
  catch (e) { q('pbd-err').textContent = 'このブラウザでは遊べません(WebGL2 が使えない)'; return null; }
  var scoreEl = q('pbd-score'), bestEl = q('pbd-best');
  var overEl = q('pbd-over'), lineEl = q('pbd-line');
  var ladderEl = q('pbd-ladder-ol');

  var balls = [], nextId = 1, score = 0, best = 0;
  try { best = +(localStorage.getItem(STORE) || 0); } catch (e) {}
  var held = null, nextTier = 0, cursorX = W / 2, dropCool = 0, overTimer = 0, gameOver = false, time = 0;
  var lastDrop = null, drops = 0, topTier = 0;

  function rand(a, b) { return a + Math.random() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function makeBall(tier, x, y) {
    var t = TIERS[tier];
    return {
      id: nextId++, tier: tier, x: x, y: y, px: x, py: y, r: t.r,
      born: time, merged: -9, dropped: -9,
      angle: 0, w: 0, squash: 0, sqv: 0, pressure: 0,
      faceX: 0, faceY: 0, lookX: 0, lookY: 0, lookUntil: 0,
      calmUntil: 0, blinkAt: time + rand(1, 4), expr: 'normal', vx: 0, vy: 0
    };
  }

  function newHeld() {
    held = makeBall(nextTier, cursorX, TOP - TIERS[nextTier].r - 6);
    held.isHeld = true;
    nextTier = Math.floor(Math.random() * DROP_TIERS);
  }

  function reset() {
    balls = []; ghosts = []; score = 0; overTimer = 0; gameOver = false; lastDrop = null; drops = 0; topTier = 0;
    q('pbd-slot').innerHTML = '';
    if (opts.onStart) opts.onStart();
    nextTier = Math.floor(Math.random() * 3);
    newHeld();
    overEl.hidden = true;
    updateScore();
  }

  function drop() {
    if (!held || gameOver || dropCool > 0) return;
    held.isHeld = false;
    held.x = held.px = clamp(cursorX, held.r, W - held.r);
    held.dropped = time;
    balls.push(held);
    lastDrop = held;
    drops++;
    if (held.tier > topTier) topTier = held.tier;
    held = null;
    dropCool = 0.55;
  }

  function updateScore() {
    scoreEl.textContent = score.toLocaleString('ja-JP');
    if (score > best) { best = score; try { localStorage.setItem(STORE, best); } catch (e) {} }
    bestEl.textContent = best.toLocaleString('ja-JP');
  }

  // ── 物理 ──
  function physics() {
    var h = DT / SUB, i, j, a, b;
    for (i = 0; i < balls.length; i++) { a = balls[i]; a.vx0 = a.x - a.px; a.vy0 = a.y - a.py; a.press = 0; }
    var merges = [];
    for (var s = 0; s < SUB; s++) {
      for (i = 0; i < balls.length; i++) {
        a = balls[i];
        var damp = time < a.calmUntil ? 0.9 : 0.999;   // 合体の近くは少しの間だけ強く減速(はね防止)
        var vx = (a.x - a.px) * damp, vy = (a.y - a.py) * damp;
        var sp = Math.hypot(vx, vy);
        if (sp > VMAX) { vx *= VMAX / sp; vy *= VMAX / sp; }   // 重なりの押し戻しが速度になって吹き飛ぶのを防ぐ
        a.px = a.x; a.py = a.y;
        a.x += vx; a.y += vy + G * h * h;
        a.w *= 0.998;
        a.angle += a.w;
      }
      for (var it = 0; it < 2; it++) {
        for (i = 0; i < balls.length; i++) {
          a = balls[i];
          for (j = i + 1; j < balls.length; j++) {
            b = balls[j];
            var dx = b.x - a.x, dy = b.y - a.y, rr = a.r + b.r, d2 = dx * dx + dy * dy;
            if (d2 >= rr * rr || d2 === 0) continue;
            var d = Math.sqrt(d2), ov = rr - d, nx = dx / d, ny = dy / d;
            if (a.tier === b.tier && !a.dead && !b.dead && a.tier < TIERS.length) {
              a.dead = b.dead = true;
              merges.push([a, b]);
              continue;
            }
            var ma = a.r * a.r, mb = b.r * b.r, k = ov / (ma + mb);
            // 押し戻した分は速度にしない(px も一緒に動かす)。速度にすると跳ねすぎる
            a.x -= nx * k * mb; a.y -= ny * k * mb;
            b.x += nx * k * ma; b.y += ny * k * ma;
            a.px -= nx * k * mb; a.py -= ny * k * mb;
            b.px += nx * k * ma; b.py += ny * k * ma;
            // 近づく向きの速度だけ止めて、少しだけ返す(反発係数 E)
            var vn = ((b.x - b.px) - (a.x - a.px)) * nx + ((b.y - b.py) - (a.y - a.py)) * ny;
            if (vn < 0) {
              var J = -(1 + E) * vn;
              a.px += nx * J * mb / (ma + mb); a.py += ny * J * mb / (ma + mb);
              b.px -= nx * J * ma / (ma + mb); b.py -= ny * J * ma / (ma + mb);
            }
            a.press += ov; b.press += ov;
            // 接点のすべりを摩擦で減らす(並進と回転の両方に分ける。円板 I = m r²/2)
            var tx = -ny, ty = nx;
            var slip = ((b.x - b.px) - (a.x - a.px)) * tx + ((b.y - b.py) - (a.y - a.py)) * ty - a.w * a.r - b.w * b.r;
            var jj = MU_BALL * slip / (3 * (1 / ma + 1 / mb));
            a.px -= tx * jj / ma; a.py -= ty * jj / ma;
            b.px += tx * jj / mb; b.py += ty * jj / mb;
            a.w += 2 * jj / (ma * a.r);
            b.w += 2 * jj / (mb * b.r);
          }
        }
        for (i = 0; i < balls.length; i++) {
          a = balls[i];
          // 壁と床: 接点のすべり(並進+回転)を摩擦で減らす → 転がる
          var sl, jw;
          if (a.x < a.r) { a.x = a.r; if (a.x - a.px < 0) a.px = a.x + (a.x - a.px) * E; sl = (a.y - a.py) - a.w * a.r; jw = MU_WALL * sl / 3; a.py += jw; a.w += 2 * jw / a.r; }
          if (a.x > W - a.r) { a.x = W - a.r; if (a.x - a.px > 0) a.px = a.x + (a.x - a.px) * E; sl = (a.y - a.py) + a.w * a.r; jw = MU_WALL * sl / 3; a.py += jw; a.w -= 2 * jw / a.r; }
          if (a.y > H - a.r) { a.y = H - a.r; if (a.y - a.py > 0) a.py = a.y + (a.y - a.py) * E; sl = (a.x - a.px) - a.w * a.r; jw = MU_FLOOR * sl / 3; a.px += jw; a.w += 2 * jw / a.r; }
        }
      }
      if (merges.length) { doMerges(merges); merges = []; }
    }
    for (i = 0; i < balls.length; i++) {
      a = balls[i];
      a.r += (TIERS[a.tier].r - a.r) * 0.12;   // 合体したボールは少しずつ大きくなる
      a.vx = a.x - a.px; a.vy = a.y - a.py;
      // ぶつかった強さ(速度の急な変化)で潰れる
      var hit = Math.hypot(a.vx - a.vx0, a.vy - a.vy0);
      if (hit > 1.2) { a.sqv += Math.min(0.06, hit * 0.012); if (hit > 2.2) a.hitAt = time; }
      a.pressure += (a.press / a.r - a.pressure) * 0.08;
    }
  }

  function doMerges(list) {
    var add = [];
    list.forEach(function (p) {
      var a = p[0], b = p[1];
      var t = a.tier + 1;
      score += (a.tier + 1) * (a.tier + 2) / 2;
      if (t >= TIERS.length) {   // 最上段どうし(ダブルポーランド): 両方消えて大ボーナス
        topTier = TIERS.length;
        score += DOUBLE_BONUS;
        ghosts.push(ghostOf(a), ghostOf(b));
        celebrateUntil = time + 2;
        showBanner('ダブル' + TIERS[a.tier].name + '!  +' + DOUBLE_BONUS);
        return;
      }
      if (t > topTier) topTier = t;
      var m = makeBall(t, (a.x + b.x) / 2, (a.y + b.y) / 2);
      m.r = Math.max(a.r, b.r);
      m.px = m.x - (a.x - a.px + b.x - b.px) / 2 * 0.3;   // 勢いはほとんど引き継がない
      m.py = m.y - (a.y - a.py + b.y - b.py) / 2 * 0.3;
      m.calmUntil = time + 0.35;
      // 大きくなる間に押される周りのボールも落ち着かせる
      balls.forEach(function (o) {
        if (Math.hypot(o.x - m.x, o.y - m.y) < TIERS[t].r * 2.5) o.calmUntil = time + 0.35;
      });
      m.merged = time;
      m.sqv = -0.02;
      m.faceX = (a.faceX + b.faceX) / 2; m.faceY = (a.faceY + b.faceY) / 2;
      m.angle = a.angle; m.w = (a.w + b.w) / 2;
      add.push(m);
    });
    balls = balls.filter(function (x) { return !x.dead; }).concat(add);
    updateScore();
  }

  var DOUBLE_BONUS = 300, ghosts = [], celebrateUntil = -9, bannerTimer = 0;
  var bannerEl = q('pbd-banner');
  function ghostOf(b) { return { x: b.x, y: b.y, r: b.r, tier: b.tier, angle: b.angle, faceX: b.faceX, faceY: b.faceY, t0: time }; }
  function showBanner(text) {
    bannerEl.textContent = text;
    bannerEl.hidden = false;
    bannerEl.classList.remove('go'); void bannerEl.offsetWidth; bannerEl.classList.add('go');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { bannerEl.hidden = true; }, 2200);
  }

  // ── 顔(国旗と目をまとめて動かす)と表情 ──
  function face(b, dt) {
    var tx = 0, ty = 0;
    if (b.isHeld) {
      ty = 0.6;                                   // 手持ち: 下を見る
      tx = clamp((cursorX - b.x) / 60, -1, 1) * 0.5;
    } else if (lastDrop && lastDrop !== b && time - lastDrop.dropped < 1.4 && !lastDrop.dead) {
      var dx = lastDrop.x - b.x, dy = lastDrop.y - b.y, d = Math.hypot(dx, dy);
      if (d < 180) { tx = dx / d * 0.8; ty = dy / d * 0.8; }  // 近くに落ちてきたボールを見る
    } else {
      if (time > b.lookUntil) {                   // ときどき別の方を見る
        var r = Math.random();
        if (r < 0.65) { b.lookX = 0; b.lookY = 0; }
        else { var a = rand(0, Math.PI * 2); b.lookX = Math.cos(a) * rand(0.3, 0.8); b.lookY = Math.sin(a) * rand(0.3, 0.8); }
        b.lookUntil = time + rand(2.5, 6);
      }
      tx = b.lookX; ty = b.lookY;
    }
    if (!b.isHeld && time - b.dropped < 0.9) { tx *= 0.3; ty = 0.8; }   // 落下中は下を見る
    // ここまでは画面上の向き。顔はボールと一緒に回るので、回っている分だけ逆に回して顔の中の向きにする
    var th = b.angle * ROLL_VIEW, c = Math.cos(th), sn = Math.sin(th);
    var rx = c * tx + sn * ty, ry = -sn * tx + c * ty;
    // 動かせる範囲は顔の中で横長(楕円)。向きを変えずに、その向きで動かせる量だけ動かす
    var m = Math.hypot(rx, ry), gx = 0, gy = 0;
    if (m > 1e-6) {
      var ux = rx / m, uy = ry / m, reach = 1 / Math.hypot(ux / FACE_MAX_X, uy / FACE_MAX_Y);
      gx = ux * m * reach; gy = uy * m * reach;
    }
    var k = 1 - Math.exp(-dt * 4);
    b.faceX += (gx - b.faceX) * k;
    b.faceY += (gy - b.faceY) * k;

    var e = 'normal';
    if (gameOver) e = 'cry';
    else if (time - b.merged < 1.1 || time < celebrateUntil) e = 'joy';
    else if (time - (b.hitAt || -9) < 0.35) e = 'squeeze';
    else if (!b.isHeld && time - b.dropped < 0.9) e = 'surprise';
    else if (b.pressure > 0.5) e = 'rage';
    else if (b.pressure > 0.22) e = 'angry';
    else if (!b.isHeld && b.y - b.r < LINE_Y + 10 && time - b.dropped > 1) e = 'shock';
    if (e === 'normal' || e === 'angry') {
      if (time > b.blinkAt) { b.blinkUntil = time + 0.13; b.blinkAt = time + rand(2.2, 5.5); }
      if (time < b.blinkUntil) e = 'blink';
    }
    b.expr = e;

    // 潰れのばね
    b.sqv += -b.squash * 0.25 - b.sqv * 0.18;
    b.squash = clamp(b.squash + b.sqv, -0.2, 0.2);
  }

  // ── ループ ──
  var acc = 0, last = performance.now(), alive = true;
  function frame(now) {
    if (!root.isConnected || !root.contains(canvas)) { destroy(); return; }   // 別の画面に差し替えられたら止める
    var dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!canvas.offsetParent) { requestAnimationFrame(frame); return; }      // 見えていない間は止めておく
    acc += dt;
    while (acc >= DT) {
      time += DT;
      if (!gameOver) physics();
      acc -= DT;
    }
    if (dropCool > 0) { dropCool -= dt; if (dropCool <= 0 && !gameOver) newHeld(); }
    if (held) { held.x = clamp(cursorX, held.r, W - held.r); held.y = TOP - held.r - 6; }

    // おしまい判定: 落としてしばらく経ったボールが線より上にはみ出している
    if (!gameOver) {
      var out = balls.some(function (b) { return time - b.dropped > 1.2 && b.y - b.r < LINE_Y; });
      overTimer = out ? overTimer + dt : Math.max(0, overTimer - dt * 2);
      lineEl.classList.toggle('warn', overTimer > 0);
      if (overTimer > OVER_SEC) {
        gameOver = true; overEl.hidden = false; held = null;
        q('pbd-over-sc').textContent = score.toLocaleString('ja-JP') + ' 点';
        if (opts.onOver) opts.onOver({ score: score, drops: drops, tier: topTier }, q('pbd-slot'));
      }
    }

    var list = balls.slice();
    if (held) list.push(held);
    list.forEach(function (b) { face(b, dt); });
    var draw = list.map(toDraw);
    ghosts = ghosts.filter(function (g) { return time - g.t0 < 0.7; });
    ghosts.forEach(function (g) {
      var u = (time - g.t0) / 0.7, t = TIERS[g.tier], f = FLAGS[t.key];
      draw.push({ x: g.x, y: g.y - u * 40, r: g.r * (1 + u * 0.5), flag: t.key, flagW: f.w, flagX: f.x, flagY: f.y, acc: f.acc, eye: 'joy',
        faceX: g.faceX, faceY: g.faceY, tilt: g.angle * ROLL_VIEW, alpha: 1 - u });
    });
    // 次のボール(右上)
    var nt = TIERS[nextTier];
    var nf = FLAGS[nt.key];
    draw.push({ x: W - 30, y: 34, r: Math.min(nt.r, 22), flag: nt.key, flagW: nf.w, flagX: nf.x, flagY: nf.y, acc: nf.acc, eye: 'smile' });
    renderer.draw(draw);
    if (hitbox) drawHitbox(list);
    requestAnimationFrame(frame);
  }

  function toDraw(b) {
    var t = TIERS[b.tier], f = FLAGS[t.key];
    return {
      x: b.x, y: b.y, r: b.r, flag: t.key, flagW: f.w, flagX: f.x, flagY: f.y, acc: f.acc, eye: b.expr,
      faceX: b.faceX, faceY: b.faceY, tilt: b.angle * ROLL_VIEW, squash: b.squash
    };
  }

  // ── 当たり判定の表示(URL に #hit、または H キー) ──
  var hitbox = location.hash.indexOf('hit') >= 0, hitCv = null;
  function drawHitbox(list) {
    if (!hitCv) {
      hitCv = document.createElement('canvas');
      hitCv.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none';
      canvas.parentElement.appendChild(hitCv);
    }
    var cw = canvas.clientWidth, ch = canvas.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (hitCv.width !== Math.round(cw * dpr)) { hitCv.width = Math.round(cw * dpr); hitCv.height = Math.round(ch * dpr); hitCv.style.width = cw + 'px'; hitCv.style.height = ch + 'px'; }
    var x = hitCv.getContext('2d'), s = hitCv.width / W;
    x.clearRect(0, 0, hitCv.width, hitCv.height);
    x.lineWidth = 1.5 * dpr;
    list.forEach(function (b) {
      x.strokeStyle = b.isHeld ? 'rgba(0,160,80,.9)' : 'rgba(255,0,90,.9)';
      x.beginPath(); x.arc(b.x * s, b.y * s, b.r * s, 0, Math.PI * 2); x.stroke();
    });
  }
  function toggleHitbox() { hitbox = !hitbox; if (!hitbox && hitCv) hitCv.getContext('2d').clearRect(0, 0, hitCv.width, hitCv.height); }

  // ── 入力 ──
  function toWorldX(e) {
    var r = canvas.getBoundingClientRect();
    return (e.clientX - r.left) / r.width * W;
  }
  canvas.addEventListener('pointermove', function (e) { cursorX = toWorldX(e); });
  canvas.addEventListener('pointerdown', function (e) { cursorX = toWorldX(e); });
  canvas.addEventListener('pointerup', function (e) { cursorX = toWorldX(e); drop(); });
  function onKey(e) {
    if (!canvas.offsetParent) return;                                   // 見えていないときは何もしない
    var t = e.target && e.target.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); cursorX = clamp(cursorX - 18, 0, W); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); cursorX = clamp(cursorX + 18, 0, W); }
    else if (e.key === ' ') { e.preventDefault(); drop(); }
    else if (e.key === 'h' || e.key === 'H') toggleHitbox();
  }
  window.addEventListener('keydown', onKey);
  q('pbd-restart').addEventListener('click', reset);
  q('pbd-again').addEventListener('click', reset);

  // ── 大きさ ──
  function layout() {
    var wrap = canvas.parentElement;
    var maxW = Math.min(root.clientWidth || 360, 520), maxH = Math.max(380, window.innerHeight - RESERVE_H);
    var s = Math.min(maxW / W, maxH / H);
    var cw = Math.floor(W * s), ch = Math.floor(H * s);
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
    var box = q('pbd-box');
    box.style.width = cw + 'px';
    box.style.height = Math.floor(BOX_H * s) + 'px';
    box.style.top = Math.floor(TOP * s) + 'px';
    lineEl.style.top = Math.floor(LINE_Y * s) + 'px';
    wrap.style.height = ch + 'px';
    wrap.style.width = cw + 'px';
    renderer.resize(cw, ch, W, H);
  }
  window.addEventListener('resize', layout);
  function destroy() {
    if (!alive) return;
    alive = false;
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', layout);
    renderer.dispose();
  }

  ladderEl.innerHTML = TIERS.map(function (t) { return '<li>' + t.name + '</li>'; }).join('');

  var assets = { ball: BASE + 'ball.png', shade: BASE + 'shade.png', flags: {}, eyes: {}, accs: { sunglasses: BASE + 'acc/sunglasses.png', glasses: BASE + 'acc/glasses.png' } };
  TIERS.forEach(function (t) { assets.flags[t.key] = BASE + 'flags/' + t.key + '.png'; });
  EYES.forEach(function (k) { assets.eyes[k] = BASE + 'eyes/' + k + '.png'; });
  layout();
  requestAnimationFrame(layout);   // 表示直後は幅が決まっていないことがある
  renderer.load(assets).then(function () {
    if (!alive) return;
    reset();
    requestAnimationFrame(frame);
  }).catch(function (e) { q('pbd-err').textContent = '読み込めませんでした: ' + e.message; });

  var api = {   // 確認用(opts.debug のときだけ window.PBDrop に出す)
    balls: function () { return balls; }, TIERS: TIERS,
    double: function () { var t = TIERS.length - 1; PBDrop.spawn(t, 110, 400); PBDrop.spawn(t, 310, 400); },
    spawn: function (tier, x, y) { var b = makeBall(tier, x, y); b.dropped = time - 5; balls.push(b); return b; },
    destroy: destroy,
    over: function () { overTimer = OVER_SEC + 1; balls.push(Object.assign(makeBall(0, 200, 10), { dropped: -99 })); }
  };
  if (opts.debug) window.PBDrop = api;
  return api;
  }

  window.PBDropGame = { mount: mount, TIERS: TIERS };
})();
