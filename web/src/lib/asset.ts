export interface Word {
  w: string;
  s: number;
  e: number;
}
export interface Asset {
  id: string;
  kind: "video" | "image" | "audio" | "unknown";
  name: string;
  type: string;
  size: number;
  status: "uploading" | "queued" | "preparing" | "ready" | "failed";
  error: string | null;
  progress?: number;
  message?: string;
  meta: {
    brandDescription?: string;
    w?: number;
    h?: number;
    duration?: number;
    fps?: number;
    audio?: boolean;
    lufs?: number | null;
    bbox?: number[];
    language?: string;
    variants?: Record<
      string,
      {
        repaired?: number;
      }
    >;
  };
  words: Word[];
  url: string;
  thumb: string | null;
  image: string | null;
  cutout: string | null;
  play?: string | null;
  created_at: number;
  created_by: string;
}
