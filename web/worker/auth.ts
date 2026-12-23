export const ADMIN_USER = "admin";
export const MIN_PASSWORD = 12;
const digest = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
function same(a: Uint8Array, b: Uint8Array) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
export const passwordReady = (password: string | undefined) => (password || "").length >= MIN_PASSWORD;
export async function basicAuth(header: string, password: string | undefined): Promise<boolean> {
  const m = header.match(/^Basic ([A-Za-z0-9+/=]{1,2048})$/i);
  if (!m || !passwordReady(password)) return false;
  let text: string;
  try {
    text = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const at = text.indexOf(":");
  if (at < 0) return false;
  const [user, wantUser, pass, wantPass] = await Promise.all([
    digest(text.slice(0, at)),
    digest(ADMIN_USER),
    digest(text.slice(at + 1)),
    digest(password!),
  ]);
  const userOk = same(user, wantUser),
    passOk = same(pass, wantPass);
  return userOk && passOk;
}
export async function tokenName(list: string | undefined, token: string, prefix: string): Promise<string | null> {
  if (!list || !new RegExp(`^${prefix}_[A-Za-z0-9_-]{30,80}$`).test(token)) return null;
  const got = new TextEncoder().encode([...(await digest(token))].map((x) => x.toString(16).padStart(2, "0")).join(""));
  for (const pair of list.split(",")) {
    const [name, hash] = pair.trim().split(":");
    if (name && hash && same(got, new TextEncoder().encode(hash.trim().toLowerCase()))) return name;
  }
  return null;
}
export function sameOrigin(req: Request) {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const o = req.headers.get("origin");
  return !!o && o === new URL(req.url).origin;
}
