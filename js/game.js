/* ============================================================
   无终廊 — 主流程 / UI / 音频调度
   ============================================================ */
(function () {
  const H = window.HALL = window.HALL || {};

  /* ---------- 错误浮层（方便排查，也让玩家看到问题） ---------- */
  function fatal(msg) {
    const el = document.getElementById('fatal');
    if (!el) return;
    el.classList.remove('hidden');
    el.textContent = (el.textContent ? el.textContent + '\n' : '') + msg;
  }
  window.addEventListener('error', e => {
    fatal('[错误] ' + (e.message || e.error) + '\n@ ' + (e.filename || '') + ':' + (e.lineno || 0));
  });
  window.addEventListener('unhandledrejection', e => {
    fatal('[Promise] ' + (e.reason && e.reason.message ? e.reason.message : e.reason));
  });

  const QS = new URLSearchParams(location.search);
  const PREVIEW = QS.has('preview');

  const DIFF_LABEL = { easy: '轻度', normal: '标准', nightmare: '噩梦' };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function randSeed() { return 1000000 + Math.floor(Math.random() * 8999999); }

  const $ = id => document.getElementById(id);

  class Game {
    constructor() {
      this.canvas = $('scene');
      this.state = 'menu';
      this.keys = {};
      this.time = 0;
      this.clock = new THREE.Clock();
      this.level = null;
      this.entity = null;
      this.player = null;
      this.threat = 0;
      this.hudTimer = 0;
      this.tickTimer = 0;
      this.hbTimer = 0;
      this.toastTimer = 0;
      this.hintTimer = 0;
      this.introTimers = [];
      this.dyingTimer = 0;
      this.wonTimer = 0;
      this.preview = PREVIEW;
      this.run = null;
      this.fuseTotal = 3;
      this.collected = 0;
      this.installed = 0;
      this.stage = 'fuses';
      this.chaseHintShown = false;
      this.lures = 2;
      this.grapple = null;
      this.hideSpot = null;
      this.projectiles = [];
      this._lureCooldown = 0;
      this._hideCooldown = 0;
      this._interactLock = 0;
      this.settings = { sens: 1, vol: 0.7, diff: 'normal' };
      this._loadSettings();
    }

    /* ================= 初始化 ================= */
    init() {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        powerPreference: 'high-performance'
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
      this.renderer.setClearColor(0x050807, 1);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x050807);

      this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.04, 140);
      this.camera.position.set(0, 1.63, 0);

      this.player = new H.Player(this.camera);

      this._bindUI();
      this._bindInput();

      window.addEventListener('resize', () => this._resize());
      this._resize();

      if (this.preview) {
        this._enterPreview();
      } else {
        this._showScreen('menu');
      }

      this.clock.start();
      this._loop();
    }

    /* ================= 设置 ================= */
    _loadSettings() {
      try {
        const raw = localStorage.getItem('hall.settings');
        if (raw) {
          const s = JSON.parse(raw);
          if (typeof s.sens === 'number') this.settings.sens = clamp(s.sens, 0.2, 3);
          if (typeof s.vol === 'number') this.settings.vol = clamp(s.vol, 0, 1);
          if (s.diff && DIFF_LABEL[s.diff]) this.settings.diff = s.diff;
        }
      } catch (e) { /* 忽略 */ }
    }
    _saveSettings() {
      try { localStorage.setItem('hall.settings', JSON.stringify(this.settings)); } catch (e) { }
    }

    /* ================= UI 绑定 ================= */
    _bindUI() {
      document.querySelectorAll('.diff-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          this.settings.diff = btn.dataset.diff;
          document.querySelectorAll('.diff-btn').forEach(b => b.classList.toggle('active', b === btn));
          this._saveSettings();
        });
      });
      // 恢复上次选择的难度
      document.querySelectorAll('.diff-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.diff === this.settings.diff);
      });

      $('btn-start').addEventListener('click', () => {
        H.Audio.init();
        H.Audio.setVolume(this.settings.vol);
        H.Audio.setMuted(false);
        this._requestLock();
        this.startRun(randSeed());
      });

      $('btn-resume').addEventListener('click', () => this.resume());
      $('btn-restart').addEventListener('click', () => {
        this._hideAllScreens();
        this.startRun(randSeed());
      });
      $('btn-menu').addEventListener('click', () => this.toMenu());
      $('btn-again').addEventListener('click', () => {
        this._hideAllScreens();
        this.startRun(randSeed());
      });
      $('btn-end-menu').addEventListener('click', () => this.toMenu());

      const sens = $('sens'), vol = $('vol');
      sens.value = this.settings.sens;
      vol.value = this.settings.vol;
      $('sens-val').textContent = Number(this.settings.sens).toFixed(2);
      $('vol-val').textContent = Math.round(this.settings.vol * 100);

      sens.addEventListener('input', () => {
        this.settings.sens = parseFloat(sens.value);
        $('sens-val').textContent = this.settings.sens.toFixed(2);
        this._saveSettings();
      });
      vol.addEventListener('input', () => {
        this.settings.vol = parseFloat(vol.value);
        $('vol-val').textContent = Math.round(this.settings.vol * 100);
        H.Audio.setVolume(this.settings.vol);
        this._saveSettings();
      });

      // 开场字幕点击跳过
      $('screen-intro').addEventListener('click', () => this._endIntro());
      $('lock-tip').addEventListener('click', () => this._requestLock());
      this.canvas.addEventListener('click', () => {
        if (!this.preview && (this.state === 'playing' || this.state === 'intro') && !document.pointerLockElement) {
          this._requestLock();
        }
      });

      // 鼠标锁定状态
      document.addEventListener('pointerlockchange', () => {
        const locked = document.pointerLockElement === this.canvas;
        if (!locked && this.state === 'playing') {
          this.pause();
        }
        if (locked) $('lock-tip').classList.add('hidden');
        else if (this.state === 'playing' && !this.preview) $('lock-tip').classList.remove('hidden');
      });
      document.addEventListener('pointerlockerror', () => {
        if (this.state === 'playing') $('lock-tip').classList.remove('hidden');
      });

      document.addEventListener('mousemove', (e) => {
        if (this.state !== 'playing' || this.player.hidden) return;
        if (this.preview || document.pointerLockElement !== this.canvas) return;
        this.player.look(e.movementX || 0, e.movementY || 0, this.settings.sens);
      });
    }

    _bindInput() {
      document.addEventListener('keydown', (e) => {
        const code = e.code;
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) e.preventDefault();
        if (e.repeat) return;

        // 被抓住：只接受挣脱按键
        if (this.state === 'grapple') {
          if (code === 'KeyE' || code === 'Space') this._grapplePress();
          return;
        }

        if (code === 'Escape') {
          if (this.state === 'playing') {
            if (this.preview) this.pause();
            else if (!document.pointerLockElement) this.pause();
          } else if (this.state === 'paused') {
            this.resume();
          }
          return;
        }

        if (this.state === 'paused' && code === 'Space') { this.resume(); return; }

        if (code === 'KeyM') {
          const muted = !H.Audio.muted;
          H.Audio.setMuted(muted);
          this._toast(muted ? '已静音' : '声音已开启');
          return;
        }

        this.keys[code] = true;

        if (this.state !== 'playing') return;

        // 躲藏中只接受 E 出来
        if (this.player.hidden) {
          if (code === 'KeyE') this.exitHide();
          return;
        }

        if (code === 'KeyQ') {
          this.throwLure();
        } else if (code === 'KeyF') {
          const on = this.player.toggleLight();
          this._updateLightHUD();
          if (this.entity) this.entity.hear(this.player.pos, 7);
        } else if (code === 'KeyE') {
          this.interact();
        }
      });

      document.addEventListener('keyup', (e) => {
        delete this.keys[e.code];
      });

      window.addEventListener('blur', () => {
        this.keys = {};
      });
    }

    _tryLock() {
      try {
        const p = this.canvas.requestPointerLock();
        if (p && p.catch) p.catch(() => { });
      } catch (e) { }
    }

    _requestLock() {
      if (this.preview) return;
      if (document.pointerLockElement === this.canvas) return;
      this._tryLock();
      clearTimeout(this._lockRetry);
      this._lockRetry = setTimeout(() => {
        if (this.state === 'playing' && !this.preview && !document.pointerLockElement) {
          this._tryLock();
        }
      }, 1500);
    }

    /* ================= 页面切换 ================= */
    _hideAllScreens() {
      ['menu', 'intro', 'pause', 'end'].forEach(k => {
        $('screen-' + k).classList.add('hidden');
      });
    }
    _showScreen(which) {
      this._hideAllScreens();
      $('screen-' + which).classList.remove('hidden');
    }
    _setHud(show) {
      $('hud').classList.toggle('hidden', !show);
    }

    /* ================= 运行 ================= */
    startRun(seed) {
      this._hideAllScreens();
      $('fade').style.opacity = '0';
      $('flash-white').style.opacity = '0';
      $('overlay-damage').style.opacity = '0';
      $('lock-tip').classList.add('hidden');

      // 清理上一局
      if (this.entity) { try { this.entity.dispose(); } catch (e) { } this.entity = null; }
      if (this.level) { try { this.level.dispose(); } catch (e) { } this.level = null; }

      this.seed = seed;
      const forcedSide = parseInt(QS.get('side'), 10);
      this.level = new H.Level(seed, this.scene, this.settings.diff, isFinite(forcedSide) ? forcedSide : null);
      this.player.reset(this.level);
      this.entity = new H.Entity(this.level, this.scene, this.settings.diff);

      this.fuseTotal = this.level.fuses.length;
      this.collected = 0;
      this.installed = 0;
      this.stage = 'fuses';
      this.threat = 0;
      this.chaseHintShown = false;
      this.tickTimer = 0;
      this.hbTimer = 0;
      this._needleAngle = null;
      this._lureCooldown = 0;
      this._hideCooldown = 0;
      this._interactLock = 0;
      this.lures = 2;
      this.grapple = null;
      this.hideSpot = null;
      this.player.hidden = false;
      this._clearProjectiles();
      $('grapple').classList.add('hidden');
      $('hiding').classList.add('hidden');
      $('lure-count').classList.remove('empty');
      $('lure-num').textContent = '2';
      this.toastTimer = 0;
      this.hintTimer = 0;
      this.dyingTimer = 0;
      this.wonTimer = 0;
      this.time = 0;
      this.run = { start: 0, seen: 0, catches: 0, fusesTaken: 0, escapes: 0 };

      this._buildFuseSlots();
      this._updateHUD(true);
      this._updateLightHUD();
      $('prompt').classList.add('hidden');
      $('toast').classList.add('hidden');
      $('hint').classList.add('hidden');
      $('overlay-damage').style.opacity = '0';
      this._setHud(!!this.preview);

      H.Audio.resetRun();
      H.Audio.resume();
      H.Audio.setVolume(this.settings.vol);

      // 预览 / 调试参数
      const yaw = parseFloat(QS.get('yaw'));
      if (!isNaN(yaw)) this.player.yaw = yaw * Math.PI / 180;

      if (QS.has('debug')) this._debugDump();

      if (this.preview) {
        this.state = 'playing';
        this.run.start = performance.now();
        this._showHint('WASD 移动 · Shift 奔跑 · C 蹲下 · F 手电 · E 交互 · Q 诱饵', 9);
      } else {
        this.state = 'intro';
        this._showIntro();
      }

      if (!this.preview) this._requestLock();

      // 动效：画面从黑淡入
      const f = $('fade');
      f.style.transition = 'none';
      f.style.opacity = '0.92';
      requestAnimationFrame(() => {
        f.style.transition = 'opacity 1.4s ease';
        f.style.opacity = '0';
      });
    }

    _enterPreview() {
      this._hideAllScreens();
      const seed = parseInt(QS.get('seed') || '', 10);
      this.startRun(isFinite(seed) ? seed : 424242);
      if (QS.has('freeze')) this.debugFreeze = true;
      if (QS.has('noentity') && this.entity) {
        this.entity.group.visible = false;
        this.debugFreeze = true;
      }
      if (QS.has('entitydemo') && this.entity) {
        const f = this.player.forward2D();
        const e = this.entity;
        const edist = parseFloat(QS.get('edist')) || 3.4;
        const eyaw = (parseFloat(QS.get('eyaw')) || 0) * Math.PI / 180;
        e.pos.set(this.player.pos.x + f.x * edist, 0, this.player.pos.z + f.z * edist);
        e.group.position.copy(e.pos);
        e.facing = e.faceTarget = Math.atan2(-f.x, -f.z) + eyaw;
        e.group.rotation.y = e.facing;
        e.path = [];
        e.setState('search');
        e.stateTimer = 999;
        this.debugFreeze = true;
      }
      if (QS.has('breakdemo') && this.level.breaker) {
        const b = this.level.breaker;
        this.player.pos.set(b.pos.x + b.face.x * 2.0, 0, b.pos.z + b.face.z * 2.0);
        this.player.yaw = Math.atan2(b.face.x, b.face.z);
        this.player.pitch = -0.1;
      }
      if ((QS.has('propdemo') || QS.has('proptype')) && this.level && this.level._featureDemos && this.level._featureDemos.length) {
        const wantType = QS.get('proptype');
        const idx = parseInt(QS.get('propdemo'), 10) || 0;
        const d = wantType
          ? this.level._featureDemos.find(x => x.type === wantType)
          : this.level._featureDemos[idx % this.level._featureDemos.length];
        if (d) {
          this.player.pos.set(d.x + d.nx * 2.2, 0, d.z + d.nz * 2.2);
          this.player.yaw = Math.atan2(d.nx, d.nz);
          this.player.pitch = -0.08;
        }
      }
      if (QS.has('hidedemo') && this.level) {
        const it = this.level.interactables.find(x => x.kind === 'hide');
        if (it) {
          this.player.pos.set(it.pos.x + it.face.x * 1.8, 0, it.pos.z + it.face.z * 1.8);
          this.player.yaw = Math.atan2(it.face.x, it.face.z);
          this.player.pitch = -0.06;
        }
      }
      if (QS.has('fusedemo') && this.level && this.level.fuses.length) {
        const f = this.level.fuses[0];
        this.player.pos.set(f.pos.x + 1.3, 0, f.pos.z + 1.3);
        const dx = f.pos.x - this.player.pos.x, dz = f.pos.z - this.player.pos.z;
        this.player.yaw = Math.atan2(-dx, -dz);
        this.player.pitch = -0.42;
      }

      // ——— 仅用于开发自测的入口 ———
      const test = QS.get('test');
      if (test === 'caught' && this.entity) {
        setTimeout(() => { if (this.state === 'playing') this.onCaught(this.entity); }, 700);
      } else if (test === 'win' && this.entity) {
        this.installed = this.fuseTotal;
        this.collected = 0;
        for (let k = 0; k < this.fuseTotal; k++) this.level.setBreakerLED(k, true);
        this.level.setBreakerPowered(true);
        this.level.openGate();
        this.level.gateOpen = 1;
        this.level.gatePivots[0].rotation.y = Math.PI * 0.56;
        this.level.gatePivots[1].rotation.y = -Math.PI * 0.56;
        this.stage = 'escaped';
        this.player.pos.set(this.level.exitTrigger.x, 0, this.level.exitTrigger.z);
        this.player.yaw = Math.atan2(-this.level.out.x, -this.level.out.z);
      } else if (test === 'hide') {
        const it = this.level.interactables.find(x => x.kind === 'hide');
        if (it) {
          this.player.pos.set(it.pos.x, 0, it.pos.z);
          this.hideIn(it);
        }
      } else if (test === 'ready') {
        this.installed = this.fuseTotal;
        this.collected = 0;
        for (let k = 0; k < this.fuseTotal; k++) this.level.setBreakerLED(k, true);
        this.level.setBreakerPowered(true);
        this.stage = 'exit';
      } else if (test === 'gateopen') {
        this.installed = this.fuseTotal;
        for (let k = 0; k < this.fuseTotal; k++) this.level.setBreakerLED(k, true);
        this.level.setBreakerPowered(true);
        this.level.openGate();
        this.level.gateOpen = 1;
        this.level.gatePivots[0].rotation.y = Math.PI * 0.56;
        this.level.gatePivots[1].rotation.y = -Math.PI * 0.56;
        this.stage = 'exit';
      } else if (test === 'chase' && this.entity) {
        const f = this.player.forward2D();
        const e = this.entity;
        e.pos.set(this.player.pos.x - f.x * 7, 0, this.player.pos.z - f.z * 7);
        e.group.position.copy(e.pos);
        e.setState('chase');
      } else if (test === 'pause') {
        setTimeout(() => { if (this.state === 'playing') this.pause(); }, 400);
      }
    }

    _debugDump() {
      const l = this.level, p = this.player;
      const cells = l.fuses.map(f => {
        const c = l.cellOf(f.pos.x, f.pos.z);
        return '(' + c.i + ',' + c.j + ')';
      });
      const dists = l.fuses.map(f => Math.round(Math.hypot(f.pos.x - p.pos.x, f.pos.z - p.pos.z)));
      const raw = l.fuses.map(f => '(' + f.pos.x.toFixed(1) + ',' + f.pos.z.toFixed(1) + ')');
      const d = document.getElementById('debug');
      d.classList.remove('hidden');
      const reach = (() => {
        const dist = l.bfs(l.spawnCell.i, l.spawnCell.j);
        let cnt = 0;
        for (let jj = 0; jj < l.n; jj++) {
          for (let ii = 0; ii < l.n; ii++) if (dist[jj][ii] < Infinity) cnt++;
        }
        return cnt;
      })();
      d.textContent = 'seed ' + this.seed +
        ' | state ' + this.state + ' | stage ' + this.stage +
        ' | wonT ' + (this.wonTimer || 0).toFixed(2) + ' | dyingT ' + (this.dyingTimer || 0).toFixed(2) +
        ' | spawn (' + l.spawnCell.i + ',' + l.spawnCell.j + ')' +
        ' | reach ' + reach + '/' + (l.n * l.n) +
        ' | breaker ' + l.breakerDir +
        ' | p(' + p.pos.x.toFixed(1) + ',' + p.pos.z.toFixed(1) + ')' +
        ' | out(' + l.out.x + ',' + l.out.z + ')' +
        ' | spawnYaw ' + l.spawnYaw.toFixed(2) +
        ' | yaw ' + p.yaw.toFixed(2) +
        ' | fuses ' + cells.join(' ') + ' raw ' + raw.join(' ') + ' d=' + dists.join(',') +
        ' | entity (' + l.entityCell.i + ',' + l.entityCell.j + ')' +
        ' | lamps ' + l.lamps.length;
    }

    _showIntro() {
      const box = $('intro-lines');
      box.innerHTML = '';
      this.introTimers.forEach(t => clearTimeout(t));
      this.introTimers = [];
      this._showScreen('intro');

      const lines = [
        { t: '你在一条陌生的走廊里醒来。', s: false },
        { t: '空气里是消毒水、铁锈，和某种更旧的味道。', s: false },
        { t: '头顶的灯，一盏、一盏地熄灭。', s: true },
        { t: '找到三枚保险丝，让安全出口通电。', s: false },
        { t: '不要跑。它听得见。', s: true },
        { t: '储物柜可以躲。声音可以骗它。', s: true }
      ];

      let delay = 700;
      lines.forEach((ln) => {
        const d = document.createElement('div');
        d.className = 'ln' + (ln.s ? ' small' : '');
        d.textContent = ln.t;
        box.appendChild(d);
        const tm = setTimeout(() => d.classList.add('in'), delay);
        this.introTimers.push(tm);
        delay += 1250 + (ln.t.length > 16 ? 500 : 0);
      });
      this.introTimers.push(setTimeout(() => this._endIntro(), delay + 900));
    }

    _endIntro() {
      if (this.state !== 'intro') return;
      this.introTimers.forEach(t => clearTimeout(t));
      this.introTimers = [];
      this._hideAllScreens();
      this._setHud(true);
      this.state = 'playing';
      if (this.run) this.run.start = performance.now();
      this._showHint('场强仪指路 · 储物柜能躲 · Q 扔诱饵引开它', 7);
      if (!this.preview) {
        this._requestLock();
        setTimeout(() => {
          if (this.state === 'playing' && !document.pointerLockElement) {
            $('lock-tip').classList.remove('hidden');
          }
        }, 400);
      }
    }

    pause() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      this.keys = {};
      $('prompt').classList.add('hidden');
      $('lock-tip').classList.add('hidden');
      this._showScreen('pause');
      this._setHud(false);
      H.Audio.suspend();
      try { document.exitPointerLock(); } catch (e) { }
    }

    resume() {
      this._hideAllScreens();
      this._setHud(true);
      this.state = 'playing';
      H.Audio.resume();
      this._requestLock();
      if (!this.preview) $('lock-tip').classList.remove('hidden');
      this.clock.getDelta();
    }

    toMenu() {
      this.state = 'menu';
      this.keys = {};
      try { document.exitPointerLock(); } catch (e) { }
      if (this.entity) { try { this.entity.dispose(); } catch (e) { } this.entity = null; }
      if (this.level) { try { this.level.dispose(); } catch (e) { } this.level = null; }
      this._setHud(false);
      $('lock-tip').classList.add('hidden');
      $('hiding').classList.add('hidden');
      $('grapple').classList.add('hidden');
      $('fade').style.opacity = '0';
      $('flash-white').style.opacity = '0';
      $('overlay-damage').style.opacity = '0';
      this._showScreen('menu');
      H.Audio.resetRun();
      H.Audio.suspend();
    }

    /* ================= 交互 ================= */
    interact() {
      if (!this.level || this.state !== 'playing') return;
      if (this._interactLock > 0) return;
      const f = this.player.forward2D();
      const it = this.level.nearestInteractable(this.player.pos, f);
      if (!it) return;

      if (it.kind === 'hide') {
        this.hideIn(it);
        return;
      }

      if (it.kind === 'fuse') {
        if (it.fuse.taken) return;
        it.fuse.taken = true;
        it.enabled = false;
        it.fuse.group.visible = false;
        this.collected++;
        this.run.fusesTaken++;
        H.Audio.pickup();
        this._toast('拾得保险丝 · ' + (this.collected + this.installed) + ' / ' + this.fuseTotal);
        if (this.collected + this.installed >= this.fuseTotal) {
          this._showHint('信号全部就位。回到电闸处。', 5);
        }
        this._updateHUD(true);
      } else if (it.kind === 'breaker') {
        if (this.installed >= this.fuseTotal) {
          this._toast('电源已经接通。');
          return;
        }
        if (this.collected <= 0) {
          H.Audio.tick(0.2);
          this._toast('还缺保险丝。（' + this.installed + ' / ' + this.fuseTotal + '）');
          return;
        }
        this.collected--;
        this.installed++;
        this.level.setBreakerLED(this.installed - 1, true);
        H.Audio.install();
        this._toast('接通保险丝 · ' + this.installed + ' / ' + this.fuseTotal);
        if (this.installed >= this.fuseTotal) {
          this.stage = 'exit';
          this.level.setBreakerPowered(true);
          H.Audio.power();
          this._toast('电源接通 · 安全出口已解锁', 3.6);
          this._showHint('安全出口的灯牌亮了。去开门。', 5);
        }
        this._updateHUD(true);
      } else if (it.kind === 'gate') {
        if (this.stage === 'escaped') return;
        if (this.stage !== 'exit') {
          H.Audio.tick(0.15);
          this._toast('门被锁死了。需要先接通电源。');
          return;
        }
        this.stage = 'escaped';
        this.level.openGate();
        this._toast('门开了。', 2.4);
        this._updateHUD(true);
      }
    }

    onFootstep(kind) {
      if (this.state !== 'playing') return;
      H.Audio.step(kind);
      if (!this.entity) return;
      const radius = kind === 'sprint' ? 23 : kind === 'crouch' ? 4.5 : 11;
      this.entity.hear(this.player.pos, radius);
    }

    onEntitySpotsPlayer() {
      if (this.state !== 'playing') return;
      if (this.run) this.run.seen++;
      H.Audio.stinger();
      this.player.startShake(0.5);
      if (!this.chaseHintShown) {
        this.chaseHintShown = true;
        this._showHint('它看见你了。别跑直线，找储物柜，或按 Q 扔诱饵。', 6);
      }
    }

    onCaught(entity) {
      if (this.state !== 'playing' || this.player.hidden) return;
      this._beginGrapple(entity);
    }

    /* ---------- 被抓：挣脱阶段 ---------- */
    _beginGrapple(entity) {
      if (!entity || this.state !== 'playing') return;
      this.state = 'grapple';
      this.keys = {};

      const f = this.player.forward2D();
      entity.pos.set(this.player.pos.x + f.x * 1.22, 0, this.player.pos.z + f.z * 1.22);
      entity.facing = entity.faceTarget = Math.atan2(-f.x, -f.z);
      entity.group.position.set(entity.pos.x, 0, entity.pos.z);
      entity.group.rotation.y = entity.facing;
      entity.beginGrapple();

      this.grapple = { t: 2.55, progress: 0, presses: 0, entity };
      this.player.flashOverride = 0.15;
      this.player.startShake(1.0);
      $('grapple').classList.remove('hidden');
      $('grapple-fill').style.width = '0%';
      $('overlay-damage').style.opacity = '0.55';
      $('prompt').classList.add('hidden');
      $('hint').classList.add('hidden');
      this._setHud(false);
      H.Audio.stinger();
      H.Audio.grapple();
    }

    _grapplePress() {
      const g = this.grapple;
      if (!g || this.state !== 'grapple') return;
      g.presses++;
      g.progress = Math.min(1, g.progress + 0.085 + Math.min(0.025, g.presses * 0.0007));
      $('grapple-fill').style.width = (g.progress * 100).toFixed(1) + '%';
      this.player.startShake(0.3);
      H.Audio.struggle();
      if (g.progress >= 1) this._escapeGrapple();
    }

    _updateGrapple(dt) {
      const g = this.grapple;
      if (!g) return;
      g.t -= dt;
      g.progress = Math.max(0, g.progress - dt * 0.04);
      $('grapple-fill').style.width = (g.progress * 100).toFixed(1) + '%';

      const p = this.player, e = g.entity;
      if (e) {
        const dx = e.pos.x - p.pos.x, dz = e.pos.z - p.pos.z;
        const targetYaw = Math.atan2(-dx, -dz);
        let diff = ((targetYaw - p.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (diff < -Math.PI) diff += Math.PI * 2;
        p.yaw += diff * Math.min(1, dt * 8);
        p.pitch += (0.26 - p.pitch) * Math.min(1, dt * 4);
        p.startShake(0.28);
      }
      $('overlay-damage').style.opacity = String(0.42 + 0.16 * Math.sin(this.time * 15));

      if (g.progress >= 1) this._escapeGrapple();
      else if (g.t <= 0) this._failGrapple();
    }

    _escapeGrapple() {
      const g = this.grapple;
      if (!g) return;
      this.grapple = null;
      $('grapple').classList.add('hidden');
      this.state = 'playing';
      this._setHud(true);

      const p = this.player, e = g.entity;
      p.flashOverride = 1;
      p.stamina = Math.max(0.32, p.stamina);
      p.startShake(0.75);

      if (e) {
        const dx = p.pos.x - e.pos.x, dz = p.pos.z - e.pos.z;
        const d = Math.hypot(dx, dz) || 1;
        const nx = p.pos.x + (dx / d) * 1.25, nz = p.pos.z + (dz / d) * 1.25;
        if (!this.level.collides(nx, p.pos.z, 0.32)) p.pos.x = nx;
        if (!this.level.collides(p.pos.x, nz, 0.32)) p.pos.z = nz;
        e.staggerFromPlayer(p.pos);
      }

      if (this.run) this.run.escapes = (this.run.escapes || 0) + 1;
      H.Audio.escape();
      H.Audio.stinger();
      $('overlay-damage').style.opacity = '0';
      $('prompt').classList.add('hidden');
      if (!this.preview && !document.pointerLockElement) $('lock-tip').classList.remove('hidden');
      this.clock.getDelta();
      this._interactLock = 0.45;
      this._toast('挣脱了 · 快跑', 2.4);
      this._showHint('它被击退了。趁现在拉开距离。', 4);
    }

    _failGrapple() {
      const g = this.grapple;
      this.grapple = null;
      $('grapple').classList.add('hidden');
      this._startDeath(g ? g.entity : this.entity);
    }

    _startDeath(entity) {
      if (this.state === 'dying' || this.state === 'ended') return;
      this.state = 'dying';
      this.dyingTimer = 0;
      this.keys = {};
      if (this.run) this.run.catches++;

      if (entity) {
        const f = this.player.forward2D();
        entity.pos.set(this.player.pos.x + f.x * 1.05, 0, this.player.pos.z + f.z * 1.05);
        entity.facing = entity.faceTarget = Math.atan2(-f.x, -f.z);
        entity.group.position.set(entity.pos.x, 0, entity.pos.z);
        entity.group.rotation.y = entity.facing;
        entity.onPlayerCaught();
      }

      this.player.flashOverride = 0.12;
      this.player.startShake(1.8);
      H.Audio.caught();
      H.Audio.stinger();
      $('overlay-damage').style.opacity = '0.9';
      $('prompt').classList.add('hidden');
      $('hint').classList.add('hidden');
      this._setHud(false);
    }

    /* ---------- 躲藏 ---------- */
    hideIn(it) {
      if (this.state !== 'playing' || this.player.hidden) return;
      if (this._hideCooldown > 0) return;
      const p = this.player;
      p.hidden = true;
      p.savedFlash = p.flashlightOn;
      p.flashlightOn = false;
      p.vel.set(0, 0);
      if (it.face) p.yaw = Math.atan2(-it.face.x, -it.face.z);
      p.pitch = 0;
      this.hideSpot = it;
      this.keys = {};
      this._updateLightHUD();
      $('hiding').classList.remove('hidden');
      $('prompt').classList.add('hidden');
      this._showHint('躲好。等它走远，再按 E 出来。', 4);
      H.Audio.hide();
    }

    exitHide() {
      if (!this.player.hidden) return;
      const p = this.player, e = this.entity;
      p.hidden = false;
      p.flashlightOn = p.savedFlash == null ? true : p.savedFlash;
      p.savedFlash = null;
      this._updateLightHUD();
      $('hiding').classList.add('hidden');
      this.hideSpot = null;
      this._hideCooldown = 1.5;
      H.Audio.hide();

      if (e && e.state !== 'dying' && e.state !== 'grapple' && e.state !== 'stagger') {
        const d = Math.hypot(e.pos.x - p.pos.x, e.pos.z - p.pos.z);
        if (d < 3.2 && this.level.hasLOS(e.pos.x, e.pos.z, p.pos.x, p.pos.z)) {
          e.lastSeen = { x: p.pos.x, z: p.pos.z };
          e.setState('chase');
          this.onEntitySpotsPlayer();
          this._showHint('它看见你出来了！', 3);
        }
      }
    }

    /* ---------- 诱饵 ---------- */
    throwLure() {
      if (this.state !== 'playing' || this.player.hidden) return;
      if (this.lures <= 0) { this._toast('没有诱饵了。', 1.6); return; }
      if (this._lureCooldown > 0) return;
      this._lureCooldown = 0.8;
      this.lures--;
      $('lure-num').textContent = this.lures;
      $('lure-count').classList.toggle('empty', this.lures <= 0);

      const p = this.player, f = p.forward2D();
      let bx = p.pos.x + f.x * 0.8, bz = p.pos.z + f.z * 0.8;
      for (let d = 0.8; d <= 9; d += 0.35) {
        const nx = p.pos.x + f.x * d, nz = p.pos.z + f.z * d;
        if (this.level.collides(nx, nz, 0.16)) break;
        bx = nx; bz = nz;
      }
      const from = new THREE.Vector3(this.camera.position.x, this.camera.position.y - 0.12, this.camera.position.z);
      const to = new THREE.Vector3(bx, 0.13, bz);
      const mat = new THREE.MeshBasicMaterial({ color: 0x435a45 });
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.24, 7), mat);
      mesh.position.copy(from);
      this.scene.add(mesh);
      this.projectiles.push({ mesh, t: 0, dur: 0.46, from, to });
      H.Audio.throwLure();
      this._toast('投出诱饵 · 剩 ' + this.lures, 1.6);
    }

    _updateProjectiles(dt) {
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const pr = this.projectiles[i];
        pr.t += dt;
        const k = Math.min(1, pr.t / pr.dur);
        pr.mesh.position.set(
          pr.from.x + (pr.to.x - pr.from.x) * k,
          pr.from.y + (pr.to.y - pr.from.y) * k + Math.sin(Math.PI * k) * 1.05,
          pr.from.z + (pr.to.z - pr.from.z) * k
        );
        pr.mesh.rotation.x += dt * 13;
        pr.mesh.rotation.z += dt * 7;
        if (k >= 1) {
          this.scene.remove(pr.mesh);
          pr.mesh.geometry.dispose();
          pr.mesh.material.dispose();
          this.projectiles.splice(i, 1);
          this._onLureLanded(pr.to);
        }
      }
    }

    _onLureLanded(pos) {
      H.Audio.shatter();
      if (this.entity) this.entity.distract(pos);
    }

    _clearProjectiles() {
      for (const pr of this.projectiles) {
        this.scene.remove(pr.mesh);
        pr.mesh.geometry.dispose();
        pr.mesh.material.dispose();
      }
      this.projectiles = [];
    }

    winRun() {
      if (this.state !== 'playing') return;
      this.state = 'won';
      this.wonTimer = 0;
      this.keys = {};
      $('prompt').classList.add('hidden');
      this._setHud(false);
      H.Audio.pickup();
      const fw = $('flash-white');
      fw.style.transition = 'opacity 1.5s ease';
      fw.style.opacity = '1';
    }

    /* ================= 结束 ================= */
    _endRun(win) {
      this.state = 'ended';
      const elapsed = this.run && this.run.start ? (performance.now() - this.run.start) / 1000 : 0;
      let bestLine = '';
      try {
        const key = 'hall.best.' + this.settings.diff;
        const prev = parseFloat(localStorage.getItem(key) || '');
        if (win) {
          if (!isFinite(prev) || elapsed < prev) {
            localStorage.setItem(key, String(elapsed));
            bestLine = '<div>最佳记录<b>' + fmtTime(elapsed) + '</b></div>';
          } else {
            bestLine = '<div>最佳记录<b>' + fmtTime(prev) + '</b></div>';
          }
        } else if (isFinite(prev)) {
          bestLine = '<div>最佳记录<b>' + fmtTime(prev) + '</b></div>';
        }
      } catch (e) { }

      $('end-kicker').textContent = win ? 'ESCAPED' : 'FOUND';
      $('end-title').textContent = win ? '你回到了地面之上' : '它找到了你';
      $('end-text').textContent = win
        ? '安全出口在身后合上。\n走廊里的灯，又亮了起来。'
        : '你听见自己的心跳。\n然后，连心跳也听不见了。';

      $('end-stats').innerHTML =
        '<div>用时<b>' + fmtTime(elapsed) + '</b></div>' +
        '<div>难度<b>' + (DIFF_LABEL[this.settings.diff] || '标准') + '</b></div>' +
        '<div>保险丝<b>' + this.run.fusesTaken + ' / ' + this.fuseTotal + '</b></div>' +
        '<div>被看见<b>' + this.run.seen + ' 次</b></div>' +
        '<div>挣脱<b>' + (this.run.escapes || 0) + ' 次</b></div>' +
        bestLine +
        '<div>种子<b>' + this.seed + '</b></div>';

      this._showScreen('end');
      $('fade').style.opacity = win ? '0' : '0.94';
      $('flash-white').style.transition = 'opacity .8s ease';
      $('flash-white').style.opacity = '0';
      $('lock-tip').classList.add('hidden');
      try { document.exitPointerLock(); } catch (e) { }
    }

    /* ================= HUD ================= */
    _buildFuseSlots() {
      const el = $('fuse-slots');
      el.innerHTML = '';
      for (let i = 0; i < this.fuseTotal; i++) {
        const s = document.createElement('span');
        s.className = 'fuse-slot';
        el.appendChild(s);
      }
    }

    _updateFuseSlots() {
      const el = $('fuse-slots');
      const kids = el.children;
      for (let i = 0; i < kids.length; i++) {
        let cls = 'fuse-slot';
        if (i < this.installed) cls += ' installed';
        else if (i < this.installed + this.collected) cls += ' on';
        kids[i].className = cls;
      }
    }

    _objectiveText() {
      const total = this.fuseTotal;
      const got = this.collected + this.installed;
      if (this.stage === 'exit') return '安全出口已通电。走出去。';
      if (this.stage === 'escaped') return '走进光里。';
      if (this.stage === 'fuses') {
        if (got >= total && this.installed < total) return '回到电闸处，接通电源。';
        return '寻找保险丝 · ' + got + ' / ' + total;
      }
      return '';
    }

    _updateHUD(force) {
      if (!this.level) return;
      $('obj-text').textContent = this._objectiveText();
      $('fuse-label').textContent = '保险丝 ' + (this.installed + this.collected) + '/' + this.fuseTotal;
      this._updateFuseSlots();

      // 场强仪
      const target = this._signalTarget();
      let strength = 0, dist = 0;
      if (target) {
        dist = Math.hypot(target.x - this.player.pos.x, target.z - this.player.pos.z);
        strength = clamp(1 - (dist - 2) / 38, 0, 1);
      }
      $('meter-fill').style.width = (strength * 100).toFixed(1) + '%';
      $('meter-dist').textContent = target ? Math.round(dist) + 'm' : '—';

      // 指针：相对玩家朝向的方位角，前方为 0°
      const needle = $('meter-needle');
      if (target) {
        const dx = target.x - this.player.pos.x;
        const dz = target.z - this.player.pos.z;
        const len = Math.hypot(dx, dz) || 1;
        const f = this.player.forward2D();
        const dot = (f.x * dx + f.z * dz) / len;
        const cross = f.x * dz - f.z * dx;
        let ang = Math.atan2(cross, dot) * 180 / Math.PI;
        if (this._needleAngle != null) {
          while (ang - this._needleAngle > 180) ang -= 360;
          while (ang - this._needleAngle < -180) ang += 360;
        }
        this._needleAngle = ang;
        needle.style.transform = 'rotate(' + ang.toFixed(1) + 'deg)';
        needle.style.opacity = '1';
      } else {
        needle.style.opacity = '0.22';
      }

      if (this.state === 'playing' || this.state === 'intro') {
        this.tickTimer -= 0.12;
        if (this.tickTimer <= 0) {
          this.tickTimer = 1.15 - strength * 1.0;
          if (strength > 0.03) H.Audio.tick(strength);
        }
      }

      // 体力
      const st = $('stamina-wrap');
      if (this.player.stamina < 0.985 && this.state === 'playing') {
        st.classList.add('show');
        $('stamina-fill').style.width = (this.player.stamina * 100).toFixed(1) + '%';
      } else if (this.player.stamina > 0.995) {
        st.classList.remove('show');
      }

      // 交互提示
      const prompt = $('prompt');
      if (this.state !== 'playing' || this.player.hidden) {
        prompt.classList.add('hidden');
      } else {
        const f = this.player.forward2D();
        const it = this.level.nearestInteractable(this.player.pos, f);
        if (!it) {
          prompt.classList.add('hidden');
        } else {
          let label = '', actionable = true;
          if (it.kind === 'fuse') label = '拾取保险丝';
          else if (it.kind === 'hide') label = '躲进储物柜';
          else if (it.kind === 'breaker') {
            if (this.installed >= this.fuseTotal) { label = '电源已接通'; actionable = false; }
            else if (this.collected > 0) label = '接通保险丝 (' + this.installed + '/' + this.fuseTotal + ')';
            else { label = '需要保险丝 (' + this.installed + '/' + this.fuseTotal + ')'; actionable = false; }
          } else if (it.kind === 'gate') {
            if (this.stage === 'exit') label = '推开安全出口';
            else { label = '安全出口 · 已锁死'; actionable = false; }
          }
          prompt.classList.remove('hidden');
          prompt.classList.toggle('no-key', !actionable);
          $('prompt-text').textContent = label;
        }
      }
    }

    _signalTarget() {
      if (!this.level) return null;
      if (this.stage === 'exit' || this.stage === 'escaped') return this.level.gateWorldPos;
      // 优先未拾取的保险丝
      let best = null, bestD = Infinity;
      for (const f of this.level.fuses) {
        if (f.taken) continue;
        const d = Math.hypot(f.pos.x - this.player.pos.x, f.pos.z - this.player.pos.z);
        if (d < bestD) { bestD = d; best = f.pos; }
      }
      if (best) return best;
      return this.level.breaker ? this.level.breaker.interact : null;
    }

    _updateLightHUD() {
      const on = this.player && this.player.flashlightOn;
      $('light-state').classList.toggle('on', !!on);
      $('light-text').textContent = on ? '手电 · 开' : '手电 · 关';
      $('light-icon').textContent = on ? '◐' : '○';
    }

    _toast(text, dur) {
      const el = $('toast');
      el.textContent = text;
      el.classList.remove('hidden');
      el.classList.add('show');
      clearTimeout(this._toastT);
      clearTimeout(this._toastHideT);
      this._toastT = setTimeout(() => {
        el.classList.remove('show');
        this._toastHideT = setTimeout(() => el.classList.add('hidden'), 400);
      }, (dur || 2.2) * 1000);
    }

    _showHint(text, dur) {
      const el = $('hint');
      el.textContent = text;
      el.classList.remove('hidden');
      requestAnimationFrame(() => el.classList.add('show'));
      clearTimeout(this._hintT);
      clearTimeout(this._hintHideT);
      this._hintT = setTimeout(() => {
        el.classList.remove('show');
        this._hintHideT = setTimeout(() => el.classList.add('hidden'), 900);
      }, (dur || 5) * 1000);
    }

    /* ================= 每帧 ================= */
    _loop() {
      requestAnimationFrame(() => this._loop());
      const dt = Math.min(0.05, this.clock.getDelta());
      this.time += dt;

      const active = this.state === 'playing' || this.state === 'intro' ||
        this.state === 'dying' || this.state === 'won' || this.state === 'grapple';

      if (this.level) {
        this.level.update(dt, this.time, this.player ? this.player.pos : null);
      }

      if (this.projectiles.length) this._updateProjectiles(dt);

      if (this.player && this.level && active) {
        const pctx = {
          keys: (this.state === 'playing' && !this.player.hidden) ? this.keys : {},
          level: this.level,
          threat: this.threat,
          onFootstep: (k) => this.onFootstep(k)
        };
        this.player.update(dt, pctx);
      }

      if (this.entity && (this.state === 'playing' || this.state === 'dying' || this.state === 'grapple') && !this.debugFreeze) {
        this.entity.update(dt, { player: this.player, game: this, time: this.time });
      }

      if (this.state === 'playing') this._updatePlaying(dt);
      else if (this.state === 'dying') this._updateDying(dt);
      else if (this.state === 'won') this._updateWon(dt);
      else if (this.state === 'grapple') this._updateGrapple(dt);

      if (this.level && this.player) {
        this.hudTimer -= dt;
        if (this.hudTimer <= 0) {
          this.hudTimer = 0.11;
          this._updateHUD();
          if (QS.has('debug')) this._debugDump();
        }
      }

      if (this.renderer && this.camera) this.renderer.render(this.scene, this.camera);
    }

    _updatePlaying(dt) {
      const p = this.player, e = this.entity, lvl = this.level;
      if (!p || !e || !lvl) return;

      // 威胁度
      const d = e.distanceToPlayer != null
        ? e.distanceToPlayer
        : Math.hypot(e.pos.x - p.pos.x, e.pos.z - p.pos.z);
      let threat = 0;
      if (d < 25) threat = 1 - (d - 1.5) / 23.5;
      if (!e.hasLOS) threat *= 0.32;
      if (e.state === 'chase') threat = Math.max(threat, 0.72);
      if (e.state === 'search') threat *= 0.75;
      if (e.state === 'investigate') threat *= 0.6;
      if (e.state === 'stagger') threat *= 0.45;
      this.threat = clamp(threat, 0, 1);
      this._lureCooldown = Math.max(0, this._lureCooldown - dt);
      this._interactLock = Math.max(0, this._interactLock - dt);
      this._hideCooldown = Math.max(0, this._hideCooldown - dt);

      // 实体声音
      H.Audio.setEntityProximity(d, e.state === 'chase');
      const near = clamp(1 - (d - 2) / 17, 0, 1);
      H.Audio.setMuffle(e.hasLOS ? near * 0.92 : near * 0.35);

      // 灯管嗡鸣
      const nl = lvl.nearestLitLamp(p.pos.x, p.pos.z);
      const hum = clamp(1 - (nl.dist - 0.6) / 7.5, 0, 1) * (nl.lit ? 1 : 0.12);
      H.Audio.setHum(hum);

      // 心跳
      const hbIntensity = Math.max(this.threat, p.stamina < 0.4 ? 0.35 : 0);
      this.hbTimer -= dt;
      if (this.hbTimer <= 0 && hbIntensity > 0.16) {
        H.Audio.beat(hbIntensity);
        this.hbTimer = 1.45 - hbIntensity * 1.0;
      }

      // 红晕
      const dmg = $('overlay-damage');
      const red = this.threat > 0.72 ? (this.threat - 0.72) * 1.1 : 0;
      dmg.style.opacity = Math.min(0.5, red).toFixed(2);

      // 心跳抖动
      if (this.threat > 0.8 && Math.random() < dt * 3) p.startShake(0.14);

      // 出口
      if (this.stage === 'escaped' && lvl.gateOpen > 0.55 && !p.hidden) {
        const dx = p.pos.x - lvl.exitTrigger.x;
        const dz = p.pos.z - lvl.exitTrigger.z;
        if (Math.hypot(dx, dz) < 2.8) this.winRun();
      }

      H.Audio.update(dt);
    }

    _updateDying(dt) {
      this.dyingTimer += dt;
      const p = this.player;
      if (p) {
        p.startShake(Math.max(0.3, 1.2 - this.dyingTimer * 0.4));
        // 强行转向怪物
        const e = this.entity;
        if (e && this.dyingTimer < 1.2) {
          const dx = e.pos.x - p.pos.x, dz = e.pos.z - p.pos.z;
          const targetYaw = Math.atan2(-dx, -dz);
          let diff = ((targetYaw - p.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
          if (diff < -Math.PI) diff += Math.PI * 2;
          p.yaw += diff * Math.min(1, dt * 6);
          p.pitch += (0.30 - p.pitch) * Math.min(1, dt * 2.2);
        }
        p.flashOverride = Math.max(0, 0.12 - this.dyingTimer * 0.1);
      }
      $('overlay-damage').style.opacity = String(clamp(0.92 - this.dyingTimer * 0.25, 0.4, 0.95));

      if (this.dyingTimer > 1.9) {
        $('fade').style.transition = 'opacity .9s ease';
        $('fade').style.opacity = '0.96';
      }
      if (this.dyingTimer > 2.75) {
        this._endRun(false);
      }
    }

    _updateWon(dt) {
      this.wonTimer += dt;
      if (this.wonTimer > 2.4) {
        this._endRun(true);
      }
    }

    _resize() {
      const w = window.innerWidth, h = window.innerHeight;
      if (this.camera) {
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
      }
      if (this.renderer) this.renderer.setSize(w, h, false);
    }
  }

  /* 启动 */
  window.addEventListener('DOMContentLoaded', () => {
    try {
      const g = new Game();
      window.__HALL_GAME = g;
      g.init();
    } catch (err) {
      fatal('[启动失败] ' + (err && err.stack ? err.stack : err));
    }
  });
})();
