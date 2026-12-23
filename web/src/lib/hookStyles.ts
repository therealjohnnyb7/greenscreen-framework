import { planLayout } from "../lib/planLayout";
import { creative, type HookStyle } from "./hooks";
export const styles: HookStyle[] = [
  [
    "The warning",
    "Call out a specific mistake before revealing the fix",
    "Raise one palm, firm and direct",
    "Before shot",
  ],
  [
    "Secret reveal",
    "Tease a little-known detail",
    "Lean closer, lower your voice, then point aside",
    "Close-up of the detail",
  ],
  ["Reality check", "Challenge a common assumption", "Shake your head once with a wry smile", "Common alternative"],
  ["First person", "Open in the middle of a true anecdote", "Conversational, open hands", "Everyday setting"],
  ["The test", "Ask a question viewers can answer immediately", "Count on your fingers", "Checklist"],
  [
    "Product reveal",
    "Lead with the result, hold back the method",
    "Look to the side and gesture towards the reveal",
    "Product in use",
  ],
  [
    "Audience callout",
    "Address the exact audience by their situation",
    "Direct, friendly eye contact",
    "Familiar setting",
  ],
  [
    "Unexpected number",
    "Lead with a verified number from the script",
    "Pause after the number, eyebrows raised",
    "Simple chart",
  ],
  ["The shortcut", "Promise a specific achievable benefit", "Quick, upbeat, small nod", "Finished result"],
  ["Side by side", "Contrast two real options", "Alternate left and right hand gestures", "Comparison photo"],
  ["Open loop", "Start with an unresolved question", "Curious expression and a deliberate pause", "Cropped detail"],
  [
    "Proof first",
    "Start with evidence already present in the script",
    "Calm, assured, point above",
    "Evidence close-up",
  ],
].map(([name, formula, delivery, backdrop], i) => {
  const x = [-0.11, 0.07, -0.04, 0.02][i % 4];
  const preset = {
    id: "preset" + i,
    ...creative({
      name,
      formula,
      delivery,
      backdrop,
      scene: {
        dur: 5,
        side: "center",
        height: 0.55 + 0.055 * (i % 4),
        nudge: { x, y: -0.09 },
        capPos: { x: 0.46, y: 0.72 },
        texts: [
          {
            text: name.toUpperCase(),
            x: 0.46,
            y: 0.18,
            e: 3.7,
            size: 62,
            font: null,
            style: ["dark", "box", "outline"][i % 3],
          },
        ],
        keys: [
          { t: 1 + (i % 3) * 0.35, h: i % 2 ? 0.55 : 0.76, x: -0.04, y: -0.09, ease: i % 2 ? "smooth" : "jump" },
          { t: 3.4, h: i % 2 ? 0.73 : 0.51, x: -x - 0.05, y: -0.09, ease: "smooth" },
        ],
      },
    }),
  };
  Object.assign(preset.scene, planLayout("9:16", preset.scene));
  return preset;
});
