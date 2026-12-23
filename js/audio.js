/* ============================================================
   无终廊 — 程序化音频（无任何音频素材，全部由 WebAudio 合成）
   ============================================================ */
(function () {
  const H = window.HALL = window.HALL || {};

  const A = {
    ctx: null,
    ready: false,
    muted: false,
    volume: 0.7,
    nodes: {},
    ambientTimer: 12,

    init() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          const p = this.ctx.resume();
          if (p && p.catch) p.catch(() => { });
        }
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
      } catch (e) { return; }
      if (this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => { });
      }

      const ctx = this.ctx;

      // 主链路：master -> lowpass -> compressor -> destination
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.volume;

      this.muffle = ctx.createBiquadFilter();
      this.muffle.type = 'lowpass';
      this.muffle.frequency.value = 18000;
      this.muffle.Q.value = 0.4;

      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -16;
      this.comp.knee.value = 22;
      this.comp.ratio.value = 5;
      this.comp.attack.value = 0.004;
      this.comp.release.value = 0.22;

      this.master.connect(this.muffle);
      this.muffle.connect(this.comp);
      this.comp.connect(ctx.destination);

      // 噪声缓冲
      const len = Math.floor(ctx.sampleRate * 2);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;

      this.ready = true;
      this._buildDrone();
      this._buildHum();
      this._buildBreath();
    },

    _buildDrone() {
      const ctx = this.ctx;
      const g = ctx.createGain();
      g.gain.value = 0.055;
      g.connect(this.master);

      [41.2, 57.9, 82.4].forEach((f, i) => {
        const o = ctx.createOscillator();
        o.type = i === 2 ? 'triangle' : 'sine';
        o.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = i === 2 ? 0.18 : 0.5;
        o.connect(og).connect(g);
        o.start();
      });

      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuf;
      n.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 180;
      const ng = ctx.createGain();
      ng.gain.value = 0.5;
      n.connect(lp).connect(ng).connect(g);
      n.start();

      // 极慢的音量起伏
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.037;
      const la = ctx.createGain();
      la.gain.value = 0.018;
      lfo.connect(la).connect(g.gain);
      lfo.start();
      this.nodes.droneGain = g;
    },

    _buildHum() {
      const ctx = this.ctx;
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.master);

      const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = 100;
      const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = 200.7;
      const o3 = ctx.createOscillator(); o3.type = 'triangle'; o3.frequency.value = 50.3;
      const g1 = ctx.createGain(); g1.gain.value = 0.5;
      const g2 = ctx.createGain(); g2.gain.value = 0.16;
      const g3 = ctx.createGain(); g3.gain.value = 0.24;
      o1.connect(g1).connect(g);
      o2.connect(g2).connect(g);
      o3.connect(g3).connect(g);

      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuf; n.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 780; bp.Q.value = 1.6;
      const ng = ctx.createGain(); ng.gain.value = 0.05;
      n.connect(bp).connect(ng).connect(g);

      o1.start(); o2.start(); o3.start(); n.start();
      this.nodes.humGain = g;
    },

    _buildBreath() {
      const ctx = this.ctx;
      const g = ctx.createGain();
      g.gain.value = 0;          // 由距离控制的“存在感”
      g.connect(this.master);

      const shape = ctx.createGain();
      shape.gain.value = 0.55;   // 呼吸起伏（0.1 ~ 1.0）

      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuf; n.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 330; bp.Q.value = 2.2;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 1100;
      n.connect(bp).connect(lp).connect(shape);
      shape.connect(g);
      n.start();

      const lfo = ctx.createOscillator();
      lfo.type = 'sine'; lfo.frequency.value = 0.26;
      const la = ctx.createGain(); la.gain.value = 0.45;
      lfo.connect(la).connect(shape.gain);
      lfo.start();

      this.nodes.breathGain = g;
    },

    _t() { return this.ctx ? this.ctx.currentTime : 0; },

    _noise(dur, gainVal, filterType, freq, q) {
      const ctx = this.ctx; if (!ctx) return;
      const t = this._t();
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.playbackRate.value = 0.85 + Math.random() * 0.4;
      const f = ctx.createBiquadFilter();
      f.type = filterType || 'bandpass';
      f.frequency.value = freq || 1200;
      f.Q.value = q == null ? 1 : q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gainVal, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f).connect(g).connect(this.master);
      src.start(t, Math.random() * 0.6, dur + 0.05);
      src.stop(t + dur + 0.1);
    },

    _tone(freq, dur, gainVal, type, slideTo, delay) {
      const ctx = this.ctx; if (!ctx) return;
      const t = this._t() + (delay || 0);
      const o = ctx.createOscillator();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gainVal, t + Math.min(0.02, dur * 0.2));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(this.master);
      o.start(t); o.stop(t + dur + 0.05);
    },

    /* ---------------- 对外 ---------------- */
    setVolume(v) {
      this.volume = v;
      if (this.master && !this.muted) {
        this.master.gain.setTargetAtTime(v, this._t(), 0.08);
      }
    },
    setMuted(m) {
      this.muted = m;
      if (this.master) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this._t(), 0.08);
    },
    suspend() {
      if (this.ctx && this.ctx.state === 'running') {
        const p = this.ctx.suspend();
        if (p && p.catch) p.catch(() => { });
      }
    },
    resume() {
      if (this.ctx && this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => { });
      }
    },
    setMuffle(amount) {
      if (!this.ready) return;
      const f = 18000 - 17200 * Math.max(0, Math.min(1, amount));
      this.muffle.frequency.setTargetAtTime(f, this._t(), 0.25);
    },
    setHum(level, flicker) {
      if (!this.ready) return;
      const v = Math.max(0, Math.min(1, level)) * 0.055 * (flicker ? 0.35 : 1);
      this.nodes.humGain.gain.setTargetAtTime(v, this._t(), flicker ? 0.02 : 0.3);
    },
    setEntityProximity(dist, chasing) {
      if (!this.ready) return;
      const near = Math.max(0, Math.min(1, 1 - (dist - 3) / 22));
      const target = (chasing ? 0.16 : 0.075) * near;
      this.nodes.breathGain.gain.setTargetAtTime(target, this._t(), 0.3);
    },
    step(kind) {
      if (!this.ready) return;
      const conf = kind === 'sprint'
        ? { g: 0.14, f: 1500, dur: 0.11 }
        : kind === 'crouch'
          ? { g: 0.035, f: 420, dur: 0.14 }
          : { g: 0.085, f: 880, dur: 0.12 };
      this._noise(conf.dur, conf.g, 'bandpass', conf.f * (0.9 + Math.random() * 0.2), 0.9);
      if (kind !== 'crouch') {
        this._tone(58 + Math.random() * 8, 0.11, conf.g * 0.85, 'sine', 40);
      }
    },
    beat(intensity) {
      if (!this.ready) return;
      const v = 0.06 + 0.16 * intensity;
      this._tone(54, 0.13, v, 'sine', 36);
      this._tone(48, 0.11, v * 0.7, 'sine', 33, 0.17);
    },
    tick(strength) {
      if (!this.ready) return;
      this._tone(1500 + strength * 500, 0.035, 0.015 + strength * 0.02, 'square');
    },
    pickup() {
      if (!this.ready) return;
      this._tone(720, 0.1, 0.07, 'sine', 900);
      this._tone(1180, 0.18, 0.05, 'sine', 1320, 0.08);
      this._tone(160, 0.16, 0.06, 'triangle', 120);
    },
    install() {
      if (!this.ready) return;
      this._noise(0.09, 0.16, 'lowpass', 900, 0.8);
      this._tone(110, 0.22, 0.13, 'triangle', 62);
      this._tone(2200, 0.03, 0.03, 'square', 1600, 0.02);
    },
    power() {
      if (!this.ready) return;
      this._noise(0.16, 0.2, 'lowpass', 500, 0.8);
      this._tone(60, 1.8, 0.1, 'sine', 100);
      this._tone(120, 1.4, 0.045, 'triangle', 200, 0.1);
      this._tone(880, 0.5, 0.02, 'sine', 1320, 0.25);
    },
    gate() {
      if (!this.ready) return;
      const ctx = this.ctx, t = this._t();
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(85, t);
      o.frequency.linearRampToValueAtTime(62, t + 0.7);
      o.frequency.linearRampToValueAtTime(78, t + 1.1);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 420; f.Q.value = 3;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.09, t + 0.25);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
      o.connect(f).connect(g).connect(this.master);
      o.start(t); o.stop(t + 1.3);
      this._noise(0.4, 0.06, 'bandpass', 2200, 2);
    },
    flicker() {
      if (!this.ready) return;
      this._noise(0.05, 0.03, 'highpass', 3200, 0.7);
    },
    stinger() {
      if (!this.ready) return;
      const ctx = this.ctx, t = this._t();
      this._tone(210, 0.7, 0.2, 'sawtooth', 48);
      this._tone(156, 0.9, 0.12, 'square', 39);
      this._noise(0.6, 0.18, 'bandpass', 1100, 0.7);
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(1800, t);
      o.frequency.exponentialRampToValueAtTime(120, t + 0.55);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.1, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
      o.connect(g).connect(this.master);
      o.start(t); o.stop(t + 0.75);
    },
    caught() {
      if (!this.ready) return;
      this._tone(52, 2.2, 0.32, 'sine', 28);
      this._tone(140, 0.8, 0.2, 'sawtooth', 40);
      this._noise(1.1, 0.28, 'bandpass', 600, 0.5);
      this._tone(2400, 0.9, 0.08, 'sawtooth', 200, 0.05);
    },
    grapple() {
      if (!this.ready) return;
      this._tone(74, 0.6, 0.14, 'sawtooth', 44);
      this._tone(48, 0.9, 0.12, 'sine', 30);
      this._noise(0.5, 0.09, 'lowpass', 420, 0.8);
    },
    struggle() {
      if (!this.ready) return;
      this._noise(0.075, 0.055, 'bandpass', 340, 1.6);
      this._tone(96, 0.07, 0.05, 'sine', 62);
    },
    escape() {
      if (!this.ready) return;
      this._noise(0.35, 0.11, 'bandpass', 950, 0.9);
      this._tone(240, 0.55, 0.1, 'sawtooth', 70);
      this._tone(380, 0.3, 0.045, 'sine', 620);
    },
    hide() {
      if (!this.ready) return;
      this._noise(0.14, 0.06, 'bandpass', 1700, 2);
      this._tone(180, 0.12, 0.04, 'triangle', 120);
    },
    throwLure() {
      if (!this.ready) return;
      this._noise(0.22, 0.05, 'bandpass', 1500, 0.7);
    },
    shatter() {
      if (!this.ready) return;
      this._noise(0.18, 0.15, 'highpass', 2600, 0.8);
      this._tone(2500, 0.16, 0.035, 'square', 1700);
      this._tone(3100, 0.22, 0.028, 'triangle', 2100, 0.03);
      this._tone(90, 0.14, 0.06, 'sine', 55);
    },
    whisper() {
      if (!this.ready) return;
      this._noise(0.5 + Math.random() * 0.7, 0.022 + Math.random() * 0.02, 'highpass', 1500 + Math.random() * 1500, 1.2);
    },
    creak() {
      if (!this.ready) return;
      const ctx = this.ctx, t = this._t();
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      const f0 = 160 + Math.random() * 160;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * 0.55, t + 0.9);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.025, t + 0.2);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
      o.connect(f).connect(g).connect(this.master);
      o.start(t); o.stop(t + 1.1);
    },
    update(dt) {
      if (!this.ready) return;
      this.ambientTimer -= dt;
      if (this.ambientTimer <= 0) {
        this.ambientTimer = 14 + Math.random() * 26;
        if (Math.random() < 0.55) this.creak();
        else this.whisper();
      }
    },
    resetRun() {
      if (!this.ready) return;
      this.nodes.breathGain.gain.setTargetAtTime(0, this._t(), 0.2);
      this.nodes.humGain.gain.setTargetAtTime(0, this._t(), 0.3);
      this.muffle.frequency.setTargetAtTime(18000, this._t(), 0.3);
    }
  };

  H.Audio = A;
})();
