import { useState } from "react";
import { Icon } from "../icons";
import { uploadFile, type Persona } from "../lib/api";
import type { Outfit } from "../lib/wardrobe";
import { PhotoViewer, usePhotos } from "./CameraRoll";
export function Looks({
  person,
  value,
  wear,
  locked,
}: {
  person: Persona;
  value?: Outfit | null;
  wear?: (o: Outfit | null) => void;
  locked?: boolean;
}) {
  const saved = person.outfits ?? [];
  const outfits = value && !saved.some((o) => o.image === value.image) ? [...saved, value] : saved;
  const { images, error } = usePhotos(outfits.map((o) => o.image));
  const [view, enlarge] = useState<number | null>(null);
  const gallery = [
    ...person.photos.map((p) => ({ url: p.url })),
    ...outfits.map((o) => ({ url: images.get(o.image)?.url })),
  ];
  const tile = (key: string, name: string, url: string | null | undefined, outfit: Outfit | null, index: number) => (
    <button
      type="button"
      key={key}
      disabled={!!wear && locked}
      aria-pressed={wear && value !== undefined ? value?.image === outfit?.image : undefined}
      aria-label={(wear ? "Wear " : "Enlarge ") + name + " · " + person.name}
      onClick={() => (wear ? wear(outfit) : enlarge(index))}
    >
      {url ? <img src={url} loading="lazy" alt="" /> : <Icon n="user" />}
      {name}
    </button>
  );
  return (
    <>
      <div className="outfit-grid">
        {!!person.photos.length && tile("default", "Default", person.photos[0].url, null, 0)}
        {outfits.map((o, i) => {
          const photo = images.get(o.image);
          return tile(o.id, o.name, photo?.thumb || photo?.url, o, person.photos.length + i);
        })}
      </div>
      {!gallery.length && <small>No photos</small>}
      {error && <small role="alert">{error}</small>}
      {view !== null && gallery[view] && (
        <PhotoViewer
          title={person.name + " · Wardrobe"}
          photos={gallery}
          index={view}
          move={enlarge}
          close={() => enlarge(null)}
        />
      )}
    </>
  );
}
export function WardrobeEditor({
  person,
  portrait,
  busy,
  block,
  changed,
  openDefault,
}: {
  person: Persona | null;
  portrait?: string;
  busy: boolean;
  block: (v: boolean) => void;
  changed: () => void;
  openDefault: () => void;
}) {
  const [outfits, set] = useState(person?.outfits ?? []);
  const [error, fail] = useState("");
  const [view, enlarge] = useState<number | null>(null);
  const { images, error: photoError } = usePhotos(outfits.map((o) => o.image));
  async function upload(files: File[]) {
    if (outfits.length + files.length > 40) return fail("Use up to 40 wardrobe photos.");
    block(true);
    fail("");
    changed();
    try {
      for (const file of files) {
        const image = (await uploadFile(file)).id;
        const name = file.name.replace(/\.[^.]+$/, "").slice(0, 80);
        set((prev) => [...prev, { id: crypto.randomUUID(), name, image }]);
      }
    } catch (e) {
      fail((e as Error).message);
    } finally {
      block(false);
    }
  }
  return (
    <section className="wardrobe">
      <input type="hidden" name="wardrobe" value={JSON.stringify({ outfits })} />
      <small>One photo is one look. In a plan, choose the persona and the look. Every clip uses it.</small>
      <div className="studio-gallery">
        <div className="look-tile">
          <button type="button" className="look-photo" aria-label="Edit default photos" onClick={openDefault}>
            {portrait ? <img src={portrait} alt="" /> : <Icon n="user" />}
          </button>
          <b>Default</b>
        </div>
        {outfits.map((o, i) => {
          const photo = images.get(o.image);
          return (
            <div className="look-tile" key={o.id}>
              <button type="button" className="look-photo" aria-label={"Enlarge " + o.name} onClick={() => enlarge(i)}>
                {photo ? <img src={photo.thumb || photo.url} alt="" /> : <span className="spin" />}
              </button>
              <button
                type="button"
                className="remove-reference"
                disabled={busy}
                aria-label={"Remove " + o.name}
                onClick={() => {
                  changed();
                  set(outfits.filter((x) => x !== o));
                }}
              >
                <Icon n="x" />
              </button>
              <input
                aria-label="Look name"
                maxLength={80}
                value={o.name}
                placeholder="Look name"
                onChange={(e) => set(outfits.map((x) => (x === o ? { ...o, name: e.target.value } : x)))}
              />
            </div>
          );
        })}
        <label className="studio-upload">
          <Icon n="plus" />
          {busy ? "Uploading…" : "Add photos"}
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              if (files.length) upload(files);
            }}
          />
        </label>
      </div>
      {(error || photoError) && <div className="note bad">{error || photoError}</div>}
      {view !== null && outfits[view] && (
        <PhotoViewer
          title={outfits[view].name || "Look"}
          index={view}
          move={enlarge}
          close={() => enlarge(null)}
          photos={outfits.map((o) => ({ url: images.get(o.image)?.url }))}
        />
      )}
    </section>
  );
}
