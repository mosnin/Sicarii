/**
 * Admetos motion kit: transition controllers (Scalar's subset).
 *
 * Framework-free orchestration for the transitions in src/app/transitions.css,
 * ported from the Transitions.dev snippets (https://transitions.dev, free
 * tier, by Jakub Antalik; licence in the Admetos motion kit) with the kit's
 * fixes: every controller reads its timing from the CSS variables (so the
 * token block in globals.css retimes it), honours prefers-reduced-motion,
 * never holds input hostage, and returns `destroy()` so React effects can
 * clean up. Used inside Scalar only; never publish this file as a library.
 *
 * Scalar places: success check, error shake, input clear, sliding tabs and
 * banner stacking. Icon swap is pure CSS (data-state on the slot).
 */

/* ------------------------------------------------------------------ */
/* shared                                                              */
/* ------------------------------------------------------------------ */

export type Controller = { destroy(): void };

/** True when the person asked the OS for less motion. Read at call time. */
export function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const timeCache = new Map<string, number>();

/**
 * A CSS time variable in ms: "250ms", "0.25s", or an expression such as
 * calc(var(--ui-motion-scale) * 250ms). A custom property's computed value
 * keeps calc() unevaluated, so an expression is resolved once by letting the
 * browser compute it as a transition-duration.
 */
export function readMs(name: string, fallback: number, el: Element = document.documentElement): number {
  const raw = getComputedStyle(el).getPropertyValue(name).trim();
  if (!raw) return fallback;
  const plain = raw.match(/^(-?[\d.]+)(ms|s)$/);
  if (plain) return parseFloat(plain[1]) * (plain[2] === "s" ? 1000 : 1);
  let ms = timeCache.get(raw);
  if (ms === undefined) {
    const probe = document.createElement("i");
    probe.style.transitionDuration = raw;
    if (!probe.style.transitionDuration) return fallback; // not a time at all
    probe.style.display = "none";
    document.documentElement.appendChild(probe);
    ms = parseFloat(getComputedStyle(probe).transitionDuration) * 1000; // always seconds
    probe.remove();
    if (!Number.isFinite(ms)) return fallback;
    timeCache.set(raw, ms);
  }
  return ms;
}

/** A unitless or px CSS variable as a number. */
export function readNum(name: string, fallback: number, el: Element = document.documentElement): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(v) ? v : fallback;
}

function readStr(name: string, fallback: string, el: Element = document.documentElement): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

/** Restart a CSS animation: remove, force a reflow, add. */
function replay(el: Element, cls: string) {
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
}

let probe: CanvasRenderingContext2D | null = null;
/** Any CSS colour (oklch, lab, color-mix, rgb) as sRGB 0..255, by painting
 *  one pixel: products use oklch tokens, which a regex cannot read. */
function toRgb(color: string): [number, number, number] {
  probe ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 })
    .getContext("2d", { willReadFrequently: true });
  if (!probe) return [0, 0, 0];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}

/** Relative luminance of a computed colour (0 dark .. 1 light). */
function luminance(color: string): number {
  const [r, g, b] = toRgb(color).map((n) => {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/* ------------------------------------------------------------------ */
/* success-check                                                       */
/* ------------------------------------------------------------------ */

/** Play the success check. Resolves when the draw has finished. */
export function playSuccessCheck(wrap: HTMLElement): Promise<void> {
  const path = wrap.querySelector<SVGPathElement>("svg path");
  if (path && !wrap.style.getPropertyValue("--check-len")) {
    // Measure once: the upstream hardcodes 20, which over- or under-draws.
    wrap.style.setProperty("--check-len", String(Math.ceil(path.getTotalLength()) + 1));
  }
  wrap.setAttribute("data-state", "out");
  void wrap.offsetWidth;
  wrap.setAttribute("data-state", "in");
  if (reducedMotion()) return Promise.resolve();
  const total = Math.max(
    readMs("--check-opacity-dur", 500, wrap),
    readMs("--check-path-dur", 500, wrap) + readMs("--check-path-delay", 80, wrap),
  );
  return new Promise((r) => setTimeout(r, total));
}


/* ------------------------------------------------------------------ */
/* error-state-shake                                                   */
/* ------------------------------------------------------------------ */

const revertTimers = new WeakMap<HTMLElement, number>();

/**
 * Show the error on a `.t-input-wrap`: border, message, one shake, then an
 * automatic revert after --revert-hold. Typing clears it at once.
 * `input` is the element carrying `.t-input` (the field or its frame).
 * Pass `hold: Infinity` for an error that must stay until it is fixed.
 */
export function shakeError(wrap: HTMLElement, opts: { input?: HTMLElement; hold?: number } = {}): Controller {
  const input = opts.input ?? wrap.querySelector<HTMLElement>(".t-input")!;
  const field = wrap.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  wrap.classList.add("is-error");
  input.classList.add("is-error");
  field?.setAttribute("aria-invalid", "true");

  const shakeMs = readMs("--shake-dur-a", 80) * 2 + readMs("--shake-dur-b", 60) * 2;
  replay(input, "is-shaking");
  const shakeTimer = window.setTimeout(() => input.classList.remove("is-shaking"), shakeMs + 20);

  const clear = () => {
    const t = revertTimers.get(wrap);
    if (t) clearTimeout(t);
    revertTimers.delete(wrap);
    wrap.classList.remove("is-error");
    input.classList.remove("is-error");
    field?.removeAttribute("aria-invalid");
    field?.removeEventListener("input", clear);
  };
  const prev = revertTimers.get(wrap);
  if (prev) clearTimeout(prev);
  const hold = opts.hold ?? readMs("--revert-hold", 3000);
  if (Number.isFinite(hold)) revertTimers.set(wrap, window.setTimeout(clear, shakeMs + hold));
  field?.addEventListener("input", clear, { once: true });
  return {
    destroy() {
      clearTimeout(shakeTimer);
      clear();
    },
  };
}

/* ------------------------------------------------------------------ */
/* input-clear-dissolve                                                */
/* ------------------------------------------------------------------ */

function cubicBezier(css: string): (t: number) => number {
  const m = css.match(/cubic-bezier\s*\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/i);
  if (!m) return (t) => t;
  const [x1, y1, x2, y2] = [m[1], m[2], m[3], m[4]].map(parseFloat);
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sX = (s: number) => ((ax * s + bx) * s + cx) * s;
  const sY = (s: number) => ((ay * s + by) * s + cy) * s;
  const dX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const dx = sX(s) - t;
      if (Math.abs(dx) < 1e-6) break;
      const d = dX(s);
      if (d === 0) break;
      s -= dx / d;
    }
    return sY(s);
  };
}

let measureCtx: CanvasRenderingContext2D | null = null;

/**
 * Wire a `.t-clear` field:
 *   <div class="t-clear"><input …><div class="t-clear-mirror"></div>
 *   <div class="t-clear-placeholder">…</div><div class="t-clear-glow"></div>
 *   <button class="t-clear-btn" aria-label="Clear search">…</button></div>
 * The button (or `clear()`) dissolves the text. Typing during the dissolve
 * ends it at once, so the field never swallows a keystroke.
 */
export function inputClear(wrap: HTMLElement, opts: { onCleared?: () => void } = {}): Controller & { clear(): void } {
  const input = wrap.querySelector<HTMLInputElement>("input")!;
  const mirror = wrap.querySelector<HTMLElement>(".t-clear-mirror")!;
  const ph = wrap.querySelector<HTMLElement>(".t-clear-placeholder")!;
  const glow = wrap.querySelector<HTMLElement>(".t-clear-glow")!;
  const btn = wrap.querySelector<HTMLElement>(".t-clear-btn");
  let raf = 0;
  let clearing = false;
  let refocus = false;
  let silent = false; // our own "input" event must not end our own clear

  // The mirror and placeholder copy sit where the input draws its text.
  const align = () => {
    const cs = getComputedStyle(input);
    for (const el of [mirror, ph]) {
      el.style.paddingLeft = `${input.offsetLeft + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth)}px`;
      el.style.font = cs.font;
      el.style.letterSpacing = cs.letterSpacing;
    }
  };
  const sync = () => {
    if (clearing && !silent) finish(); // a keystroke mid-clear ends the clear
    const has = input.value.length > 0;
    wrap.classList.toggle("has-value", has);
    if (has) mirror.textContent = input.value.replace(/ /g, " ");
  };
  const finish = () => {
    cancelAnimationFrame(raf);
    wrap.classList.remove("is-clearing");
    mirror.style.transform = mirror.style.opacity = mirror.style.filter = "";
    ph.style.transform = ph.style.opacity = ph.style.filter = "";
    mirror.textContent = input.value.replace(/ /g, " ");
    glow.style.opacity = "0";
    glow.style.background = "";
    clearing = false;
    if (refocus) input.focus({ preventScroll: true });
    refocus = false;
  };

  const layers = (text: string, ink: string) => {
    const cs = getComputedStyle(input);
    measureCtx ??= document.createElement("canvas").getContext("2d");
    const ctx = measureCtx!;
    ctx.font = cs.font;
    const w = wrap.clientWidth || 280;
    const left = input.offsetLeft + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
    const spread = readNum("--glow-spread", 1.5);
    const rgb = toRgb(ink).join(",");
    const out: string[] = [];
    let x = 0;
    for (const seg of text.split(/(\s+)/)) {
      const sw = ctx.measureText(seg).width;
      if (seg.trim()) {
        const cx = left + x + sw / 2;
        const hw = Math.max(sw * 0.45, 8) * spread;
        for (const l of [
          { dx: 0, rw: hw * 0.8, rh: 7, a: 0.22 },
          { dx: hw * 0.45, rw: hw * 0.55, rh: 8, a: 0.18 },
          { dx: -hw * 0.4, rw: hw * 0.65, rh: 6, a: 0.16 },
          { dx: hw * 0.15, rw: hw * 0.9, rh: 5, a: 0.14 },
        ]) {
          const lx = (((cx + l.dx) / w) * 100).toFixed(2);
          out.push(`radial-gradient(ellipse ${Math.max(l.rw, 2).toFixed(1)}px ${l.rh}px at ${lx}% 100%, rgba(${rgb},${l.a}), transparent)`);
        }
      }
      x += sw;
    }
    return out.join(", ");
  };

  const clear = () => {
    if (clearing || !input.value) return;
    refocus = document.activeElement === input || document.activeElement === btn;
    if (reducedMotion()) {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      wrap.classList.remove("has-value");
      mirror.textContent = "";
      opts.onCleared?.();
      input.focus({ preventScroll: true });
      return;
    }
    clearing = true;
    align();
    mirror.textContent = input.value.replace(/ /g, " ");
    // The streak is drawn in the field's own ink: dark ink multiplies,
    // light ink (a dark theme) screens.
    const ink = getComputedStyle(input).color;
    const light = luminance(ink) > 0.5;
    glow.style.mixBlendMode = light ? "screen" : "multiply";
    const peakAt = readNum("--glow-peak-at", 0.15);
    const opacity = light ? Math.max(readNum("--glow-opacity", 0.42), 0.85) : readNum("--glow-opacity", 0.42);
    const total = readMs("--clear-dur", 1000);
    const outDur = readMs("--clear-out-dur", 400);
    const inDur = readMs("--clear-in-dur", 400);
    const outFly = readNum("--clear-out-fly", 12);
    const inFly = readNum("--clear-in-fly", 12);
    const blur = readNum("--clear-blur", 2);
    const glowDelay = readMs("--glow-delay", 50);
    const eOut = cubicBezier(readStr("--clear-out-ease", "cubic-bezier(0.22, 1, 0.36, 1)"));
    const eIn = cubicBezier(readStr("--clear-in-ease", "cubic-bezier(0.22, 1, 0.36, 1)"));
    glow.style.background = layers(mirror.textContent, ink);
    glow.style.opacity = "0";

    input.value = "";
    silent = true;
    input.dispatchEvent(new Event("input", { bubbles: true })); // the app hears the clear at once
    silent = false;
    wrap.classList.remove("has-value");
    wrap.classList.add("is-clearing");
    ph.style.transform = `translateY(-${inFly}px)`;
    ph.style.opacity = "0.9";
    ph.style.filter = `blur(${blur}px)`;
    opts.onCleared?.();

    const start = performance.now();
    const tick = (now: number) => {
      const t = now - start;
      const e = eOut(Math.min(1, t / outDur));
      mirror.style.transform = `translateY(${(e * outFly).toFixed(1)}px)`;
      mirror.style.opacity = (1 - e).toFixed(3);
      mirror.style.filter = `blur(${(e * blur).toFixed(1)}px)`;
      const pe = eIn(Math.min(1, t / inDur));
      ph.style.transform = `translateY(${(-inFly + pe * inFly).toFixed(1)}px)`;
      ph.style.opacity = (0.9 + pe * 0.1).toFixed(3);
      ph.style.filter = `blur(${(blur - pe * blur).toFixed(1)}px)`;
      let g = 0;
      if (t > glowDelay) {
        const gp = Math.min(1, (t - glowDelay) / Math.max(1, total - glowDelay));
        g = gp < peakAt ? gp / peakAt : 1 - (gp - peakAt) / (1 - peakAt);
      }
      glow.style.opacity = (g * opacity).toFixed(3);
      if (t < total) raf = requestAnimationFrame(tick);
      else finish();
    };
    raf = requestAnimationFrame(tick);
    if (refocus) input.focus({ preventScroll: true });
  };

  const keepFocus = (e: Event) => {
    if (document.activeElement === input) e.preventDefault();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && input.value) {
      e.preventDefault();
      clear();
    }
  };
  input.addEventListener("input", sync);
  input.addEventListener("keydown", onKey);
  btn?.addEventListener("pointerdown", keepFocus);
  btn?.addEventListener("click", clear);
  align();
  sync();
  return {
    clear,
    destroy() {
      cancelAnimationFrame(raf);
      input.removeEventListener("input", sync);
      input.removeEventListener("keydown", onKey);
      btn?.removeEventListener("pointerdown", keepFocus);
      btn?.removeEventListener("click", clear);
    },
  };
}

/* ------------------------------------------------------------------ */
/* tabs-sliding                                                        */
/* ------------------------------------------------------------------ */

/**
 * A `.t-tabs` bar with a `.t-tabs-pill` and `.t-tab` buttons (role="tab").
 * Arrow keys, Home and End move the selection (automatic activation).
 */
export function slidingTabs(bar: HTMLElement, opts: { onChange?: (index: number) => void } = {}): Controller & { select(i: number): void } {
  const pill = bar.querySelector<HTMLElement>(".t-tabs-pill")!;
  const tabs = () => Array.from(bar.querySelectorAll<HTMLElement>(".t-tab"));
  const active = () => tabs().find((t) => t.getAttribute("aria-selected") === "true") ?? tabs()[0];
  const place = (tab: HTMLElement, animate: boolean) => {
    if (!animate) {
      pill.style.transition = "none";
      pill.style.transform = `translateX(${tab.offsetLeft}px)`;
      pill.style.width = `${tab.offsetWidth}px`;
      void pill.offsetWidth;
      pill.style.transition = "";
    } else {
      pill.style.transform = `translateX(${tab.offsetLeft}px)`;
      pill.style.width = `${tab.offsetWidth}px`;
    }
  };
  const select = (i: number, focus = false) => {
    const list = tabs();
    const tab = list[(i + list.length) % list.length];
    list.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
    });
    place(tab, true);
    if (focus) tab.focus();
    opts.onChange?.(list.indexOf(tab));
  };
  const click = (e: MouseEvent) => {
    const tab = (e.target as Element).closest<HTMLElement>(".t-tab");
    if (tab) select(tabs().indexOf(tab));
  };
  const key = (e: KeyboardEvent) => {
    const i = tabs().indexOf(active());
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs().length - 1 : null;
    if (to == null) return;
    e.preventDefault();
    select(to, true);
  };
  bar.addEventListener("click", click);
  bar.addEventListener("keydown", key);
  tabs().forEach((t) => (t.tabIndex = t === active() ? 0 : -1));
  // First paint and every resize (including late web fonts) place without a transition.
  const ro = new ResizeObserver(() => place(active(), false));
  ro.observe(bar);
  requestAnimationFrame(() => place(active(), false));
  return {
    select: (i) => select(i),
    destroy() {
      ro.disconnect();
      bar.removeEventListener("click", click);
      bar.removeEventListener("keydown", key);
    },
  };
}

/* ------------------------------------------------------------------ */
/* banner-stacking                                                     */
/* ------------------------------------------------------------------ */

/**
 * A `.t-stack` of persistent banners, newest in front, three deep. Pointer
 * over the stack (or keyboard focus inside it) spreads it into a list.
 */
export function bannerStack(stack: HTMLElement): Controller & { add(banner: HTMLElement): void; remove(banner: HTMLElement): void } {
  let banners: HTMLElement[] = Array.from(stack.querySelectorAll<HTMLElement>(".t-stack-banner")).reverse();
  const depthAll = () => {
    banners.forEach((b, i) => {
      if (i > 2) {
        if (!b.classList.contains("is-leaving")) {
          b.classList.add("is-leaving");
          window.setTimeout(() => b.remove(), readMs("--stack-close", 250) + 60);
        }
      } else b.setAttribute("data-depth", String(i));
      b.inert = i > 2;
    });
    banners = banners.filter((b, i) => i <= 2 || !b.classList.contains("is-leaving"));
    banners = banners.slice(0, 3);
    syncHeight();
  };
  // The stack is absolutely positioned inside; give it the front banner's height.
  const syncHeight = () => {
    const front = banners[0];
    stack.style.minHeight = front ? `${front.offsetHeight}px` : "";
  };
  const spreadHeight = () => (stack.offsetHeight + readNum("--stack-spread-gap", 8)) * 2;
  const within = (e: PointerEvent, above: number) => {
    const r = stack.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY <= r.bottom && e.clientY >= r.top - above;
  };
  const host = stack.parentElement ?? stack;
  const move = (e: PointerEvent) => {
    if (stack.classList.contains("is-spread")) {
      if (!within(e, spreadHeight()) && !stack.contains(document.activeElement)) stack.classList.remove("is-spread");
    } else if (within(e, 0)) stack.classList.add("is-spread");
  };
  const leave = () => {
    if (!stack.contains(document.activeElement)) stack.classList.remove("is-spread");
  };
  const focusIn = () => stack.classList.add("is-spread");
  const focusOut = (e: FocusEvent) => {
    if (!stack.contains(e.relatedTarget as Node)) stack.classList.remove("is-spread");
  };
  host.addEventListener("pointermove", move);
  host.addEventListener("pointerleave", leave);
  stack.addEventListener("focusin", focusIn);
  stack.addEventListener("focusout", focusOut);
  depthAll();
  return {
    add(el) {
      el.classList.add("t-stack-banner", "is-enter");
      el.setAttribute("data-depth", "0");
      banners.unshift(el);
      stack.appendChild(el);
      depthAll();
      // Flush the pre-open state, then release it in the same task (a rAF hop
      // is skipped when the frame clock is throttled).
      void el.offsetWidth;
      el.classList.remove("is-enter");
    },
    remove(el) {
      const idx = banners.indexOf(el);
      if (idx < 0) return;
      banners.splice(idx, 1);
      el.classList.add("is-leaving");
      el.inert = true;
      window.setTimeout(() => el.remove(), reducedMotion() ? 0 : readMs("--stack-close", 250) + 60);
      depthAll();
    },
    destroy() {
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      stack.removeEventListener("focusin", focusIn);
      stack.removeEventListener("focusout", focusOut);
    },
  };
}
