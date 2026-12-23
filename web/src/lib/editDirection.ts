export const looks = ["Smooth close-ups", "Quick punch-ins", "Wide reveals"] as const;
export interface Direction {
  title: string;
  intent: string;
  scenes: SceneDirection[];
  images: number;
  speakerImages?: number;
  order?: number[];
  orderReason?: string;
  upright?: boolean;
  backgrounds?: Record<string, string>;
  openingPhoto?: {
    scene: string;
    asset: string;
    recreated: boolean;
  };
}
export interface SceneDirection {
  reason: string;
  x: number;
  close: boolean;
  moves: {
    t: number;
    x: number;
    ease: "smooth" | "jump";
  }[];
  caption: [number, number];
  focus: [number, number];
  zoom: number;
  warmth: number;
  light: number;
  tilt: number;
  size?: number;
}
export function readDirection(raw: string, durations: number[], images: number): Direction {
  const value = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  const invalid = (): never => {
    throw Error("Incomplete editing direction");
  };
  const phrase = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : invalid());
  const number = (v: unknown, low: number, high: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : invalid();
  if (!Array.isArray(value.scenes) || value.scenes.length !== durations.length) invalid();
  const scenes = durations.map((duration, i): SceneDirection => {
    const s = value.scenes[i];
    if (s?.scene !== i + 1 || typeof s.close !== "boolean" || !Array.isArray(s.moves) || s.moves.length > 60) invalid();
    const moves = s.moves
      .map((m: { t: number; x: number; ease: string }) => ({
        t: number(m.t, 0, duration),
        x: number(m.x, 0.15, 0.75),
        ease: m.ease === "jump" || m.ease === "smooth" ? m.ease : invalid(),
      }))
      .sort(
        (
          a: {
            t: number;
          },
          b: {
            t: number;
          },
        ) => a.t - b.t,
      );
    return {
      reason: phrase(s.reason, 300),
      x: number(s.x, 0.15, 0.75),
      close: s.close,
      moves,
      caption: [number(s.caption?.[0], 0.25, 0.65), number(s.caption?.[1], 0.18, 0.78)],
      focus: [number(s.focus?.[0], 0, 1), number(s.focus?.[1], 0, 1)],
      zoom: number(s.zoom, 1, 1.35),
      warmth: number(s.warmth, -1, 1),
      light: number(s.light, -1, 1),
      size: s.size == null ? undefined : number(s.size, 0.48, 0.68),
      tilt: number(s.tilt, -10, 10),
    };
  });
  const order = value.order ?? durations.map((_, i) => i + 1);
  if (
    !Array.isArray(order) ||
    order.length !== durations.length ||
    new Set(order).size !== order.length ||
    order.some((n: number) => !Number.isInteger(n) || n < 1 || n > durations.length) ||
    order[0] !== 1 ||
    order.at(-1) !== durations.length
  )
    invalid();
  return {
    order,
    orderReason: value.orderReason ? phrase(value.orderReason, 360) : undefined,
    upright: value.upright === true,
    title: phrase(value.title, 54),
    intent: phrase(value.intent, 320),
    scenes,
    images,
  };
}
