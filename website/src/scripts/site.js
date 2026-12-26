const root = document.documentElement;
const menu = document.querySelector("#menu");
const summary = menu.querySelector("summary");
const buttons = [
  document.querySelector("#theme"),
  document.querySelector("#color"),
];
function nameTheme() {
  buttons.forEach((button) => {
    button.textContent = root.classList.contains("dark")
      ? "Light mode"
      : "Dark mode";
  });
}
nameTheme();
for (const button of buttons)
  button.onclick = () => {
    const dark = root.classList.toggle("dark");
    try {
      localStorage.setItem("theme", dark ? "dark" : "light");
    } catch {}
    nameTheme();
  };
document.addEventListener("click", (e) => {
  if (!menu.contains(e.target) || e.target.closest("a")) menu.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menu.open) {
    menu.open = false;
    summary.focus();
  }
});
menu.addEventListener("focusout", (e) => {
  if (e.relatedTarget && !menu.contains(e.relatedTarget)) menu.open = false;
});
const selectors = document.querySelectorAll(".selectors button");
selectors.forEach((button) => {
  button.onclick = () => {
    for (const el of selectors) {
      el.setAttribute("aria-pressed", String(el === button));
      document.getElementById(el.getAttribute("aria-controls")).hidden =
        el !== button;
    }
  };
});

// The hinge, screen, deck and light share the same scroll position.
const reduce = matchMedia(
  "(prefers-reduced-motion: reduce), (max-height: 599px)",
);
const scenes = [...document.querySelectorAll(".scene")].map((section) => {
  const canvas = section.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const stage = section.querySelector(".stage");
  const copy = section.querySelector(".headline");
  let last = -Infinity;
  let previous = -1;
  const clamp = (n) => Math.min(1, Math.max(0, n));
  return (t, reset) => {
    const rect = section.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return false;
    const closing = section.classList.contains("closing");
    const distance = Math.max(1, rect.height - stage.clientHeight);
    const progress = clamp(-rect.top / distance);
    const x = reduce.matches
      ? 0
      : clamp((closing ? 1 - progress : progress) * 1.18);
    const p = x * x * (3 - 2 * x);
    if (p !== previous) {
      previous = p;
      stage.style.setProperty("--open", String(p));
      const hidden = p > 0.42;
      copy.inert = hidden;
      copy.style.visibility = hidden ? "hidden" : "";
    }
    if (!ctx || (!reset && t - last < 67)) return true;
    last = t;
    const w = stage.clientWidth,
      h = stage.clientHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.font = "11px monospace";
    const phase = reduce.matches ? 0 : t * 0.0005;
    const ramp = " .·:+=*≡#%@";
    const colors = ["#5AB0E8", "#5B8DEF", "#7C77F0", "#A78BFA"];
    for (let col = 0; col < w; col += 12) {
      const u = col / w - 0.5;
      const crest =
        h *
        (0.87 -
          0.45 * Math.abs(u) +
          0.036 * Math.sin(15 * u + phase) -
          0.13 * p);
      ctx.fillStyle =
        colors[Math.floor(3.9 * Math.abs(Math.sin(u * 3 + phase * 0.2)))];
      for (let j = -13; j <= 12; j++) {
        const value = Math.sin(13 * u + phase + 0.18 * j) * 0.5 + 0.5;
        ctx.globalAlpha = 0.42 * (1 - Math.abs(j) / 14) ** 2;
        ctx.fillText(ramp[Math.floor(value * 10)], col, crest + j * 12);
      }
    }
    return true;
  };
});
if (scenes.length) {
  let frame = 0;
  function animate(t) {
    frame = 0;
    let visible = false;
    for (const update of scenes) visible = update(t, reduce.matches) || visible;
    if (visible && !reduce.matches && !document.hidden) schedule();
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(animate);
  }
  for (const event of ["resize", "scroll", "pageshow"])
    addEventListener(event, schedule, { passive: true });
  document.addEventListener("visibilitychange", schedule);
  reduce.addEventListener("change", schedule);
  root.classList.add("enhanced");
  schedule();
}
