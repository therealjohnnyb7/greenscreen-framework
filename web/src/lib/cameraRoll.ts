export type Album = {
  id: string;
  title: string;
  brandId: string | null;
  period: string;
  role: string;
  context: string;
  origin: "original" | "recreated";
  photos: {
    id: string;
    description: string;
  }[];
};
export type Intro = {
  albumId: string;
  photoId: string | null;
  seconds: number;
};
export type PhotoCue = Intro & {
  personaId: number;
  brandId: string | null;
  asset: string;
  recreated: boolean;
  label?: boolean;
};
const albumKey = (id: unknown) => typeof id === "string" && /^[a-z0-9-]{4,48}$/.test(id);
const imageKey = (id: unknown) => typeof id === "string" && /^a[a-z0-9]{11}$/.test(id);
export function introOf(x: any): Intro | null {
  if (!albumKey(x?.albumId) || (x.photoId != null && !imageKey(x.photoId))) return null;
  return {
    albumId: x.albumId,
    photoId: x.photoId ?? null,
    seconds: Number.isFinite(x.seconds) ? Math.min(3, Math.max(0, x.seconds)) : 1.5,
  };
}
export function photoCue(
  x: any,
  background: unknown,
): {
  photoCue?: PhotoCue;
} {
  const intro = introOf(x);
  if (
    !intro ||
    !Number.isSafeInteger(x.personaId) ||
    x.personaId < 1 ||
    !imageKey(background) ||
    x.asset !== background ||
    (intro.photoId && intro.photoId !== background)
  )
    return {};
  return {
    photoCue: {
      ...intro,
      personaId: x.personaId,
      brandId: typeof x.brandId === "string" ? x.brandId : null,
      asset: x.asset,
      recreated: x.recreated !== false,
      ...(x.label === false ? { label: false } : {}),
    },
  };
}
export function parseAlbums(raw: unknown): Album[] {
  if (!Array.isArray(raw) || raw.length > 30) throw Error("Use up to 30 albums.");
  const ids = new Set<string>();
  const field = (value: unknown, max: number) => {
    if (typeof value !== "string" || value.length > max) throw Error("Check album details and description lengths.");
    return value.trim();
  };
  return raw.map((a) => {
    if (
      !albumKey(a?.id) ||
      ids.has(a.id) ||
      !field(a.title, 100) ||
      (a.brandId !== null && !/^b[a-z0-9]{9}$/.test(a.brandId)) ||
      !["original", "recreated"].includes(a.origin) ||
      !Array.isArray(a.photos) ||
      a.photos.length > 30
    )
      throw Error("Check each album’s title, brand, origin and photos (up to 30).");
    ids.add(a.id);
    const photos = a.photos.map((p: any) => {
      if (!imageKey(p?.id) || ids.has(p.id) || !field(p.description, 250))
        throw Error("Describe each photo and remove duplicates.");
      ids.add(p.id);
      return { id: p.id as string, description: field(p.description, 250) };
    });
    return {
      id: a.id,
      title: field(a.title, 100),
      period: field(a.period, 80),
      role: field(a.role, 100),
      context: field(a.context, 1000),
      brandId: a.brandId,
      origin: a.origin,
      photos,
    };
  });
}
