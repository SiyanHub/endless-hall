/* ============================================================
   无终廊 — 关卡生成 / 几何构建 / 烘焙光照
   ------------------------------------------------------------
   设计要点：
   · 网格迷宫 + 编织（braid）出环路 + 随机打通成小厅
   · 灯光在构建时烘焙进顶点属性 aLight，运行时只做面板闪烁
   · 自定义 ShaderMaterial 负责：贴图 × 烘焙光照 + 手电筒锥形光 + 雾
   ============================================================ */
(function () {
  const H = window.HALL = window.HALL || {};

  const CELL = 4.2;
  const WALL_H = 3.05;
  const WALL_T = 0.28;

  H.WORLD = { CELL: CELL, WALL_H: WALL_H, WALL_T: WALL_T };

  /* ---------------- 共享 uniform（手电 / 雾） ---------------- */
  H.sharedUniforms = {
    uCamPos: { value: new THREE.Vector3(0, 1.6, 0) },
    uFlashPos: { value: new THREE.Vector3(0, 1.6, 0) },
    uFlashDir: { value: new THREE.Vector3(0, 0, -1) },
    uFlashPower: { value: 0 },
    uConeInner: { value: Math.cos(0.30) },
    uConeOuter: { value: Math.cos(0.64) },
    uFogColor: { value: new THREE.Color(0x050807) },
    uFogDensity: { value: 0.039 }
  };

  const WORLD_VS = `
    attribute vec3 aColor;
    attribute vec3 aLight;
    varying vec3 vColor;
    varying vec3 vLight;
    varying vec3 vWorld;
    varying vec3 vNormalW;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      vColor = aColor;
      vLight = aLight;
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorld = wp.xyz;
      vNormalW = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  const WORLD_FS = `
    uniform sampler2D map;
    uniform vec3 uCamPos;
    uniform vec3 uFlashPos;
    uniform vec3 uFlashDir;
    uniform float uFlashPower;
    uniform float uConeInner;
    uniform float uConeOuter;
    uniform vec3 uFogColor;
    uniform float uFogDensity;
    uniform float uRim;
    uniform vec3 uRimColor;
    uniform float uFlashMul;
    varying vec3 vColor;
    varying vec3 vLight;
    varying vec3 vWorld;
    varying vec3 vNormalW;
    varying vec2 vUv;

    void main() {
      vec4 texel = texture2D(map, vUv);
      vec3 albedo = texel.rgb * vColor;
      vec3 N = normalize(vNormalW);
      vec3 V = normalize(uCamPos - vWorld);

      // 烘焙光照（灯池 + 环境光）
      vec3 col = albedo * vLight;

      if (uFlashPower > 0.001) {
        vec3 Lv = uFlashPos - vWorld;
        float dist = length(Lv);
        vec3 L = Lv / max(dist, 0.0001);
        float cosA = dot(-L, uFlashDir);
        float spot = smoothstep(uConeOuter, uConeInner, cosA);
        float att = exp(-0.048 * dist);
        float ndl = max(dot(N, L), 0.0);
        vec3 Hv = normalize(L + V);
        float spec = pow(max(dot(N, Hv), 0.0), 64.0) * 0.10;
        col += (albedo * ndl + spec * texel.rgb) * vec3(1.0, 0.95, 0.84) * spot * att * uFlashPower * uFlashMul;
      }

      if (uRim > 0.0) {
        float rim = pow(1.0 - abs(dot(N, V)), 2.2);
        col += uRimColor * rim * uRim;
      }

      float d = distance(uCamPos, vWorld);
      float f = 1.0 - exp(-pow(uFogDensity * d, 2.0));
      col = mix(col, uFogColor, clamp(f, 0.0, 1.0));
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  H.makeSurfaceMaterial = function (map, opts) {
    opts = opts || {};
    return new THREE.ShaderMaterial({
      uniforms: Object.assign({}, H.sharedUniforms, {
        map: { value: map || H.Tex.white },
        uRim: { value: opts.rim || 0 },
        uRimColor: { value: new THREE.Color(opts.rimColor == null ? 0x93b3a2 : opts.rimColor) },
        uFlashMul: { value: opts.flashMul == null ? 1 : opts.flashMul }
      }),
      vertexShader: WORLD_VS,
      fragmentShader: WORLD_FS,
      transparent: !!opts.transparent,
      depthWrite: opts.depthWrite !== false,
      side: opts.side || THREE.FrontSide
    });
  };

  /* ---------------- 几何累加器 ---------------- */
  function norm3(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - b[0], vy = c[1] - b[1], vz = c[2] - b[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  }

  class Builder {
    constructor() {
      this.p = []; this.n = []; this.u = []; this.ac = []; this.al = [];
    }
    _push(px, py, pz, nx, ny, nz, u, v, ar, ag, ab, lr, lg, lb) {
      this.p.push(px, py, pz);
      this.n.push(nx, ny, nz);
      this.u.push(u, v);
      this.ac.push(ar, ag, ab);
      this.al.push(lr, lg, lb);
    }
    /** a,b,c,d: [x,y,z] 逆时针（从法线一侧看）；albedo:[r,g,b]；uvFn(x,y,z,nx,ny,nz)->[u,v]；lightFn(...)->[r,g,b] */
    quad(a, b, c, d, albedo, lightFn, uvFn) {
      const n = norm3(a, b, c);
      const pts = [a, b, c, d];
      const vs = [0, 1, 2, 0, 2, 3];
      const cache = pts.map(p => {
        const uv = uvFn ? uvFn(p[0], p[1], p[2], n[0], n[1], n[2]) : [0, 0];
        const L = lightFn ? lightFn(p[0], p[1], p[2], n[0], n[1], n[2]) : [1, 1, 1];
        return { uv, L };
      });
      for (let i = 0; i < 6; i++) {
        const p = pts[vs[i]], q = cache[vs[i]];
        this._push(p[0], p[1], p[2], n[0], n[1], n[2], q.uv[0], q.uv[1],
          albedo[0], albedo[1], albedo[2], q.L[0], q.L[1], q.L[2]);
      }
    }
    box(cx, cy, cz, sx, sy, sz, albedo, lightFn) {
      const x0 = cx - sx / 2, x1 = cx + sx / 2;
      const y0 = cy - sy / 2, y1 = cy + sy / 2;
      const z0 = cz - sz / 2, z1 = cz + sz / 2;
      const uv = () => [0, 0];
      this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], albedo, lightFn, uv);
      this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], albedo, lightFn, uv);
      this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], albedo, lightFn, uv);
      this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], albedo, lightFn, uv);
      this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], albedo, lightFn, uv);
      this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], albedo, lightFn, uv);
    }
    /** 绕 Y 轴旋转的盒子（道具用） */
    boxYaw(cx, cy, cz, sx, sy, sz, yaw, albedo, lightFn) {
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const P = (lx, ly, lz) => [cx + lx * c + lz * s, cy + ly, cz - lx * s + lz * c];
      const x0 = -sx / 2, x1 = sx / 2, y0 = -sy / 2, y1 = sy / 2, z0 = -sz / 2, z1 = sz / 2;
      const uv = () => [0, 0];
      const a = P(x0, y0, z1), b = P(x1, y0, z1), cc = P(x1, y1, z1), d = P(x0, y1, z1);
      const e = P(x1, y0, z0), f = P(x0, y0, z0), g = P(x0, y1, z0), h = P(x1, y1, z0);
      this.quad(a, b, cc, d, albedo, lightFn, uv);
      this.quad(e, f, g, h, albedo, lightFn, uv);
      this.quad(b, e, h, cc, albedo, lightFn, uv);
      this.quad(f, a, d, g, albedo, lightFn, uv);
      this.quad(d, cc, h, g, albedo, lightFn, uv);
      this.quad(f, e, b, a, albedo, lightFn, uv);
    }
    /** 上下不同宽度的梯台：用于收腰的大衣、四肢、头骨 */
    trap(cx, cz, y0, y1, w0, d0, w1, d1, albedo, lightFn, ox, oz) {
      ox = ox || 0; oz = oz || 0;
      const uv = () => [0, 0];
      const b0 = [cx - w0 / 2, y0, cz + d0 / 2];
      const b1 = [cx + w0 / 2, y0, cz + d0 / 2];
      const b2 = [cx + w0 / 2, y0, cz - d0 / 2];
      const b3 = [cx - w0 / 2, y0, cz - d0 / 2];
      const t0 = [cx + ox - w1 / 2, y1, cz + oz + d1 / 2];
      const t1 = [cx + ox + w1 / 2, y1, cz + oz + d1 / 2];
      const t2 = [cx + ox + w1 / 2, y1, cz + oz - d1 / 2];
      const t3 = [cx + ox - w1 / 2, y1, cz + oz - d1 / 2];
      this.quad(b0, b1, t1, t0, albedo, lightFn, uv);
      this.quad(b2, b3, t3, t2, albedo, lightFn, uv);
      this.quad(b1, b2, t2, t1, albedo, lightFn, uv);
      this.quad(b3, b0, t0, t3, albedo, lightFn, uv);
      this.quad(t0, t1, t2, t3, albedo, lightFn, uv);
      this.quad(b3, b2, b1, b0, albedo, lightFn, uv);
    }
    /** 把 three 的几何体按矩阵合入（用于圆柱等） */
    addGeometry(geo, matrix, albedo, lightFn) {
      let g = geo.index ? geo.toNonIndexed() : geo.clone();
      g.applyMatrix4(matrix);
      const pos = g.attributes.position.array;
      const nor = g.attributes.normal ? g.attributes.normal.array : null;
      const uvA = g.attributes.uv ? g.attributes.uv.array : null;
      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
        const nx = nor ? nor[i] : 0, ny = nor ? nor[i + 1] : 1, nz = nor ? nor[i + 2] : 0;
        const uu = uvA ? uvA[(i / 3) * 2] : 0;
        const vv = uvA ? uvA[(i / 3) * 2 + 1] : 0;
        const L = lightFn ? lightFn(px, py, pz, nx, ny, nz) : [1, 1, 1];
        this._push(px, py, pz, nx, ny, nz, uu, vv,
          albedo[0], albedo[1], albedo[2], L[0], L[1], L[2]);
      }
      g.dispose();
    }
    isEmpty() { return this.p.length === 0; }
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
      g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.ac, 3));
      g.setAttribute('aLight', new THREE.Float32BufferAttribute(this.al, 3));
      g.computeBoundingSphere();
      return g;
    }
  }
  H.Builder = Builder;

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  const DIRS = {
    N: { di: 0, dj: -1, opp: 'S' },
    S: { di: 0, dj: 1, opp: 'N' },
    W: { di: -1, dj: 0, opp: 'E' },
    E: { di: 1, dj: 0, opp: 'W' }
  };

  /* ============================================================
     Level
     ============================================================ */
  class Level {
    constructor(seed, scene, difficulty, forcedSide) {
      this.seed = seed;
      this.scene = scene;
      this.diff = difficulty || 'normal';
      this.forcedSide = (forcedSide === 0 || forcedSide === 1 || forcedSide === 2 || forcedSide === 3) ? forcedSide : null;
      this.rand = mulberry32(seed);
      this.n = 15;
      this.group = new THREE.Group();
      this.lamps = [];
      this.fuses = [];
      this.interactables = [];
      this.walls = [];
      this.extraWalls = [];
      this.time = 0;
      this.lampTick = 0;
      this.tintNear = [1.0, 1.0, 1.0];
      this.tintFar = [0.86, 0.94, 0.88];
      this.lampPower = 1.95;
      this.ambient = [0.105, 0.125, 0.118];

      this._generate();
      this._placeLamps();
      this._collectWalls();
      this._buildSurfaces();
      this._buildProps();
      this._buildGate();
      this._buildFuses();
      this._buildBreaker();
      this._buildDust();
      scene.add(this.group);
    }

    /* ---------- 随机 ---------- */
    r(a, b) { return a + this.rand() * (b - a); }
    ri(a, b) { return Math.floor(this.r(a, b + 1)); }
    pick(arr) { return arr[Math.floor(this.rand() * arr.length)]; }

    /* ---------- 坐标 ---------- */
    cellCenter(i, j) {
      const h = (this.n - 1) / 2;
      return { x: (i - h) * CELL, z: (j - h) * CELL };
    }
    cellOf(x, z) {
      const h = (this.n - 1) / 2;
      return {
        i: Math.round(x / CELL + h),
        j: Math.round(z / CELL + h)
      };
    }
    inside(i, j) { return i >= 0 && j >= 0 && i < this.n && j < this.n; }
    wallAt(i, j) { return this.wall[j][i]; }
    isOpen(i, j, dir) { return !this.wall[j][i][dir]; }
    degree(i, j) {
      const w = this.wall[j][i];
      return (w.N ? 0 : 1) + (w.S ? 0 : 1) + (w.W ? 0 : 1) + (w.E ? 0 : 1);
    }
    openDirs(i, j) {
      const w = this.wall[j][i], out = [];
      if (!w.N) out.push('N');
      if (!w.S) out.push('S');
      if (!w.W) out.push('W');
      if (!w.E) out.push('E');
      return out;
    }
    setWall(i, j, dir, solid) {
      if (!this.inside(i, j)) return;
      this.wall[j][i][dir] = solid;
      const d = DIRS[dir];
      const ni = i + d.di, nj = j + d.dj;
      if (this.inside(ni, nj)) this.wall[nj][ni][d.opp] = solid;
    }

    /* ---------- 生成 ---------- */
    _generate() {
      const n = this.n;
      this.wall = [];
      for (let j = 0; j < n; j++) {
        this.wall[j] = [];
        for (let i = 0; i < n; i++) this.wall[j][i] = { N: true, E: true, S: true, W: true };
      }

      // 递归回溯生成迷宫
      const visited = new Set();
      const si = this.ri(2, n - 3), sj = this.ri(2, n - 3);
      const stack = [[si, sj]];
      visited.add(si + ',' + sj);
      while (stack.length) {
        const [ci, cj] = stack[stack.length - 1];
        const nb = [];
        for (const d in DIRS) {
          const ni = ci + DIRS[d].di, nj = cj + DIRS[d].dj;
          if (this.inside(ni, nj) && !visited.has(ni + ',' + nj)) nb.push([ni, nj, d]);
        }
        if (nb.length === 0) { stack.pop(); continue; }
        const [ni, nj, dir] = nb[Math.floor(this.rand() * nb.length)];
        this.setWall(ci, cj, dir, false);
        visited.add(ni + ',' + nj);
        stack.push([ni, nj]);
      }

      // 编织：打通一些墙形成环路
      for (let pass = 0; pass < 46; pass++) {
        const i = this.ri(0, n - 2), j = this.ri(0, n - 1);
        if (this.rand() < 0.5) this.setWall(i, j, 'E', false);
        else this.setWall(i, j, 'S', false);
      }

      // 打通若干 2x2 小厅
      for (let k = 0; k < 5; k++) {
        const i = this.ri(1, n - 3), j = this.ri(1, n - 3);
        this.setWall(i, j, 'E', false);
        this.setWall(i, j + 1, 'E', false);
        this.setWall(i, j, 'S', false);
        this.setWall(i + 1, j, 'S', false);
      }

      // 出生点：外圈非角落。优先选有实墙的门厅格，保证配电箱有地方挂；
      // 只打开外侧大门，其余墙保持迷宫原状，避免把任何区域封死。
      const candidates = [];
      for (let side = 0; side < 4; side++) {
        for (let t = 2; t <= n - 3; t++) {
          let ci, cj, cout;
          if (side === 0) { ci = t; cj = 0; cout = { x: 0, z: -1 }; }
          else if (side === 1) { ci = t; cj = n - 1; cout = { x: 0, z: 1 }; }
          else if (side === 2) { ci = 0; cj = t; cout = { x: -1, z: 0 }; }
          else { ci = n - 1; cj = t; cout = { x: 1, z: 0 }; }
          const dirOut = cout.z === -1 ? 'N' : cout.z === 1 ? 'S' : cout.x === -1 ? 'W' : 'E';
          const inward = DIRS[dirOut].opp;
          const leftDir = (dirOut === 'N' || dirOut === 'S') ? 'W' : 'N';
          const rightDir = (dirOut === 'N' || dirOut === 'S') ? 'E' : 'S';
          const w = this.wall[cj][ci];
          candidates.push({
            i: ci, j: cj, out: cout, dirOut, inward, leftDir, rightDir, side,
            solidLeft: w[leftDir], solidRight: w[rightDir], solidIn: w[inward]
          });
        }
      }
      const basePool = (this.forcedSide == null) ? candidates : candidates.filter(c => c.side === this.forcedSide);
      let spawnPool = basePool.filter(c => c.solidLeft || c.solidRight);
      if (!spawnPool.length) spawnPool = basePool.filter(c => c.solidIn);
      if (!spawnPool.length) spawnPool = basePool.length ? basePool : candidates;
      const pick = spawnPool[Math.floor(this.rand() * spawnPool.length)];

      const i = pick.i, j = pick.j, out = pick.out;
      this.spawnCell = { i, j };
      this.out = out;
      this.right = { x: -out.z, z: out.x };
      this.setWall(i, j, pick.dirOut, false);      // 大门方向（稍后单独建门）
      this.breakerDir = pick.solidLeft ? 'left' : (pick.solidRight ? 'right' : 'in');
      this.spawnDirs = {
        dirOut: pick.dirOut, inward: pick.inward,
        leftDir: pick.leftDir, rightDir: pick.rightDir
      };

      const c = this.cellCenter(i, j);
      this.spawnCenter = c;
      this.gateCenter = { x: c.x + out.x * CELL / 2, z: c.z + out.z * CELL / 2 };

      // 玩家出生朝向
      this.spawnPos = new THREE.Vector3(c.x - out.x * 0.9, 0, c.z - out.z * 0.9);
      this.spawnYaw = Math.atan2(-out.x, -out.z);

      // BFS 距离
      this.dist = this.bfs(i, j);

      // 保险丝：优先死胡同，且互相远离
      const deadEnds = [];
      for (let jj = 0; jj < n; jj++) {
        for (let ii = 0; ii < n; ii++) {
          if (ii === i && jj === j) continue;
          if (this.degree(ii, jj) === 1) {
            const d = this.dist[jj] ? this.dist[jj][ii] : Infinity;
            const eu = Math.hypot(ii - i, jj - j);
            if (d >= 5 && d < Infinity && eu >= 6) deadEnds.push({ i: ii, j: jj, d });
          }
        }
      }
      deadEnds.sort((a, b) => b.d - a.d);
      const chosen = [];
      for (const c2 of deadEnds) {
        if (chosen.length >= 3) break;
        let ok = true;
        for (const o of chosen) {
          if (Math.hypot(o.i - c2.i, o.j - c2.j) < 7.5) { ok = false; break; }
        }
        if (ok) chosen.push(c2);
      }
      // 兜底：随机远点
      if (chosen.length < 3) {
        const pool = [];
        for (let jj = 1; jj < n - 1; jj++) {
          for (let ii = 1; ii < n - 1; ii++) {
            if (this.dist[jj] && this.dist[jj][ii] >= 6 &&
              Math.hypot(ii - i, jj - j) >= 6) pool.push({ i: ii, j: jj });
          }
        }
        while (chosen.length < 3 && pool.length) {
          const c2 = pool.splice(Math.floor(this.rand() * pool.length), 1)[0];
          let ok = true;
          for (const o of chosen) if (Math.hypot(o.i - c2.i, o.j - c2.j) < 6) ok = false;
          if (ok) chosen.push(c2);
        }
      }
      this.fuseCells = chosen;

      // 守灯人出生：离玩家远
      const far = [];
      for (let jj = 0; jj < n; jj++) {
        for (let ii = 0; ii < n; ii++) {
          const d = this.dist[jj] ? this.dist[jj][ii] : 0;
          if (d >= 11) far.push({ i: ii, j: jj, d });
        }
      }
      this.entityCell = far.length ? far[Math.floor(this.rand() * far.length)] : { i: 2, j: 2 };

      // 出生门厅侧面放配电箱
      this.breaker = null;
      this._chooseBreakerWall();
    }

    _chooseBreakerWall() {
      const c = this.spawnCenter, out = this.out, right = this.right;
      const inset = CELL / 2 - 0.16;
      let wx, wz, fx, fz, ax, az;
      if (this.breakerDir === 'right') {
        wx = c.x + right.x * inset; wz = c.z + right.z * inset;
        fx = -right.x; fz = -right.z;
        ax = -out.x; az = -out.z;
      } else if (this.breakerDir === 'in') {
        wx = c.x - out.x * inset; wz = c.z - out.z * inset;
        fx = out.x; fz = out.z;
        ax = right.x; az = right.z;
      } else { // left
        wx = c.x - right.x * inset; wz = c.z - right.z * inset;
        fx = right.x; fz = right.z;
        ax = -out.x; az = -out.z;
      }
      const bx = wx + ax * 0.8, bz = wz + az * 0.8;
      this.breaker = {
        pos: new THREE.Vector3(bx, 1.35, bz),
        face: { x: fx, z: fz },
        yaw: Math.atan2(fx, fz),
        interact: new THREE.Vector3(bx + fx * 0.55, 1.2, bz + fz * 0.55)
      };
    }

    /* ---------- BFS ---------- */
    bfs(si, sj) {
      const n = this.n;
      const dist = [];
      for (let j = 0; j < n; j++) { dist[j] = new Array(n).fill(Infinity); }
      if (!this.inside(si, sj)) return dist;
      dist[sj][si] = 0;
      const q = [[si, sj]];
      let head = 0;
      while (head < q.length) {
        const [i, j] = q[head++];
        for (const d in DIRS) {
          if (this.wall[j][i][d]) continue;
          const ni = i + DIRS[d].di, nj = j + DIRS[d].dj;
          if (!this.inside(ni, nj)) continue;
          if (dist[nj][ni] !== Infinity) continue;
          dist[nj][ni] = dist[j][i] + 1;
          q.push([ni, nj]);
        }
      }
      return dist;
    }

    /** 返回从 (si,sj) 到 (ti,tj) 的格子路径（含终点，不含起点） */
    findPath(si, sj, ti, tj) {
      const n = this.n;
      if (!this.inside(si, sj) || !this.inside(ti, tj)) return [];
      if (si === ti && sj === tj) return [];
      const prev = new Map();
      const seen = new Set([si + ',' + sj]);
      const q = [[si, sj]];
      let head = 0;
      let found = false;
      while (head < q.length) {
        const [i, j] = q[head++];
        if (i === ti && j === tj) { found = true; break; }
        for (const d in DIRS) {
          if (this.wall[j][i][d]) continue;
          const ni = i + DIRS[d].di, nj = j + DIRS[d].dj;
          if (!this.inside(ni, nj)) continue;
          const key = ni + ',' + nj;
          if (seen.has(key)) continue;
          seen.add(key);
          prev.set(key, i + ',' + j);
          q.push([ni, nj]);
        }
      }
      if (!found) return [];
      const path = [];
      let key = ti + ',' + tj;
      const startKey = si + ',' + sj;
      while (key !== startKey) {
        const [pi, pj] = key.split(',').map(Number);
        path.push({ i: pi, j: pj });
        key = prev.get(key);
        if (!key) return [];
      }
      path.reverse();
      return path;
    }

    /* ---------- 灯光 ---------- */
    _placeLamps() {
      const n = this.n;
      const nearSpawn = new Set();
      nearSpawn.add(this.spawnCell.i + ',' + this.spawnCell.j);

      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const deg = this.degree(i, j);
          let p = deg >= 3 ? 0.92 : 0.54;
          if (i === this.spawnCell.i && j === this.spawnCell.j) p = 1;
          if (this.rand() > p) continue;
          const c = this.cellCenter(i, j);
          const w = this.wall[j][i];
          const alongZ = w.E && w.W && !w.N && !w.S;
          const broken = this.rand() < (this.diff === 'nightmare' ? 0.17 : 0.09);
          const flicker = !broken && this.rand() < 0.28;
          const hang = !broken && this.rand() < 0.22;
          this.lamps.push({
            x: c.x, z: c.z, y: hang ? 2.72 : 2.92,
            alongZ,
            broken,
            flicker,
            hang,
            phase: this.r(0, 100),
            lit: !broken,
            vStart: 0
          });
        }
      }
      // 至少保证出生点和门口有灯
      if (!this.lamps.some(l => Math.hypot(l.x - this.spawnCenter.x, l.z - this.spawnCenter.z) < 5)) {
        this.lamps.push({
          x: this.spawnCenter.x, z: this.spawnCenter.z, y: 2.92,
          alongZ: false, broken: false, flicker: false, hang: false,
          phase: 0, lit: true, vStart: 0
        });
      }
    }

    lightAt(px, py, pz, nx, ny, nz) {
      let r = this.ambient[0], g = this.ambient[1], b = this.ambient[2];
      for (let k = 0; k < this.lamps.length; k++) {
        const L = this.lamps[k];
        if (L.broken) continue;
        const dx = L.x - px, dy = L.y - py, dz = L.z - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 64) continue;
        const d = Math.sqrt(d2) || 0.001;
        let f = 1 - d / 8;
        if (f <= 0) continue;
        f = f * f;
        const ndl = (dx * nx + dy * ny + dz * nz) / d;
        const v = f * (0.24 + 0.76 * Math.max(0, ndl)) * this.lampPower;
        r += v * 1.0; g += v * 0.945; b += v * 0.80;
      }
      // 越深越病态
      const sx = this.spawnCenter.x, sz = this.spawnCenter.z;
      const dist = Math.hypot(px - sx, pz - sz);
      const t = Math.max(0, Math.min(1, (dist - 16) / 34));
      const tr = this.tintNear[0] + (this.tintFar[0] - this.tintNear[0]) * t;
      const tg = this.tintNear[1] + (this.tintFar[1] - this.tintNear[1]) * t;
      const tb = this.tintNear[2] + (this.tintFar[2] - this.tintNear[2]) * t;
      return [r * tr, g * tg, b * tb];
    }

    contactAO(px, pz) {
      let best = 2.0;
      const ws = this.walls;
      for (let k = 0; k < ws.length; k++) {
        const w = ws[k];
        const dx = Math.max(w.x0 - px, 0, px - w.x1);
        const dz = Math.max(w.z0 - pz, 0, pz - w.z1);
        const d = Math.hypot(dx, dz);
        if (d < best) best = d;
      }
      const t = Math.max(0, Math.min(1, best / 1.5));
      return 0.48 + 0.52 * (t * t * (3 - 2 * t));
    }

    nearestLitLamp(x, z) {
      let best = 999, lit = false;
      for (const L of this.lamps) {
        const d = Math.hypot(L.x - x, L.z - z);
        if (d < best) { best = d; lit = L.lit; }
      }
      return { dist: best, lit };
    }

    /* ---------- 墙体 AABB ---------- */
    _addWallBox(cx, cz, alongX, length, thickness, tag) {
      const t = thickness == null ? WALL_T : thickness;
      const box = alongX
        ? { x0: cx - length / 2, x1: cx + length / 2, z0: cz - t / 2, z1: cz + t / 2, alongX: true }
        : { x0: cx - t / 2, x1: cx + t / 2, z0: cz - length / 2, z1: cz + length / 2, alongX: false };
      if (tag) box.tag = tag;
      this.walls.push(box);
      return box;
    }

    _collectWalls() {
      const n = this.n;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const c = this.cellCenter(i, j);
          const w = this.wall[j][i];
          if (w.N) this._addWallBox(c.x, c.z - CELL / 2, true, CELL);
          if (w.W) this._addWallBox(c.x - CELL / 2, c.z, false, CELL);
          if (j === n - 1 && w.S) this._addWallBox(c.x, c.z + CELL / 2, true, CELL);
          if (i === n - 1 && w.E) this._addWallBox(c.x + CELL / 2, c.z, false, CELL);
        }
      }

      // 出生门厅两侧的短墙 + 门洞
      const gc = this.gateCenter;
      const out = this.out, right = this.right;
      const stub = (CELL - 3.2) / 2; // 0.5
      if (Math.abs(out.x) > 0.5) {
        // 门在东西两侧，墙沿 z
        this._addWallBox(gc.x, gc.z - (3.2 + stub) / 2, false, stub);
        this._addWallBox(gc.x, gc.z + (3.2 + stub) / 2, false, stub);
      } else {
        this._addWallBox(gc.x - (3.2 + stub) / 2, gc.z, true, stub);
        this._addWallBox(gc.x + (3.2 + stub) / 2, gc.z, true, stub);
      }
      // 门本身的碰撞
      this.gateWall = this._addWallBox(gc.x, gc.z, Math.abs(out.x) < 0.5, 3.2, 0.12, 'gate');
    }

    /* ---------- 表面几何 ---------- */
    _buildSurfaces() {
      const half = this.n * CELL / 2;
      const wallB = new Builder();
      const floorB = new Builder();
      const ceilB = new Builder();

      const self = this;
      const L = (px, py, pz, nx, ny, nz) => self.lightAt(px, py, pz, nx, ny, nz);

      // 地面：1m 网格
      const floorLight = (px, py, pz, nx, ny, nz) => {
        const l = L(px, py, pz, nx, ny, nz);
        const ao = self.contactAO(px, pz);
        return [l[0] * ao, l[1] * ao, l[2] * ao];
      };
      for (let x = -half; x < half - 0.001; x += 1) {
        for (let z = -half; z < half - 0.001; z += 1) {
          floorB.quad(
            [x, 0, z], [x, 0, z + 1], [x + 1, 0, z + 1], [x + 1, 0, z],
            [1, 1, 1], floorLight, (px, py, pz) => [px / 4, pz / 4]
          );
        }
      }

      // 天花板：2m 网格
      const ceilLight = (px, py, pz, nx, ny, nz) => L(px, py, pz, nx, ny, nz);
      for (let x = -half; x < half - 0.001; x += 2) {
        for (let z = -half; z < half - 0.001; z += 2) {
          const roll = this.rand();
          let a = 0.9 + this.rand() * 0.16;
          if (roll < 0.035) a = 0.2;        // 缺板
          else if (roll < 0.09) a = 0.66;   // 脏旧板
          ceilB.quad(
            [x, WALL_H, z], [x + 2, WALL_H, z], [x + 2, WALL_H, z + 2], [x, WALL_H, z + 2],
            [a, a * 1.01, a * 0.985], ceilLight, (px, py, pz) => [px / 2.4, pz / 2.4]
          );
        }
      }

      const wallAlbedo = () => {
        const t = 0.84 + this.rand() * 0.16;
        return [t, t * 1.01, t * 0.99];
      };

      const addWall = (cx, cz, alongX, len, albedo) => {
        const h = WALL_H, t = WALL_T / 2;
        const uvw = (px, py, pz, nx, ny, nz) => {
          if (Math.abs(nx) > 0.5) return [pz / 2, py / 2];
          return [px / 2, py / 2];
        };
        const lw = (px, py, pz, nx, ny, nz) => {
          const l = L(px, py, pz, nx, ny, nz);
          const ao = 0.56 + 0.44 * Math.min(1, Math.max(0, py / 1.0));
          return [l[0] * ao, l[1] * ao, l[2] * ao];
        };
        const x0 = cx - len / 2, x1 = cx + len / 2;
        const z0 = cz - t, z1 = cz + t;
        if (alongX) {
          wallB.quad([x0, 0, z1], [x1, 0, z1], [x1, h, z1], [x0, h, z1], albedo, lw, uvw);
          wallB.quad([x1, 0, z0], [x0, 0, z0], [x0, h, z0], [x1, h, z0], albedo, lw, uvw);
          wallB.quad([x1, 0, z1], [x1, 0, z0], [x1, h, z0], [x1, h, z1], albedo, lw, uvw);
          wallB.quad([x0, 0, z0], [x0, 0, z1], [x0, h, z1], [x0, h, z0], albedo, lw, uvw);
        } else {
          const xa = cx - t, xb = cx + t;
          const za = cz - len / 2, zb = cz + len / 2;
          wallB.quad([xb, 0, zb], [xb, 0, za], [xb, h, za], [xb, h, zb], albedo, lw, uvw);
          wallB.quad([xa, 0, za], [xa, 0, zb], [xa, h, zb], [xa, h, za], albedo, lw, uvw);
          wallB.quad([xa, 0, zb], [xb, 0, zb], [xb, h, zb], [xa, h, zb], albedo, lw, uvw);
          wallB.quad([xb, 0, za], [xa, 0, za], [xa, h, za], [xb, h, za], albedo, lw, uvw);
        }
      };

      const n = this.n;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const c = this.cellCenter(i, j);
          const w = this.wall[j][i];
          if (w.N) addWall(c.x, c.z - CELL / 2, true, CELL, wallAlbedo());
          if (w.W) addWall(c.x - CELL / 2, c.z, false, CELL, wallAlbedo());
          if (j === n - 1 && w.S) addWall(c.x, c.z + CELL / 2, true, CELL, wallAlbedo());
          if (i === n - 1 && w.E) addWall(c.x + CELL / 2, c.z, false, CELL, wallAlbedo());
        }
      }
      // 门洞两侧短墙
      const gc = this.gateCenter, stub = (CELL - 3.2) / 2;
      if (Math.abs(this.out.x) > 0.5) {
        addWall(gc.x, gc.z - (3.2 + stub) / 2, false, stub, wallAlbedo());
        addWall(gc.x, gc.z + (3.2 + stub) / 2, false, stub, wallAlbedo());
      } else {
        addWall(gc.x - (3.2 + stub) / 2, gc.z, true, stub, wallAlbedo());
        addWall(gc.x + (3.2 + stub) / 2, gc.z, true, stub, wallAlbedo());
      }

      this.mats = {
        wall: H.makeSurfaceMaterial(H.Tex.wall),
        floor: H.makeSurfaceMaterial(H.Tex.floor, { flashMul: 1.05 }),
        ceil: H.makeSurfaceMaterial(H.Tex.ceiling),
        prop: H.makeSurfaceMaterial(H.Tex.white)
      };

      this.meshWall = new THREE.Mesh(wallB.geometry(), this.mats.wall);
      this.meshFloor = new THREE.Mesh(floorB.geometry(), this.mats.floor);
      this.meshCeil = new THREE.Mesh(ceilB.geometry(), this.mats.ceil);
      this.meshWall.frustumCulled = false;
      this.meshFloor.frustumCulled = false;
      this.meshCeil.frustumCulled = false;
      this.group.add(this.meshWall, this.meshFloor, this.meshCeil);

      this.geometries = [this.meshWall.geometry, this.meshFloor.geometry, this.meshCeil.geometry];
      this._buildLampMesh();
    }

    _buildLampMesh() {
      const pos = [], col = [];
      const lit = [1.0, 0.965, 0.84];
      let vi = 0;
      for (const L of this.lamps) {
        const hw = L.alongZ ? 0.14 : 0.85;
        const hd = L.alongZ ? 0.85 : 0.14;
        const x0 = L.x - hw, x1 = L.x + hw, z0 = L.z - hd, z1 = L.z + hd, y = L.y;
        const a = [x0, y, z0], b = [x1, y, z0], c = [x1, y, z1], d = [x0, y, z1];
        const tri = [a, b, c, a, c, d];
        L.vStart = vi;
        for (const v of tri) {
          pos.push(v[0], v[1], v[2]);
          if (L.lit) col.push(lit[0], lit[1], lit[2]);
          else col.push(0.02, 0.028, 0.026);
          vi++;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      this.lampGeo = g;
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
      this.meshLamp = new THREE.Mesh(g, mat);
      this.group.add(this.meshLamp);

      // 灯罩
      const frame = new Builder();
      const lampLight = (px, py, pz, nx, ny, nz) => this.lightAt(px, py, pz, nx, ny, nz);
      for (const L of this.lamps) {
        const sx = L.alongZ ? 0.36 : 1.9;
        const sz = L.alongZ ? 1.9 : 0.36;
        const fy = L.y + 0.095;
        frame.box(L.x, fy, L.z, sx, 0.07, sz, [0.085, 0.095, 0.088], lampLight);
        if (L.hang) {
          const rodTop = 3.05;
          const rodBottom = fy + 0.035;
          const h = Math.max(0.05, rodTop - rodBottom);
          const offs = L.alongZ
            ? [[0, -0.72], [0, 0.72]]
            : [[-0.72, 0], [0.72, 0]];
          for (const [ox, oz] of offs) {
            frame.box(L.x + ox, rodBottom + h / 2, L.z + oz, 0.028, h, 0.028,
              [0.18, 0.2, 0.19], lampLight);
            frame.box(L.x + ox, rodTop - 0.018, L.z + oz, 0.13, 0.036, 0.13,
              [0.18, 0.2, 0.19], lampLight);
          }
        }
      }
      this.meshLampFrame = new THREE.Mesh(frame.geometry(), this.mats.prop);
      this.group.add(this.meshLampFrame);
      this.geometries.push(this.meshLampFrame.geometry);
    }

    /* ---------- 场景道具 ---------- */
    _buildProps() {
      const B = new Builder();
      const L = (px, py, pz, nx, ny, nz) => this.lightAt(px, py, pz, nx, ny, nz);
      const n = this.n;

      // 墙上的假门
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const c = this.cellCenter(i, j);
          const w = this.wall[j][i];
          if (w.N && j > 0 && this.rand() < 0.16) this._fakeDoor(B, L, c.x, c.z - CELL / 2, 'N');
          if (w.W && i > 0 && this.rand() < 0.16) this._fakeDoor(B, L, c.x - CELL / 2, c.z, 'W');
        }
      }

      // 柜子 / 箱子 / 椅子 / 水管
      for (let j = 1; j < n - 1; j++) {
        for (let i = 1; i < n - 1; i++) {
          const c = this.cellCenter(i, j);
          const deg = this.degree(i, j);
          const w = this.wall[j][i];
          const openings = this.openDirs(i, j);

          // 少量散落的椅子（大件家具由 _buildDetails 统一布置）
          if (deg !== 1 && this.rand() < 0.12) {
            this._chair(B, L, c.x + this.r(-1.2, 1.2), c.z + this.r(-1.2, 1.2), this.ri(0, 3) * Math.PI / 2);
          }

          // 水管：贴着存在且不靠外圈的墙
          if (w.N && j > 0 && this.rand() < 0.35) {
            this._pipe(B, L, c.x, c.z - CELL / 2 + WALL_T / 2 + 0.13, CELL, true);
          }
          if (w.W && i > 0 && this.rand() < 0.35) {
            this._pipe(B, L, c.x - CELL / 2 + WALL_T / 2 + 0.13, c.z, CELL, false);
          }
        }
      }

      // 额外道具：可躲藏储物柜 + 医院道具
      this._unitBox = new THREE.BoxGeometry(1, 1, 1);
      this._unitCyl = new THREE.CylinderGeometry(1, 1, 1, 10);
      this.geometries.push(this._unitBox, this._unitCyl);
      this._buildHideSpots(B, L);
      this._buildDetails(B, L);

      // 水洼
      const puddleB = new Builder();
      for (let k = 0; k < 26; k++) {
        const x = this.r(-31, 31), z = this.r(-31, 31);
        const r = this.r(0.5, 1.4);
        const y = 0.006;
        const seg = 8;
        const pts = [];
        for (let s = 0; s < seg; s++) {
          const a = s / seg * Math.PI * 2;
          pts.push([x + Math.cos(a) * r * this.r(0.7, 1.1), y, z + Math.sin(a) * r * this.r(0.7, 1.1)]);
        }
        // fan
        const albedo = [0.05, 0.06, 0.055];
        const lf = (px, py, pz, nx, ny, nz) => L(px, py, pz, 0, 1, 0);
        for (let s = 0; s < seg; s++) {
          const a = pts[s], b = pts[(s + 1) % seg];
          // 从上看逆时针，法线朝上
          puddleB.quad([x, y, z], [b[0], y, b[2]], [a[0], y, a[2]], [x, y, z], albedo, lf, () => [0, 0]);
        }
      }
      const puddleMat = new THREE.MeshBasicMaterial({
        color: 0x0a1210, transparent: true, opacity: 0.55, depthWrite: false
      });
      this.meshPuddle = new THREE.Mesh(puddleB.geometry(), puddleMat);
      this.meshPuddle.renderOrder = 2;
      this.group.add(this.meshPuddle);

      if (!B.isEmpty()) {
        this.meshProp = new THREE.Mesh(B.geometry(), this.mats.prop);
        this.meshProp.frustumCulled = false;
        this.group.add(this.meshProp);
        this.geometries.push(this.meshProp.geometry);
      }
      this._buildSigns();
      this._buildClocks();
    }

    _fakeDoor(B, L, x, z, face) {
      const door = [0.165, 0.178, 0.16];
      const frame = [0.27, 0.29, 0.265];
      const glass = [0.055, 0.08, 0.09];
      const plate = [0.25, 0.255, 0.235];
      const brass = [0.42, 0.375, 0.24];

      if (face === 'N') {
        const zz = z + WALL_T / 2 + 0.035;
        B.box(x, 1.06, zz, 1.02, 2.12, 0.06, door, L);
        B.box(x, 1.6, zz + 0.033, 0.44, 0.52, 0.012, glass, L);
        B.box(x, 0.23, zz + 0.033, 0.88, 0.24, 0.012, plate, L);
        B.box(x, 2.16, zz, 1.16, 0.09, 0.1, frame, L);
        B.box(x - 0.545, 1.06, zz, 0.09, 2.12, 0.1, frame, L);
        B.box(x + 0.545, 1.06, zz, 0.09, 2.12, 0.1, frame, L);
        B.box(x + 0.35, 1.02, zz + 0.048, 0.3, 0.04, 0.04, brass, L);
      } else {
        const xx = x + WALL_T / 2 + 0.035;
        B.box(xx, 1.06, z, 0.06, 2.12, 1.02, door, L);
        B.box(xx + 0.033, 1.6, z, 0.012, 0.52, 0.44, glass, L);
        B.box(xx + 0.033, 0.23, z, 0.012, 0.24, 0.88, plate, L);
        B.box(xx, 2.16, z, 0.1, 0.09, 1.16, frame, L);
        B.box(xx, 1.06, z - 0.545, 0.1, 2.12, 0.09, frame, L);
        B.box(xx, 1.06, z + 0.545, 0.1, 2.12, 0.09, frame, L);
        B.box(xx + 0.048, 1.02, z + 0.35, 0.04, 0.04, 0.3, brass, L);
      }
    }

    _cabinet(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const c = [0.26, 0.31, 0.28], c2 = [0.2, 0.25, 0.225];
      const front = [0.25, 0.30, 0.27], dark = [0.15, 0.18, 0.16], chrome = [0.42, 0.44, 0.4];
      let p = P(0, 0);
      B.boxYaw(p.x, 0.88, p.z, 1.15, 1.76, 0.48, yaw, c, L);
      p = P(0, 0.01);
      B.boxYaw(p.x, 1.79, p.z, 1.2, 0.06, 0.53, yaw, c2, L);
      for (const sx of [-0.29, 0.29]) {
        p = P(sx, 0.248);
        B.boxYaw(p.x, 0.88, p.z, 0.54, 1.62, 0.02, yaw, front, L);
        p = P(sx + (sx < 0 ? 0.2 : -0.2), 0.264);
        B.boxYaw(p.x, 0.95, p.z, 0.03, 0.12, 0.025, yaw, chrome, L);
        for (let v = 0; v < 3; v++) {
          const q = P(sx, 0.26);
          B.boxYaw(q.x, 1.52 + v * 0.06, q.z, 0.34, 0.015, 0.01, yaw, dark, L);
        }
      }
      this._addPropAABB(x, z, 1.2, 0.52, yaw);
    }

    _crates(B, L, x, z) {
      const c1 = [0.31, 0.26, 0.18];
      const c2 = [0.26, 0.22, 0.15];
      B.box(x - 0.2, 0.3, z, 0.6, 0.6, 0.6, c1, L);
      B.box(x + 0.33, 0.25, z + 0.1, 0.5, 0.5, 0.5, c2, L);
      B.box(x + 0.05, 0.78, z - 0.05, 0.42, 0.36, 0.42, c2, L);
      this.walls.push({ x0: x - 0.5, x1: x - 0.2 + 0.3, z0: z - 0.3, z1: z + 0.3, prop: true });
      this.walls.push({ x0: x + 0.08, x1: x + 0.58, z0: z - 0.15, z1: z + 0.35, prop: true });
    }

    _chair(B, L, x, z, rot) {
      const c = [0.33, 0.31, 0.26];
      const leg = [0.22, 0.22, 0.2];
      const s = Math.sin(rot), co = Math.cos(rot);
      B.box(x, 0.45, z, 0.46, 0.06, 0.46, c, L);
      B.box(x - s * 0.21, 0.7, z - co * 0.21, 0.46, 0.5, 0.06, c, L);
      const offs = [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]];
      for (const [dx, dz] of offs) {
        const rx = dx * co - dz * s, rz = dx * s + dz * co;
        B.box(x + rx, 0.22, z + rz, 0.05, 0.44, 0.05, leg, L);
      }
    }

    /* ============================================================
       道具通用工具
       ============================================================ */
    _propFrame(x, z, yaw) {
      const c = Math.cos(yaw), s = Math.sin(yaw);
      return {
        x, z, yaw, c, s,
        at(lx, lz) { return { x: x + lx * c + lz * s, z: z - lx * s + lz * c }; }
      };
    }
    _geoBox(B, L, x, y, z, sx, sy, sz, yaw, pitch, roll, albedo) {
      const q = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(pitch || 0, yaw || 0, roll || 0, 'YXZ'));
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
      B.addGeometry(this._unitBox, m, albedo, L);
    }
    _cyl(B, L, x, y, z, r, h, yaw, pitch, roll, albedo) {
      const q = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(pitch || 0, yaw || 0, roll || 0, 'YXZ'));
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z), q, new THREE.Vector3(r, h, r));
      B.addGeometry(this._unitCyl, m, albedo, L);
    }
    _addPropAABB(x, z, w, d, yaw) {
      const hw = w / 2, hd = d / 2;
      const ca = Math.abs(Math.cos(yaw)), sa = Math.abs(Math.sin(yaw));
      const ex = hw * ca + hd * sa, ez = hw * sa + hd * ca;
      this.walls.push({ x0: x - ex, x1: x + ex, z0: z - ez, z1: z + ez, prop: true });
    }
    _wallSolidDir(i, j, dir) { return !!this.wall[j][i][dir]; }

    /* ============================================================
       可躲藏的储物柜
       ============================================================ */
    _hideLockerModel(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const body = [0.24, 0.28, 0.27];
      const door = [0.30, 0.345, 0.335];
      const dark = [0.10, 0.12, 0.115];
      const chrome = [0.46, 0.48, 0.45];
      const green = [0.35, 0.62, 0.42];

      let p = P(0, 0);
      B.boxYaw(p.x, 0.95, p.z, 0.94, 1.9, 0.42, yaw, body, L);
      // 两扇柜门
      for (const sx of [-0.235, 0.235]) {
        p = P(sx, 0.215);
        B.boxYaw(p.x, 0.95, p.z, 0.44, 1.8, 0.028, yaw, door, L);
        // 顶部通风百叶
        for (let k = 0; k < 3; k++) {
          const q = P(sx, 0.232);
          B.boxYaw(q.x, 1.56 + k * 0.07, q.z, 0.3, 0.018, 0.01, yaw, dark, L);
        }
        // 把手
        p = P(sx + (sx < 0 ? 0.15 : -0.15), 0.238);
        B.boxYaw(p.x, 1.0, p.z, 0.028, 0.16, 0.028, yaw, chrome, L);
        // 编号牌
        p = P(sx, 0.235);
        B.boxYaw(p.x, 1.38, p.z, 0.12, 0.06, 0.008, yaw, [0.62, 0.6, 0.5], L);
      }
      // 绿色小指示灯，暗示可交互
      p = P(0.34, 0.235);
      B.boxYaw(p.x, 1.2, p.z, 0.035, 0.035, 0.012, yaw, green, L);
      // 顶部灰尘/铭牌
      p = P(0, 0.2);
      B.boxYaw(p.x, 1.92, p.z, 0.8, 0.025, 0.06, yaw, chrome, L);
      this._addPropAABB(x, z, 1.0, 0.5, yaw);
    }

    _buildHideSpots(B, L) {
      const n = this.n;
      const cells = [];
      for (let j = 1; j < n - 1; j++) {
        for (let i = 1; i < n - 1; i++) {
          if (i === this.spawnCell.i && j === this.spawnCell.j) continue;
          const d = this.dist[j] ? this.dist[j][i] : Infinity;
          if (!(d >= 3) || d === Infinity) continue;
          const w = this.wall[j][i];
          if (!(w.N || w.S || w.W || w.E)) continue;
          cells.push({ i, j });
        }
      }
      // 洗牌，再尽量拉开距离
      for (let k = cells.length - 1; k > 0; k--) {
        const t = Math.floor(this.rand() * (k + 1));
        const tmp = cells[k]; cells[k] = cells[t]; cells[t] = tmp;
      }
      const chosen = [];
      for (const c of cells) {
        if (chosen.length >= 4) break;
        let ok = true;
        for (const o of chosen) if (Math.hypot(o.i - c.i, o.j - c.j) < 6) ok = false;
        if (ok) chosen.push(c);
      }
      this._hideCellKeys = new Set(chosen.map(c => c.i + ',' + c.j));

      for (const cell of chosen) {
        const c = this.cellCenter(cell.i, cell.j);
        const w = this.wall[cell.j][cell.i];
        const walls = [];
        if (w.N) walls.push({ nx: 0, nz: 1, x: c.x, z: c.z - CELL / 2 });
        if (w.S) walls.push({ nx: 0, nz: -1, x: c.x, z: c.z + CELL / 2 });
        if (w.W) walls.push({ nx: 1, nz: 0, x: c.x - CELL / 2, z: c.z });
        if (w.E) walls.push({ nx: -1, nz: 0, x: c.x + CELL / 2, z: c.z });
        if (!walls.length) continue;
        const wall = walls[Math.floor(this.rand() * walls.length)];
        const yaw = Math.atan2(wall.nx, wall.nz);
        const px = wall.x + wall.nx * (WALL_T / 2 + 0.21);
        const pz = wall.z + wall.nz * (WALL_T / 2 + 0.21);
        this._hideLockerModel(B, L, px, pz, yaw);
        const ix = px + wall.nx * 0.85, iz = pz + wall.nz * 0.85;
        this.interactables.push({
          kind: 'hide',
          pos: new THREE.Vector3(ix, 1.1, iz),
          radius: 2.3,
          enabled: true,
          face: { x: wall.nx, z: wall.nz }
        });
      }
    }


    /* ============================================================
       医院道具
       ============================================================ */
    _propGurney(B, L, x, z, yaw, covered) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const metal = [0.32, 0.35, 0.34], dark = [0.12, 0.13, 0.12];
      const sheet = [0.57, 0.58, 0.53], pale = [0.49, 0.5, 0.46], stain = [0.35, 0.32, 0.26];

      for (const lx of [-0.32, 0.32]) {
        for (const lz of [-0.78, 0.78]) {
          const p = P(lx, lz);
          B.boxYaw(p.x, 0.31, p.z, 0.05, 0.58, 0.05, yaw, metal, L);
          B.boxYaw(p.x, 0.07, p.z, 0.1, 0.05, 0.1, yaw, dark, L);
          this._cyl(B, L, p.x, 0.12, p.z, 0.11, 0.05, yaw, 0, Math.PI / 2, dark);
        }
      }
      for (const lz of [-0.8, 0.8]) {
        const p = P(0, lz);
        B.boxYaw(p.x, 0.6, p.z, 0.7, 0.06, 0.06, yaw, metal, L);
      }
      for (const lx of [-0.32, 0.32]) {
        const p = P(lx, 0);
        B.boxYaw(p.x, 0.6, p.z, 0.05, 0.05, 1.6, yaw, metal, L);
      }
      let p = P(0, 0.02);
      B.boxYaw(p.x, 0.7, p.z, 0.66, 0.11, 1.78, yaw, sheet, L);
      p = P(0, -0.66);
      B.boxYaw(p.x, 0.78, p.z, 0.42, 0.09, 0.27, yaw, pale, L);
      for (const lz of [-0.93, 0.93]) {
        const q = P(0, lz);
        B.boxYaw(q.x, 0.9, q.z, 0.68, 0.44, 0.04, yaw, metal, L);
      }
      for (const lx of [-0.35, 0.35]) {
        const q = P(lx, 0);
        B.boxYaw(q.x, 0.86, q.z, 0.032, 0.032, 1.1, yaw, metal, L);
        for (const lz of [-0.45, 0.45]) {
          const r = P(lx, lz);
          B.boxYaw(r.x, 0.74, r.z, 0.03, 0.24, 0.03, yaw, metal, L);
        }
      }
      if (covered) {
        p = P(0, 0.02);
        B.boxYaw(p.x, 0.8, p.z, 0.52, 0.17, 1.35, yaw, [0.63, 0.63, 0.58], L);
        p = P(0, -0.43);
        B.boxYaw(p.x, 1.0, p.z, 0.25, 0.2, 0.24, yaw, [0.6, 0.6, 0.55], L);
        for (const lx of [-0.35, 0.35]) {
          const q = P(lx, 0.05);
          B.boxYaw(q.x, 0.55, q.z, 0.03, 0.35, 1.4, yaw, [0.58, 0.58, 0.53], L);
        }
        p = P(0.08, 0.25);
        B.boxYaw(p.x, 0.89, p.z, 0.18, 0.012, 0.14, yaw, stain, L);
        p = P(-0.06, -0.2);
        B.boxYaw(p.x, 0.89, p.z, 0.12, 0.012, 0.1, yaw, [0.3, 0.26, 0.21], L);
      }
      this._addPropAABB(x, z, 0.95, 2.1, yaw);
    }

    _propWheelchair(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const frame = [0.34, 0.37, 0.36], vinyl = [0.16, 0.22, 0.26];
      const dark = [0.1, 0.11, 0.1], chrome = [0.46, 0.48, 0.45];

      let p = P(0, 0);
      B.boxYaw(p.x, 0.5, p.z, 0.46, 0.05, 0.46, yaw, vinyl, L);
      p = P(0, -0.24);
      this._geoBox(B, L, p.x, 0.78, p.z, 0.46, 0.5, 0.05, yaw, -0.12, 0, vinyl);
      for (const lx of [-0.3, 0.3]) {
        for (const lz of [-0.25, 0.25]) {
          const q = P(lx, lz);
          B.boxYaw(q.x, 0.3, q.z, 0.035, 0.6, 0.035, yaw, chrome, L);
        }
      }
      for (const lx of [-0.33, 0.33]) {
        const q = P(lx, -0.02);
        this._cyl(B, L, q.x, 0.32, q.z, 0.3, 0.045, yaw, 0, Math.PI / 2, dark);
        this._cyl(B, L, q.x, 0.32, q.z, 0.12, 0.052, yaw, 0, Math.PI / 2, chrome);
      }
      for (const lx of [-0.24, 0.24]) {
        const q = P(lx, 0.3);
        this._cyl(B, L, q.x, 0.1, q.z, 0.08, 0.04, yaw, 0, Math.PI / 2, dark);
      }
      for (const lx of [-0.27, 0.27]) {
        let q = P(lx, -0.05);
        B.boxYaw(q.x, 0.67, q.z, 0.05, 0.04, 0.4, yaw, chrome, L);
        q = P(lx * 0.55, 0.4);
        B.boxYaw(q.x, 0.2, q.z, 0.12, 0.03, 0.2, yaw, dark, L);
      }
      for (const lx of [-0.2, 0.2]) {
        const q = P(lx, -0.32);
        B.boxYaw(q.x, 0.98, q.z, 0.03, 0.2, 0.03, yaw, chrome, L);
      }
      this._addPropAABB(x, z, 0.85, 0.95, yaw);
    }

    _propBench(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const wood = [0.29, 0.23, 0.155], metal = [0.3, 0.33, 0.32];
      for (const sx of [-0.72, 0.72]) {
        let p = P(sx, 0);
        B.boxYaw(p.x, 0.22, p.z, 0.05, 0.44, 0.5, yaw, metal, L);
        p = P(sx, -0.24);
        B.boxYaw(p.x, 0.72, p.z, 0.05, 0.58, 0.05, yaw, metal, L);
      }
      for (const lz of [-0.14, 0.02, 0.18]) {
        const p = P(0, lz);
        B.boxYaw(p.x, 0.46, p.z, 1.7, 0.05, 0.12, yaw, wood, L);
      }
      for (const y of [0.66, 0.82, 0.98]) {
        const p = P(0, -0.25);
        B.boxYaw(p.x, y, p.z, 1.7, 0.075, 0.035, yaw, wood, L);
      }
      for (const sx of [-0.72, 0.72]) {
        const p = P(sx, 0.02);
        B.boxYaw(p.x, 0.61, p.z, 0.05, 0.04, 0.5, yaw, metal, L);
      }
      this._addPropAABB(x, z, 1.85, 0.65, yaw);
    }

    _propLockers(B, L, x, z, yaw, count) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const body = [0.24, 0.28, 0.27], door = [0.3, 0.345, 0.335];
      const dark = [0.1, 0.12, 0.115], chrome = [0.46, 0.48, 0.45];
      const w = count * 0.5;
      const p0 = P(0, 0);
      B.boxYaw(p0.x, 0.95, p0.z, w + 0.04, 1.9, 0.42, yaw, body, L);
      for (let k = 0; k < count; k++) {
        const sx = -w / 2 + 0.25 + k * 0.5;
        let p = P(sx, 0.215);
        B.boxYaw(p.x, 0.95, p.z, 0.46, 1.8, 0.028, yaw, door, L);
        for (let v = 0; v < 3; v++) {
          const q = P(sx, 0.232);
          B.boxYaw(q.x, 1.56 + v * 0.07, q.z, 0.3, 0.018, 0.01, yaw, dark, L);
        }
        p = P(sx + 0.16, 0.238);
        B.boxYaw(p.x, 1.0, p.z, 0.026, 0.15, 0.026, yaw, chrome, L);
        p = P(sx, 0.235);
        B.boxYaw(p.x, 1.4, p.z, 0.12, 0.055, 0.008, yaw, [0.6, 0.58, 0.48], L);
      }
      this._addPropAABB(x, z, w + 0.1, 0.52, yaw);
    }

    _propCart(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const metal = [0.38, 0.4, 0.38], dark = [0.1, 0.12, 0.11], pale = [0.55, 0.57, 0.53];
      for (const sx of [-0.34, 0.34]) {
        for (const lz of [-0.18, 0.18]) {
          const p = P(sx, lz);
          B.boxYaw(p.x, 0.4, p.z, 0.03, 0.72, 0.03, yaw, metal, L);
          this._cyl(B, L, p.x, 0.06, p.z, 0.06, 0.03, yaw, 0, Math.PI / 2, dark);
        }
      }
      let p = P(0, 0);
      B.boxYaw(p.x, 0.34, p.z, 0.82, 0.04, 0.46, yaw, metal, L);
      B.boxYaw(p.x, 0.76, p.z, 0.82, 0.04, 0.46, yaw, metal, L);
      p = P(0, 0.02);
      B.boxYaw(p.x, 0.56, p.z, 0.5, 0.2, 0.38, yaw, pale, L);
      for (const [bx, bz] of [[-0.25, -0.1], [0.1, -0.12], [0.26, 0.08]]) {
        const q = P(bx, bz);
        this._cyl(B, L, q.x, 0.84, q.z, 0.035, 0.12, 0, 0, 0, [0.4, 0.48, 0.44]);
      }
      p = P(0, 0.08);
      B.boxYaw(p.x, 0.8, p.z, 0.34, 0.02, 0.22, yaw, [0.4, 0.42, 0.4], L);
      p = P(0.2, -0.12);
      B.boxYaw(p.x, 0.8, p.z, 0.18, 0.012, 0.24, yaw, [0.55, 0.53, 0.45], L);
      this._addPropAABB(x, z, 0.9, 0.6, yaw);
    }

    _propIV(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const metal = [0.44, 0.46, 0.44], dark = [0.14, 0.16, 0.15], bag = [0.5, 0.58, 0.52];
      const p = P(0, 0);
      for (let k = 0; k < 5; k++) {
        const a = k / 5 * Math.PI * 2;
        const q = P(Math.cos(a) * 0.22, Math.sin(a) * 0.22);
        B.boxYaw(q.x, 0.035, q.z, 0.06, 0.03, 0.32, yaw + a, metal, L);
      }
      this._cyl(B, L, p.x, 0.05, p.z, 0.05, 0.07, 0, 0, 0, dark);
      this._cyl(B, L, p.x, 0.9, p.z, 0.018, 1.7, 0, 0, 0, [0.45, 0.47, 0.45]);
      const bp = P(-0.12, 0.06);
      B.boxYaw(bp.x, 1.58, bp.z, 0.14, 0.24, 0.05, yaw, bag, L);
      B.boxYaw(p.x, 1.82, p.z, 0.13, 0.02, 0.02, yaw, metal, L);
    }

    _propBin(B, L, x, z, yaw) {
      const p = this._propFrame(x, z, yaw).at(0, 0);
      this._cyl(B, L, p.x, 0.29, p.z, 0.2, 0.58, 0, 0, 0, [0.26, 0.3, 0.29]);
      this._cyl(B, L, p.x, 0.58, p.z, 0.19, 0.02, 0, 0, 0, [0.1, 0.12, 0.11]);
      this._cyl(B, L, p.x, 0.6, p.z, 0.16, 0.03, 0, 0, 0, [0.08, 0.09, 0.08]);
    }

    _propDesk(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const top = [0.4, 0.35, 0.26], panel = [0.28, 0.3, 0.27];
      const dark = [0.06, 0.07, 0.07], metal = [0.35, 0.37, 0.35];
      let p = P(0, 0);
      B.boxYaw(p.x, 0.74, p.z, 1.8, 0.06, 0.75, yaw, top, L);
      p = P(0, 0.33);
      B.boxYaw(p.x, 0.4, p.z, 1.8, 0.68, 0.05, yaw, panel, L);
      for (const sx of [-0.86, 0.86]) {
        const q = P(sx, 0.05);
        B.boxYaw(q.x, 0.4, q.z, 0.05, 0.7, 0.7, yaw, panel, L);
      }
      p = P(-0.2, -0.12);
      B.boxYaw(p.x, 0.92, p.z, 0.14, 0.2, 0.1, yaw, metal, L);
      B.boxYaw(p.x, 1.12, p.z, 0.46, 0.32, 0.04, yaw, dark, L);
      p = P(-0.2, -0.09);
      B.boxYaw(p.x, 1.12, p.z, 0.4, 0.26, 0.01, yaw, [0.03, 0.05, 0.045], L);
      p = P(0, 0.18);
      B.boxYaw(p.x, 0.785, p.z, 0.36, 0.02, 0.13, yaw, [0.12, 0.13, 0.12], L);
      p = P(0.55, 0.05);
      B.boxYaw(p.x, 0.79, p.z, 0.22, 0.012, 0.3, yaw, [0.55, 0.53, 0.45], L);
      p = P(0.62, -0.05);
      B.boxYaw(p.x, 0.815, p.z, 0.1, 0.02, 0.14, yaw, [0.1, 0.11, 0.1], L);
      this._addPropAABB(x, z, 1.9, 0.85, yaw);
    }

    _propPrivacy(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const cloth = [0.26, 0.34, 0.32], metal = [0.38, 0.4, 0.38];
      for (const pn of [{ lx: -0.55, a: 0.5 }, { lx: 0, a: 0 }, { lx: 0.55, a: -0.5 }]) {
        const p = P(pn.lx, 0);
        this._geoBox(B, L, p.x, 0.9, p.z, 0.56, 1.6, 0.03, yaw + pn.a, 0, 0, cloth);
        this._geoBox(B, L, p.x, 1.72, p.z, 0.58, 0.03, 0.04, yaw + pn.a, 0, 0, metal);
      }
      this._addPropAABB(x, z, 1.7, 0.9, yaw);
    }

    _propMop(B, L, x, z, yaw) {
      const F = this._propFrame(x, z, yaw), P = F.at;
      const yellow = [0.55, 0.42, 0.06], dark = [0.14, 0.15, 0.14], grey = [0.5, 0.5, 0.46];
      let p = P(0, 0);
      this._cyl(B, L, p.x, 0.16, p.z, 0.19, 0.32, 0, 0, 0, yellow);
      this._cyl(B, L, p.x, 0.32, p.z, 0.17, 0.015, 0, 0, 0, [0.08, 0.1, 0.09]);
      p = P(0.02, 0.04);
      B.boxYaw(p.x, 0.43, p.z, 0.22, 0.16, 0.2, yaw, [0.4, 0.34, 0.1], L);
      this._geoBox(B, L, p.x + 0.35, 0.75, p.z + 0.1, 0.035, 1.5, 0.035, yaw, 0, 0.22, [0.4, 0.36, 0.26]);
      this._geoBox(B, L, p.x + 0.2, 0.1, p.z + 0.05, 0.26, 0.12, 0.2, yaw, 0, 0, grey);
      const q = P(-0.55, 0.25);
      this._geoBox(B, L, q.x, 0.28, q.z, 0.38, 0.55, 0.02, yaw, 0.28, 0, yellow);
      this._geoBox(B, L, q.x, 0.28, q.z, 0.38, 0.55, 0.02, yaw, -0.28, 0, yellow);
      this._geoBox(B, L, q.x, 0.4, q.z, 0.34, 0.06, 0.026, yaw, 0.28, 0, dark);
      this._geoBox(B, L, q.x, 0.4, q.z, 0.34, 0.06, 0.026, yaw, -0.28, 0, dark);
    }

    _propRadiator(B, L, fx, fz, nx, nz) {
      const yaw = Math.atan2(nx, nz);
      const F = this._propFrame(fx, fz, yaw);
      const p = F.at(0, 0.09);
      const albedo = [0.38, 0.35, 0.3], pipe = [0.33, 0.31, 0.27];
      for (let k = 0; k < 7; k++) {
        const q = F.at(-0.5 + k * 0.165, 0.09);
        B.boxYaw(q.x, 0.62, q.z, 0.11, 0.5, 0.09, yaw, albedo, L);
      }
      B.boxYaw(p.x, 0.9, p.z, 1.1, 0.05, 0.13, yaw, pipe, L);
      B.boxYaw(p.x, 0.4, p.z, 1.1, 0.05, 0.13, yaw, pipe, L);
    }

    _propVent(B, L, fx, fz, nx, nz) {
      const yaw = Math.atan2(nx, nz);
      const F = this._propFrame(fx, fz, yaw);
      const p = F.at(0, 0.06);
      B.boxYaw(p.x, 2.33, p.z, 0.64, 0.4, 0.04, yaw, [0.2, 0.23, 0.22], L);
      for (let k = 0; k < 4; k++) {
        const q = F.at(0, 0.085);
        B.boxYaw(q.x, 2.19 + k * 0.09, q.z, 0.54, 0.025, 0.012, yaw, [0.1, 0.12, 0.11], L);
      }
    }

    _propFireExt(B, L, fx, fz, nx, nz) {
      const yaw = Math.atan2(nx, nz);
      const F = this._propFrame(fx, fz, yaw);
      const p = F.at(0, 0.16);
      this._cyl(B, L, p.x, 0.62, p.z, 0.09, 0.42, 0, 0, 0, [0.48, 0.08, 0.06]);
      this._cyl(B, L, p.x, 0.85, p.z, 0.05, 0.06, 0, 0, 0, [0.1, 0.1, 0.1]);
      B.boxYaw(p.x, 0.9, p.z, 0.12, 0.03, 0.03, yaw, [0.1, 0.1, 0.1], L);
      B.boxYaw(p.x, 0.44, p.z, 0.2, 0.04, 0.1, yaw, [0.16, 0.17, 0.16], L);
      B.boxYaw(p.x + 0.1, 0.72, p.z + 0.02, 0.025, 0.22, 0.025, yaw, [0.08, 0.08, 0.07], L);
    }

    _propHose(B, L, fx, fz, nx, nz) {
      const yaw = Math.atan2(nx, nz);
      const F = this._propFrame(fx, fz, yaw);
      const p = F.at(0, 0.1);
      B.boxYaw(p.x, 1.35, p.z, 0.56, 0.72, 0.18, yaw, [0.42, 0.07, 0.05], L);
      const q = F.at(0, 0.2);
      B.boxYaw(q.x, 1.35, q.z, 0.46, 0.6, 0.012, yaw, [0.32, 0.42, 0.4], L);
      B.boxYaw(q.x, 1.35, q.z + 0, 0.03, 0.16, 0.03, yaw, [0.15, 0.15, 0.14], L);
    }

    _propDuct(B, L, cx, cz, alongZ) {
      const side = this.rand() < 0.5 ? 1 : -1;
      const off = side * 1.15;
      const albedo = [0.32, 0.35, 0.34];
      const dark = [0.22, 0.24, 0.23];
      if (alongZ) {
        B.box(cx + off, 2.8, cz, 0.46, 0.34, CELL, albedo, L);
        for (const dz of [-1.5, 1.5]) B.box(cx + off, 2.99, cz + dz, 0.04, 0.12, 0.04, dark, L);
        for (let k = 0; k < 4; k++) {
          B.box(cx + off - side * 0.24, 2.72 + k * 0.05, cz, 0.012, 0.02, 0.7, [0.12, 0.14, 0.13], L);
        }
      } else {
        B.box(cx, 2.8, cz + off, CELL, 0.34, 0.46, albedo, L);
        for (const dx of [-1.5, 1.5]) B.box(cx + dx, 2.99, cz + off, 0.04, 0.12, 0.04, dark, L);
        for (let k = 0; k < 4; k++) {
          B.box(cx, 2.72 + k * 0.05, cz + off - side * 0.24, 0.7, 0.02, 0.012, [0.12, 0.14, 0.13], L);
        }
      }
    }

    _floorRect(B, L, cx, cz, yaw, w, h, col, yy) {
      const F = this._propFrame(cx, cz, yaw);
      const p1 = F.at(-w / 2, -h / 2), p2 = F.at(-w / 2, h / 2);
      const p3 = F.at(w / 2, h / 2), p4 = F.at(w / 2, -h / 2);
      const y = yy == null ? 0.014 : yy;
      const lf = (px, py, pz, nx, ny, nz) => L(px, py, pz, 0, 1, 0);
      B.quad([p1.x, y, p1.z], [p2.x, y, p2.z], [p3.x, y, p3.z], [p4.x, y, p4.z], col, lf, () => [0, 0]);
    }

    _propPaper(B, L, x, z, yaw, col) {
      this._floorRect(B, L, x, z, yaw, 0.2, 0.28, col, 0.014);
    }

    _propDrain(B, L, x, z) {
      B.box(x, 0.012, z, 0.5, 0.014, 0.5, [0.12, 0.14, 0.13], L);
      for (let k = 0; k < 5; k++) {
        B.box(x - 0.18 + k * 0.09, 0.02, z, 0.02, 0.012, 0.42, [0.05, 0.06, 0.06], L);
      }
    }

    /* ============================================================
       道具布置
       ============================================================ */
    _buildDetails(B, L) {
      const n = this.n;
      this._signSpecs = [];
      this._clockSpecs = [];
      this._featureDemos = [];
      const signTexts = [
        '放射科  →', '档案室  ←', '配电室', '太平间',
        '消毒区', '护理站  →', '后勤通道  ←', '设备间',
        '危险 · 高压', '隔离区', 'B2 · 后勤', '请保持安静'
      ];
      const hideCells = this._hideCellKeys || new Set();

      for (let j = 1; j < n - 1; j++) {
        for (let i = 1; i < n - 1; i++) {
          if (i === this.spawnCell.i && j === this.spawnCell.j) continue;
          const c = this.cellCenter(i, j);
          const w = this.wall[j][i];
          const walls = [];
          if (w.N) walls.push({ dir: 'N', nx: 0, nz: 1, x: c.x, z: c.z - CELL / 2 });
          if (w.S) walls.push({ dir: 'S', nx: 0, nz: -1, x: c.x, z: c.z + CELL / 2 });
          if (w.W) walls.push({ dir: 'W', nx: 1, nz: 0, x: c.x - CELL / 2, z: c.z });
          if (w.E) walls.push({ dir: 'E', nx: -1, nz: 0, x: c.x + CELL / 2, z: c.z });
          if (!walls.length) continue;
          const deg = this.degree(i, j);
          const openings = this.openDirs(i, j);
          const isHide = hideCells.has(i + ',' + j);

          if (!isHide && this.rand() < (deg === 1 ? 0.62 : deg === 2 ? 0.3 : 0.4)) {
            let wall = null;
            if (deg === 1 && openings.length === 1) {
              const opp = { N: 'S', S: 'N', W: 'E', E: 'W' }[openings[0]];
              wall = walls.find(x => x.dir === opp) || null;
            }
            if (!wall) wall = walls[Math.floor(this.rand() * walls.length)];
            this._placeFeature(B, L, wall, deg);
          }

          if (!isHide && this.rand() < 0.5) {
            const wall = walls[Math.floor(this.rand() * walls.length)];
            const yaw = Math.atan2(wall.nx, wall.nz);
            const fx = wall.x + wall.nx * (WALL_T / 2 + 0.01);
            const fz = wall.z + wall.nz * (WALL_T / 2 + 0.01);
            const r2 = this.rand();
            if (r2 < 0.3 && this._signSpecs.length < 12) {
              const text = signTexts[this._signSpecs.length % signTexts.length];
              B.boxYaw(fx + wall.nx * 0.02, 2.1, fz + wall.nz * 0.02,
                1.02, 0.36, 0.04, yaw, [0.11, 0.18, 0.14], L);
              this._signSpecs.push({
                x: fx, z: fz, nx: wall.nx, nz: wall.nz,
                text, dark: this.rand() < 0.35
              });
            } else if (r2 < 0.56) {
              this._propVent(B, L, fx, fz, wall.nx, wall.nz);
            } else if (r2 < 0.75) {
              this._propRadiator(B, L, fx, fz, wall.nx, wall.nz);
            } else if (r2 < 0.85) {
              this._propFireExt(B, L, fx, fz, wall.nx, wall.nz);
            } else if (r2 < 0.93) {
              this._propHose(B, L, fx, fz, wall.nx, wall.nz);
            } else if (this._clockSpecs.length < 2) {
              B.boxYaw(fx + wall.nx * 0.02, 2.18, fz + wall.nz * 0.02,
                0.46, 0.46, 0.05, yaw, [0.16, 0.18, 0.17], L);
              this._clockSpecs.push({ x: fx, z: fz, nx: wall.nx, nz: wall.nz });
            }
          }

          if (deg === 2 && this.rand() < 0.28) {
            const a = openings[0], b2 = openings[1];
            if ((a === 'N' && b2 === 'S') || (a === 'S' && b2 === 'N')) this._propDuct(B, L, c.x, c.z, true);
            else if ((a === 'E' && b2 === 'W') || (a === 'W' && b2 === 'E')) this._propDuct(B, L, c.x, c.z, false);
          }

          if (this.rand() < 0.32) {
            const cnt = 1 + Math.floor(this.rand() * 3);
            for (let k = 0; k < cnt; k++) {
              const px = c.x + this.r(-1.5, 1.5), pz = c.z + this.r(-1.5, 1.5);
              const col = this.rand() < 0.2 ? [0.36, 0.34, 0.28] : [0.52, 0.5, 0.42];
              this._propPaper(B, L, px, pz, this.r(0, 6.28), col);
            }
          }
        }
      }

      for (let k = 0; k < 3; k++) {
        this._propDrain(B, L, this.r(-28, 28), this.r(-28, 28));
      }

      this._spawnDetails(B, L);
    }

    _placeFeature(B, L, wall, deg) {
      const yaw0 = Math.atan2(wall.nx, wall.nz);
      const fx = wall.x + wall.nx * (WALL_T / 2 + 0.02);
      const fz = wall.z + wall.nz * (WALL_T / 2 + 0.02);
      const r = this.rand();
      let type;
      if (deg === 1) {
        if (r < 0.2) type = 'gurneyC';
        else if (r < 0.4) type = 'gurney';
        else if (r < 0.6) type = 'lockers';
        else if (r < 0.76) type = 'cabinet';
        else if (r < 0.9) type = 'crates';
        else type = 'wheelchair';
      } else if (deg === 2) {
        if (r < 0.27) type = 'bench';
        else if (r < 0.46) type = 'wheelchair';
        else if (r < 0.64) type = 'cart';
        else if (r < 0.76) type = 'iv';
        else if (r < 0.89) type = 'bin';
        else if (r < 0.95) type = 'desk';
        else type = 'lockers';
      } else {
        if (r < 0.23) type = 'bench';
        else if (r < 0.42) type = 'cart';
        else if (r < 0.58) type = 'wheelchair';
        else if (r < 0.72) type = 'mop';
        else if (r < 0.86) type = 'bin';
        else if (r < 0.94) type = 'desk';
        else type = 'privacy';
      }

      const jitter = (type === 'gurney' || type === 'gurneyC' || type === 'wheelchair' || type === 'cart')
        ? this.r(-0.1, 0.1) : 0;
      let yaw = yaw0 + jitter;
      // 病床沿墙摆，而不是垂直插进走廊
      if (type === 'gurney' || type === 'gurneyC') yaw += Math.PI / 2;
      const depth = {
        gurney: 0.95, gurneyC: 0.95, wheelchair: 0.8, bench: 0.62,
        lockers: 0.52, cart: 0.62, desk: 0.85, privacy: 0.9,
        cabinet: 0.5, crates: 0.6, iv: 0.3, bin: 0.35, mop: 0.4
      }[type] || 0.5;
      const px = fx + wall.nx * (depth / 2 + 0.02);
      const pz = fz + wall.nz * (depth / 2 + 0.02);
      this._featureDemos.push({ x: px, z: pz, nx: wall.nx, nz: wall.nz, type });

      if (type === 'gurney') this._propGurney(B, L, px, pz, yaw, false);
      else if (type === 'gurneyC') this._propGurney(B, L, px, pz, yaw, true);
      else if (type === 'wheelchair') this._propWheelchair(B, L, px, pz, yaw);
      else if (type === 'bench') this._propBench(B, L, px, pz, yaw);
      else if (type === 'lockers') this._propLockers(B, L, px, pz, yaw, 2 + Math.floor(this.rand() * 2));
      else if (type === 'cart') this._propCart(B, L, px, pz, yaw);
      else if (type === 'iv') this._propIV(B, L, px, pz, yaw);
      else if (type === 'bin') this._propBin(B, L, px, pz, yaw);
      else if (type === 'mop') this._propMop(B, L, px, pz, yaw);
      else if (type === 'privacy') this._propPrivacy(B, L, px, pz, yaw);
      else if (type === 'desk') this._propDesk(B, L, px, pz, yaw);
      else if (type === 'cabinet') this._cabinet(B, L, px, pz, yaw);
      else if (type === 'crates') this._crates(B, L, px, pz);
    }

    _spawnDetails(B, L) {
      const c = this.spawnCenter, out = this.out, right = this.right;
      const gate = this.gateCenter;
      const yawTape = Math.atan2(-right.z, right.x);

      // 门前黄黑警示带 + 门槛
      this._floorRect(B, L, gate.x - out.x * 0.9, gate.z - out.z * 0.9,
        yawTape, 2.6, 0.12, [0.58, 0.44, 0.07], 0.015);
      this._floorRect(B, L, gate.x - out.x * 1.18, gate.z - out.z * 1.18,
        yawTape, 2.6, 0.12, [0.58, 0.44, 0.07], 0.015);
      this._floorRect(B, L, gate.x, gate.z, yawTape, 3.2, 0.08, [0.16, 0.18, 0.17], 0.012);

      // 配电箱旁的灭火器
      if (this.breaker) {
        const f = this.breaker.face;
        const tx = f.z, tz = -f.x;
        const bx = this.breaker.pos.x - tx * 2.0 + f.x * 0.03;
        const bz = this.breaker.pos.z - tz * 2.0 + f.z * 0.03;
        this._propFireExt(B, L, bx, bz, f.x, f.z);
      }

      const w = this.wall[this.spawnCell.j][this.spawnCell.i];
      const walls = [];
      if (w.N) walls.push({ dir: 'N', nx: 0, nz: 1, x: c.x, z: c.z - CELL / 2 });
      if (w.S) walls.push({ dir: 'S', nx: 0, nz: -1, x: c.x, z: c.z + CELL / 2 });
      if (w.W) walls.push({ dir: 'W', nx: 1, nz: 0, x: c.x - CELL / 2, z: c.z });
      if (w.E) walls.push({ dir: 'E', nx: -1, nz: 0, x: c.x + CELL / 2, z: c.z });
      const bf = this.breaker ? this.breaker.face : { x: 0, z: 1 };
      const usable = walls.filter(wl =>
        (wl.nx * bf.x + wl.nz * bf.z) < 0.4 && wl.dir !== this.spawnDirs.dirOut);

      if (usable.length) {
        const wall = usable[0];
        const yaw = Math.atan2(wall.nx, wall.nz);
        const fx = wall.x + wall.nx * (WALL_T / 2 + 0.02);
        const fz = wall.z + wall.nz * (WALL_T / 2 + 0.02);
        this._propBench(B, L, fx + wall.nx * 0.33, fz + wall.nz * 0.33, yaw);
        B.boxYaw(fx + wall.nx * 0.02, 2.18, fz + wall.nz * 0.02,
          0.46, 0.46, 0.05, yaw, [0.16, 0.18, 0.17], L);
        this._clockSpecs.push({ x: fx, z: fz, nx: wall.nx, nz: wall.nz });
      }

      // 角落的拖把桶 + 小心地滑（避开长椅一侧）
      let mopSide = this.rand() < 0.5 ? 1 : -1;
      if (usable.length) {
        const dot = usable[0].nx * right.x + usable[0].nz * right.z;
        mopSide = dot > 0.3 ? -1 : 1;
      }
      const mx = c.x + right.x * 1.25 * mopSide - out.x * 1.25;
      const mz = c.z + right.z * 1.25 * mopSide - out.z * 1.25;
      this._propMop(B, L, mx, mz, this.r(0, 6.28));

      // 纸张
      for (let k = 0; k < 8; k++) {
        const px = c.x + this.r(-1.6, 1.6), pz = c.z + this.r(-1.6, 1.6);
        this._propPaper(B, L, px, pz, this.r(0, 6.28),
          k % 4 === 0 ? [0.36, 0.34, 0.28] : [0.52, 0.5, 0.42]);
      }

      if (usable.length > 1) {
        const wall = usable[1];
        const yaw = Math.atan2(wall.nx, wall.nz);
        const fx = wall.x + wall.nx * (WALL_T / 2 + 0.01);
        const fz = wall.z + wall.nz * (WALL_T / 2 + 0.01);
        B.boxYaw(fx + wall.nx * 0.02, 2.1, fz + wall.nz * 0.02,
          1.02, 0.36, 0.04, yaw, [0.11, 0.18, 0.14], L);
        this._signSpecs.push({
          x: fx, z: fz, nx: wall.nx, nz: wall.nz,
          text: 'B2 · 后勤通道', dark: true
        });
      }
    }

    /* ============================================================
       贴图标牌 / 挂钟
       ============================================================ */
    _buildSigns() {
      for (const s of this._signSpecs) {
        const tex = s.dark
          ? H.Tex.label(s.text, {
            bg: '#123b28', fg: '#e9ecdc',
            border: 'rgba(220,240,225,0.35)', sub: 'B2'
          })
          : H.Tex.label(s.text, {
            bg: '#ded9c6', fg: '#1d3026',
            border: 'rgba(25,50,35,0.45)', sub: 'B2'
          });
        const w = 0.92, h = 0.29, y = 2.1;
        const tx = s.nz, tz = -s.nx;
        const cx = s.x + s.nx * 0.048, cz = s.z + s.nz * 0.048;
        const uvFn = (px, py, pz) => [
          0.5 + ((px - cx) * tx + (pz - cz) * tz) / w,
          0.5 + (py - y) / h
        ];
        const b = new Builder();
        b.quad(
          [cx - tx * w / 2, y - h / 2, cz - tz * w / 2],
          [cx + tx * w / 2, y - h / 2, cz + tz * w / 2],
          [cx + tx * w / 2, y + h / 2, cz + tz * w / 2],
          [cx - tx * w / 2, y + h / 2, cz - tz * w / 2],
          [1, 1, 1],
          (px, py, pz, nx, ny, nz) => this.lightAt(px, py, pz, nx, ny, nz),
          uvFn
        );
        const mesh = new THREE.Mesh(b.geometry(), H.makeSurfaceMaterial(tex, { flashMul: 1.1 }));
        this.group.add(mesh);
      }
    }

    _buildClocks() {
      for (const s of this._clockSpecs) {
        const mat = new THREE.MeshBasicMaterial({
          map: H.Tex.clock, transparent: true, color: 0x9aa39a, depthWrite: false
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4), mat);
        mesh.position.set(s.x + s.nx * 0.075, 2.18, s.z + s.nz * 0.075);
        mesh.rotation.y = Math.atan2(s.nx, s.nz);
        this.group.add(mesh);
      }
    }


    _pipe(B, L, x, z, len, alongX) {
      const geo = new THREE.CylinderGeometry(0.055, 0.055, len, 6, 1, true);
      const m = new THREE.Matrix4();
      if (alongX) {
        m.makeRotationZ(Math.PI / 2);
      } else {
        m.makeRotationX(Math.PI / 2);
      }
      m.setPosition(x, 2.66, z);
      B.addGeometry(geo, m, [0.32, 0.3, 0.25], L);
      geo.dispose();
      // 卡箍
      B.box(x + (alongX ? 0.9 : 0), 2.66, z + (alongX ? 0 : 0.9), 0.1, 0.16, 0.1, [0.24, 0.24, 0.22], L);
    }

    /* ---------- 大门 & 出口 ---------- */
    _buildGate() {
      const g = new THREE.Group();
      const yaw = Math.atan2(-this.out.x, -this.out.z);
      g.position.set(this.gateCenter.x, 0, this.gateCenter.z);
      g.rotation.y = yaw;
      this.gateGroup = g;
      this.gateOpen = 0;
      this.gateOpening = false;

      const gx = this.gateCenter.x, gz = this.gateCenter.z;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const L = (px, py, pz, nx, ny, nz) => {
        if (pz < -3.0) return [0.72, 0.80, 0.76]; // 门外光廊
        // 本地坐标 → 世界坐标后再烘焙
        const wx = gx + px * cy + pz * sy;
        const wz = gz - px * sy + pz * cy;
        const wnx = nx * cy + nz * sy;
        const wnz = -nx * sy + nz * cy;
        return this.lightAt(wx, py, wz, wnx, ny, wnz);
      };

      // 门框
      const frameB = new Builder();
      frameB.box(-1.66, 1.28, 0, 0.12, 2.56, 0.34, [0.22, 0.24, 0.22], L);
      frameB.box(1.66, 1.28, 0, 0.12, 2.56, 0.34, [0.22, 0.24, 0.22], L);
      frameB.box(0, 2.52, 0, 3.44, 0.14, 0.34, [0.22, 0.24, 0.22], L);
      this.gateFrame = new THREE.Mesh(frameB.geometry(), this.mats.prop);
      g.add(this.gateFrame);

      const doorB = new Builder();
      doorB.box(0, 1.22, 0, 1.58, 2.42, 0.09, [0.30, 0.33, 0.30], L);
      doorB.box(0, 1.22, 0.06, 1.2, 1.7, 0.02, [0.235, 0.26, 0.235], L);
      doorB.box(0, 1.05, 0.095, 1.3, 0.055, 0.05, [0.46, 0.47, 0.44], L);
      doorB.box(0, 0.2, 0.07, 1.34, 0.24, 0.014, [0.2, 0.22, 0.2], L);
      doorB.box(0, 1.02, 0.09, 0.06, 0.14, 0.05, [0.5, 0.47, 0.34], L);
      const doorGeo = doorB.geometry();

      const leftPivot = new THREE.Group();
      leftPivot.position.set(-1.6, 0, 0);
      const left = new THREE.Mesh(doorGeo, this.mats.prop);
      left.position.set(0.8, 0, 0);
      leftPivot.add(left);
      g.add(leftPivot);

      const rightPivot = new THREE.Group();
      rightPivot.position.set(1.6, 0, 0);
      const right = new THREE.Mesh(doorGeo, this.mats.prop);
      right.position.set(-0.8, 0, 0);
      rightPivot.add(right);
      g.add(rightPivot);

      this.gatePivots = [leftPivot, rightPivot];

      // 安全出口灯牌（朝内）
      const signTex = H.Tex.sign('安全出口', { sub: 'EMERGENCY EXIT', bg: '#0a5e33' });
      const signMat = new THREE.MeshBasicMaterial({ map: signTex, color: 0x30453a });
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.47), signMat);
      sign.position.set(0, 2.62, 0.24);
      g.add(sign);
      this.signMat = signMat;
      this.signMesh = sign;
      // 背面补一块
      const signBack = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.47),
        new THREE.MeshBasicMaterial({ color: 0x0b1410 }));
      signBack.position.set(0, 2.62, 0.20);
      signBack.rotation.y = Math.PI;
      g.add(signBack);

      // 门外光廊（本地坐标：-z 向外）
      const alc = new Builder();
      const constL = () => [0.82, 0.88, 0.84];
      // 地面
      alc.quad([-1.7, 0, 0.1], [1.7, 0, 0.1], [1.7, 0, -7], [-1.7, 0, -7],
        [0.55, 0.57, 0.56], constL, () => [0, 0]);
      // 天花板
      alc.quad([-1.7, 2.98, 0.1], [-1.7, 2.98, -7], [1.7, 2.98, -7], [1.7, 2.98, 0.1],
        [0.72, 0.73, 0.72], constL, () => [0, 0]);
      // 侧墙
      alc.quad([-1.7, 0, 0.1], [-1.7, 0, -7], [-1.7, 2.98, -7], [-1.7, 2.98, 0.1],
        [0.8, 0.82, 0.8], constL, () => [0, 0]);
      alc.quad([1.7, 0, -7], [1.7, 0, 0.1], [1.7, 2.98, 0.1], [1.7, 2.98, -7],
        [0.8, 0.82, 0.8], constL, () => [0, 0]);
      // 尽头墙
      alc.quad([-1.7, 0, -7], [1.7, 0, -7], [1.7, 2.98, -7], [-1.7, 2.98, -7],
        [0.9, 0.92, 0.9], constL, () => [0, 0]);
      this.alcoveMesh = new THREE.Mesh(alc.geometry(), this.mats.prop);
      g.add(this.alcoveMesh);

      // 尽头的白光
      const lightMat = new THREE.MeshBasicMaterial({ color: 0xe9fff2, fog: false });
      const endLight = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.9), lightMat);
      endLight.position.set(0, 1.49, -6.94);
      g.add(endLight);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: H.Tex.glow, color: 0xd8fff0, transparent: true, opacity: 0.85,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false
      }));
      halo.scale.set(6.5, 5.2, 1);
      halo.position.set(0, 1.5, -6.6);
      g.add(halo);

      this.group.add(g);
      this.geometries.push(this.gateFrame.geometry, doorGeo, this.alcoveMesh.geometry);

      // 出口触发器位置（世界）——门外 3.4 米
      this.exitTrigger = new THREE.Vector3(
        this.gateCenter.x + this.out.x * 3.4, 0, this.gateCenter.z + this.out.z * 3.4
      );
      this.gateWorldPos = new THREE.Vector3(this.gateCenter.x, 0, this.gateCenter.z);

      // 光廊侧墙 / 尽头墙碰撞
      const pad = 0.12;
      for (const sgn of [-1, 1]) {
        const ax = this.gateCenter.x + this.right.x * 1.72 * sgn;
        const az = this.gateCenter.z + this.right.z * 1.72 * sgn;
        const bx = ax + this.out.x * 7.2;
        const bz = az + this.out.z * 7.2;
        this.walls.push({
          x0: Math.min(ax, bx) - pad, x1: Math.max(ax, bx) + pad,
          z0: Math.min(az, bz) - pad, z1: Math.max(az, bz) + pad
        });
      }
      const ex = this.gateCenter.x + this.out.x * 7.2;
      const ez = this.gateCenter.z + this.out.z * 7.2;
      if (Math.abs(this.out.x) < 0.5) {
        this.walls.push({ x0: ex - 1.75, x1: ex + 1.75, z0: ez - pad, z1: ez + pad });
      } else {
        this.walls.push({ x0: ex - pad, x1: ex + pad, z0: ez - 1.75, z1: ez + 1.75 });
      }

      this.interactables.push({
        kind: 'gate',
        pos: new THREE.Vector3(
          this.gateCenter.x - this.out.x * 1.15, 1.2, this.gateCenter.z - this.out.z * 1.15
        ),
        radius: 3.0,
        enabled: true
      });
    }

    setGateCollision(on) {
      if (this.gateWall) this.gateWall.disabled = !on;
    }

    openGate() {
      if (this.gateOpening) return;
      this.gateOpening = true;
      this.setGateCollision(false);
      for (const it of this.interactables) {
        if (it.kind === 'gate') it.enabled = false;
      }
      H.Audio.gate();
    }

    /* ---------- 保险丝 ---------- */
    _buildFuses() {
      const fuseMat = new THREE.MeshBasicMaterial({ color: 0xffcf87 });
      const coreMat = new THREE.MeshBasicMaterial({ color: 0xfff1c4 });
      const glowMat = new THREE.SpriteMaterial({
        map: H.Tex.glow, color: 0xffd9a2, transparent: true, opacity: 0.85,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false
      });
      this.fuseGlowBase = glowMat;
      const lightFn = () => [0.55, 0.60, 0.57];

      this.fuseCells.forEach((cell, idx) => {
        const c = this.cellCenter(cell.i, cell.j);
        const g = new THREE.Group();
        g.position.set(c.x, 0, c.z);

        const B = new Builder();
        const metal = [0.22, 0.24, 0.22];
        const steel = [0.32, 0.34, 0.31];
        // 底座
        B.box(0, 0.035, 0, 0.4, 0.07, 0.4, metal, lightFn);
        B.box(0, 0.1, 0, 0.22, 0.07, 0.22, [0.16, 0.18, 0.17], lightFn);
        // 三只短脚
        for (let k = 0; k < 3; k++) {
          const a = k / 3 * Math.PI * 2;
          B.boxYaw(Math.cos(a) * 0.16, 0.02, Math.sin(a) * 0.16,
            0.05, 0.04, 0.24, a, metal, lightFn);
        }
        // 支架
        B.box(-0.15, 0.2, 0, 0.05, 0.22, 0.1, steel, lightFn);
        B.box(0.15, 0.2, 0, 0.05, 0.22, 0.1, steel, lightFn);
        // 端盖
        B.box(-0.18, 0.3, 0, 0.055, 0.15, 0.15, steel, lightFn);
        B.box(0.18, 0.3, 0, 0.055, 0.15, 0.15, steel, lightFn);
        // 提梁
        B.box(-0.19, 0.43, 0, 0.025, 0.3, 0.025, steel, lightFn);
        B.box(0.19, 0.43, 0, 0.025, 0.3, 0.025, steel, lightFn);
        B.box(0, 0.575, 0, 0.4, 0.025, 0.025, steel, lightFn);
        const metalMesh = new THREE.Mesh(B.geometry(), this.mats.prop);
        g.add(metalMesh);

        // 横置的玻璃保险丝
        const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.3, 10), fuseMat);
        glass.rotation.z = Math.PI / 2;
        glass.position.y = 0.3;
        g.add(glass);

        const core = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 8), coreMat);
        core.rotation.z = Math.PI / 2;
        core.position.y = 0.3;
        g.add(core);

        const sprite = new THREE.Sprite(glowMat.clone());
        sprite.material.opacity = 0.7;
        sprite.scale.set(2.0, 2.0, 1);
        sprite.position.y = 0.32;
        g.add(sprite);

        this.group.add(g);

        const fuse = {
          group: g, taken: false, idx,
          pos: new THREE.Vector3(c.x, 0.35, c.z),
          phase: this.r(0, 6.28),
          sprite
        };
        this.fuses.push(fuse);
        this.interactables.push({
          kind: 'fuse',
          pos: fuse.pos,
          radius: 2.5,
          enabled: true,
          fuse
        });
      });
    }

    /* ---------- 配电箱 ---------- */
    _buildBreaker() {
      const b = this.breaker;
      const g = new THREE.Group();
      g.position.copy(b.pos);
      g.rotation.y = b.yaw;
      this.breakerGroup = g;

      const L = () => [0.35, 0.4, 0.38];
      const B = new Builder();
      B.box(0, 0, 0, 0.72, 0.92, 0.18, [0.27, 0.3, 0.28], L);
      B.box(0, 0, 0.1, 0.62, 0.8, 0.02, [0.18, 0.21, 0.19], L);
      // 三个 LED 底座
      for (let k = 0; k < 3; k++) {
        B.box(-0.22 + k * 0.22, 0.24, 0.12, 0.11, 0.11, 0.03, [0.1, 0.11, 0.1], L);
      }
      // 闸刀
      B.box(0, -0.14, 0.13, 0.1, 0.26, 0.08, [0.4, 0.36, 0.26], L);
      // 上方线管 + 卡箍
      B.box(0, 1.08, 0.01, 0.07, 1.24, 0.07, [0.22, 0.25, 0.23], L);
      B.box(0, 0.5, 0.01, 0.12, 0.04, 0.12, [0.3, 0.32, 0.3], L);
      B.box(0, 1.62, 0.01, 0.12, 0.04, 0.12, [0.3, 0.32, 0.3], L);
      // 铰链
      for (const hx of [-0.32, 0.32]) {
        B.box(-0.355, hx, 0.1, 0.025, 0.12, 0.04, [0.12, 0.13, 0.12], L);
      }
      // 底部电缆
      for (const cx of [-0.18, 0.18]) {
        B.box(cx, -0.9, 0.035, 0.025, 0.86, 0.025, [0.08, 0.09, 0.08], L);
      }
      // 黄色警示牌
      B.box(0.24, -0.34, 0.148, 0.16, 0.12, 0.012, [0.55, 0.44, 0.08], L);
      B.box(0.24, -0.34, 0.156, 0.13, 0.025, 0.01, [0.08, 0.08, 0.07], L);
      const body = new THREE.Mesh(B.geometry(), this.mats.prop);
      g.add(body);

      // LED
      this.leds = [];
      const ledGeo = new THREE.PlaneGeometry(0.075, 0.075);
      for (let k = 0; k < 3; k++) {
        const mat = new THREE.MeshBasicMaterial({ color: 0x5a1d16 });
        const led = new THREE.Mesh(ledGeo, mat);
        led.position.set(-0.22 + k * 0.22, 0.24, 0.142);
        g.add(led);
        this.leds.push(mat);
      }

      // 标签
      const labelTex = H.Tex.label('配电箱', { sub: '3-F · 380V', bg: '#232824' });
      const label = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.156),
        new THREE.MeshBasicMaterial({ map: labelTex }));
      label.position.set(0, 0.36, 0.142);
      g.add(label);

      // 小提示灯（朝向房间）
      const tipMat = new THREE.MeshBasicMaterial({ color: 0x9a2b1e });
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), tipMat);
      tip.position.set(0.22, 0.36, 0.14);
      g.add(tip);
      this.breakerTip = tipMat;

      this.group.add(g);
      this.geometries.push(body.geometry);

      this.interactables.push({
        kind: 'breaker',
        pos: b.interact.clone(),
        radius: 2.6,
        enabled: true
      });
    }

    setBreakerLED(index, on) {
      if (this.leds[index]) this.leds[index].color.setHex(on ? 0x62f0a8 : 0x5a1d16);
    }
    setBreakerPowered(on) {
      if (this.breakerTip) this.breakerTip.color.setHex(on ? 0x62f0a8 : 0x9a2b1e);
      if (this.signMat) this.signMat.color.setHex(on ? 0xffffff : 0x30453a);
    }

    /* ---------- 灰尘 ---------- */
    _buildDust() {
      const count = 520;
      const arr = new Float32Array(count * 3);
      this.dustData = [];
      for (let i = 0; i < count; i++) {
        const x = this.r(-13, 13), y = this.r(0.1, 2.9), z = this.r(-13, 13);
        arr[i * 3] = x; arr[i * 3 + 1] = y; arr[i * 3 + 2] = z;
        this.dustData.push({ vx: this.r(-0.05, 0.05), vy: this.r(-0.03, 0.01), vz: this.r(-0.05, 0.05) });
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      const mat = new THREE.PointsMaterial({
        size: 0.055, map: H.Tex.glow, transparent: true, opacity: 0.24,
        depthWrite: false, blending: THREE.AdditiveBlending, color: 0xb9d0c4,
        sizeAttenuation: true, fog: false
      });
      this.dust = new THREE.Points(g, mat);
      this.dust.frustumCulled = false;
      this.scene.add(this.dust);
    }

    /* ---------- 更新 ---------- */
    update(dt, time, playerPos) {
      this.time = time;

      // 灯管闪烁（10Hz 足够）
      this.lampTick -= dt;
      if (this.lampTick <= 0) {
        this.lampTick = 0.09;
        const col = this.lampGeo.attributes.color;
        let dirty = false;
        for (const L of this.lamps) {
          let lit = !L.broken;
          if (L.flicker && lit) {
            const t = time * 1.0 + L.phase;
            const v = Math.sin(t * 7.3) + Math.sin(t * 3.1 + 1.7) + Math.sin(t * 13.7 + 4.2) * 0.5;
            if (v > 1.15) lit = false;
            if (Math.sin(t * 0.41) > 0.985) lit = false;
          }
          if (lit !== L.lit) {
            L.lit = lit;
            const c = lit ? [1.0, 0.965, 0.84] : [0.02, 0.028, 0.026];
            for (let v = 0; v < 6; v++) {
              const idx = L.vStart + v;
              col.setXYZ(idx, c[0], c[1], c[2]);
            }
            dirty = true;
          }
        }
        if (dirty) col.needsUpdate = true;
      }

      // 保险丝漂浮
      for (const f of this.fuses) {
        if (f.taken) continue;
        f.group.position.y = Math.sin(time * 1.5 + f.phase) * 0.035;
        f.group.rotation.y = time * 0.35 + f.phase;
        const s = 1.9 + Math.sin(time * 2.2 + f.phase) * 0.24;
        f.sprite.scale.set(s, s, 1);
        f.sprite.material.opacity = 0.6 + Math.sin(time * 2.2 + f.phase) * 0.14;
      }

      // 大门开启动画
      if (this.gateOpening && this.gateOpen < 1) {
        this.gateOpen = Math.min(1, this.gateOpen + dt * 0.7);
        const e = this.gateOpen * this.gateOpen * (3 - 2 * this.gateOpen);
        this.gatePivots[0].rotation.y = e * Math.PI * 0.56;
        this.gatePivots[1].rotation.y = -e * Math.PI * 0.56;
      }

      // 灰尘跟随
      if (this.dust && playerPos) {
        const pos = this.dust.geometry.attributes.position;
        const a = pos.array;
        const n = this.dustData.length;
        for (let i = 0; i < n; i++) {
          const d = this.dustData[i];
          let x = a[i * 3] + d.vx * dt;
          let y = a[i * 3 + 1] + d.vy * dt;
          let z = a[i * 3 + 2] + d.vz * dt;
          const px = playerPos.x, pz = playerPos.z;
          if (x < px - 13) x += 26; else if (x > px + 13) x -= 26;
          if (z < pz - 13) z += 26; else if (z > pz + 13) z -= 26;
          if (y < 0.05) y = 2.9; else if (y > 3.0) y = 0.08;
          a[i * 3] = x; a[i * 3 + 1] = y; a[i * 3 + 2] = z;
        }
        pos.needsUpdate = true;
      }
    }

    /* ---------- 碰撞 / 视线 ---------- */
    collides(px, pz, radius) {
      for (let k = 0; k < this.walls.length; k++) {
        const w = this.walls[k];
        if (w.disabled) continue;
        if (px > w.x0 - radius && px < w.x1 + radius &&
          pz > w.z0 - radius && pz < w.z1 + radius) return true;
      }
      return false;
    }

    hasLOS(ax, az, bx, bz) {
      const dx = bx - ax, dz = bz - az;
      for (let k = 0; k < this.walls.length; k++) {
        const w = this.walls[k];
        if (w.disabled) continue;
        if (segAABB(ax, az, dx, dz, w.x0, w.z0, w.x1, w.z1)) return false;
      }
      return true;
    }

    /* ---------- 交互 ---------- */
    nearestInteractable(pos, dir) {
      let best = null, bestD = 999;
      for (const it of this.interactables) {
        if (!it.enabled) continue;
        const dx = it.pos.x - pos.x, dz = it.pos.z - pos.z;
        const d = Math.hypot(dx, dz);
        if (d > it.radius) continue;
        if (d > 0.2) {
          const dot = (dx / d) * dir.x + (dz / d) * dir.z;
          if (dot < 0.25 && d > 1.2) continue;
        }
        // 不允许隔墙交互（贴得很近时豁免，避免墙角误判）
        if (d > 1.2 && !this.hasLOS(pos.x, pos.z, it.pos.x, it.pos.z)) continue;
        if (d < bestD) { bestD = d; best = it; }
      }
      return best;
    }

    dispose() {
      this.scene.remove(this.group);
      if (this.dust) { this.scene.remove(this.dust); this.dust.geometry.dispose(); this.dust.material.dispose(); }
      for (const g of this.geometries) if (g && g.dispose) g.dispose();
      for (const k in this.mats) if (this.mats[k] && this.mats[k].dispose) this.mats[k].dispose();
      if (this.lampGeo) this.lampGeo.dispose();
      if (this.meshLamp) this.meshLamp.material.dispose();
      if (this.fuseGlowBase) this.fuseGlowBase.dispose();
      this.group.traverse(o => {
        if (o.geometry && o.geometry.dispose) o.geometry.dispose();
        if (o.material) {
          const ms = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of ms) if (m.dispose) m.dispose();
        }
      });
    }
  }

  /* 2D 线段-AABB 相交 */
  function segAABB(x, z, dx, dz, x0, z0, x1, z1) {
    let tmin = 0, tmax = 1;
    for (let axis = 0; axis < 2; axis++) {
      const p = axis === 0 ? x : z;
      const d = axis === 0 ? dx : dz;
      const lo = axis === 0 ? x0 : z0;
      const hi = axis === 0 ? x1 : z1;
      if (Math.abs(d) < 1e-9) {
        if (p < lo || p > hi) return false;
      } else {
        let t1 = (lo - p) / d, t2 = (hi - p) / d;
        if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
        tmin = Math.max(tmin, t1);
        tmax = Math.min(tmax, t2);
        if (tmin > tmax) return false;
      }
    }
    return true;
  }

  H.Level = Level;
  H.segAABB = segAABB;
})();
