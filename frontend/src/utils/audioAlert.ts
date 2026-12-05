/**
 * Slump alert helpers. The sounds themselves live in `./alertSounds`, which
 * shares one AudioContext across the app.
 */
import { getAudioContext, playAlertSound, playSavedAlertSound } from "./alertSounds";

/** Soft warning tone (non-critical). Volume 0–1. */
export function playWarningAlert(volume = 0.7): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const level = Math.max(0, Math.min(1, volume));
  if (level === 0) return;

  const play = () => {
    const peak = Math.max(0.0002, level * 0.16);
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(740, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
  };

  if (ctx.state === "running") play();
  else ctx.resume().then(play, () => undefined);
}

/** Critical slump alert: plays the sound chosen in Settings (default: critical beep). */
export function playCriticalSlumpAlert(volume = 1): void {
  playSavedAlertSound(volume);
}

/** Settings “Test Critical Alert” trigger: always the original dual-tone beep. */
export function playTestCriticalAlert(volume = 1): void {
  playAlertSound("classic", volume);
}
