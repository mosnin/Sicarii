import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { playSound, setVolume } from "jiggicons";
import * as icons from "@/components/jiggicons";
import { applySounds, playIconSound, setSounds, soundsOn } from "@/lib/sounds";

vi.mock("jiggicons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("jiggicons")>()),
  playSound: vi.fn(async () => {}),
  setVolume: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it("renders working controls and legible checkbox states with or without a private build license", () => {
  const controls = [
    icons.Checkmark,
    icons.Subtract,
    icons.Dismiss,
    icons.Add,
    icons.Delete,
    icons.Edit,
    icons.Pause,
    icons.Send,
  ];
  const rendered = controls.map((icon) =>
    renderToStaticMarkup(createElement(icon, { animate: "none", size: 16 })),
  );
  for (const html of rendered) {
    expect(html).not.toContain(
      'rx="3.25" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.35"',
    );
    expect(html).toContain('aria-hidden="true"');
    expect(html).toMatch(/data-(?:jiggicon|control-text)/);
  }
  expect(new Set(rendered).size).toBe(controls.length);
  for (const action of [icons.Checkmark, icons.Copy, icons.Delete, icons.Briefcase, icons.Agents])
    expect(action.icon.motion.sound).toBeDefined();
});

it("keeps feedback off by default, respects reduced motion and suppresses repeated cues across actions", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  };
  let reduced = false;
  vi.stubGlobal("window", { matchMedia: () => ({ matches: reduced }), dispatchEvent: () => true });
  vi.stubGlobal("localStorage", storage);
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  expect(soundsOn()).toBe(false);
  applySounds();
  expect(setVolume).toHaveBeenLastCalledWith(0);
  playIconSound(icons.Copy);
  setSounds(true);
  expect(soundsOn()).toBe(true);
  expect(setVolume).toHaveBeenLastCalledWith(0.28);
  reduced = true;
  playIconSound(icons.Copy);
  expect(playSound).not.toHaveBeenCalled();
  reduced = false;
  playIconSound(icons.Copy);
  clock.mockReturnValue(1999);
  playIconSound(icons.Delete);
  expect(playSound).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(2000);
  playIconSound(icons.Checkmark);
  expect(playSound).toHaveBeenCalledTimes(2);
  setSounds(false);
  clock.mockReturnValue(5000);
  playIconSound(icons.Send);
  expect(playSound).toHaveBeenCalledTimes(2);
  expect(setVolume).toHaveBeenLastCalledWith(0);
});
