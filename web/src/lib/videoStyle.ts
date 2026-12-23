import type { Layout } from "./framed";
export type VideoStyle = "mix" | "reveal" | "psa" | "list";
export const VIDEO_STYLES: Record<
  VideoStyle,
  {
    name: string;
    script: string;
    picture: string;
    clips: number;
    write: string;
  }
> = {
  mix: {
    name: "Green + face",
    script: "Free script",
    picture: "Green screen; every second clip starts with only the person for 3-4 seconds",
    clips: 1,
    write:
      "STRUCTURE (free): Open with a specific hook, develop the idea and land the ending. In every clip include one short, strong sentence said straight to the viewer.",
  },
  reveal: {
    name: "Reveal",
    script: "Bold claim → evidence → what to do",
    picture: "Full frame for the claim, then green screen",
    clips: 4,
    write:
      "STRUCTURE (Reveal): Clip 1 is ONE bold, specific claim said straight to the viewer, at most 14 words, and it does not give the evidence yet. Each following clip gives one piece of evidence that a photo behind the speaker can show. The last clip says exactly what to do.",
  },
  psa: {
    name: "PSA",
    script: "Problem → what to know → proof → close",
    picture: "Full frame, with a photo card at the proof",
    clips: 4,
    write:
      "STRUCTURE (PSA): Clip 1 is a public service announcement: name who this is for and the problem they have. Next, say what most of them do not know. Next, give the proof: one concrete, visible detail from the brief. The last clip is one short line that closes and says what to do. Urgent and direct, like a warning to a friend.",
  },
  list: {
    name: "List",
    script: "Promise → 3–4 items → follow",
    picture: "Full frame, then one full photo per item",
    clips: 5,
    write:
      "STRUCTURE (List): Clip 1 promises a number of items and why they matter. Then ONE clip per item (3 or 4 items), each starts with its number and is about one visible thing. The number in clip 1 must equal the items you write. The last clip closes and tells the viewer to follow for more.",
  },
};
export const isStyle = (v: unknown): v is VideoStyle => typeof v === "string" && Object.hasOwn(VIDEO_STYLES, v);
export function styleLayouts(style: VideoStyle | undefined, n: number): (Layout | undefined)[] {
  return Array.from({ length: n }, (_, i) => {
    if (!style) return undefined;
    const first = i === 0,
      last = i === n - 1;
    if (style === "mix") return n === 1 || i % 2 === 1 ? "mix" : undefined;
    if (style === "reveal") return first ? "full" : undefined;
    if (style === "list") return first || last ? "full" : "photo";
    if (n === 2) return last ? "card" : "full";
    return first || last || i < 1 + Math.floor((n - 2) / 2) ? "full" : "card";
  });
}
export function applyStyle<
  T extends {
    layout?: Layout;
    status: string;
  },
>(style: VideoStyle | undefined, segs: T[]): T[] {
  const list = styleLayouts(style, segs.length);
  return segs.map((s, i) => {
    if (s.status !== "draft") return s;
    const { layout: _, ...rest } = s;
    return (list[i] ? { ...rest, layout: list[i] } : rest) as T;
  });
}
export const addedLayout = (style?: VideoStyle): Layout | undefined =>
  style === "psa" ? "full" : style === "list" ? "photo" : undefined;
