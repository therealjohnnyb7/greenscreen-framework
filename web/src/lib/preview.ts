import { enterAmount, enterTransform } from "./enter";
import { capPos, FORMATS, wrapRows, type Scene, type Spec, type Style, type TextItem } from "./spec";
import type { Asset } from "./api";
import {
  CORNERS,
  HANDLE,
  ROT_KNOB,
  REDZONE,
  dragProgress,
  frameView,
  keyState,
  knobV,
  motionAt,
  personGeo,
  poseAt,
  textCap,
} from "./geometry";
import { CARD_FADE, CARD_RADIUS, cardBox, cardOf, layoutAt, pushAt } from "./framed";
export * from "./geometry";
import { blurSigma, isNeutral } from "./adjust";
import { adjustedImage, speakerImage, vignetteCanvas } from "./adjustDom";
const cache = new Map<string, HTMLImageElement>();
export function img(src: string | null | undefined, onload?: () => void): HTMLImageElement | null {
  if (!src) return null;
  let im = cache.get(src);
  if (!im) {
    im = new Image();
    im.decoding = "async";
    im.src = src;
    cache.set(src, im);
  }
  if (!im.complete && onload) im.addEventListener("load", onload, { once: true });
  return im.complete && im.naturalWidth ? im : null;
}
export interface FrameBus {
  src: HTMLCanvasElement | null;
  draw: (() => void) | null;
  t: number;
}
export function compositeFrame(
  v: HTMLVideoElement,
  out: HTMLCanvasElement,
  tmp: HTMLCanvasElement,
  matte = true,
): boolean {
  const w = v.videoWidth,
    h = Math.floor(v.videoHeight / 2);
  if (!w || !h) return false;
  for (const c of [out, tmp])
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
  const o = out.getContext("2d", { willReadFrequently: true })!,
    t = tmp.getContext("2d", { willReadFrequently: true })!;
  o.clearRect(0, 0, w, h);
  o.drawImage(v, 0, 0, w, h, 0, 0, w, h);
  if (!matte) return true;
  t.drawImage(v, 0, h, w, h, 0, 0, w, h);
  const a = o.getImageData(0, 0, w, h),
    m = t.getImageData(0, 0, w, h).data,
    d = a.data;
  for (let i = 3; i < d.length; i += 4) d[i] = m[i - 3];
  o.putImageData(a, 0, 0);
  return true;
}
export interface Anim {
  t: number;
  seed: number;
  fromX: number | null;
}
export function captionAt(
  lines: {
    text: string;
    s: number;
    e: number;
  }[],
  t: number,
) {
  return lines.find((c) => t >= c.s && t <= c.e) || lines[0] || null;
}
export function draw(
  ctx: CanvasRenderingContext2D,
  scale: number,
  spec: Spec,
  sc: Scene,
  assets: Map<string, Asset>,
  caption: string | null,
  redraw?: () => void,
  opts: {
    outline?: boolean;
    handles?: boolean;
    cropEdit?: boolean;
    frame?: CanvasImageSource | null;
    anim?: Anim | null;
    capOutline?: boolean;
    t?: number;
    selText?: string | null;
    redzone?: boolean;
  } = {},
): {
  cap: Rect | null;
  texts: TextHit[];
} {
  const [W, H] = FORMATS[spec.format];
  ctx.save();
  ctx.scale(scale, scale);
  const et = opts.anim?.t ?? Infinity;
  const ef = enterTransform(sc.enter, sc.id, et, W, H);
  ctx.save();
  if (ef.s !== 1 || ef.dx || ef.dy) {
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    ctx.translate(W / 2 + ef.dx, H / 2 + ef.dy);
    ctx.scale(ef.s, ef.s);
    ctx.translate(-W / 2, -H / 2);
  }
  const amt = enterAmount(sc.enter, et);
  if (amt && sc.enter === "blur") ctx.filter = `blur(${(18 * amt * W) / 1080}px)`;
  if (amt && sc.enter === "whip") ctx.filter = `blur(${(10 * amt * W) / 1080}px)`;
  ctx.fillStyle = spec.style.bgColor;
  ctx.fillRect(0, 0, W, H);
  const bga = sc.background ? assets.get(sc.background) : null;
  const bgi = img(bga?.image || bga?.thumb, redraw);
  const paintBg = (bw: number, bh: number, zoom: number) => {
    if (!bgi) return;
    const s = Math.max((bw * zoom) / bgi.naturalWidth, (bh * zoom) / bgi.naturalHeight);
    const dw = bgi.naturalWidth * s,
      dh = bgi.naturalHeight * s;
    const dx = -(dw - bw) * sc.bg.x,
      dy = -(dh - bh) * sc.bg.y;
    const a = sc.adjust;
    if (a && !isNeutral(a)) {
      ctx.drawImage(adjustedImage(bgi, a, (blurSigma(a) * bw) / W / s), dx, dy, dw, dh);
      if (a.vignette) {
        const cover = zoom >= 1,
          vx = cover ? 0 : dx,
          vy = cover ? 0 : dy,
          vw = cover ? bw : dw,
          vh = cover ? bh : dh;
        ctx.drawImage(vignetteCanvas(a, vw / vh), vx, vy, vw, vh);
      }
    } else ctx.drawImage(bgi, dx, dy, dw, dh);
  };
  const tt = opts.anim ? opts.anim.t : (opts.t ?? 0);
  const clip = sc.clip ? assets.get(sc.clip) || null : null;
  const duration = ((sc.trim.end ?? clip?.meta.duration ?? sc.dur) - sc.trim.start) / sc.speed;
  const hidden = !opts.cropEdit && tt < Math.min(sc.photoCue?.seconds ?? 0, duration - 0.5);
  const kind = opts.cropEdit ? null : layoutAt(sc, tt, duration);
  if (!kind) paintBg(W, H, sc.bg.zoom);
  else {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    if (kind === "photo" || (hidden && bgi)) {
      const z = pushAt(spec, tt, duration);
      ctx.translate(W / 2, H / 2);
      ctx.scale(z, z);
      ctx.translate(-W / 2, -H / 2);
      paintBg(W, H, sc.bg.zoom);
    } else {
      const v = frameView(spec, sc, clip, tt),
        im = opts.frame || img(clip?.thumb || null, redraw);
      ctx.save();
      const m = opts.anim
        ? motionAt(spec.style.motion, W / 1080, sc.motionSeed ?? opts.anim.seed, opts.anim.t)
        : { dx: 0, dy: 0, rot: 0 };
      ctx.translate(W / 2 + m.dx, H / 2 + m.dy);
      ctx.rotate(m.rot);
      ctx.scale(v.z, v.z);
      ctx.translate(-v.cx, -v.cy);
      if (sc.mirror) {
        ctx.translate(v.w, 0);
        ctx.scale(-1, 1);
      }
      if (im) ctx.drawImage(speakerImage(im, sc.speakerAdjust), 0, 0, v.w, v.h);
      ctx.restore();
      if (kind === "card") {
        const c = cardOf(sc),
          b = cardBox(sc, W, H),
          on = tt >= c.s && tt <= (c.e ?? Infinity);
        if (on || opts.handles) {
          ctx.save();
          ctx.globalAlpha = !on ? 0.35 : opts.anim ? Math.min(1, (tt - c.s) / CARD_FADE) : 1;
          ctx.translate(b.x, b.y);
          ctx.beginPath();
          ctx.roundRect(0, 0, b.w, b.h, (CARD_RADIUS * W) / 1080);
          ctx.clip();
          paintBg(b.w, b.h, Math.max(1, sc.bg.zoom));
          ctx.restore();
        }
      }
    }
    ctx.restore();
  }
  const ks = keyState(spec, sc, opts.anim ? opts.anim.t : (opts.t ?? 0));
  const g = personGeo(spec, sc, clip, ks);
  const cut: CanvasImageSource | null = opts.frame || img(clip?.cutout || null, redraw);
  const c = sc.crop;
  const part = (im: CanvasImageSource, iw: number, ih: number) => {
    ctx.save();
    if (sc.mirror) {
      ctx.translate(2 * g.vx + g.vw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(
      speakerImage(im, sc.speakerAdjust),
      (sc.mirror ? c.r : c.l) * iw,
      c.t * ih,
      (1 - c.l - c.r) * iw,
      (1 - c.t - c.b) * ih,
      g.vx,
      g.vy,
      g.vw,
      g.vh,
    );
    ctx.restore();
  };
  const dims = (im: any): [number, number] => [
    im.videoWidth || im.naturalWidth || im.width,
    im.videoHeight || im.naturalHeight || im.height,
  ];
  ctx.save();
  let ox = 0,
    oy = ks ? -ks.lift : 0,
    rot = ((ks ? ks.r : sc.rot) * Math.PI) / 180 + (ks ? ks.tilt : 0);
  if (opts.anim && clip) {
    const k = W / 1080,
      a = opts.anim;
    const m = motionAt(spec.style.motion, k, sc.motionSeed ?? a.seed, a.t);
    ox += m.dx;
    oy += m.dy;
    rot += m.rot;
    if (a.fromX !== null) {
      const x0 = personGeo(spec, sc, clip).x;
      const p = dragProgress(a.t),
        pc = Math.min(p, 1);
      ox += (a.fromX - x0) * (1 - p);
      oy -= 55 * k * Math.sin(Math.PI * pc);
      rot += (x0 > a.fromX ? 0.035 : -0.035) * Math.sin(Math.PI * pc);
    }
  }
  if (clip && (ox || oy || rot)) {
    const cx = g.vx + g.vw / 2 + ox,
      cy = g.vy + g.vh / 2 + oy;
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.translate(-(g.vx + g.vw / 2), -(g.vy + g.vh / 2));
  }
  if (hidden || kind) ctx.restore();
  else if (cut) {
    const [iw, ih] = dims(cut);
    if (iw && ih) part(cut, iw, ih);
    ctx.restore();
  } else if (clip) {
    ctx.fillStyle = "rgba(255,255,255,.18)";
    ctx.fillRect(g.vx, g.vy, g.vw, g.vh);
    const th = img(clip.thumb, redraw);
    if (th) {
      ctx.globalAlpha = 0.55;
      part(th, th.naturalWidth, th.naturalHeight);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  } else ctx.restore();
  if (opts.cropEdit && clip) {
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 8]);
    ctx.strokeRect(g.x, g.y, g.w, g.h);
    ctx.setLineDash([]);
    ctx.strokeStyle = "#ffb020";
    ctx.lineWidth = 4;
    ctx.strokeRect(g.vx, g.vy, g.vw, g.vh);
    ctx.fillStyle = "#ffb020";
    const hl = 46,
      ht = 12;
    ctx.fillRect(g.vx - ht / 2, g.vy + g.vh / 2 - hl / 2, ht, hl);
    ctx.fillRect(g.vx + g.vw - ht / 2, g.vy + g.vh / 2 - hl / 2, ht, hl);
    ctx.fillRect(g.vx + g.vw / 2 - hl / 2, g.vy - ht / 2, hl, ht);
    ctx.fillRect(g.vx + g.vw / 2 - hl / 2, g.vy + g.vh - ht / 2, hl, ht);
  }
  const cap = spec.style.captions;
  let capRect: Rect | null = null;
  if (caption && cap.on && cap.style !== "none")
    capRect = drawCaption(ctx, cap, W, H, caption, redraw, capPos(spec, sc));
  if (capRect && opts.capOutline) {
    ctx.strokeStyle = "rgba(91,91,214,.9)";
    ctx.lineWidth = 4;
    ctx.setLineDash([16, 10]);
    ctx.strokeRect(capRect.x - 6, capRect.y - 6, capRect.w + 12, capRect.h + 12);
    ctx.setLineDash([]);
  }
  const texts: TextHit[] = [];
  for (const it of sc.texts) {
    const on = textOn(it, tt),
      sel = it.id === opts.selText && !opts.anim;
    if (!on && !sel) continue;
    if (!on) ctx.globalAlpha = 0.4;
    const h = drawText(ctx, cap, W, H, it, redraw);
    ctx.globalAlpha = 1;
    if (h) texts.push(h);
  }
  if (sc.photoCue?.recreated && sc.photoCue.label !== false)
    drawText(
      ctx,
      cap,
      W,
      H,
      {
        id: "disclosure",
        text: "Dramatization",
        x: 0.5,
        y: 0.11,
        size: 38,
        style: "dark",
        font: null,
        rot: 0,
        s: 0,
        e: null,
      },
      redraw,
    );
  ctx.restore();
  if (amt && sc.enter === "flash") {
    ctx.fillStyle = `rgba(255,255,255,${amt})`;
    ctx.fillRect(0, 0, W, H);
  }
  if (amt && sc.enter === "glitch") {
    const sh = (14 * W) / 1080;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.25;
    ctx.drawImage(ctx.canvas, -sh * scale, 0);
    ctx.drawImage(ctx.canvas, sh * scale, 0);
    ctx.restore();
  }
  const px = (globalThis.devicePixelRatio || 1) / scale;
  if (opts.redzone) drawRedzone(ctx, W, H, px);
  if (opts.handles && opts.selText) {
    const h = texts.find((x) => x.id === opts.selText);
    if (h)
      drawHandles(ctx, h.cx, h.cy, h.w + 16 * px, h.h + 16 * px, h.rot, px, textKnobV({ ...h, h: h.h + 16 * px }, px));
  } else if (kind) {
    if (kind === "card" && opts.handles) {
      const b = cardBox(sc, W, H);
      drawHandles(ctx, b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, 0, px, 0, false, true, false);
    }
  } else if ((opts.outline || opts.handles) && clip && !hidden && !opts.cropEdit) {
    const p = poseAt(spec, sc, clip, opts.t ?? 0);
    drawHandles(ctx, p.cx, p.cy, g.vw, g.vh, p.rot, px, knobV(p, px), !!opts.outline, !!opts.handles);
  }
  ctx.restore();
  return { cap: capRect, texts };
}
type Box = [number, number, number, number, number, number, number, number];
type Fillet = [number, number, number, number, number];
export function captionShape(
  widths: number[],
  pitch: number,
  box: number,
  r: number,
): {
  boxes: Box[];
  fillets: Fillet[];
} {
  r = Math.min(r, box / 2);
  const boxes: Box[] = widths.map((w, i) => [-w / 2, i * pitch, w / 2, i * pitch + box, r, r, r, r]);
  const fillets: Fillet[] = [];
  for (let i = 0; i + 1 < boxes.length; i++) {
    const a = boxes[i],
      b = boxes[i + 1];
    const d = (a[2] - a[0] - (b[2] - b[0])) / 2;
    const rr = Math.min(r, Math.abs(d) / 2);
    if (Math.abs(d) < 0.5) {
      a[6] = a[7] = b[4] = b[5] = 0;
    } else if (d > 0) {
      a[6] = a[7] = rr;
      b[4] = b[5] = 0;
      fillets.push([b[0], a[3], -1, 1, rr], [b[2], a[3], 1, 1, rr]);
    } else {
      b[4] = b[5] = rr;
      a[6] = a[7] = 0;
      fillets.push([a[0], b[1], -1, -1, rr], [a[2], b[1], 1, -1, rr]);
    }
  }
  return { boxes, fillets };
}
export const FAMILY: Record<string, [number, string]> = {
  tiktok: [600, `"GS TikTok Sans", sans-serif`],
  igsans: [500, `"GS Instagram Sans", sans-serif`],
  ig: [600, `"GS DM Sans", "DM Sans", sans-serif`],
  sf: [600, `-apple-system, "SF Pro Text", "Helvetica Neue", Arial, sans-serif`],
  "sf-bold": [700, `-apple-system, "SF Pro Display", "Helvetica Neue", Arial, sans-serif`],
  "sf-heavy": [800, `-apple-system, "SF Pro Display", "Helvetica Neue", Arial, sans-serif`],
};
const WEB_FONTS = new Set(["tiktok", "igsans", "ig"]);
const fontWait = new Set<string>();
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export function drawRedzone(ctx: CanvasRenderingContext2D, W: number, H: number, px: number) {
  const top = H * REDZONE.top,
    bot = H * (1 - REDZONE.bottom),
    right = W * (1 - REDZONE.right);
  ctx.save();
  ctx.fillStyle = "rgba(229,57,53,.26)";
  ctx.fillRect(0, 0, W, top);
  ctx.fillRect(0, bot, W, H - bot);
  ctx.fillRect(right, top, W - right, bot - top);
  ctx.strokeStyle = "rgba(229,57,53,.95)";
  ctx.lineWidth = 1.5 * px;
  ctx.setLineDash([6 * px, 4 * px]);
  ctx.beginPath();
  ctx.moveTo(0, top);
  ctx.lineTo(right, top);
  ctx.lineTo(right, bot);
  ctx.lineTo(0, bot);
  ctx.stroke();
  ctx.restore();
}
export function drawCaption(
  ctx: CanvasRenderingContext2D,
  cap: Style["captions"],
  W: number,
  H: number,
  text: string,
  redraw?: () => void,
  pos: {
    x: number;
    y: number;
  } = { x: cap.x, y: cap.y },
  rot = 0,
): Rect | null {
  const k = W / 1080;
  const size = Math.max(10, Math.round(cap.size * k));
  const pitch = size * cap.spacing,
    box = pitch + 0.61 * size,
    padx = size * 0.39,
    base = size * 0.32,
    stroke = Math.max(2, Math.round(5 * k));
  const rows = wrapRows(text, cap.maxChars, cap.lines);
  if (!rows.length) return null;
  const [weight, family] = FAMILY[cap.font] || FAMILY.tiktok;
  ctx.font = `${weight} ${size}px ${family}`;
  if (WEB_FONTS.has(cap.font) && !document.fonts.check(ctx.font) && !fontWait.has(ctx.font)) {
    fontWait.add(ctx.font);
    document.fonts
      .load(ctx.font)
      .then(() => redraw?.())
      .catch(() => {});
  }
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "center";
  const widths = rows.map((r) => ctx.measureText(r).width + 2 * padx);
  const total = (rows.length - 1) * pitch + box;
  const bw = Math.max(...widths);
  const left = Math.min(W - bw, Math.max(0, pos.x * W - bw / 2));
  const ox = left + bw / 2,
    oy = pos.y * H - total / 2;
  ctx.save();
  if (rot) {
    ctx.translate(ox, pos.y * H);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.translate(-ox, -pos.y * H);
  }
  if (cap.style === "box" || cap.style === "dark") {
    const { boxes, fillets } = captionShape(widths, pitch, box, cap.radius * k);
    const p = new Path2D();
    for (const [x0, y0, x1, y1, tl, tr, br, bl] of boxes)
      p.roundRect(ox + x0, oy + y0, x1 - x0, y1 - y0, [tl, tr, br, bl]);
    for (const [px, py, sx, sy, rr] of fillets) {
      const cx = ox + px + sx * rr,
        cy = oy + py + sy * rr;
      p.moveTo(ox + px, oy + py);
      for (let i = 0; i <= 12; i++) {
        const t = ((i / 12) * Math.PI) / 2;
        p.lineTo(cx - sx * rr * Math.cos(t), cy - sy * rr * Math.sin(t));
      }
      p.closePath();
    }
    ctx.fillStyle = cap.style === "box" ? "#fff" : "rgba(0,0,0,.85)";
    ctx.fill(p);
  }
  rows.forEach((r, i) => {
    const cy = oy + i * pitch + box / 2 + base;
    if (cap.style === "outline") {
      ctx.lineWidth = stroke * 2;
      ctx.strokeStyle = "#000";
      ctx.lineJoin = "round";
      ctx.strokeText(r, ox, cy);
    }
    ctx.fillStyle = cap.style === "box" ? "#000" : "#fff";
    ctx.fillText(r, ox, cy);
  });
  ctx.restore();
  return { x: left, y: oy, w: bw, h: total };
}
export interface TextHit {
  id: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  rot: number;
}
export function drawText(
  ctx: CanvasRenderingContext2D,
  cap: Style["captions"],
  W: number,
  H: number,
  it: TextItem,
  redraw?: () => void,
): TextHit | null {
  if (!it.text.trim()) return null;
  const r = drawCaption(ctx, textCap(cap, it), W, H, it.text, redraw, { x: it.x, y: it.y }, it.rot);
  return r && { id: it.id, cx: r.x + r.w / 2, cy: it.y * H, w: r.w, h: r.h, rot: (it.rot * Math.PI) / 180 };
}
export const textOn = (it: TextItem, t: number) => t >= it.s - 1e-6 && (it.e == null || t <= it.e);
export function drawHandles(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  rot: number,
  px: number,
  ky: number,
  outline = false,
  knobs = true,
  turn = true,
) {
  const hw = w / 2,
    hh = h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.strokeStyle = outline ? "rgba(91,91,214,.95)" : "rgba(255,255,255,.7)";
  ctx.lineWidth = (outline ? 2 : 1.25) * px;
  if (outline) ctx.setLineDash([8 * px, 5 * px]);
  ctx.strokeRect(-hw, -hh, w, h);
  ctx.setLineDash([]);
  if (!knobs) {
    ctx.restore();
    return;
  }
  const r = HANDLE * px;
  if (turn) {
    ctx.beginPath();
    ctx.moveTo(0, ky < 0 ? -hh : hh);
    ctx.lineTo(0, ky);
    ctx.stroke();
  }
  ctx.lineWidth = 1.5 * px;
  for (const [u, v] of Object.values(CORNERS)) {
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#5b5bd6";
    ctx.fillRect(u * hw - r, v * hh - r, 2 * r, 2 * r);
    ctx.strokeRect(u * hw - r, v * hh - r, 2 * r, 2 * r);
  }
  if (!turn) {
    ctx.restore();
    return;
  }
  ctx.beginPath();
  ctx.arc(0, ky, r * 1.3, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = "#5b5bd6";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, ky, r * 0.6, -Math.PI * 0.9, Math.PI * 0.45);
  ctx.stroke();
  ctx.restore();
}
export function textKnobV(h: TextHit, px: number): number {
  const out = -h.h / 2 - ROT_KNOB * px;
  return h.cy + out * Math.cos(h.rot) < HANDLE * 2 * px ? h.h / 2 + ROT_KNOB * px : out;
}
