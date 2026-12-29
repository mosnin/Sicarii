/**
 * The person's Sounds preference: whether Jiggicons play their sound on the
 * moments that earn one (send, approve, copy, confirm a delete, run the
 * agent). Off by default. Kept in this browser next to the theme and the
 * sidebar state, and applied to the runtime through setVolume, so off is
 * silent everywhere at once.
 */
import { playSound, setVolume, type JiggiconData } from "jiggicons";
import type { JiggiconComponent } from "jiggicons-react";

export const SOUNDS_KEY = "scalar-sounds";
const CHANGED = "scalar-sounds-change";

/** True when the person enabled sounds in this browser. */
export function soundsOn(): boolean {
  try {
    return localStorage.getItem(SOUNDS_KEY) === "on";
  } catch {
    return false;
  }
}

/** Applies the stored preference to the runtime. */
export function applySounds(on: boolean = soundsOn()): void {
  setVolume(on ? 0.28 : 0);
}

/** Saves the preference and applies it at once. */
export function setSounds(on: boolean): void {
  try {
    localStorage.setItem(SOUNDS_KEY, on ? "on" : "off");
  } catch {
    // Storage is blocked: the choice still holds for this page.
  }
  applySounds(on);
  window.dispatchEvent(new Event(CHANGED));
}

/** Calls back when the preference changes here or in another tab. */
export function subscribeSounds(callback: () => void): () => void {
  window.addEventListener(CHANGED, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGED, callback);
    window.removeEventListener("storage", callback);
  };
}

/**
 * Plays an icon's sound once, for a moment the person caused: a send, an
 * approval, a copy, a confirmed delete, a run of the agent. The icon's motion
 * stays on its own trigger; this is only the sound, and it is silent when the
 * person turned Sounds off (setVolume(0)). Keyless controls use free cues.
 */
let lastPlayed = -Infinity;
export function playIconSound(icon: JiggiconComponent): void {
  if (typeof window === "undefined" || !soundsOn() || window.matchMedia("(prefers-reduced-motion: reduce)").matches || performance.now() - lastPlayed < 1000) return;
  const data = (icon as { icon?: JiggiconData }).icon;
  if (!data) return;
  lastPlayed = performance.now();
  void playSound(data).catch(() => {});
}
