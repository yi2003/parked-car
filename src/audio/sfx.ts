// Procedural Web Audio: engine idle hum, gear click, dry-steer tire scrub,
// curb thud, scrape/crunch, NPC horn, interlock chime and PDC beeps.
// Nothing is sampled; everything is synthesized. Created on first gesture.

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engine: { osc: OscillatorNode; osc2: OscillatorNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private scrub: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private pdcTone: { osc: OscillatorNode; gain: GainNode } | null = null;
  private noise: AudioBuffer | null = null;
  private nextBeep = 0;
  muted = false;

  /** Must be called from a user gesture (browser autoplay policy). */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    this.master.connect(ctx.destination);

    // White noise buffer shared by scrub / crunch / thud.
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noise = buf;

    // Engine: two detuned low oscillators through a lowpass.
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 32;
    const osc2 = ctx.createOscillator();
    osc2.type = 'square';
    osc2.frequency.value = 16.2;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 220;
    filter.Q.value = 1.4;
    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain).connect(this.master);
    osc.start();
    osc2.start();
    this.engine = { osc, osc2, gain, filter };

    // Continuous tire scrub (gain driven by dry-steer rate).
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.8;
    const sg = ctx.createGain();
    sg.gain.value = 0;
    src.connect(bp).connect(sg).connect(this.master);
    src.start();
    this.scrub = { src, gain: sg };

    // PDC solid tone (used under 30 cm).
    const po = ctx.createOscillator();
    po.type = 'sine';
    po.frequency.value = 1850;
    const pg = ctx.createGain();
    pg.gain.value = 0;
    po.connect(pg).connect(this.master);
    po.start();
    this.pdcTone = { osc: po, gain: pg };
  }

  private capture: MediaStreamAudioDestinationNode | null = null;

  /**
   * A live audio track of the game's mix for video capture, or null when
   * audio is unavailable or muted (the video is then recorded silent).
   * Call from a user gesture so the AudioContext can start.
   */
  captureTrack(): MediaStreamTrack | null {
    this.unlock();
    if (!this.ctx || !this.master || this.muted || typeof this.ctx.createMediaStreamDestination !== 'function') return null;
    if (!this.capture) {
      this.capture = this.ctx.createMediaStreamDestination();
      this.master.connect(this.capture);
    }
    return this.capture.stream.getAudioTracks()[0]?.clone() ?? null;
  }

  /** Detach the capture tap once no recording needs it. */
  releaseCapture() {
    if (!this.capture || !this.master) return;
    try {
      this.master.disconnect(this.capture);
    } catch {
      /* already disconnected */
    }
    this.capture = null;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }

  /** Per-frame continuous sounds. */
  update(o: { running: boolean; speed: number; throttle: number; dryScrub: number; pdcMin: number; pdcPeriod: number }) {
    const ctx = this.ctx;
    if (!ctx || !this.engine || !this.scrub || !this.pdcTone) return;
    const t = ctx.currentTime;
    const rpm = 0.25 + Math.min(1, o.throttle * 0.7 + Math.abs(o.speed) / 6);
    this.engine.osc.frequency.setTargetAtTime(28 + rpm * 46, t, 0.12);
    this.engine.osc2.frequency.setTargetAtTime(14 + rpm * 23.2, t, 0.12);
    this.engine.filter.frequency.setTargetAtTime(160 + rpm * 420, t, 0.1);
    this.engine.gain.gain.setTargetAtTime(o.running ? 0.05 + rpm * 0.07 : 0, t, 0.15);
    this.scrub.gain.gain.setTargetAtTime(Math.min(0.12, o.dryScrub * 0.035), t, 0.05);

    // PDC: accelerating beeps, solid tone under 30 cm.
    if (o.pdcPeriod === 0) {
      this.pdcTone.gain.gain.setTargetAtTime(0.09, t, 0.01);
    } else {
      this.pdcTone.gain.gain.setTargetAtTime(0, t, 0.01);
      if (isFinite(o.pdcPeriod) && t >= this.nextBeep) {
        this.beep(1850, 0.07, 0.11);
        this.nextBeep = t + o.pdcPeriod;
      }
      if (!isFinite(o.pdcPeriod)) this.nextBeep = 0;
    }
  }

  private beep(freq: number, dur: number, vol: number, type: OscillatorType = 'sine', at = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.005);
    g.gain.setTargetAtTime(0, t + dur * 0.6, dur * 0.25);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.2);
  }

  private noiseBurst(dur: number, vol: number, filterType: BiquadFilterType, freq: number, q = 1, at = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + at;
    const src = ctx.createBufferSource();
    src.buffer = this.noise!;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  gearClick() {
    if (!this.ctx) return;
    this.noiseBurst(0.05, 0.4, 'highpass', 2500, 0.7);
    this.beep(140, 0.06, 0.25, 'square', 0.01);
  }

  interlockChime() {
    if (!this.ctx) return;
    this.beep(880, 0.18, 0.18);
    this.beep(660, 0.25, 0.18, 'sine', 0.16);
  }

  curbThud(soft: boolean) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(soft ? 90 : 120, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(soft ? 0.45 : 0.8, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + 0.35);
    this.noiseBurst(0.12, soft ? 0.12 : 0.35, 'lowpass', 600);
    if (!soft) this.noiseBurst(0.35, 0.25, 'bandpass', 3200, 2); // rim grind
  }

  crash(speedKmh: number) {
    if (!this.ctx) return;
    const s = Math.min(1, 0.3 + speedKmh / 8);
    this.noiseBurst(0.18 + s * 0.3, 0.6 * s, 'lowpass', 1400);
    this.noiseBurst(0.5 + s * 0.4, 0.35 * s, 'bandpass', 2600, 3, 0.03); // scrape
    this.beep(70, 0.25, 0.5 * s, 'triangle');
  }

  /** Car horn: a brief double tap ("beep-beep"), or one long blast when the driver has lost patience. */
  horn(long: boolean, gain = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const taps: [number, number][] = long ? [[0, 0.9]] : [[0, 0.13], [0.2, 0.2]];
    const peak = 0.075 * gain;
    for (const [start, dur] of taps) {
      const t = t0 + start;
      // Two detuned square "trumpets" through a nasal band-pass, like a real twin-tone horn.
      for (const f of [405, 508]) {
        const o = ctx.createOscillator();
        o.type = 'square';
        o.frequency.setValueAtTime(f * 0.97, t);
        o.frequency.linearRampToValueAtTime(f, t + 0.03);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1100;
        bp.Q.value = 0.9;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(peak, t + 0.015);
        g.gain.setValueAtTime(peak, t + dur);
        g.gain.linearRampToValueAtTime(0, t + dur + 0.04);
        o.connect(bp).connect(g).connect(this.master!);
        o.start(t);
        o.stop(t + dur + 0.08);
      }
    }
  }

  success() {
    if (!this.ctx) return;
    [523, 659, 784, 1046].forEach((f, i) => this.beep(f, 0.22, 0.14, 'triangle', i * 0.09));
  }

  dispose() {
    void this.ctx?.close();
    this.ctx = null;
  }
}
