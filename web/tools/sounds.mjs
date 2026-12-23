import { existsSync, readFileSync, writeFileSync } from "node:fs";

const dir = "public/sfx/";
const { sounds } = JSON.parse(readFileSync(dir + "sfx.json"));
const hz = 48000;
let seed = 43;
const noise = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 2147483648 - 1;
for (const [index, [name, { file, anchor, end }]] of Object.entries(sounds).entries()) {
  if (existsSync(dir + file)) continue;
  const rise = name.startsWith("riser");
  const air = /woosh|whoosh|swipe/.test(name);
  const hit = /bass|boom|stamp/.test(name);
  const bell = /sparkle|shine|ding/.test(name);
  const length = Math.round(hz * (end ?? anchor + (air ? 0.32 : hit || bell ? 0.65 : 0.16)));
  const data = Buffer.alloc(44 + 2 * length);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(hz, 24);
  data.writeUInt32LE(hz * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(2 * length, 40);
  let phase = 0,
    filtered = 0;
  for (let i = 0; i < length; i++) {
    const t = i / hz,
      dt = t - anchor,
      p = i / length;
    const env = rise
      ? p ** 2
      : air
        ? Math.exp(-((dt / 0.13) ** 2))
        : dt < 0
          ? 0
          : Math.exp(-dt * (hit || bell ? 7 : 40));
    filtered += (0.045 + 0.23 * env) * (noise() - filtered);
    const freq = rise ? 140 + 1800 * p ** 3 : hit ? 50 + 150 * Math.exp(-35 * Math.max(dt, 0)) : 300 + index * 51;
    phase += (2 * Math.PI * freq) / hz;
    const x = air
      ? filtered * 2
      : rise
        ? filtered + 0.4 * Math.sin(phase)
        : bell
          ? 0.6 * Math.sin(phase) + 0.25 * Math.sin(phase * 2.01)
          : hit
            ? 0.8 * Math.sin(phase) + filtered
            : 0.4 * Math.sin(phase) + 0.5 * noise();
    const fade = Math.min(1, i / 100, (length - i) / 400);
    data.writeInt16LE(Math.round(23000 * Math.tanh(x) * env * fade), 44 + 2 * i);
  }
  writeFileSync(dir + file, data);
}
