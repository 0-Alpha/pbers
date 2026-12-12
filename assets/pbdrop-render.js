/* PBボールの描画(WebGL2)。YMM4 のテンプレ/PBボールプラグインと同じ順番で1体ずつ描く。
 *
 * 座標系(単位はどれも YMM4 のピクセル。画像の中心が原点)
 *   全体空間 … 元の全体グループの中。陰.png はここ(回さない)。physics の1ボール = 全体空間の半径 R_UNITS
 *   本体空間 … 元の G(シアー・縁取り)の中。全体空間 = 本体空間 × BODY_ZOOM。ボール2.png・縁取りはここ
 *   顔空間   … 元の魚眼グループの中。本体空間 = 顔空間 × FACE_ZOOM。国旗・目はここ
 *
 * 1ピクセルの流れ(PBBallProcessor と同じ)
 *   顔: 国旗の上に目 → 魚眼(Orthographic 120° 68.4、中心は顔空間の原点) → ×FACE_ZOOM → ボール2の形で切り抜き
 *   本体: 縁取り(25px #231D4E)付きの黒いボールの上に顔
 *   陰: 「白の上に陰を重ねた色」を本体に掛ける(D2D の乗算ブレンドは半透明で色が足されるので使わない)
 * 顔の移動 = 入れ子のグループ制御(国旗と目をまとめて動かす)。魚眼の中心は動かないので、顔が球の上を回り込む。
 * 影はなし(試作)。
 */
(function () {
  'use strict';

  var BODY_ZOOM = 1.024, FACE_ZOOM = 0.439;
  var FISH_ANGLE = 120 / 180 * Math.PI / 2, FISH_ZOOM = 0.684;   // YMM4 の Angle 120 → 内部では 60°
  var OUTLINE = 25, OUTLINE_COLOR = '#231D4E';
  var BASE_HALF = 550;          // 縁取り込みの黒ボール画像の半分の大きさ(本体空間)
  var EYE_HALF = 1000 * 1.785 / 2;   // 目: 1000px × 拡大178.5
  var R_UNITS = 452;            // 全体空間での当たり半径 = ボール2の外形+縁取りの、中心(+13)から見た平均半径(426〜480)
  var BOTTOM = 440;             // 絵の下端(潰れの軸)
  var CENTER_Y = 13;            // ボール2.png の絵の中心は画像の中心より少し下

  var VS = '#version 300 es\n' +
    'in vec2 aCorner;\n' +
    'uniform vec2 uCenter; uniform float uK; uniform float uSquash; uniform vec2 uView;\n' +
    'out vec2 vL;\n' +
    'void main(){\n' +
    '  vec2 L = aCorner * 640.0;\n' +
    '  vec2 pivot = vec2(0.0, ' + BOTTOM.toFixed(1) + ');\n' +           // 潰れは下端を軸に(中心点:下)
    '  vec2 Ls = pivot + vec2(1.0 + uSquash, 1.0 - uSquash) * (L - pivot);\n' +
    '  vec2 w = uCenter + uK * (Ls - vec2(0.0, ' + CENTER_Y.toFixed(1) + '));\n' +
    '  vL = L;\n' +
    '  gl_Position = vec4(w.x / uView.x * 2.0 - 1.0, 1.0 - w.y / uView.y * 2.0, 0.0, 1.0);\n' +
    '}';

  var FS = '#version 300 es\n' +
    'precision highp float;\n' +
    'in vec2 vL;\n' +
    'uniform sampler2D uBase, uMask, uShade, uFlag, uEye, uAcc;\n' +
    'uniform vec4 uFlagRect, uEyeRect, uAccRect, uBounds;\n' +
    'uniform float uTilt, uAlpha;\n' +
    'out vec4 o;\n' +
    'vec4 tex(sampler2D s, vec2 p, vec4 r){\n' +
    '  vec2 uv = (p - r.xy) / (r.zw - r.xy);\n' +
    '  vec4 c = texture(s, uv);\n' +                                   // 分岐の外で読む(ミップマップの微分を壊さない)
    '  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);\n' +
    '  return c * inside;\n' +
    '}\n' +
    'void main(){\n' +
    '  float cs = cos(uTilt), sn = sin(uTilt);\n' +
    '  vec2 b = mat2(cs, -sn, sn, cs) * vL / ' + BODY_ZOOM.toFixed(3) + ';\n' +   // 全体 → 本体(本体ごと回す。陰は回さない)
    '  vec4 base = tex(uBase, b, vec4(' + (-BASE_HALF) + '.0, ' + (-BASE_HALF) + '.0, ' + BASE_HALF + '.0, ' + BASE_HALF + '.0));\n' +
    '  float m = tex(uMask, b, vec4(-500.0, -500.0, 500.0, 500.0)).a;\n' +
    // 魚眼(YMM4 FishEyeLens.hlsl の正射影・正変換をそのまま)
    '  vec2 p = b / ' + FACE_ZOOM.toFixed(3) + ';\n' +
    '  float size = max(length(uBounds.xy), length(uBounds.zw));\n' +
    '  float A = ' + FISH_ANGLE.toFixed(7) + ';\n' +
    '  float f = size / tan(A);\n' +
    '  float size2 = f * sin(A);\n' +
    '  float rate = size2 / size / ' + FISH_ZOOM.toFixed(3) + ';\n' +
    '  float lp = length(p);\n' +
    '  float d = lp * rate;\n' +
    '  float t = asin(min(d / f, 0.999999));\n' +
    '  vec2 src = lp > 1e-4 ? p / lp * (f * tan(t)) : vec2(0.0);\n' +
    '  float ok = step(d, size2) * step(uBounds.x, src.x) * step(src.x, uBounds.z) * step(uBounds.y, src.y) * step(src.y, uBounds.w);\n' +
    '  vec4 fl = tex(uFlag, src, uFlagRect);\n' +
    '  vec4 ey = tex(uEye, src, uEyeRect);\n' +
    '  vec4 ac = tex(uAcc, src, uAccRect);\n' +                          // 小物(サングラスなど。魚眼・切り抜きあり)
    '  vec4 face = ey + fl * (1.0 - ey.a);\n' +
    '  face = (ac + face * (1.0 - ac.a)) * ok * m;\n' +
    '  vec4 body = face + base * (1.0 - face.a);\n' +
    '  vec4 sh = tex(uShade, vL, vec4(-500.0, -500.0, 500.0, 500.0));\n' +
    '  vec3 factor = sh.rgb + (1.0 - sh.a);\n' +                        // 白の上に陰(乗算済みアルファ)
    '  o = vec4(body.rgb * factor, body.a) * uAlpha;\n' +
    '}';

  function Renderer(canvas) {
    var gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: true, alpha: true });
    if (!gl) throw new Error('WebGL2 が使えません');
    this.gl = gl;
    this.canvas = canvas;
    var prog = link(gl, VS, FS);
    this.prog = prog;
    this.u = {};
    ['uCenter', 'uK', 'uSquash', 'uView', 'uBase', 'uMask', 'uShade', 'uFlag', 'uEye', 'uAcc', 'uFlagRect', 'uEyeRect', 'uAccRect', 'uBounds', 'uTilt', 'uAlpha']
      .forEach(function (n) { this.u[n] = gl.getUniformLocation(prog, n); }, this);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    var loc = gl.getAttribLocation(prog, 'aCorner');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.flags = {};
    this.eyes = {};
    this.accs = {};
    this.none = texture(gl, emptyCanvas());
  }

  Renderer.prototype.load = function (assets) {
    var self = this, gl = this.gl;
    var jobs = [];
    function img(src) {
      return new Promise(function (ok, ng) {
        var im = new Image();
        im.onload = function () { ok(im); };
        im.onerror = function () { ng(new Error('読み込めない: ' + src)); };
        im.src = src;
      });
    }
    jobs.push(img(assets.ball).then(function (im) {
      self.mask = texture(gl, im);
      self.base = texture(gl, makeBase(im));
    }));
    jobs.push(img(assets.shade).then(function (im) { self.shade = texture(gl, im); }));
    Object.keys(assets.flags).forEach(function (k) {
      jobs.push(img(assets.flags[k]).then(function (im) { self.flags[k] = { tex: texture(gl, im), aspect: im.height / im.width }; }));
    });
    Object.keys(assets.accs || {}).forEach(function (k) {
      jobs.push(img(assets.accs[k]).then(function (im) { self.accs[k] = texture(gl, im); }));
    });
    Object.keys(assets.eyes).forEach(function (k) {
      jobs.push(img(assets.eyes[k]).then(function (im) { self.eyes[k] = texture(gl, im); }));
    });
    return Promise.all(jobs);
  };

  // 縁取り込みの黒いボール(本体空間 ±BASE_HALF)。YMM4: ボール2 単色化(黒100) → 縁取り 25px
  function makeBase(ballImg) {
    var S = BASE_HALF * 2, off = BASE_HALF - 500;
    var tint = document.createElement('canvas');
    tint.width = tint.height = 1000;
    var tc = tint.getContext('2d');
    tc.drawImage(ballImg, 0, 0, 1000, 1000);
    tc.globalCompositeOperation = 'source-in';
    tc.fillStyle = OUTLINE_COLOR;
    tc.fillRect(0, 0, 1000, 1000);
    var c = document.createElement('canvas');
    c.width = c.height = S;
    var x = c.getContext('2d');
    for (var r = OUTLINE; r > 0; r -= 6) {
      for (var i = 0; i < 64; i++) {
        var a = i / 64 * Math.PI * 2;
        x.drawImage(tint, off + Math.cos(a) * r, off + Math.sin(a) * r);
      }
    }
    var black = document.createElement('canvas');
    black.width = black.height = 1000;
    var bc = black.getContext('2d');
    bc.drawImage(ballImg, 0, 0, 1000, 1000);
    bc.globalCompositeOperation = 'source-in';
    bc.fillStyle = '#000';
    bc.fillRect(0, 0, 1000, 1000);
    x.drawImage(black, off, off);
    return c;
  }

  Renderer.prototype.dispose = function () {   // WebGL の文脈を返す(ブラウザは同時に持てる数が限られる)
    var ext = this.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  };

  Renderer.prototype.resize = function (cssW, cssH, worldW, worldH) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.worldW = worldW;
    this.worldH = worldH;
  };

  /* balls: [{x, y, r, flag, eye, faceX, faceY, tilt, squash, alpha}] 全て world 座標。face は顔空間の移動量 */
  Renderer.prototype.draw = function (balls) {
    var gl = this.gl, u = this.u;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.base) return;
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    bind(gl, 0, this.base); gl.uniform1i(u.uBase, 0);
    bind(gl, 1, this.mask); gl.uniform1i(u.uMask, 1);
    bind(gl, 2, this.shade); gl.uniform1i(u.uShade, 2);
    gl.uniform1i(u.uFlag, 3);
    gl.uniform1i(u.uEye, 4);
    gl.uniform1i(u.uAcc, 5);
    gl.uniform2f(u.uView, this.worldW, this.worldH);
    for (var i = 0; i < balls.length; i++) {
      var b = balls[i];
      var fl = this.flags[b.flag], ey = this.eyes[b.eye] || this.eyes.normal;
      if (!fl || !ey) continue;
      bind(gl, 3, fl.tex);
      bind(gl, 4, ey);
      var fw = b.flagW / 2, fh = b.flagW * fl.aspect / 2, fx = b.faceX || 0, fy = b.faceY || 0, cx = fx + (b.flagX || 0);
      var flagRect = [cx - fw, fy + b.flagY - fh, cx + fw, fy + b.flagY + fh];
      var eyeRect = [fx - EYE_HALF, fy - EYE_HALF, fx + EYE_HALF, fy + EYE_HALF];
      var acc = b.acc && this.accs[b.acc.key];
      bind(gl, 5, acc || this.none);
      var accRect = [0, 0, 0, 0];
      if (acc) {   // 小物: 顔空間で X/Y/拡大率(1000px の画像)
        var ah = 500 * b.acc.zoom, ax = fx + b.acc.x, ay = fy + b.acc.y;
        accRect = [ax - ah, ay - ah, ax + ah, ay + ah];
      }
      gl.uniform4f(u.uAccRect, accRect[0], accRect[1], accRect[2], accRect[3]);
      // 魚眼に渡す範囲 = 国旗と目を合わせた範囲(元の魚眼グループと同じ)
      gl.uniform4f(u.uFlagRect, flagRect[0], flagRect[1], flagRect[2], flagRect[3]);
      gl.uniform4f(u.uEyeRect, eyeRect[0], eyeRect[1], eyeRect[2], eyeRect[3]);
      var bl = Math.min(flagRect[0], eyeRect[0]), bt = Math.min(flagRect[1], eyeRect[1]);
      var br = Math.max(flagRect[2], eyeRect[2]), bb = Math.max(flagRect[3], eyeRect[3]);
      if (acc) { bl = Math.min(bl, accRect[0]); bt = Math.min(bt, accRect[1]); br = Math.max(br, accRect[2]); bb = Math.max(bb, accRect[3]); }
      gl.uniform4f(u.uBounds, bl, bt, br, bb);   // 魚眼の範囲 = 顔アイテム全部を合わせた範囲
      gl.uniform2f(u.uCenter, b.x, b.y);
      gl.uniform1f(u.uK, b.r / R_UNITS);
      gl.uniform1f(u.uSquash, b.squash || 0);
      gl.uniform1f(u.uTilt, b.tilt || 0);
      gl.uniform1f(u.uAlpha, b.alpha == null ? 1 : b.alpha);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  };

  function emptyCanvas() { var c = document.createElement('canvas'); c.width = c.height = 1; return c; }

  function bind(gl, unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }

  function texture(gl, src) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  function link(gl, vs, fs) {
    function sh(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    }
    var p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  window.PBRender = { Renderer: Renderer, R_UNITS: R_UNITS };
})();
