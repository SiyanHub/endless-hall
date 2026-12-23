/* ============================================================
   无终廊 — 程序化贴图
   所有贴图都由 canvas 现画，工程内不含任何外部素材。
   ============================================================ */
(function () {
  const H = window.HALL = window.HALL || {};
  const cache = {};

  function cv(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function tex(canvas) {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  }

  function speckle(ctx, w, h, rnd, count, light) {
    for (let i = 0; i < count; i++) {
      const a = rnd() * 0.09;
      ctx.fillStyle = light
        ? 'rgba(220,235,225,' + a + ')'
        : 'rgba(0,0,0,' + a + ')';
      const s = rnd() < 0.85 ? 1 : 2;
      ctx.fillRect(rnd() * w | 0, rnd() * h | 0, s, s);
    }
  }

  function softBlob(ctx, x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(' + color + ',' + alpha + ')');
    g.addColorStop(0.55, 'rgba(' + color + ',' + (alpha * 0.5) + ')');
    g.addColorStop(1, 'rgba(' + color + ',0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /* ---------------- 瓷砖墙 ---------------- */
  function makeWall() {
    const S = 512, N = 8, T = S / N;
    const c = cv(S, S), x = c.getContext('2d');
    const rnd = mulberry32(20240117);

    x.fillStyle = '#26332e';
    x.fillRect(0, 0, S, S);

    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const gr = rnd();
        let r = 118 + (gr - 0.5) * 26;
        let g = 145 + (gr - 0.5) * 26;
        let b = 132 + (gr - 0.5) * 24;
        if (rnd() < 0.1) { r -= 18; g -= 10; b -= 6; } // 发黄的老瓷砖
        if (rnd() < 0.07) { r -= 10; g -= 18; b -= 12; } // 发霉
        const cols = [r | 0, g | 0, b | 0];
        const px = i * T + 2, py = j * T + 2, pw = T - 4, ph = T - 4;

        x.fillStyle = 'rgb(' + cols.join(',') + ')';
        x.fillRect(px, py, pw, ph);

        const gd = x.createLinearGradient(px, py, px, py + ph);
        gd.addColorStop(0, 'rgba(255,255,255,0.10)');
        gd.addColorStop(0.35, 'rgba(255,255,255,0.02)');
        gd.addColorStop(0.85, 'rgba(0,0,0,0.05)');
        gd.addColorStop(1, 'rgba(0,0,0,0.16)');
        x.fillStyle = gd;
        x.fillRect(px, py, pw, ph);

        // 釉面高光
        x.fillStyle = 'rgba(255,255,255,' + (0.015 + rnd() * 0.035) + ')';
        x.fillRect(px + 3, py + 3, pw - 9, 4);

        // 磕碰的角
        if (rnd() < 0.07) {
          const cs = 4 + rnd() * 7;
          x.fillStyle = 'rgba(30,40,35,0.75)';
          x.beginPath();
          x.moveTo(px + pw, py + pw);
          x.lineTo(px + pw - cs, py + pw);
          x.lineTo(px + pw, py + pw - cs);
          x.closePath(); x.fill();
        }
        // 裂纹
        if (rnd() < 0.05) {
          x.strokeStyle = 'rgba(25,35,30,0.55)';
          x.lineWidth = 1;
          x.beginPath();
          let cx0 = px + pw * rnd(), cy0 = py + 2;
          x.moveTo(cx0, cy0);
          for (let k = 0; k < 4; k++) {
            cx0 += (rnd() - 0.5) * 16;
            cy0 += ph / 4;
            x.lineTo(cx0, cy0);
          }
          x.stroke();
        }
      }
    }

    // 水渍 / 霉斑
    for (let i = 0; i < 16; i++) {
      const px = rnd() * S, py = rnd() * S;
      softBlob(x, px, py, 18 + rnd() * 70, '38,50,38', 0.12 + rnd() * 0.16);
    }
    // 垂直流痕
    for (let i = 0; i < 22; i++) {
      const px = rnd() * S, py = rnd() * S * 0.6;
      const len = 30 + rnd() * 160;
      const gd = x.createLinearGradient(px, py, px, py + len);
      gd.addColorStop(0, 'rgba(22,30,26,0.28)');
      gd.addColorStop(1, 'rgba(22,30,26,0)');
      x.fillStyle = gd;
      x.fillRect(px, py, 1 + rnd() * 3, len);
    }
    // 大面积污渍
    const gd2 = x.createLinearGradient(0, 0, 0, S);
    gd2.addColorStop(0, 'rgba(0,0,0,0.06)');
    gd2.addColorStop(0.45, 'rgba(0,0,0,0)');
    gd2.addColorStop(1, 'rgba(0,0,0,0.12)');
    x.fillStyle = gd2;
    x.fillRect(0, 0, S, S);

    speckle(x, S, S, rnd, 1400, false);
    speckle(x, S, S, rnd, 420, true);
    return tex(c);
  }

  /* ---------------- 油毡地面 ---------------- */
  function makeFloor() {
    const S = 512, T = 128;
    const c = cv(S, S), x = c.getContext('2d');
    const rnd = mulberry32(77123);

    x.fillStyle = '#1b211e';
    x.fillRect(0, 0, S, S);

    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) {
        const v = (rnd() - 0.5) * 12;
        x.fillStyle = 'rgb(' + (40 + v) + ',' + (48 + v) + ',' + (44 + v) + ')';
        x.fillRect(i * T + 2, j * T + 2, T - 4, T - 4);

        const gd = x.createLinearGradient(i * T, j * T, i * T + T, j * T + T);
        gd.addColorStop(0, 'rgba(255,255,255,0.018)');
        gd.addColorStop(1, 'rgba(0,0,0,0.09)');
        x.fillStyle = gd;
        x.fillRect(i * T + 2, j * T + 2, T - 4, T - 4);
      }
    }

    // 缝隙
    x.strokeStyle = 'rgba(10,14,12,0.8)';
    x.lineWidth = 3;
    for (let i = 0; i <= 4; i++) {
      x.beginPath(); x.moveTo(i * T, 0); x.lineTo(i * T, S); x.stroke();
      x.beginPath(); x.moveTo(0, i * T); x.lineTo(S, i * T); x.stroke();
    }

    // 水渍
    for (let i = 0; i < 14; i++) {
      softBlob(x, rnd() * S, rnd() * S, 20 + rnd() * 90, '14,20,17', 0.18 + rnd() * 0.2);
    }
    // 反光油迹
    for (let i = 0; i < 6; i++) {
      softBlob(x, rnd() * S, rnd() * S, 30 + rnd() * 60, '120,140,128', 0.035);
    }
    // 拖拽刮痕
    for (let i = 0; i < 18; i++) {
      const px = rnd() * S, py = rnd() * S, len = 20 + rnd() * 90;
      const ang = (rnd() - 0.5) * 0.7 + (rnd() < 0.5 ? 0 : Math.PI / 2);
      x.strokeStyle = 'rgba(150,165,155,' + (0.02 + rnd() * 0.045) + ')';
      x.lineWidth = 1;
      x.beginPath();
      x.moveTo(px, py);
      x.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
      x.stroke();
    }

    speckle(x, S, S, rnd, 3600, false);
    speckle(x, S, S, rnd, 1400, true);
    return tex(c);
  }

  /* ---------------- 矿棉板吊顶 ---------------- */
  function makeCeiling() {
    const S = 512, T = 256;
    const c = cv(S, S), x = c.getContext('2d');
    const rnd = mulberry32(556677);

    x.fillStyle = '#565c55';
    x.fillRect(0, 0, S, S);

    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const v = (rnd() - 0.5) * 18;
        x.fillStyle = 'rgb(' + (128 + v) + ',' + (132 + v) + ',' + (123 + v) + ')';
        x.fillRect(i * T + 4, j * T + 4, T - 8, T - 8);
        // 穿孔
        x.fillStyle = 'rgba(60,66,58,0.20)';
        for (let py = 14; py < T - 10; py += 9) {
          for (let px = 14; px < T - 10; px += 9) {
            x.fillRect(i * T + px, j * T + py, 2, 2);
          }
        }
      }
    }

    // 水渍
    for (let i = 0; i < 9; i++) {
      softBlob(x, rnd() * S, rnd() * S, 22 + rnd() * 80, '92,76,48', 0.12 + rnd() * 0.18);
    }
    // 格栅
    x.strokeStyle = 'rgba(52,57,50,0.95)';
    x.lineWidth = 8;
    for (let i = 0; i <= 2; i++) {
      x.beginPath(); x.moveTo(i * T, 0); x.lineTo(i * T, S); x.stroke();
      x.beginPath(); x.moveTo(0, i * T); x.lineTo(S, i * T); x.stroke();
    }

    speckle(x, S, S, rnd, 1600, false);
    return tex(c);
  }

  /* ---------------- 通用贴图 ---------------- */
  function makeWhite() {
    const c = cv(8, 8), x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 8, 8);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  }

  function makeGlow() {
    const S = 128;
    const c = cv(S, S), x = c.getContext('2d');
    const g = x.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.16, 'rgba(255,255,255,0.72)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.18)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, S, S);
    const t = new THREE.CanvasTexture(c);
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    return t;
  }

  /* 安全出口 / 配电箱 标识 */
  /* 挂钟 */
  function makeClock() {
    const S = 256;
    const c = cv(S, S), x = c.getContext('2d');
    const rnd = mulberry32(424242);
    x.clearRect(0, 0, S, S);

    x.fillStyle = '#0e1512';
    x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 4, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#c6c8b8';
    x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 16, 0, Math.PI * 2); x.fill();

    // 旧污渍
    for (let i = 0; i < 12; i++) {
      softBlob(x, rnd() * S, rnd() * S, 14 + rnd() * 34, '92,82,58', 0.05 + rnd() * 0.06);
    }

    const cx = S / 2, cy = S / 2;
    x.strokeStyle = '#28302a';
    x.lineWidth = 4;
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2 - Math.PI / 2;
      const r0 = S / 2 - (i % 3 === 0 ? 38 : 30);
      const r1 = S / 2 - 20;
      x.beginPath();
      x.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      x.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      x.stroke();
    }

    const hand = (ang, len, wid) => {
      x.strokeStyle = '#1d2621';
      x.lineWidth = wid;
      x.lineCap = 'round';
      x.beginPath();
      x.moveTo(cx, cy);
      x.lineTo(cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
      x.stroke();
    };
    // 停在 3:17
    hand(((3 + 17 / 60) / 12) * Math.PI * 2 - Math.PI / 2, 54, 9);
    hand((17 / 60) * Math.PI * 2 - Math.PI / 2, 82, 6);
    x.fillStyle = '#1d2621';
    x.beginPath(); x.arc(cx, cy, 7, 0, Math.PI * 2); x.fill();

    // 细裂纹
    x.strokeStyle = 'rgba(30,38,33,0.4)';
    x.lineWidth = 1;
    x.beginPath();
    x.moveTo(cx - 60, cy - 70);
    x.lineTo(cx - 30, cy - 40);
    x.lineTo(cx - 40, cy - 10);
    x.stroke();

    const t = new THREE.CanvasTexture(c);
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    return t;
  }

  function makeSign(text, opts) {
    opts = opts || {};
    const W = 512, Hh = 160;
    const c = cv(W, Hh), x = c.getContext('2d');
    const bg = opts.bg || '#0d5c34';
    const fg = opts.fg || '#eafff2';
    x.fillStyle = bg;
    x.fillRect(0, 0, W, Hh);
    x.strokeStyle = opts.border || 'rgba(220,255,235,0.55)';
    x.lineWidth = 6;
    x.strokeRect(8, 8, W - 16, Hh - 16);

    x.fillStyle = fg;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.font = '600 66px "Microsoft YaHei","PingFang SC",sans-serif';
    x.fillText(text, W / 2, Hh / 2 + 2);
    if (opts.sub) {
      x.font = '300 22px "Microsoft YaHei",sans-serif';
      x.fillStyle = opts.subColor || 'rgba(230,255,240,0.55)';
      x.fillText(opts.sub, W / 2, Hh - 26);
    }
    // 做旧
    const rnd = mulberry32(9911);
    for (let i = 0; i < 26; i++) {
      x.fillStyle = 'rgba(0,0,0,' + (rnd() * 0.12) + ')';
      x.fillRect(rnd() * W, rnd() * Hh, 1 + rnd() * 24, 1 + rnd() * 4);
    }
    const t = new THREE.CanvasTexture(c);
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    return t;
  }

  function makeLabel(text, opts) {
    return makeSign(text, Object.assign({ bg: '#2b302c', fg: '#c8d2ca', border: 'rgba(200,215,205,0.25)' }, opts));
  }

  H.Tex = {
    get wall() { return cache.wall || (cache.wall = makeWall()); },
    get floor() { return cache.floor || (cache.floor = makeFloor()); },
    get ceiling() { return cache.ceiling || (cache.ceiling = makeCeiling()); },
    get white() { return cache.white || (cache.white = makeWhite()); },
    get glow() { return cache.glow || (cache.glow = makeGlow()); },
    get clock() { return cache.clock || (cache.clock = makeClock()); },
    sign: function (text, opts) {
      const key = 'sign:' + text + JSON.stringify(opts || {});
      return cache[key] || (cache[key] = makeSign(text, opts));
    },
    label: function (text, opts) {
      const key = 'label:' + text + JSON.stringify(opts || {});
      return cache[key] || (cache[key] = makeLabel(text, opts));
    }
  };
})();
