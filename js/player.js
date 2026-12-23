/* ============================================================
   无终廊 — 玩家控制器
   ============================================================ */
(function () {
  const H = window.HALL = window.HALL || {};

  const WALK = 3.05;
  const SPRINT = 5.55;
  const CROUCH = 1.42;
  const RADIUS = 0.32;
  const EYE_STAND = 1.63;
  const EYE_CROUCH = 1.03;

  class Player {
    constructor(camera) {
      this.camera = camera;
      camera.rotation.order = 'YXZ';

      this.pos = new THREE.Vector3();
      this.vel = new THREE.Vector2();
      this.yaw = 0;
      this.pitch = 0;
      this.eye = EYE_STAND;
      this.crouching = false;
      this.stamina = 1;
      this.staminaLock = 0;
      this.flashlightOn = true;
      this.flashOverride = 1;
      this.hidden = false;
      this.savedFlash = null;
      this.bobPhase = 0;
      this.bob = 0;
      this.sway = 0;
      this.stepAcc = 0;
      this.breathe = 0;
      this.moving = false;
      this.sprinting = false;
      this.fov = 75;
      this.walkKind = 'walk';
      this.shake = 0;
      this.time = 0;
      this._fwd = new THREE.Vector3();
      this._right = new THREE.Vector3();
      this._up = new THREE.Vector3(0, 1, 0);
      this._flashPos = new THREE.Vector3();
    }

    reset(level) {
      this.pos.copy(level.spawnPos);
      this.pos.y = 0;
      this.vel.set(0, 0);
      this.yaw = level.spawnYaw;
      this.pitch = 0;
      this.eye = EYE_STAND;
      this.crouching = false;
      this.stamina = 1;
      this.staminaLock = 0;
      this.flashlightOn = true;
      this.flashOverride = 1;
      this.hidden = false;
      this.savedFlash = null;
      this.bobPhase = 0;
      this.bob = 0;
      this.sway = 0;
      this.stepAcc = 0;
      this.fov = 75;
      this.shake = 0;
      this.camera.fov = 75;
      this.camera.updateProjectionMatrix();
      this._applyCamera(0);
    }

    look(dx, dy, sens) {
      const s = 0.0022 * (sens == null ? 1 : sens);
      this.yaw -= dx * s;
      this.pitch -= dy * s;
      const lim = Math.PI / 2 - 0.045;
      if (this.pitch > lim) this.pitch = lim;
      if (this.pitch < -lim) this.pitch = -lim;
    }

    forward2D() {
      return { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
    }

    toggleLight() {
      this.flashlightOn = !this.flashlightOn;
      H.Audio.flicker();
      return this.flashlightOn;
    }

    update(dt, game) {
      this.time += dt;
      const keys = game.keys || {};
      const lvl = game.level;
      if (!lvl) return;

      let mx = 0, mz = 0;
      if (keys['KeyW'] || keys['ArrowUp']) mz += 1;
      if (keys['KeyS'] || keys['ArrowDown']) mz -= 1;
      if (keys['KeyA'] || keys['ArrowLeft']) mx -= 1;
      if (keys['KeyD'] || keys['ArrowRight']) mx += 1;
      const len = Math.hypot(mx, mz);
      if (len > 0) { mx /= len; mz /= len; }

      const wantCrouch = !!(keys['KeyC'] || keys['ControlLeft'] || keys['ControlRight']);
      this.crouching = wantCrouch;

      const wantSprint = !!(keys['ShiftLeft'] || keys['ShiftRight']) && !this.crouching && mz > 0.1;
      let sprint = wantSprint && this.stamina > 0.02 && this.staminaLock <= 0;

      if (sprint && len > 0) {
        this.stamina -= dt / 6.2;
        if (this.stamina <= 0) {
          this.stamina = 0;
          this.staminaLock = 1.4;
          sprint = false;
        }
      } else {
        this.staminaLock = Math.max(0, this.staminaLock - dt);
        if (this.staminaLock <= 0) this.stamina = Math.min(1, this.stamina + dt / 6.8);
      }

      this.sprinting = sprint;
      const speed = this.crouching ? CROUCH : sprint ? SPRINT : WALK;

      // 相机朝向的两条水平轴
      const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
      const wx = (-sy) * mz + cy * mx;
      const wz = (-cy) * mz + (-sy) * mx;

      const targetX = wx * speed;
      const targetZ = wz * speed;
      const accel = len > 0 ? 13 : 10;
      const k = 1 - Math.exp(-accel * dt);
      this.vel.x += (targetX - this.vel.x) * k;
      this.vel.y += (targetZ - this.vel.y) * k;

      const beforeX = this.pos.x, beforeZ = this.pos.z;

      const nx = this.pos.x + this.vel.x * dt;
      if (!lvl.collides(nx, this.pos.z, RADIUS)) this.pos.x = nx;
      else this.vel.x *= 0.2;

      const nz = this.pos.z + this.vel.y * dt;
      if (!lvl.collides(this.pos.x, nz, RADIUS)) this.pos.z = nz;
      else this.vel.y *= 0.2;

      const moved = Math.hypot(this.pos.x - beforeX, this.pos.z - beforeZ);
      this.moving = moved > 0.0005;
      const planarSpeed = moved / Math.max(dt, 0.0001);

      // 脚步
      this.walkKind = this.crouching ? 'crouch' : this.sprinting ? 'sprint' : 'walk';
      if (this.moving) {
        const stride = this.sprinting ? 1.55 : this.crouching ? 1.15 : 1.25;
        this.stepAcc += moved;
        if (this.stepAcc > stride) {
          this.stepAcc = 0;
          game.onFootstep(this.walkKind, this);
        }
      } else {
        this.stepAcc = 0;
      }

      // 视点高度、呼吸、步伐
      const targetEye = this.crouching ? EYE_CROUCH : EYE_STAND;
      this.eye += (targetEye - this.eye) * Math.min(1, dt * 9);

      const speedFactor = Math.min(1, planarSpeed / SPRINT);
      if (this.moving) {
        this.bobPhase += dt * (6.5 + speedFactor * 5.5);
        const amp = this.crouching ? 0.014 : this.sprinting ? 0.052 : 0.031;
        this.bob = Math.sin(this.bobPhase * 2) * amp;
        this.sway = Math.sin(this.bobPhase) * (this.crouching ? 0.012 : 0.02);
        this.breathe += (0.55 + speedFactor * 1.4 - this.breathe) * Math.min(1, dt * 3);
      } else {
        this.bobPhase += dt * 1.4;
        this.bob = Math.sin(this.bobPhase * 1.1) * 0.006;
        this.sway *= Math.max(0, 1 - dt * 4);
        this.breathe += (0.35 - this.breathe) * Math.min(1, dt * 2);
      }

      // 镜头震动
      if (this.shake > 0) {
        this.shake = Math.max(0, this.shake - dt * 2.2);
      }

      this._applyCamera(dt);

      // 手电
      let power = this.flashlightOn ? 1 : 0;
      if (power > 0) {
        const t = this.time;
        let flick = 1;
        // 常态轻微抖动
        flick *= 0.94 + Math.sin(t * 37) * 0.02 + Math.sin(t * 21.3) * 0.02;
        const thr = game.threat || 0;
        if (thr > 0.12) {
          const n = Math.sin(t * 53.1 + 1.7) + Math.sin(t * 31.7 + 4.1) + Math.sin(t * 11.3);
          if (n > 1.55 - thr * 1.1) flick *= 0.12;
          else if (n > 1.1 - thr * 0.8) flick *= 0.5;
        }
        power *= flick * this.flashOverride;
      }
      const uniforms = H.sharedUniforms;
      uniforms.uFlashPower.value = power * 1.12;
      uniforms.uCamPos.value.copy(this.camera.position);
      this.camera.getWorldDirection(this._fwd);
      uniforms.uFlashDir.value.copy(this._fwd);
      this._right.set(cy, 0, -sy);
      this._flashPos.copy(this.camera.position)
        .addScaledVector(this._right, 0.17)
        .addScaledVector(this._up, -0.13);
      uniforms.uFlashPos.value.copy(this._flashPos);

      // 视野随奔跑轻微变化
      const targetFov = this.sprinting ? 78 : 75;
      if (Math.abs(this.fov - targetFov) > 0.01) {
        this.fov += (targetFov - this.fov) * Math.min(1, dt * 5);
        this.camera.fov = this.fov;
        this.camera.updateProjectionMatrix();
      }
    }

    _applyCamera(dt) {
      const shake = this.shake > 0 ? this.shake * this.shake : 0;
      const sx = (Math.random() - 0.5) * shake * 0.08;
      const sy2 = (Math.random() - 0.5) * shake * 0.08;
      const roll = this.sway * 0.32 + (Math.random() - 0.5) * shake * 0.05;
      const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
      const lateral = this.sway * 0.35;
      this.camera.position.set(
        this.pos.x + cy * lateral,
        this.eye + this.bob,
        this.pos.z - sy * lateral
      );
      this.camera.rotation.set(
        this.pitch + sx,
        this.yaw + sy2,
        roll
      );
      this.camera.rotation.order = 'YXZ';
    }

    startShake(amount) {
      this.shake = Math.max(this.shake, amount);
    }
  }

  H.Player = Player;
})();
