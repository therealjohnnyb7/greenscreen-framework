import type { Asset } from "./asset";
import { FORMATS, type Style, wrapRows } from "./spec";
import { REDZONE, textCap, poseAt, motionAt } from "./geometry";
import type { Cut } from "./variations";
import { cardOf, frameOf, layoutAt, layoutOf, zoomAt } from "./framed";
export function fitLayout(
  cut: Cut,
  assets: Map<string, Asset>,
  measure: (font: string, px: number, row: string) => number,
) {
  const [W, H] = FORMATS[cut.spec.format];
  const cap = cut.spec.style.captions;
  const right = 1 - REDZONE.right,
    bottom = 1 - REDZONE.bottom;
  function fit(
    texts: string[],
    style: Style["captions"],
    pos: {
      x: number;
      y: number;
    },
    rotation: number,
    min: number,
  ) {
    const angle = (rotation * Math.PI) / 180;
    const c = Math.abs(Math.cos(angle)),
      s = Math.abs(Math.sin(angle));
    for (;;) {
      const px = Math.round((style.size * W) / 1080);
      let w = 0,
        h = 0;
      for (const text of texts) {
        const rows = wrapRows(text, style.maxChars, style.lines);
        for (const row of rows) w = Math.max(w, measure(style.font, px, row) + px * 0.78);
        h = Math.max(h, px * (style.spacing * rows.length + 0.61));
      }
      const dx = ((c * w + s * h) * 0.53) / W + 0.015;
      const dy = ((s * w + c * h) * 0.53) / H + 0.015;
      if (2 * dx < right && 2 * dy < bottom - REDZONE.top) {
        pos.x = Math.min(right - dx, Math.max(dx, pos.x));
        pos.y = Math.min(bottom - dy, Math.max(REDZONE.top + dy, pos.y));
        return { dx, dy };
      }
      if (style.size <= min) throw Error("A caption or overlay is too large. Shorten it or add a line break.");
      style.size = Math.max(min, Math.floor(style.size * 0.94));
    }
  }
  cut.spec.scenes.forEach((sc, i) => {
    const boxes = sc.texts.map((item) => {
      const style = textCap(cap, item);
      const bounds = fit([item.text], style, item, item.rot, 16);
      item.size = style.size;
      return { ...item, ...bounds };
    });
    const kind = layoutOf(sc);
    if (kind === "card") {
      const c = cardOf(sc);
      boxes.push({ ...sc.texts[0], id: "card", text: "", x: c.x, y: c.y, s: c.s, e: c.e, dx: c.w / 2, dy: c.h / 2 });
    }
    const lines = cut.lines[i];
    if (!cap.on || cap.style === "none" || !lines.length) return;
    const pos = sc.capPos!;
    const { dx, dy } = fit(
      lines.map((l) => l.text),
      cap,
      pos,
      0,
      20,
    );
    const obstacles = boxes.filter(
      (b) => Math.abs(b.x - pos.x) < dx + b.dx && lines.some((l) => l.s < (b.e ?? Infinity) && l.e > b.s),
    );
    const gap = (b: (typeof boxes)[number]) => b.dy + dy + 0.02;
    const options = [pos.y, 0.7, 0.65, 0.75, 0.55, 0.25, ...obstacles.flatMap((b) => [b.y + gap(b), b.y - gap(b)])];
    const clip = assets.get(sc.clip || "");
    const heads: {
      x: number;
      y: number;
      rx: number;
      ry: number;
    }[] = [];
    if (clip && kind && kind !== "photo") {
      const f = frameOf(sc);
      for (const l of lines) {
        const z = zoomAt(f, (l.s + l.e) / 2);
        heads.push({ x: 0.5, y: 0.5 + (0.35 - (0.5 + (f.y - 0.5) * (1 - 1 / z))) * z, rx: 0.3 * z, ry: 0.24 * z });
      }
    } else if (clip && !kind)
      for (let f = 0; f <= Math.ceil(cut.durations[i] * cut.spec.fps); f++) {
        const t = f / cut.spec.fps;
        if (!lines.some((l) => l.s <= t && l.e >= t)) continue;
        if (layoutAt(sc, t, cut.durations[i])) {
          heads.push({ x: 0.5, y: 0.35, rx: 0.3, ry: 0.24 });
          continue;
        }
        const p = poseAt(cut.spec, sc, clip, t);
        const m = motionAt(cut.spec.style.motion, W / 1080, sc.motionSeed ?? i, t);
        const angle = p.rot + m.rot;
        heads.push({
          x: (p.cx + m.dx + Math.sin(angle) * p.g.vh * 0.28) / W,
          y: (p.cy + m.dy - Math.cos(angle) * p.g.vh * 0.28) / H,
          rx: (p.g.vw * 0.32) / W + 0.02,
          ry: (p.g.vh * 0.23) / H + 0.02,
        });
      }
    const crowding = (y: number) =>
      heads.reduce(
        (total, h) => total + (Math.abs(pos.x - h.x) < dx + h.rx ? Math.max(0, dy + h.ry - Math.abs(y - h.y)) : 0),
        0,
      );
    options.push(REDZONE.top + dy, bottom - dy);
    const free = options
      .filter(
        (y) => y >= REDZONE.top + dy && y <= bottom - dy && obstacles.every((b) => Math.abs(b.y - y) >= gap(b) - 1e-6),
      )
      .map((y) => ({ y, cost: crowding(y) }))
      .sort((a, b) => a.cost - b.cost)[0]?.y;
    if (free === undefined) throw Error("No room for captions beside the overlays in scene " + (i + 1) + ".");
    pos.y = free;
  });
}
