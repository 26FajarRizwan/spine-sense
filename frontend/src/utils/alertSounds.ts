/**
 * Selectable slump alert sounds, all synthesized locally with the Web Audio API.
 *
 * The chosen sound is kept only in this browser's localStorage. It is never sent
 * to Supabase or any server.
 *
 * Optional: drop a real recording at `public/sounds/faah.mp3` and the "Faah!"
 * option plays that file instead of the synthesized voice.
 */

export type AlertSoundId =
  | "classic"
  | "faah"
  | "chime"
  | "sadTrombone"
  | "siren"
  | "boing"
  | "arcade";

export interface AlertSoundOption {
  id: AlertSoundId;
  label: string;
  description: string;
}

export const ALERT_SOUND_OPTIONS: readonly AlertSoundOption[] = [
  { id: "classic", label: "Critical beep", description: "Sharp dual-tone pulses (880Hz ↔ 1046Hz)" },
  { id: "faah", label: "Faah!", description: "Dramatic drawn-out “faaaah” voice" },
  { id: "chime", label: "Soft chime", description: "Gentle three-note bell" },
  { id: "sadTrombone", label: "Sad trombone", description: "Wah wah wah waaah" },
  { id: "siren", label: "Siren", description: "Quick rising alarm whoop" },
  { id: "boing", label: "Boing", description: "Cartoon spring bounce" },
  { id: "arcade", label: "Arcade power-down", description: "Retro 8-bit game-over jingle" },
];

export const DEFAULT_ALERT_SOUND: AlertSoundId = "classic";
export const ALERT_SOUND_STORAGE_KEY = "spinesense.alertSound.v1";
const CHANGE_EVENT = "spinesense:alert-sound-change";
const FAAH_FILE_URL = "/sounds/faah.mp3";

export function isAlertSoundId(value: unknown): value is AlertSoundId {
  return ALERT_SOUND_OPTIONS.some((option) => option.id === value);
}

export function getAlertSoundLabel(id: AlertSoundId): string {
  return ALERT_SOUND_OPTIONS.find((option) => option.id === id)?.label ?? id;
}

// ---------------------------------------------------------------------------
// Local preference (localStorage only)
// ---------------------------------------------------------------------------

// Fallback when localStorage is blocked, so the choice still lasts for this page.
let memoryChoice: AlertSoundId | null = null;

export function loadAlertSound(): AlertSoundId {
  if (typeof window === "undefined") return DEFAULT_ALERT_SOUND;
  try {
    const raw = window.localStorage.getItem(ALERT_SOUND_STORAGE_KEY);
    if (isAlertSoundId(raw)) return raw;
  } catch {
    // Fall through to the in-memory choice.
  }
  return memoryChoice ?? DEFAULT_ALERT_SOUND;
}

export function saveAlertSound(id: AlertSoundId): void {
  if (typeof window === "undefined" || !isAlertSoundId(id)) return;
  try {
    window.localStorage.setItem(ALERT_SOUND_STORAGE_KEY, id);
  } catch {
    // Storage may be unavailable (private mode); the choice then lasts for this page only.
  }
  memoryChoice = id;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Snapshot for useSyncExternalStore. */
export function getAlertSoundSnapshot(): AlertSoundId {
  return loadAlertSound();
}

export function getAlertSoundServerSnapshot(): AlertSoundId {
  return DEFAULT_ALERT_SOUND;
}

export function subscribeToAlertSound(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === ALERT_SOUND_STORAGE_KEY) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

// ---------------------------------------------------------------------------
// Audio engine
// ---------------------------------------------------------------------------

let sharedCtx: AudioContext | null = null;
let activeOutput: GainNode | null = null;

export function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as typeof window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    try {
      sharedCtx = new Ctx();
    } catch {
      return null;
    }
  }
  return sharedCtx;
}

/**
 * Call from a click handler (e.g. "Start camera") so the browser lets later,
 * non-click alerts make sound.
 */
export function unlockAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
  if (loadAlertSound() === "faah") preloadFaahFile();
  try {
    // A silent one-sample buffer fully unlocks audio on Safari/iOS.
    const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
  } catch {
    // Ignore: unlocking is best-effort.
  }
}

/** Plays the chosen alert sound. Volume 0–1. Never throws. */
export function playAlertSound(id: AlertSoundId, volume = 1): void {
  const level = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
  if (level === 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const start = () => {
    try {
      renderSound(ctx, isAlertSoundId(id) ? id : DEFAULT_ALERT_SOUND, level);
    } catch (error) {
      console.warn("SpineSense: alert sound failed", error);
    }
  };

  if (ctx.state === "running") {
    start();
  } else {
    // Schedule only once the clock is running, otherwise notes bunch up or get cut.
    ctx.resume().then(start, () => undefined);
  }
}

/** Plays the alert sound saved in this browser. */
export function playSavedAlertSound(volume = 1): void {
  playAlertSound(loadAlertSound(), volume);
}

function renderSound(ctx: AudioContext, id: AlertSoundId, level: number): void {
  const out = createOutput(ctx, level);
  const t0 = ctx.currentTime + 0.02;

  switch (id) {
    case "faah":
      playFaah(ctx, out, t0);
      break;
    case "chime":
      playChime(ctx, out, t0);
      break;
    case "sadTrombone":
      playSadTrombone(ctx, out, t0);
      break;
    case "siren":
      playSiren(ctx, out, t0);
      break;
    case "boing":
      playBoing(ctx, out, t0);
      break;
    case "arcade":
      playArcade(ctx, out, t0);
      break;
    default:
      playClassic(ctx, out, t0);
  }
}

/**
 * Each playback gets its own output gain through a limiter. A new playback
 * fades out the previous one so quick previews never pile up.
 */
function createOutput(ctx: AudioContext, level: number): GainNode {
  if (activeOutput) {
    const previous = activeOutput;
    const now = ctx.currentTime;
    try {
      previous.gain.cancelScheduledValues(now);
      previous.gain.setValueAtTime(previous.gain.value, now);
      previous.gain.linearRampToValueAtTime(0, now + 0.05);
    } catch {
      // Already finished.
    }
    window.setTimeout(() => {
      try {
        previous.disconnect();
      } catch {
        // Already disconnected.
      }
    }, 120);
  }

  const out = ctx.createGain();
  out.gain.value = level;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.15;
  out.connect(limiter);
  limiter.connect(ctx.destination);
  activeOutput = out;
  return out;
}

interface ToneOptions {
  type: OscillatorType;
  freq: number;
  endFreq?: number;
  start: number;
  duration: number;
  peak: number;
  attack?: number;
  destination: AudioNode;
}

/** One oscillator note with a fast attack and exponential decay. */
function tone(ctx: AudioContext, options: ToneOptions): OscillatorNode {
  const { type, freq, endFreq, start, duration, peak, attack = 0.01, destination } = options;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, start + duration);
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(env);
  env.connect(destination);
  osc.start(start);
  osc.stop(start + duration + 0.05);
  return osc;
}

// --- Critical beep (original SpineSense alert) ------------------------------

function playClassic(ctx: AudioContext, out: AudioNode, t0: number): void {
  const freqs = [880, 1046, 880];
  freqs.forEach((freq, index) => {
    const start = t0 + index * 0.16;
    tone(ctx, { type: "sawtooth", freq, start, duration: 0.11, peak: 0.3, attack: 0.008, destination: out });
    tone(ctx, { type: "square", freq, start, duration: 0.11, peak: 0.19, attack: 0.008, destination: out });
  });
}

// --- Faah! -----------------------------------------------------------------

let faahFile: AudioBuffer | null = null;
let faahFileState: "unknown" | "loading" | "ready" | "missing" = "unknown";

/** Looks once for public/sounds/faah.mp3; the synth is used when it is absent. */
export function preloadFaahFile(): void {
  if (faahFileState !== "unknown") return;
  const ctx = getAudioContext();
  if (!ctx || typeof fetch === "undefined") {
    faahFileState = "missing";
    return;
  }
  faahFileState = "loading";
  // Build the synthesized voice now so the first alert plays without delay.
  window.setTimeout(() => {
    try {
      if (!faahFile) getFaahVoice(ctx);
    } catch {
      // Built on demand instead.
    }
  }, 0);
  fetch(FAAH_FILE_URL, { cache: "force-cache" })
    .then((response) => {
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || type.includes("text/html")) throw new Error("not found");
      return response.arrayBuffer();
    })
    .then((data) => ctx.decodeAudioData(data))
    .then((buffer) => {
      faahFile = buffer;
      faahFileState = "ready";
    })
    .catch(() => {
      faahFileState = "missing";
    });
}

function playFaah(ctx: AudioContext, out: AudioNode, t0: number): void {
  if (!faahFile) preloadFaahFile();
  const source = ctx.createBufferSource();
  source.buffer = faahFile ?? getFaahVoice(ctx);
  source.connect(out);
  source.start(t0);
}

let faahVoice: AudioBuffer | null = null;

function getFaahVoice(ctx: BaseAudioContext): AudioBuffer {
  if (faahVoice && faahVoice.sampleRate === ctx.sampleRate) return faahVoice;
  const data = synthesizeFaah(ctx.sampleRate);
  const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
  buffer.getChannelData(0).set(data);
  faahVoice = buffer;
  return buffer;
}

/** Small seeded PRNG so the voice sounds the same every time. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Sample-by-sample voice model of a shouted, drawn-out "FAAAAH":
 * a pressed glottal pulse train with jitter and shimmer, breathiness,
 * Klatt-style cascade formants for an open /a/, a lip "f" onset, yell grit
 * and a short room echo.
 */
function synthesizeFaah(sampleRate: number): Float32Array {
  const sr = sampleRate;
  const total = Math.floor(sr * 2.0);
  const dry = new Float32Array(total);
  const hiss = new Float32Array(total);
  const random = seededRandom(7);
  const noise = () => random() * 2 - 1;

  const voiceOn = 0.075;
  const voiceOff = 1.5;
  const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
  const lerp = (a: number, b: number, t: number) => a + (b - a) * clamp01(t);
  const smooth = (t: number) => {
    const x = clamp01(t);
    return x * x * (3 - 2 * x);
  };

  // Pitch: a sudden yell that jumps up, holds strained, then sags at the end.
  const pitchAt = (t: number) => {
    const v = t - voiceOn;
    if (v < 0.2) return lerp(235, 370, smooth(v / 0.2));
    if (v < 0.95) return lerp(370, 350, (v - 0.2) / 0.75);
    return 350 * Math.pow(205 / 350, smooth((v - 0.95) / (voiceOff - voiceOn - 0.95)));
  };

  // Loudness of the voice.
  const voiceAmp = (t: number) => {
    if (t < voiceOn) return 0;
    const v = t - voiceOn;
    const attack = smooth(v / 0.045);
    const swell = 1 + 0.12 * Math.sin(Math.PI * clamp01(v / 1.0));
    const release = 1 - smooth((t - (voiceOff - 0.38)) / 0.38);
    return attack * swell * release;
  };

  // Formants (Hz, bandwidth Hz) moving from the lip-closed "f" into a wide-open "aa".
  const formantsAt = (t: number): Array<[number, number]> => {
    const open = smooth((t - voiceOn) / 0.16);
    const close = smooth((t - (voiceOff - 0.3)) / 0.3);
    return [
      [lerp(420, 860, open) - 120 * close, 95],
      [lerp(1100, 1320, open) - 80 * close, 110],
      [2650, 170],
      [3500, 250],
      [4300, 320],
    ];
  };

  const resonators = Array.from({ length: 5 }, () => ({ y1: 0, y2: 0 }));
  let phase = 0;
  let jitter = 0;
  let shimmer = 1;
  let previousFlow = 0;
  let lowNoise = 0;
  let vibratoPhase = 0;

  for (let n = 0; n < total; n += 1) {
    const t = n / sr;
    let sample = 0;

    if (t >= voiceOn && t < voiceOff) {
      // Vibrato grows as the note is held.
      const vibDepth = 0.028 * smooth((t - voiceOn - 0.35) / 0.6);
      vibratoPhase += (2 * Math.PI * 5.6) / sr;
      const f0 = pitchAt(t) * (1 + vibDepth * Math.sin(vibratoPhase) + jitter);

      phase += f0 / sr;
      if (phase >= 1) {
        phase -= 1;
        // New glottal cycle: small random pitch and loudness wobble (jitter/shimmer).
        jitter = jitter * 0.6 + noise() * 0.012;
        shimmer = 1 + noise() * 0.07;
      }

      // Rosenberg glottal pulse, pressed (short open phase) like a shout.
      const tp = 0.32;
      const tn = 0.14;
      let flow = 0;
      if (phase < tp) flow = 0.5 * (1 - Math.cos((Math.PI * phase) / tp));
      else if (phase < tp + tn) flow = Math.cos((Math.PI * (phase - tp)) / (2 * tn));
      const derivative = (flow - previousFlow) * (sr / 220);
      previousFlow = flow;

      // Breath noise, louder while the vocal folds are open.
      const breath = noise() * (0.1 + 0.35 * flow);
      sample = (derivative * shimmer + breath * 0.25) * voiceAmp(t);
    } else {
      previousFlow = 0;
    }

    // Shape the source through the vocal tract.
    const formants = formantsAt(t);
    for (let i = 0; i < resonators.length; i += 1) {
      const [freq, bw] = formants[i];
      const r = resonators[i];
      const c = -Math.exp((-2 * Math.PI * bw) / sr);
      const b = 2 * Math.exp((-Math.PI * bw) / sr) * Math.cos((2 * Math.PI * freq) / sr);
      const a = 1 - b - c;
      const y = a * sample + b * r.y1 + c * r.y2;
      r.y2 = r.y1;
      r.y1 = y;
      sample = y;
    }

    // "F": hiss from the lips, high-passed, fading into the vowel.
    const fricAmp =
      smooth(t / 0.025) * (1 - smooth((t - 0.07) / 0.09)) +
      0.05 * voiceAmp(t);
    const white = noise();
    lowNoise = lowNoise * 0.55 + white * 0.45;
    hiss[n] = (white - lowNoise) * fricAmp;

    dry[n] = sample;
  }

  // Normalize, then add yell grit with soft saturation.
  let peak = 0;
  for (let n = 0; n < total; n += 1) peak = Math.max(peak, Math.abs(dry[n]));
  const pre = peak > 0 ? 1.6 / peak : 1;
  for (let n = 0; n < total; n += 1) dry[n] = Math.tanh(dry[n] * pre + hiss[n] * 0.5);

  // Short room echo (Schroeder reverb: parallel combs then all-passes).
  const wet = new Float32Array(total);
  const combs = [0.0297, 0.0371, 0.0411, 0.0437].map((seconds) => ({
    buffer: new Float32Array(Math.floor(seconds * sr)),
    index: 0,
  }));
  for (let n = 0; n < total; n += 1) {
    let sum = 0;
    for (const comb of combs) {
      const delayed = comb.buffer[comb.index];
      comb.buffer[comb.index] = dry[n] + delayed * 0.72;
      comb.index = (comb.index + 1) % comb.buffer.length;
      sum += delayed;
    }
    wet[n] = sum / combs.length;
  }
  for (const seconds of [0.005, 0.0017]) {
    const buffer = new Float32Array(Math.floor(seconds * sr));
    let index = 0;
    for (let n = 0; n < total; n += 1) {
      const delayed = buffer[index];
      const input = wet[n];
      const output = -0.7 * input + delayed;
      buffer[index] = input + 0.7 * output;
      index = (index + 1) % buffer.length;
      wet[n] = output;
    }
  }

  const mixed = new Float32Array(total);
  peak = 0;
  for (let n = 0; n < total; n += 1) {
    mixed[n] = dry[n] * 0.82 + wet[n] * 0.45;
    peak = Math.max(peak, Math.abs(mixed[n]));
  }
  const gain = peak > 0 ? 0.85 / peak : 1;
  // Short fade at the very end avoids a click.
  const fade = Math.floor(0.05 * sr);
  for (let n = 0; n < total; n += 1) {
    const tail = n > total - fade ? (total - n) / fade : 1;
    mixed[n] *= gain * tail;
  }
  return mixed;
}

// --- Soft chime ------------------------------------------------------------

function playChime(ctx: AudioContext, out: AudioNode, t0: number): void {
  const notes = [1318.5, 1046.5, 784];
  notes.forEach((freq, index) => {
    const start = t0 + index * 0.22;
    tone(ctx, { type: "sine", freq, start, duration: 1.3, peak: 0.45, attack: 0.005, destination: out });
    // Inharmonic overtone gives the bell its shimmer.
    tone(ctx, { type: "sine", freq: freq * 2.76, start, duration: 0.5, peak: 0.08, attack: 0.003, destination: out });
  });
}

// --- Sad trombone ----------------------------------------------------------

function playSadTrombone(ctx: AudioContext, out: AudioNode, t0: number): void {
  const notes = [
    { freq: 293.7, start: 0, duration: 0.36 },
    { freq: 277.2, start: 0.42, duration: 0.36 },
    { freq: 261.6, start: 0.84, duration: 0.36 },
    { freq: 246.9, start: 1.26, duration: 1.1 },
  ];

  notes.forEach(({ freq, start, duration }, index) => {
    const s = t0 + start;
    const last = index === notes.length - 1;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(freq * 1.03, s);
    osc.frequency.exponentialRampToValueAtTime(freq, s + 0.06);

    if (last) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = 6;
      depth.gain.setValueAtTime(0, s);
      depth.gain.linearRampToValueAtTime(9, s + 0.35);
      lfo.connect(depth);
      depth.connect(osc.frequency);
      lfo.start(s);
      lfo.stop(s + duration + 0.05);
    }

    // The "wah": a lowpass that opens then closes on every note.
    const wah = ctx.createBiquadFilter();
    wah.type = "lowpass";
    wah.Q.value = 6;
    wah.frequency.setValueAtTime(350, s);
    wah.frequency.exponentialRampToValueAtTime(1500, s + 0.12);
    wah.frequency.exponentialRampToValueAtTime(500, s + duration);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, s);
    env.gain.exponentialRampToValueAtTime(0.5, s + 0.04);
    env.gain.setValueAtTime(0.5, s + duration * 0.7);
    env.gain.exponentialRampToValueAtTime(0.0001, s + duration);

    osc.connect(wah);
    wah.connect(env);
    env.connect(out);
    osc.start(s);
    osc.stop(s + duration + 0.05);
  });
}

// --- Siren -----------------------------------------------------------------

function playSiren(ctx: AudioContext, out: AudioNode, t0: number): void {
  const duration = 1.4;
  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  for (let i = 0; i < 2; i += 1) {
    const s = t0 + i * 0.7;
    osc.frequency.setValueAtTime(520, s);
    osc.frequency.exponentialRampToValueAtTime(1250, s + 0.45);
    osc.frequency.exponentialRampToValueAtTime(700, s + 0.68);
  }
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 2600;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(0.32, t0 + 0.03);
  env.gain.setValueAtTime(0.32, t0 + duration - 0.12);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(filter);
  filter.connect(env);
  env.connect(out);
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}

// --- Boing -----------------------------------------------------------------

function playBoing(ctx: AudioContext, out: AudioNode, t0: number): void {
  const duration = 0.9;
  const osc = ctx.createOscillator();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(110, t0);
  osc.frequency.exponentialRampToValueAtTime(440, t0 + 0.12);
  osc.frequency.exponentialRampToValueAtTime(330, t0 + duration);

  // Fast wobble that settles, like a spring.
  const wobble = ctx.createOscillator();
  wobble.frequency.setValueAtTime(22, t0);
  wobble.frequency.linearRampToValueAtTime(12, t0 + duration);
  const wobbleDepth = ctx.createGain();
  wobbleDepth.gain.setValueAtTime(90, t0 + 0.1);
  wobbleDepth.gain.exponentialRampToValueAtTime(4, t0 + duration);
  wobble.connect(wobbleDepth);
  wobbleDepth.connect(osc.frequency);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(0.6, t0 + 0.02);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(env);
  env.connect(out);
  osc.start(t0);
  wobble.start(t0);
  osc.stop(t0 + duration + 0.05);
  wobble.stop(t0 + duration + 0.05);
}

// --- Arcade power-down -----------------------------------------------------

function playArcade(ctx: AudioContext, out: AudioNode, t0: number): void {
  const notes = [987.8, 784, 659.3, 523.3, 392];
  notes.forEach((freq, index) => {
    tone(ctx, {
      type: "square",
      freq,
      start: t0 + index * 0.09,
      duration: 0.085,
      peak: 0.3,
      attack: 0.003,
      destination: out,
    });
  });
  tone(ctx, {
    type: "square",
    freq: 196,
    endFreq: 98,
    start: t0 + notes.length * 0.09 + 0.05,
    duration: 0.45,
    peak: 0.34,
    attack: 0.003,
    destination: out,
  });
}
