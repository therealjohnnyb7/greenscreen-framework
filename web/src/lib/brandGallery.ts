export interface Credit {
  by?: string;
  license: string;
  source?: string;
  url?: string;
  licenseUrl?: string;
}
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const link = (v: unknown, max: number) => {
  const s = text(v, max);
  if (!s) return undefined;
  try {
    return new URL(s).protocol === "https:" ? s : undefined;
  } catch {
    return undefined;
  }
};
export function cleanCredit(v: unknown): Credit | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  const license = text(c.license, 80);
  if (!license) return undefined;
  const out: Credit = { license };
  const by = text(c.by, 200),
    source = text(c.source, 60),
    url = link(c.url, 500),
    licenseUrl = link(c.licenseUrl, 300);
  if (by) out.by = by;
  if (source) out.source = source;
  if (url) out.url = url;
  if (licenseUrl) out.licenseUrl = licenseUrl;
  return out;
}
export function sceneOf(description: string, name = "") {
  const d = /^\s*scene:\s*([a-z][a-z0-9-]*)\s*\./i.exec(description || "");
  if (d) return d[1].toLowerCase();
  const n = /-([a-z][a-z-]*?)-\d{3}\.[a-z]+$/i.exec(name || "");
  return n ? n[1].toLowerCase() : "";
}
export const describe = (description: string) => (description || "").replace(/^\s*scene:\s*[a-z0-9-]+\s*\.\s*/i, "");
