/**
 * Lightweight Web Audio sound effects for Seeker.
 *
 * Everything here is synthesized on the fly (noise bursts + oscillators) —
 * there are no audio files to ship, license, or go stale. Browsers block
 * audio playback until a real user gesture happens, so `Sound.init()` must
 * be called from an actual click/keypress handler (client.ts calls it from
 * the name-submit handler, which is always a genuine click/Enter).
 *
 * This is a plain global (like Sprites), not an ES module — see
 * tsconfig.client.json, which compiles with `module: "none"` so these files
 * stay simple <script> tags sharing one global scope, no bundler needed.
 */
const Sound = (() => {
  let ctx: AudioContext | null = null;
  let muted = false;

  try {
    muted = localStorage.getItem('seeker_muted') === '1';
  } catch {
    muted = false; // localStorage can throw in some locked-down contexts
  }

  function init(): void {
    if (ctx) return;
    const AudioCtor: typeof AudioContext | undefined =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    ctx = new AudioCtor();
  }

  /** Returns a running AudioContext, or null if sound isn't available/ready yet. */
  function ensureRunning(): AudioContext | null {
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        /* ignore — will just stay silent until the next gesture */
      });
    }
    return ctx;
  }

  function isMuted(): boolean {
    return muted;
  }

  function setMuted(next: boolean): void {
    muted = next;
    try {
      localStorage.setItem('seeker_muted', muted ? '1' : '0');
    } catch {
      /* ignore */
    }
  }

  function toggleMute(): boolean {
    setMuted(!muted);
    return muted;
  }

  /** A short buffer of white noise — the raw material for gunshots, hit
   *  grunts, and swing whooshes. Filtered/shaped differently per effect. */
  function noiseBuffer(c: AudioContext, duration: number): AudioBuffer {
    const size = Math.max(1, Math.floor(c.sampleRate * duration));
    const buffer = c.createBuffer(1, size, c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  /**
   * @param volume 0..1 overall loudness — the client scales this down with
   *   distance so a shot across the map is a faint crack, not silence.
   * @param pan -1 (full left) .. 1 (full right) — left/right position of the
   *   shooter relative to the listener, screen-space (fine since the camera
   *   never rotates in this top-down game).
   *
   * Four layered pieces, matched to how an actual gunshot is put together
   * acoustically (a near-instant supersonic crack, a broadband bang, a felt
   * low-end thump, and a trailing report that lingers) rather than just one
   * noise burst:
   *   1. transient  — a very short, bright "tick" (the crack itself)
   *   2. crack      — the broadband bang immediately following it
   *   3. thump      — low-end physical punch
   *   4. tail       — a longer, quieter decaying rumble (the report trailing off)
   * A little per-shot pitch/timing randomization keeps repeated shots from
   * sounding like the exact same looped sample.
   */
  function playGunshot(volume = 1, pan = 0): void {
    if (muted || volume <= 0.002) return;
    const c = ensureRunning();
    if (!c) return;
    const now = c.currentTime;
    const jitter = 0.92 + Math.random() * 0.16; // +/-8%, per-shot variation

    // Shared output stage: overall distance volume + stereo position, so
    // every layer of the shot fades and pans together.
    const master = c.createGain();
    master.gain.setValueAtTime(clamp01(volume), now);
    if (typeof c.createStereoPanner === 'function') {
      const panner = c.createStereoPanner();
      panner.pan.setValueAtTime(clampPan(pan), now);
      master.connect(panner).connect(c.destination);
    } else {
      // Very old browsers without StereoPannerNode: skip panning, keep volume.
      master.connect(c.destination);
    }

    // 1. Transient "tick" — an almost-instant, very bright burst that reads
    // as the initial supersonic crack rather than a soft-edged synth bang.
    const tick = c.createBufferSource();
    tick.buffer = noiseBuffer(c, 0.02);
    const tickFilter = c.createBiquadFilter();
    tickFilter.type = 'highpass';
    tickFilter.frequency.setValueAtTime(4200 * jitter, now);
    const tickGain = c.createGain();
    tickGain.gain.setValueAtTime(1, now);
    tickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
    tick.connect(tickFilter).connect(tickGain).connect(master);

    // 2. Broadband "crack" — a fast-decaying bandpass-filtered noise burst,
    // starting a hair after the transient so the two read as one sharp event
    // instead of blurring together.
    const crackStart = now + 0.004;
    const noise = c.createBufferSource();
    noise.buffer = noiseBuffer(c, 0.18);
    const noiseFilter = c.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.setValueAtTime(1900 * jitter, crackStart);
    noiseFilter.frequency.exponentialRampToValueAtTime(450, crackStart + 0.15);
    noiseFilter.Q.value = 0.9;
    const noiseGain = c.createGain();
    noiseGain.gain.setValueAtTime(1, crackStart);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, crackStart + 0.16);
    noise.connect(noiseFilter).connect(noiseGain).connect(master);

    // 3. Low sine "thump" underneath for physical punch.
    const thump = c.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(115 * jitter, now);
    thump.frequency.exponentialRampToValueAtTime(35, now + 0.13);
    const thumpGain = c.createGain();
    thumpGain.gain.setValueAtTime(0.75, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    thump.connect(thumpGain).connect(master);

    // 4. Trailing "tail" — a longer, quieter low-passed rumble standing in
    // for the report lingering/echoing after the initial crack, instead of
    // the sound just cutting off sharply.
    const tail = c.createBufferSource();
    tail.buffer = noiseBuffer(c, 0.5);
    const tailFilter = c.createBiquadFilter();
    tailFilter.type = 'lowpass';
    tailFilter.frequency.setValueAtTime(700, now + 0.05);
    tailFilter.frequency.exponentialRampToValueAtTime(160, now + 0.5);
    const tailGain = c.createGain();
    tailGain.gain.setValueAtTime(0.0001, now);
    tailGain.gain.exponentialRampToValueAtTime(0.22, now + 0.05);
    tailGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    tail.connect(tailFilter).connect(tailGain).connect(master);

    tick.start(now);
    tick.stop(now + 0.02);
    noise.start(crackStart);
    noise.stop(crackStart + 0.18);
    thump.start(now);
    thump.stop(now + 0.15);
    tail.start(now);
    tail.stop(now + 0.5);
  }

  /** A dry mechanical "click-click" — the hammer falling on an empty
   *  cylinder. Plays when the player tries to fire with no rounds left. */
  function playEmptyClick(): void {
    if (muted) return;
    const c = ensureRunning();
    if (!c) return;
    const now = c.currentTime;

    [0, 0.07].forEach((offset) => {
      const t = now + offset;
      const click = c.createBufferSource();
      click.buffer = noiseBuffer(c, 0.03);
      const filter = c.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2600, t);
      filter.Q.value = 3;
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.35, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      click.connect(filter).connect(gain).connect(c.destination);
      click.start(t);
      click.stop(t + 0.03);
    });
  }

  /** A short run of mechanical clicks/clacks standing in for reloading a
   *  revolver's cylinder — cheap to synthesize, reads clearly as "reloading
   *  in progress" without needing a recorded sample. */
  function playReload(): void {
    if (muted) return;
    const c = ensureRunning();
    if (!c) return;
    const now = c.currentTime;

    // Cylinder swinging open.
    const swing = c.createBufferSource();
    swing.buffer = noiseBuffer(c, 0.12);
    const swingFilter = c.createBiquadFilter();
    swingFilter.type = 'bandpass';
    swingFilter.frequency.setValueAtTime(1200, now);
    swingFilter.frequency.exponentialRampToValueAtTime(700, now + 0.12);
    const swingGain = c.createGain();
    swingGain.gain.setValueAtTime(0.25, now);
    swingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    swing.connect(swingFilter).connect(swingGain).connect(c.destination);
    swing.start(now);
    swing.stop(now + 0.12);

    // A handful of evenly-spaced clicks standing in for rounds being loaded.
    for (let i = 0; i < 4; i++) {
      const t = now + 0.2 + i * 0.13;
      const click = c.createBufferSource();
      click.buffer = noiseBuffer(c, 0.025);
      const filter = c.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1800, t);
      filter.Q.value = 2.5;
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.3, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.025);
      click.connect(filter).connect(gain).connect(c.destination);
      click.start(t);
      click.stop(t + 0.025);
    }

    // Cylinder snapping shut, ready to fire.
    const snapT = now + 0.2 + 4 * 0.13 + 0.05;
    const snap = c.createBufferSource();
    snap.buffer = noiseBuffer(c, 0.05);
    const snapFilter = c.createBiquadFilter();
    snapFilter.type = 'bandpass';
    snapFilter.frequency.setValueAtTime(900, snapT);
    const snapGain = c.createGain();
    snapGain.gain.setValueAtTime(0.4, snapT);
    snapGain.gain.exponentialRampToValueAtTime(0.001, snapT + 0.06);
    snap.connect(snapFilter).connect(snapGain).connect(c.destination);
    snap.start(snapT);
    snap.stop(snapT + 0.06);
  }

  function clamp01(v: number): number {
    return Math.min(1, Math.max(0, v));
  }

  function clampPan(v: number): number {
    return Math.min(1, Math.max(-1, v));
  }

  /** A short pitch-descending "oof" — stands in for a hit grunt without
   *  needing recorded voice lines. `strong` = a kill (bigger/lower). */
  function playHitGrunt(strong: boolean): void {
    if (muted) return;
    const c = ensureRunning();
    if (!c) return;
    const now = c.currentTime;
    const dur = strong ? 0.32 : 0.2;

    const osc = c.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(strong ? 190 : 240, now);
    osc.frequency.exponentialRampToValueAtTime(strong ? 70 : 110, now + dur);
    const oscFilter = c.createBiquadFilter();
    oscFilter.type = 'lowpass';
    oscFilter.frequency.setValueAtTime(900, now);
    const gain = c.createGain();
    gain.gain.setValueAtTime(strong ? 0.5 : 0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(oscFilter).connect(gain).connect(c.destination);

    // A little noise texture layered under the tone keeps it from sounding
    // like a pure synth beep.
    const noise = c.createBufferSource();
    noise.buffer = noiseBuffer(c, dur);
    const noiseGain = c.createGain();
    noiseGain.gain.setValueAtTime(strong ? 0.18 : 0.1, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(noiseGain).connect(c.destination);

    osc.start(now);
    osc.stop(now + dur);
    noise.start(now);
    noise.stop(now + dur);
  }

  /** A quick filtered-noise "whoosh" for flashlight/knife swings. */
  function playMeleeSwing(knife: boolean): void {
    if (muted) return;
    const c = ensureRunning();
    if (!c) return;
    const now = c.currentTime;
    const dur = 0.14;

    const noise = c.createBufferSource();
    noise.buffer = noiseBuffer(c, dur);
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(knife ? 2400 : 1400, now);
    filter.frequency.exponentialRampToValueAtTime(knife ? 900 : 500, now + dur);
    filter.Q.value = 1.2;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(filter).connect(gain).connect(c.destination);

    noise.start(now);
    noise.stop(now + dur);
  }

  return {
    init, isMuted, setMuted, toggleMute,
    playGunshot, playHitGrunt, playMeleeSwing, playEmptyClick, playReload,
  };
})();
