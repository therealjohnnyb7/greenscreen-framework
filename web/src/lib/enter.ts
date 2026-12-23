export type Enter = "none" | "zoom" | "whip" | "shake" | "flash" | "blur" | "glitch";
export const ENTERS: Enter[] = ["none", "zoom", "whip", "shake", "flash", "blur", "glitch"];
export const ENTER_DUR: Record<Exclude<Enter, "none">, number> = {
  zoom: 0.3,
  whip: 0.25,
  shake: 0.4,
  flash: 0.25,
  blur: 0.35,
  glitch: 0.23,
};
export const ENTER_LABEL: Record<Enter, string> = {
  none: "None",
  zoom: "Zoom punch",
  whip: "Whip",
  shake: "Shake",
  flash: "Flash",
  blur: "Blur in",
  glitch: "Glitch",
};
export const whipDir = (id: string) => ([...id].reduce((a, c) => a + c.charCodeAt(0), 0) % 2 ? -1 : 1);
export function enterTransform(enter: Enter, id: string, t: number, W: number, H: number) {
  const none = { s: 1, dx: 0, dy: 0 };
  if (enter === "none" || enter === "flash" || enter === "blur" || enter === "glitch") return none;
  const p = Math.max(0, 1 - t / ENTER_DUR[enter]);
  if (p <= 0) return none;
  if (enter === "zoom") return { s: 1 + 0.15 * p * p, dx: 0, dy: 0 };
  if (enter === "whip") {
    const s = 1 + 0.2 * p;
    return { s, dx: (whipDir(id) * p * ((s - 1) * W)) / 2, dy: 0 };
  }
  const s = 1 + 0.05 * p;
  return {
    s,
    dx: -0.9 * (((s - 1) * W) / 2) * Math.sin(t * 90) * p,
    dy: -0.9 * (((s - 1) * H) / 2) * Math.cos(t * 77) * p,
  };
}
export function enterAmount(enter: Enter, t: number) {
  if (enter === "none") return 0;
  if (enter === "glitch") return (t >= 0 && t <= 0.1) || (t >= 0.17 && t <= 0.23) ? 1 : 0;
  return Math.max(0, 1 - t / ENTER_DUR[enter]);
}
