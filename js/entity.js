/* ============================================================
   无终廊 — 守灯人（原创怪物）
   ------------------------------------------------------------
   它是“守灯人”：瘦长、无面，提着一盏早已熄灭的灯。
   它靠声音与光寻找活人；手电与奔跑会把它引来。
   ============================================================ */
(function () {
  const H = window.HALL = window.HALL || {};

  const DIFFS = {
    easy: { patrol: 1.05, investigate: 1.55, chase: 3.65, hear: 0.72, sight: 0.85, search: 6 },
    normal: { patrol: 1.32, investigate: 2.05, chase: 4.28, hear: 1.0, sight: 1.0, search: 8 },
    nightmare: { patrol: 1.6, investigate: 2.5, chase: 4.9, hear: 1.28, sight: 1.12, search: 11 }
  };

  function lerpAngle(a, b, t) {
    let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
  }

  class Entity {
    constructor(level, scene, difficulty) {
      this.level = level;
      this.scene = scene;
      this.cfg = DIFFS[difficulty] || DIFFS.normal;

      this.pos = new THREE.Vector3();
      this.facing = 0;
      this.faceTarget = 0;
      this.state = 'patrol';
      this.stateTimer = 0;
      this.path = [];
      this.targetCell = null;
      this.lastSeen = null;
      this.lastHeard = null;
      this.lostTimer = 0;
      this.distractTimer = 0;
      this.perceptTimer = 0;
      this.pathTimer = 0;
      this.walkPhase = 0;
      this.speedNow = 0;
      this.chaseStarted = false;

      const cell = level.entityCell || { i: 2, j: 2 };
      const c = level.cellCenter(cell.i, cell.j);
      this.pos.set(c.x, 0, c.z);
      this.cell = { i: cell.i, j: cell.j };
      this.facing = this.faceTarget = Math.random() * Math.PI * 2;

      this._buildModel();
      scene.add(this.group);

      this._choosePatrolTarget();
      // 给一点缓冲，不要一开场就贴脸
      this.stateTimer = 2.5;
    }

    /* ---------------- 模型 ---------------- */
    _buildModel() {
      const coat = [0.075, 0.085, 0.082];
      const coatDark = [0.055, 0.062, 0.06];
      const trousers = [0.045, 0.05, 0.052];
      const bone = [0.40, 0.395, 0.36];
      const boneDim = [0.31, 0.31, 0.285];
      const metal = [0.13, 0.125, 0.105];
      const lightFn = () => [0.55, 0.60, 0.58];

      this.mat = H.makeSurfaceMaterial(H.Tex.white, {
        rim: 0.38, rimColor: 0x7f9c8b, flashMul: 0.9
      });
      this.mat.uniforms.uRim.value = 0.38;

      this.group = new THREE.Group();
      this.group.position.copy(this.pos);
      this.rig = new THREE.Group();
      this.group.add(this.rig);

      const body = new H.Builder();

      // 腿：大腿 / 小腿 / 鞋（收窄的梯形）
      for (const sx of [-0.13, 0.13]) {
        body.trap(sx, 0, 0.56, 1.12, 0.11, 0.13, 0.15, 0.16, trousers, lightFn);
        body.trap(sx, 0.005, 0.055, 0.58, 0.08, 0.105, 0.11, 0.13, trousers, lightFn);
        body.box(sx, 0.05, 0.07, 0.13, 0.1, 0.3, [0.05, 0.052, 0.05], lightFn);
      }

      // 大衣：外扩下摆 → 收腰 → 胸 → 斜肩
      body.trap(0, 0, 0.66, 1.12, 0.58, 0.35, 0.34, 0.23, coatDark, lightFn);
      body.trap(0, 0, 1.1, 1.6, 0.35, 0.235, 0.44, 0.255, coat, lightFn);
      body.trap(0, 0, 1.58, 1.9, 0.44, 0.255, 0.5, 0.23, coat, lightFn);
      body.trap(0, 0, 1.88, 2.0, 0.52, 0.23, 0.27, 0.17, coat, lightFn);
      // 驼背
      body.trap(0, -0.09, 1.9, 2.06, 0.34, 0.16, 0.22, 0.12, coat, lightFn);

      // 领口、门襟、扣子、污渍
      body.box(0, 1.99, 0.06, 0.24, 0.055, 0.12, boneDim, lightFn);
      body.box(0, 1.52, 0.128, 0.014, 0.72, 0.012, [0.11, 0.12, 0.115], lightFn);
      for (let k = 0; k < 3; k++) {
        body.box(0.02, 1.28 + k * 0.19, 0.136, 0.024, 0.024, 0.012, [0.5, 0.5, 0.46], lightFn);
      }
      body.box(0.12, 1.42, 0.13, 0.11, 0.09, 0.01, [0.11, 0.075, 0.06], lightFn);
      body.box(-0.09, 0.95, 0.145, 0.09, 0.16, 0.01, [0.095, 0.07, 0.055], lightFn);

      // 脖子
      body.trap(0, 0.02, 1.98, 2.12, 0.1, 0.1, 0.09, 0.09, boneDim, lightFn);

      this.bodyMesh = new THREE.Mesh(body.geometry(), this.mat);
      this.rig.add(this.bodyMesh);

      // 头：骨白色的长头骨 + 下颌 + 面部竖向光缝
      this.headGroup = new THREE.Group();
      this.headGroup.position.set(0, 2.1, 0.03);
      this.headGroup.rotation.z = 0.13;
      this.rig.add(this.headGroup);

      const headB = new H.Builder();
      headB.trap(0, 0.02, 0.0, 0.13, 0.09, 0.09, 0.18, 0.16, bone, lightFn);
      headB.trap(0, 0, 0.12, 0.28, 0.19, 0.18, 0.22, 0.21, bone, lightFn);
      headB.trap(0, 0, 0.27, 0.33, 0.22, 0.21, 0.12, 0.13, boneDim, lightFn);
      headB.box(0, 0.17, 0.107, 0.048, 0.2, 0.016, [0.02, 0.024, 0.024], lightFn);
      this.headMesh = new THREE.Mesh(headB.geometry(), this.mat);
      this.headGroup.add(this.headMesh);

      const faceMat = new THREE.MeshBasicMaterial({ color: 0xc4d9c8, transparent: true, opacity: 0.88 });
      this.faceMat = faceMat;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.032, 0.185), faceMat);
      face.position.set(0, 0.17, 0.119);
      this.headGroup.add(face);

      // 手臂：上臂 / 前臂 / 腕 / 手 / 三根长手指
      const makeArm = (sx) => {
        const g = new THREE.Group();
        g.position.set(sx, 1.9, 0);
        const b = new H.Builder();
        b.trap(0, 0, -0.56, 0, 0.07, 0.075, 0.095, 0.095, coat, lightFn);
        b.trap(0, 0.035, -1.08, -0.54, 0.055, 0.06, 0.075, 0.08, coat, lightFn);
        b.box(0, -1.13, 0.04, 0.075, 0.09, 0.07, boneDim, lightFn);
        b.box(0, -1.21, 0.05, 0.065, 0.1, 0.06, bone, lightFn);
        for (let f = 0; f < 3; f++) {
          b.box(-0.02 + f * 0.02, -1.31, 0.065, 0.013, 0.11, 0.013, bone, lightFn);
        }
        g.add(new THREE.Mesh(b.geometry(), this.mat));
        this.rig.add(g);
        return g;
      };
      this.armL = makeArm(-0.29);
      this.armR = makeArm(0.29);
      this.armL.rotation.z = 0.14;
      this.armR.rotation.z = -0.14;

      // 提灯
      this.lantern = new THREE.Group();
      this.lantern.position.set(0, -1.5, 0.03);
      this.armR.add(this.lantern);

      const lanB = new H.Builder();
      lanB.box(0, 0.19, 0, 0.02, 0.14, 0.02, metal, lightFn);
      lanB.box(0, 0.09, 0, 0.15, 0.03, 0.15, metal, lightFn);
      lanB.box(0, -0.13, 0, 0.16, 0.03, 0.16, metal, lightFn);
      for (const [ox, oz] of [[-0.065, -0.065], [0.065, -0.065], [-0.065, 0.065], [0.065, 0.065]]) {
        lanB.box(ox, -0.03, oz, 0.012, 0.19, 0.012, metal, lightFn);
      }
      this.lantern.add(new THREE.Mesh(lanB.geometry(), this.mat));

      this.lanternCoreMat = new THREE.MeshBasicMaterial({ color: 0x8a4a1c });
      const core = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.11, 0.07), this.lanternCoreMat);
      core.position.set(0, -0.03, 0);
      this.lantern.add(core);

      this.lanternGlowMat = new THREE.SpriteMaterial({
        map: H.Tex.glow, color: 0xff9a4a, transparent: true, opacity: 0.0,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false
      });
      this.lanternGlow = new THREE.Sprite(this.lanternGlowMat);
      this.lanternGlow.scale.set(1.1, 1.1, 1);
      this.lanternGlow.position.set(0, -0.03, 0);
      this.lantern.add(this.lanternGlow);

      this.group.traverse(o => { if (o.isMesh) o.frustumCulled = false; });
      this.group.visible = true;
    }

    /* ---------------- 寻路 ---------------- */
    setCell() {
      const c = this.level.cellOf(this.pos.x, this.pos.z);
      if (c.i !== this.cell.i || c.j !== this.cell.j) this.cell = c;
      return c;
    }

    goTo(cell, fresh) {
      if (!cell) return;
      const p = this.level.findPath(this.cell.i, this.cell.j, cell.i, cell.j);
      this.path = p;
      this.targetCell = cell;
      if (fresh) this.pathTimer = 0;
    }

    _choosePatrolTarget() {
      const n = this.level.n;
      const lvl = this.level;
      let best = null, bestScore = -1;
      for (let k = 0; k < 14; k++) {
        const i = Math.floor(Math.random() * n);
        const j = Math.floor(Math.random() * n);
        if (i === this.cell.i && j === this.cell.j) continue;
        const d = Math.abs(i - this.cell.i) + Math.abs(j - this.cell.j);
        if (d < 3 || d > 12) continue;
        if (!lvl.dist[j] || lvl.dist[j][i] === Infinity) continue;
        const score = d + Math.random() * 3;
        if (score > bestScore) { bestScore = score; best = { i, j }; }
      }
      if (!best) {
        best = { i: Math.floor(Math.random() * n), j: Math.floor(Math.random() * n) };
      }
      this.goTo(best, true);
    }

    setState(s) {
      if (this.state === s) return;
      this.state = s;
      this.stateTimer = 0;
      if (s === 'chase') {
        this.lostTimer = 0;
        this.chaseStarted = true;
      }
    }

    /* ---------------- 听觉 ---------------- */
    hear(pos, radius) {
      if (this.state === 'chase') return;
      const d = Math.hypot(pos.x - this.pos.x, pos.z - this.pos.z);
      if (d > radius * this.cfg.hear) return;
      const cell = this.level.cellOf(pos.x, pos.z);
      this.lastHeard = { x: pos.x, z: pos.z };
      if (this.state === 'investigate' && this.targetCell &&
        this.targetCell.i === cell.i && this.targetCell.j === cell.j) {
        this.stateTimer = 0;
        return;
      }
      this.setState('investigate');
      this.goTo(cell, true);
      this.stateTimer = 0;
    }

    /* ---------------- 诱饵 / 挣脱 ---------------- */
    distract(pos) {
      if (this.state === 'dying' || this.state === 'grapple' || this.state === 'stagger') return;
      this.distractTimer = 3.6;
      this.lastHeard = { x: pos.x, z: pos.z };
      this.lastSeen = null;
      this.setState('investigate');
      this.goTo(this.level.cellOf(pos.x, pos.z), true);
      this.stateTimer = 0;
    }

    beginGrapple() {
      this.setState('grapple');
      this.path = [];
      this.stateTimer = 0;
      this.distractTimer = 0;
    }

    staggerFromPlayer(playerPos) {
      this.state = 'stagger';
      this.stateTimer = 2.8;
      this.path = [];
      this.lastSeen = { x: playerPos.x, z: playerPos.z };
      this.distractTimer = 0;
      const dx = this.pos.x - playerPos.x, dz = this.pos.z - playerPos.z;
      const d = Math.hypot(dx, dz) || 1;
      this.pos.x += (dx / d) * 0.75;
      this.pos.z += (dz / d) * 0.75;
      this.group.position.set(this.pos.x, 0, this.pos.z);
      this.rig.rotation.x = 0.32;
      this.faceTarget = Math.atan2(-dx, -dz);
    }

    /* ---------------- 感知 ---------------- */
    _canSee(player) {
      if (player.hidden) return false;
      const dx = player.pos.x - this.pos.x;
      const dz = player.pos.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      let range = 15.5 * this.cfg.sight;
      if (player.flashlightOn) range *= 1.55;
      if (player.crouching) range *= 0.78;
      if (!this.level.hasLOS(this.pos.x, this.pos.z, player.pos.x, player.pos.z)) return false;

      const fx = Math.sin(this.facing), fz = Math.cos(this.facing);
      const dot = d > 0.001 ? (dx / d) * fx + (dz / d) * fz : 1;
      if (dot < 0.15) range *= 0.42;
      if (d < 2.0) return true;
      return d < range;
    }

    /* ---------------- 主更新 ---------------- */
    update(dt, ctx) {
      const player = ctx.player;
      const game = ctx.game;
      const time = ctx.time;

      this.perceptTimer -= dt;
      if (this.distractTimer > 0) this.distractTimer -= dt;
      if (this.perceptTimer <= 0) {
        this.perceptTimer = 0.14;
        if (this.distractTimer <= 0 && this.state !== 'dying' &&
          this.state !== 'grapple' && this.state !== 'stagger' && this._canSee(player)) {
          const was = this.state;
          this.lastSeen = { x: player.pos.x, z: player.pos.z };
          this.lostTimer = 0;
          this.setState('chase');
          if (was !== 'chase') game.onEntitySpotsPlayer();
        }
      }

      let speed = 0;
      if (this.state === 'chase') {
        speed = this.cfg.chase;
        this.lostTimer += dt;
        this.pathTimer -= dt;
        if (this.pathTimer <= 0) {
          this.pathTimer = 0.45;
          this.lastSeen = { x: player.pos.x, z: player.pos.z };
          this.goTo(this.level.cellOf(player.pos.x, player.pos.z));
        }
        // 近距离直线追击（同格或相邻且无遮挡）
        const dx = player.pos.x - this.pos.x, dz = player.pos.z - this.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 5.5 && this.level.hasLOS(this.pos.x, this.pos.z, player.pos.x, player.pos.z)) {
          this.pos.x += (dx / (d || 1)) * speed * dt;
          this.pos.z += (dz / (d || 1)) * speed * dt;
          this.faceTarget = Math.atan2(dx, dz);
          this.path = this.level.findPath(this.cell.i, this.cell.j,
            this.level.cellOf(player.pos.x, player.pos.z).i,
            this.level.cellOf(player.pos.x, player.pos.z).j);
        } else {
          this._followPath(dt, speed);
        }
        this.setCell();

        if (d < 1.35 && !player.hidden) {
          game.onCaught(this);
        } else if (this.lostTimer > 5.2 && !this._canSee(player)) {
          this.setState('search');
          this.stateTimer = this.cfg.search;
          if (this.lastSeen) this.goTo(this.level.cellOf(this.lastSeen.x, this.lastSeen.z), true);
        }
      } else if (this.state === 'investigate') {
        speed = this.cfg.investigate;
        this.stateTimer += dt;
        this._followPath(dt, speed);
        if (this.path.length === 0) {
          // 到达声源，原地张望
          if (this.stateTimer > 4.5) {
            this.setState('patrol');
            this._choosePatrolTarget();
          }
        } else if (this.stateTimer > 16) {
          this.setState('patrol');
          this._choosePatrolTarget();
        }
      } else if (this.state === 'search') {
        speed = this.cfg.investigate * 0.9;
        this.stateTimer -= dt;
        this._followPath(dt, speed);
        if (this.path.length === 0) {
          if (this.stateTimer <= 0) {
            this.setState('patrol');
            this._choosePatrolTarget();
          } else if (Math.random() < dt * 0.7) {
            const c = this.level.cellOf(this.pos.x, this.pos.z);
            const nb = this.level.openDirs(c.i, c.j);
            if (nb.length) {
              const d = nb[Math.floor(Math.random() * nb.length)];
              const di = d === 'E' ? 1 : d === 'W' ? -1 : 0;
              const dj = d === 'S' ? 1 : d === 'N' ? -1 : 0;
              this.goTo({ i: c.i + di, j: c.j + dj });
            }
          }
        }
      } else if (this.state === 'patrol') {
        speed = this.cfg.patrol;
        this.stateTimer += dt;
        this._followPath(dt, speed);
        if (this.path.length === 0) {
          if (Math.random() < dt * 2.6 || this.stateTimer > 14) {
            this._choosePatrolTarget();
            this.stateTimer = 0;
          }
        }
      }

      this.speedNow = speed;

      // 平滑转向
      this.facing = lerpAngle(this.facing, this.faceTarget, 1 - Math.exp(-7 * dt));
      this.group.position.set(this.pos.x, 0, this.pos.z);
      this.group.rotation.y = this.facing;

      // 动画
      const moving = speed > 0.1;
      if (moving) this.walkPhase += dt * (this.state === 'chase' ? 9.5 : 5.5);
      const swing = Math.sin(this.walkPhase) * (this.state === 'chase' ? 0.75 : 0.32);
      this.armL.rotation.x = swing * 0.55;
      this.armR.rotation.x = -swing * 0.45;
      this.armL.rotation.z = 0.14 + Math.sin(time * 0.7) * 0.03;
      this.armR.rotation.z = -0.14 - Math.sin(time * 0.8 + 1) * 0.03;
      this.rig.position.y = moving ? Math.abs(Math.sin(this.walkPhase)) * 0.035 : Math.sin(time * 1.1) * 0.012;

      const headTilt = this.state === 'chase' ? 0.02 : 0.16 + Math.sin(time * 0.37) * 0.08;
      this.headGroup.rotation.z += (headTilt - this.headGroup.rotation.z) * Math.min(1, dt * 2.5);
      this.headGroup.rotation.x = this.state === 'chase' ? -0.18 : Math.sin(time * 0.23) * 0.05;

      // 灯
      const glow = this.state === 'chase' ? 1 : 0.32;
      this.lanternCoreMat.color.setRGB(0.55 + glow * 0.45, 0.3 + glow * 0.32, 0.14 + glow * 0.1);
      this.lanternGlowMat.opacity += (glow * 0.8 - this.lanternGlowMat.opacity) * Math.min(1, dt * 4);
      const ls = 0.85 + glow * 0.9 + Math.sin(time * 9) * 0.05;
      this.lanternGlow.scale.set(ls, ls, 1);
      this.mat.uniforms.uRim.value = this.state === 'chase' ? 0.56 : 0.38;
      this.faceMat.opacity = this.state === 'chase' ? 1 : 0.72 + Math.sin(time * 1.3) * 0.12;

      // 与玩家的距离（供音频 / 特效）
      this.distanceToPlayer = Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
      this.hasLOS = this.level.hasLOS(this.pos.x, this.pos.z, player.pos.x, player.pos.z);

      // 被抓 / 被击退时的姿态
      if (this.state === 'grapple') {
        this.headGroup.position.y += (1.92 - this.headGroup.position.y) * Math.min(1, dt * 6);
        this.headGroup.rotation.x += (0.5 - this.headGroup.rotation.x) * Math.min(1, dt * 6);
        this.mat.uniforms.uRim.value = 0.8;
        this.lanternGlowMat.opacity = 1;
        this.lanternCoreMat.color.setRGB(0.95, 0.5, 0.22);
        this.faceMat.opacity = 1;
      } else if (this.state === 'stagger') {
        this.rig.rotation.x += (0.3 - this.rig.rotation.x) * Math.min(1, dt * 5);
        this.stateTimer -= dt;
        this.lanternGlowMat.opacity = 0.8;
        if (this.stateTimer <= 0) {
          this.rig.rotation.x = 0;
          this.headGroup.position.y = 2.1;
          this.setState('search');
          this.stateTimer = 7;
          if (this.lastSeen) this.goTo(this.level.cellOf(this.lastSeen.x, this.lastSeen.z), true);
        }
      } else {
        this.rig.rotation.x += (0 - this.rig.rotation.x) * Math.min(1, dt * 5);
      }

      // 面向镜头处决时冻结
      if (this.state === 'dying') {
        const dx = player.pos.x - this.pos.x, dz = player.pos.z - this.pos.z;
        const d = Math.hypot(dx, dz) || 1;
        if (d > 1.55) {
          this.pos.x += (dx / d) * 1.4 * dt;
          this.pos.z += (dz / d) * 1.4 * dt;
        }
        this.group.position.set(this.pos.x, 0, this.pos.z);
        this.faceTarget = Math.atan2(dx, dz);
        this.facing = lerpAngle(this.facing, this.faceTarget, 1 - Math.exp(-10 * dt));
        this.group.rotation.y = this.facing;
        this.headGroup.position.y += (1.97 - this.headGroup.position.y) * Math.min(1, dt * 3);
        this.headGroup.rotation.x += (0.55 - this.headGroup.rotation.x) * Math.min(1, dt * 4);
        this.headGroup.rotation.z += (0 - this.headGroup.rotation.z) * Math.min(1, dt * 4);
        this.mat.uniforms.uRim.value = 0.7;
        this.lanternGlowMat.opacity = 1;
      }
    }

    _followPath(dt, speed) {
      let budget = speed * dt;
      let guard = 0;
      while (budget > 0 && this.path.length && guard++ < 8) {
        const node = this.path[0];
        const c = this.level.cellCenter(node.i, node.j);
        const dx = c.x - this.pos.x, dz = c.z - this.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.06) { this.path.shift(); continue; }
        const step = Math.min(budget, d);
        this.pos.x += (dx / d) * step;
        this.pos.z += (dz / d) * step;
        this.faceTarget = Math.atan2(dx, dz);
        budget -= step;
        if (step >= d - 0.001) this.path.shift();
      }
      this.setCell();
    }

    onPlayerCaught() {
      this.setState('dying');
    }

    dispose() {
      this.scene.remove(this.group);
      this.group.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const ms = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of ms) if (m.dispose) m.dispose();
        }
      });
    }
  }

  H.Entity = Entity;
})();
