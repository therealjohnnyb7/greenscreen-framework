import { useCallback, useEffect, useState } from "react";
import { useApp } from "../App";
import { Icon } from "../icons";
import { call, uploadFile } from "../lib/api";
import { MAX_ACCESSORIES, type Accessory } from "../lib/accessories";
import { PhotoViewer, usePhotos } from "./CameraRoll";
import "./persona.css";
import "../planner.css";
const url = "/api/accessories";
function useAccessories() {
  const [items, set] = useState<Accessory[]>();
  const [error, fail] = useState("");
  const load = useCallback(
    () =>
      call<{
        accessories: Accessory[];
      }>("GET", url)
        .then((r) => {
          set(r.accessories);
          fail("");
        })
        .catch((e) => fail(e.message)),
    [],
  );
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  return { items, set, error, load };
}
export function AccessoriesView() {
  const { toast } = useApp();
  const { items, set, error, load } = useAccessories();
  const { images } = usePhotos((items ?? []).map((a) => a.image));
  const [busy, working] = useState(false);
  const [view, enlarge] = useState<number | null>(null);
  async function upload(files: File[]) {
    working(true);
    try {
      for (const file of files) {
        const image = (await uploadFile(file)).id;
        await call("POST", url, { name: file.name.replace(/\.[^.]+$/, "").slice(0, 80), image });
        await load();
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      working(false);
    }
  }
  const save = (task: Promise<unknown>) =>
    task.catch((e) => {
      toast(e.message);
      load();
    });
  return (
    <div className="pad browse-page">
      <div className="muted">
        Upload photos of items: hats, mics, bags, products. Then select them in a plan. The name goes in the video
        prompt, so use a clear one.
      </div>
      {error && <div className="note bad">{error}</div>}
      {!items ? (
        !error && <span className="spin" />
      ) : (
        <div className="studio-gallery accessory-gallery">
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
          {items.map((a, i) => {
            const photo = images.get(a.image);
            return (
              <div className="look-tile" key={a.id}>
                <button
                  type="button"
                  className="look-photo"
                  aria-label={"Enlarge " + a.name}
                  onClick={() => enlarge(i)}
                >
                  {photo ? <img src={photo.thumb || photo.url} alt="" /> : <span className="spin" />}
                </button>
                <button
                  type="button"
                  className="remove-reference"
                  aria-label={"Remove " + a.name}
                  onClick={() => {
                    set(items.filter((x) => x !== a));
                    save(call("DELETE", url + "/" + a.id));
                  }}
                >
                  <Icon n="x" />
                </button>
                <input
                  aria-label="Accessory name"
                  maxLength={80}
                  defaultValue={a.name}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (!name) {
                      e.target.value = a.name;
                      return;
                    }
                    if (name === a.name) return;
                    set(items.map((x) => (x === a ? { ...a, name } : x)));
                    save(call("PATCH", url + "/" + a.id, { name }));
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
      {view !== null && items?.[view] && (
        <PhotoViewer
          title={items[view].name}
          index={view}
          move={enlarge}
          close={() => enlarge(null)}
          photos={items.map((a) => ({ url: images.get(a.image)?.url }))}
        />
      )}
    </div>
  );
}
export function AccessoryPicker({
  value,
  locked,
  change,
}: {
  value: Accessory[];
  locked: boolean;
  change: (list: Accessory[]) => void;
}) {
  const { items, error } = useAccessories();
  const all = [...(items ?? []), ...value.filter((v) => items && !items.some((a) => a.image === v.image))];
  const shown = locked ? value : all;
  const { images } = usePhotos(shown.map((a) => a.image));
  if (locked && !value.length) return null;
  return (
    <div className="wardrobe">
      <div className="btnrow">
        <b className="grow">Accessories{value.length ? ` · ${value.length}` : ""}</b>
        {!locked && (
          <a className="linkbtn" href="#/accessories">
            Add or edit
          </a>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {!!shown.length && (
        <div className="outfit-grid accessory-grid">
          {shown.map((a) => {
            const on = value.some((v) => v.image === a.image),
              photo = images.get(a.image);
            return (
              <button
                type="button"
                key={a.id}
                aria-pressed={on}
                disabled={locked || (!on && value.length >= MAX_ACCESSORIES)}
                onClick={() => change(on ? value.filter((v) => v.image !== a.image) : [...value, a])}
              >
                {photo ? <img src={photo.thumb || photo.url} loading="lazy" alt="" /> : <Icon n="images" />}
                {a.name}
              </button>
            );
          })}
        </div>
      )}
      {items && !shown.length && <small className="muted">No accessories yet.</small>}
      {!locked && value.length >= MAX_ACCESSORIES && <small className="muted">Up to {MAX_ACCESSORIES} per plan.</small>}
    </div>
  );
}
