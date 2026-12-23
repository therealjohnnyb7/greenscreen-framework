export interface IntegrationEnv {
  PUBLISHER_URL?: string;
  PUBLISHER_API_KEY?: string;
  SIMILAR_URL?: string;
  SIMILAR_TOKEN?: string;
  VIDLAB_API_KEY?: string;
  OLLAMA_API_KEY?: string;
}
export function endpoint(value: string | undefined): string | null {
  try {
    const u = new URL(value || "");
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.username || u.password || !(u.protocol === "https:" || (u.protocol === "http:" && local))) return null;
    return (u.origin + u.pathname).replace(/\/+$/, "");
  } catch {
    return null;
  }
}
export const publisherReady = (env: IntegrationEnv) => !!(endpoint(env.PUBLISHER_URL) && env.PUBLISHER_API_KEY);
export const similarReady = (env: IntegrationEnv) => !!(endpoint(env.SIMILAR_URL) && env.SIMILAR_TOKEN);
export const features = (env: IntegrationEnv) => ({
  video: !!env.VIDLAB_API_KEY,
  ai: !!env.OLLAMA_API_KEY,
  publisher: publisherReady(env),
  similar: similarReady(env),
});
