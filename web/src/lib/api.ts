import type { Wardrobe } from "./wardrobe";
import type { Spec } from "./spec";
import type { Plan, PlanSettings, Waiting } from "./plan";
export interface Features {
  video: boolean;
  ai: boolean;
  publisher: boolean;
  similar: boolean;
}
export interface Me {
  email: string;
  name: string;
  agent: boolean;
  features?: Partial<Features>;
}
import type { Asset } from "./asset";
export type { Asset, Word } from "./asset";
export interface Job {
  id: string;
  kind: "prepare" | "render";
  project_id: string | null;
  project_rev: number | null;
  quality: "preview" | "final";
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  message: string;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  created_by: string;
  result: {
    slide_keys?: string[];
    slides_zip?: string;
    duration?: number;
    size?: number;
    preset?: "max" | "small";
    width?: number;
    height?: number;
    fps?: number;
    seconds?: number;
    filename?: string;
  } | null;
  video: string | null;
  poster: string | null;
  download: string | null;
  similar?: Similarity | null;
}
export interface Similarity {
  grade: number;
  result: "PASS" | "FLAG";
  signal: string | null;
  reason: string | null;
  check: string;
  checked_at: number;
  vs: {
    name: string | null;
    project_id: string | null;
    job_id: string | null;
  } | null;
}
export type SimItem =
  | {
      project: string;
    }
  | {
      folder: string;
    }
  | {
      job: string;
    };
export interface SimCheck {
  id: string;
  name: string;
  items: {
    n: number;
    role: "new" | "against";
    name: string;
    project_id: string | null;
    job_id: string | null;
  }[];
  status: "queued" | "running" | "done" | "error" | "gone";
  progress: string | null;
  error: string | null;
  flagged: number;
  url: string;
  videos: {
    name: string | null;
    project_id: string | null;
    job_id: string | null;
    grade: number;
    result: "PASS" | "FLAG";
    reason: string | null;
  }[];
}
export type Retake = {
  id: string;
  scene: string;
  clip: string;
  status: "generating" | "assembling" | "attention";
  error: string | null;
};
export interface Project {
  id: string;
  folder_id?: string | null;
  media_type?: "video" | "slideshow";
  name: string;
  rev: number;
  spec: Spec;
  updated_at: number;
  updated_by: string;
}
export interface Persona extends Wardrobe {
  backstory?: string;
  albums?: import("./cameraRoll").Album[];
  rev: number;
  notes?: string | null;
  photos: {
    id: string | number;
    url: string;
  }[];
  prompts: Record<string, string>;
  id: number;
  name: string;
  niche: string | null;
  accounts: {
    id: number;
    platform: string;
    handle: string;
  }[];
  avatars: {
    id: string;
    name: string;
  }[];
}
export interface PersonaDirectory {
  personas: Persona[];
  avatars: {
    id: string;
    name: string;
    persona_id: number | null;
  }[];
}
export interface PublishPool {
  id: string;
  name: string;
  status: "active" | "paused";
  waiting: number;
  accounts: string[];
}
export interface PublishSend {
  id: string;
  project_id: string;
  job_id: string | null;
  pool_id: string;
  pool_name: string | null;
  title: string;
  caption: string;
  score: number | null;
  status: string;
  item: string | null;
  post: string | null;
  account: string | null;
  post_at: number | null;
  permalink: string | null;
  note: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}
export interface PublishActivity {
  id: string;
  project_id: string;
  name: string;
  pool_name: string | null;
  account: string | null;
  note: string | null;
  status: string;
  progress: number;
  updated_at: number;
}
export interface Folder {
  id: string;
  parent_id: string | null;
  name: string;
  projects: number;
  kind?: "persona" | "unassigned" | "tests" | "session" | null;
  persona_id?: number | null;
  created_at?: number;
}
export interface ProjectSummary {
  media_type?: "video" | "slideshow";
  status?: "draft" | "exported" | "posted";
  draft_poster?: {
    scene: Partial<Spec["scenes"][number]>;
    assets: Asset[];
  };
  source_id?: string | null;
  source_rev?: number | null;
  source_kind?: "Variation" | "Copy" | "Persona" | "Hook" | null;
  id: string;
  name: string;
  folder_id: string | null;
  archived_at: number | null;
  rev: number;
  scenes: number;
  format: string;
  updated_at: number;
  updated_by: string;
  last_render: Job | null;
}
export class ApiError extends Error {
  constructor(
    msg: string,
    public status: number,
    public data: any,
  ) {
    super(msg);
  }
}
export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  const r = await fetch(path, {
    keepalive: path === "/api/publisher/queue" && new Blob([payload || ""]).size < 64000,
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: payload,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401)
    throw new ApiError("Sign in required. Reload the page and enter your user name and password.", 401, data);
  if (!r.ok || data.ok === false) throw new ApiError(data.error || `HTTP ${r.status}`, r.status, data);
  return data as T;
}
export const api = {
  me: () => call<Me>("GET", "/api/me"),
  assets: (kind?: string) =>
    call<{
      assets: Asset[];
    }>("GET", "/api/assets" + (kind ? `?kind=${kind}` : "")).then((r) => r.assets),
  assetsByIds: async (ids: string[]) => {
    const out: Asset[] = [];
    const uniq = [...new Set(ids)];
    for (let i = 0; i < uniq.length; i += 200)
      out.push(
        ...(
          await call<{
            assets: Asset[];
          }>("GET", "/api/assets?ids=" + uniq.slice(i, i + 200).join(","))
        ).assets,
      );
    return out;
  },
  photoUses: () =>
    call<{
      uses: Record<
        string,
        {
          n: number;
          last: number;
        }
      >;
    }>("GET", "/api/plans/brands/usage").then((r) => r.uses),
  asset: (id: string) =>
    call<{
      asset: Asset;
    }>("GET", `/api/assets/${id}`).then((r) => r.asset),
  renameAsset: (id: string, name: string) =>
    call<{
      asset: Asset;
    }>("PATCH", `/api/assets/${id}`, { name }).then((r) => r.asset),
  deleteAsset: (id: string) => call("DELETE", `/api/assets/${id}`),
  prepareAsset: (id: string) =>
    call<{
      asset: Asset;
    }>("POST", `/api/assets/${id}/prepare`).then((r) => r.asset),
  fromUrl: (url: string) =>
    call<{
      asset: Asset;
    }>("POST", "/api/assets/from-url", { url }).then((r) => r.asset),
  similarCheck: (b: { name?: string; new: SimItem[]; against?: SimItem[] }) =>
    call<{
      check: SimCheck;
      skipped: string[];
    }>("POST", "/api/similar", b),
  similar: (id: string) =>
    call<{
      check: SimCheck;
    }>("GET", `/api/similar/${id}`).then((r) => r.check),
  projects: () =>
    call<{
      projects: ProjectSummary[];
    }>("GET", "/api/projects").then((r) => r.projects),
  project: (id: string) =>
    call<{
      project: Project;
      assets: Asset[];
      jobs: Job[];
      retakes?: Retake[];
      plan?: PlanLink | null;
    }>("GET", `/api/projects/${id}`),
  createProject: (name: string, spec?: Spec, folder?: string | null) =>
    call<{
      project: Project;
    }>("POST", "/api/projects", { name, spec, folder }).then((r) => r.project),
  renameProject: (id: string, name: string) =>
    call<{
      project: Project;
    }>("PATCH", `/api/projects/${id}`, { name }).then((r) => r.project),
  slideshow: (id: string, rev: number) =>
    call<{
      id: string;
    }>("POST", `/api/projects/${id}/slideshow`, { rev }),
  duplicateProject: (id: string, name?: string) =>
    call<{
      project: {
        id: string;
        name: string;
        folder_id: string | null;
      };
    }>("POST", `/api/projects/${id}/duplicate`, { name }).then((r) => r.project),
  moveProjects: (ids: string[], folder: string | null) => call("POST", "/api/projects/move", { ids, folder }),
  moveProject: (id: string, folder: string | null) => call("POST", `/api/projects/${id}/move`, { folder }),
  archiveProject: (id: string, archived: boolean) => call("POST", `/api/projects/${id}/archive`, { archived }),
  personaFromPlan: (
    plan: string,
    pick: {
      personaId?: number;
      outfit?: import("./wardrobe").Outfit | null;
      avatarId?: string;
      avatar?: string;
    },
  ) =>
    call<{
      plan: Plan;
      project: {
        id: string;
        name: string;
      } | null;
    }>("POST", "/api/plans/persona", { plan, ...pick }),
  persona: (
    project: string,
    pick: {
      personaId?: number;
      outfit?: import("./wardrobe").Outfit | null;
      avatarId?: string;
      avatar?: string;
    },
    name?: string,
  ) =>
    call<{
      plan: Plan;
      project: {
        id: string;
        name: string;
      };
    }>("POST", "/api/plans/persona", { project, ...pick, name }),
  personas: () => call<PersonaDirectory>("GET", "/api/personas"),
  publishPools: () =>
    call<{
      pools: PublishPool[];
    }>("GET", "/api/publisher/pools").then((r) => r.pools),
  publishQueue: (b: {
    pool: string;
    items: {
      project: string;
      rev: number;
      title: string;
      caption: string;
    }[];
  }) =>
    call<{
      batch: string;
      results: {
        project: string;
        result: "queued" | "already in pool" | "failed";
        error?: string;
        send?: PublishSend;
      }[];
    }>("POST", "/api/publisher/queue", b),
  publishActivity: () =>
    call<{
      items: PublishActivity[];
    }>("GET", "/api/publisher/activity").then((r) => r.items),
  publishSends: (project: string) =>
    call<{
      sends: PublishSend[];
    }>("GET", `/api/publisher/sends?project=${project}`).then((r) => r.sends),
  publishCancel: (id: string) => call("POST", `/api/publisher/sends/${id}/cancel`),
  folders: () =>
    call<{
      folders: Folder[];
    }>("GET", "/api/folders").then((r) => r.folders),
  createFolder: (name: string, parent_id: string | null = null) =>
    call<{
      folder: Folder;
    }>("POST", "/api/folders", { name, parent_id }).then((r) => r.folder),
  moveFolder: (id: string, parent_id: string | null) => call("PATCH", `/api/folders/${id}`, { parent_id }),
  renameFolder: (id: string, name: string) => call("PATCH", `/api/folders/${id}`, { name }),
  deleteFolder: (id: string) => call("DELETE", `/api/folders/${id}`),
  saveProject: (id: string, rev: number, spec: Spec, name: string) =>
    call<{
      project: Project;
    }>("PUT", `/api/projects/${id}`, { rev, spec, name }).then((r) => r.project),
  deleteProject: (id: string) => call("DELETE", `/api/projects/${id}`),
  render: (id: string, quality: "preview" | "final", rev?: number) =>
    call<{
      job: Job;
    }>("POST", `/api/projects/${id}/render`, { quality, rev }).then((r) => r.job),
  job: (id: string) =>
    call<{
      job: Job;
    }>("GET", `/api/jobs/${id}`).then((r) => r.job),
  jobs: (project?: string) =>
    call<{
      jobs: Job[];
    }>("GET", "/api/jobs" + (project ? `?project=${project}` : "")).then((r) => r.jobs),
  cancelJob: (id: string) => call("POST", `/api/jobs/${id}/cancel`),
  help: () => call<any>("GET", "/api/help"),
  plans: () =>
    call<{
      plans: Plan[];
    }>("GET", "/api/plans").then((r) => r.plans),
  plan: (id: string) => call<PlanView>("GET", `/api/plans/${id}`),
  createPlan: (b: {
    name: string;
    brandId?: string | null;
    script?: string;
    personaId?: number;
    avatar?: string | null;
    avatarId?: string | null;
    prompt?: string;
    settings?: Partial<PlanSettings>;
  }) =>
    call<{
      plan: Plan;
    }>("POST", "/api/plans", b).then((r) => r.plan),
  patchPlan: (id: string, b: Record<string, unknown>) =>
    call<{
      plan: Plan;
    }>("PATCH", `/api/plans/${id}`, b).then((r) => r.plan),
  deleteClip: (id: string, segment: string, rev: number) =>
    call<PlanView>("DELETE", `/api/plans/${id}/clips/${segment}`, { rev }),
  deletePlan: (id: string) => call("DELETE", `/api/plans/${id}`),
  quotePlan: (id: string, segments?: string[]) => call<PlanQuote>("POST", `/api/plans/${id}/quote`, { segments }),
  sendPlan: (id: string, max_usd: number, segments?: string[], retry = false) =>
    call<
      PlanView & {
        total: number;
        warning?: string;
      }
    >("POST", `/api/plans/${id}/send`, { max_usd, segments, retry }),
  refreshPlan: (id: string) => call<PlanView>("POST", `/api/plans/${id}/refresh`),
  assemblePlan: (id: string) => call<PlanView>("POST", `/api/plans/${id}/assemble`),
  avatars: () =>
    call<{
      avatars: Avatar[];
    }>("GET", "/api/avatars").then((r) => r.avatars),
  avatar: (id: string) =>
    call<{
      avatar: Avatar;
    }>("GET", `/api/avatars/${id}`).then((r) => r.avatar),
  createAvatar: (b: { name: string; note?: string; videoPrompt?: string; photos?: string[] }) =>
    call<{
      avatar: Avatar;
    }>("POST", "/api/avatars", b).then((r) => r.avatar),
  patchAvatar: (
    id: string,
    b: {
      name?: string;
      note?: string;
      videoPrompt?: string;
      photos?: string[];
    },
  ) =>
    call<{
      avatar: Avatar;
    }>("PATCH", `/api/avatars/${id}`, b).then((r) => r.avatar),
  deleteAvatar: (id: string) => call("DELETE", `/api/avatars/${id}`),
};
export const MAX_AVATAR_PHOTOS = 10;
export interface AvatarPhoto {
  id: string;
  name: string;
  status: Asset["status"];
  url: string;
  thumb: string | null;
  image: string | null;
}
export interface Avatar {
  id: string;
  name: string;
  note: string;
  videoPrompt: string;
  photos: string[];
  photo: AvatarPhoto[];
  created_by: string;
  created_at: number;
  updated_at: number;
}
export interface PlanAsset {
  id: string;
  kind: string;
  name: string;
  status: Asset["status"];
  error: string | null;
  duration: number | null;
  url: string;
  thumb: string | null;
  image: string | null;
}
export interface PlanLink {
  varying?: boolean;
  hooks?: boolean;
  id: string;
  name: string;
  waiting: Record<string, Waiting>;
}
export interface PlanView {
  plan: Plan;
  project: {
    id: string;
    name: string;
    rev: number;
    updated_at: number;
  } | null;
  assets: PlanAsset[];
  avatar: Avatar | null;
}
export interface PlanQuote {
  total: number;
  segments: {
    id: string;
    price: number;
    model: string;
    sound: boolean;
  }[];
  available: number | null;
  enough: boolean | null;
  estimated_seconds: number;
}
const SIMPLE_MAX = 90 * 1024 * 1024;
function xhr(
  method: string,
  url: string,
  body: Blob,
  type: string,
  onProgress?: (loaded: number) => void,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.setRequestHeader("content-type", type || "application/octet-stream");
    x.upload.onprogress = (e) => onProgress?.(e.loaded);
    x.onload = () => {
      let d: any = {};
      try {
        d = JSON.parse(x.responseText);
      } catch {}
      if (x.status >= 200 && x.status < 300 && d.ok !== false) resolve(d);
      else reject(new ApiError(d.error || `HTTP ${x.status}`, x.status, d));
    };
    x.onerror = () => reject(new ApiError("network error", 0, null));
    x.send(body);
  });
}
export async function uploadFile(file: File, onProgress?: (f: number) => void): Promise<Asset> {
  const type = file.type || "application/octet-stream";
  if (file.size <= SIMPLE_MAX) {
    const r = await xhr("POST", `/api/assets?name=${encodeURIComponent(file.name)}`, file, type, (l) =>
      onProgress?.(l / file.size),
    );
    return r.asset;
  }
  const start = await call<{
    upload_id: string;
    key: string;
    part_size: number;
  }>("POST", "/api/uploads", { name: file.name, type, size: file.size });
  const parts: {
    part: number;
    etag: string;
  }[] = [];
  let done = 0;
  for (let off = 0, n = 1; off < file.size; off += start.part_size, n++) {
    const chunk = file.slice(off, Math.min(file.size, off + start.part_size));
    const r = await xhr(
      "PUT",
      `/api/uploads/${encodeURIComponent(start.upload_id)}/${n}?key=${encodeURIComponent(start.key)}`,
      chunk,
      "application/octet-stream",
      (l) => onProgress?.((done + l) / file.size),
    );
    done += chunk.size;
    parts.push({ part: n, etag: r.etag });
  }
  const r = await call<{
    asset: Asset;
  }>("POST", `/api/uploads/${encodeURIComponent(start.upload_id)}/complete`, { key: start.key, parts });
  return r.asset;
}
export const fmtDur = (s?: number | null) =>
  s == null ? "" : s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
export const fmtSize = (b: number) =>
  b > 1e9
    ? `${(b / 1e9).toFixed(1)} GB`
    : b > 1e6
      ? `${(b / 1e6).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1e3))} KB`;
export function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
