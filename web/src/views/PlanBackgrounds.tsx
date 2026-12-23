import { BrowseBar, NoMatches, matches } from "./Browse";
import { useEffect, useRef, useState } from "react";
import { useApp } from "../App";
import { api, call, type Asset } from "../lib/api";
import { type Brand } from "../lib/plan";
import { AssetTile, Uploader, useAssets, usesLabel } from "./Library";
import { describe, sceneOf } from "../lib/brandGallery";
function useBrands() {
  const { toast } = useApp();
  const [brands, list] = useState<Brand[]>([]);
  const [draft, edit] = useState<Brand | null>(null);
  useEffect(() => {
    call<{
      brands: Brand[];
    }>("GET", "/api/plans/brands")
      .then((r) => list(r.brands))
      .catch((e) => toast(e.message));
  }, [toast]);
  const synced = (b: Brand) => {
    list((old) => [...old.filter((x) => x.id !== b.id), b].sort((a, b) => a.name.localeCompare(b.name)));
    edit(b);
  };
  const saved = (b: Brand) => {
    synced(b);
    edit(null);
  };
  return { brands, draft, edit, saved, synced };
}
export function BrandsView() {
  const { brands, draft, edit, saved, synced } = useBrands();
  const [open, setOpen] = useState<string | null>(null);
  const [images, setImages] = useState<Asset[]>([]);
  const { toast } = useApp();
  const coverIds = brands.flatMap((b) => b.images.slice(0, 3).map((i) => i.id)).join(",");
  useEffect(() => {
    if (!draft && coverIds)
      api
        .assetsByIds(coverIds.split(","))
        .then(setImages)
        .catch((e) => toast(e.message));
  }, [draft, coverIds, toast]);
  const [query, search] = useState("");
  const visible = brands.filter((b) => matches(query, b.name, ...b.images.map((i) => i.description)));
  const byId = new Map(images.map((a) => [a.id, a]));
  const shown = brands.find((b) => b.id === open);
  if (shown)
    return (
      <div className="pad browse-page brands-page">
        <BrandGallery brand={shown} back={() => setOpen(null)} edit={() => edit(shown)} />
        {draft && <BrandEditor initial={draft} synced={synced} close={() => edit(null)} save={saved} />}
      </div>
    );
  return (
    <div className="pad browse-page brands-page">
      <BrowseBar
        title="Brand images"
        count={visible.length}
        query={query}
        change={search}
        hint="Search brands or descriptions"
      >
        <a className="btn sm" href="#/plans">
          Open Plans
        </a>
        <button className="btn primary" onClick={() => edit({ id: "", name: "", rev: 0, images: [] })}>
          + New brand
        </button>
      </BrowseBar>
      {!visible.length &&
        (query ? (
          <NoMatches clear={() => search("")} />
        ) : (
          <div className="empty">Create a brand to match scene backgrounds in Plans.</div>
        ))}
      <div className="deckgrid">
        {visible.map((b) => (
          <button
            key={b.id}
            className="dcard"
            onClick={() => setOpen(b.id)}
            title={`Show the ${b.images.length} photos`}
          >
            <span className="gs-brand-cover">
              {b.images
                .map((i) => byId.get(i.id))
                .filter(Boolean)
                .slice(0, 3)
                .map((a) => (
                  <img key={a!.id} src={a!.thumb || a!.url} alt={a!.name} loading="lazy" />
                ))}
            </span>
            <span className="dmeta">
              <span className="dname">{b.name}</span>
              <span className="drow">
                {b.images.length} {b.images.length === 1 ? "image" : "images"} · View
              </span>
            </span>
          </button>
        ))}
      </div>
      {draft && <BrandEditor initial={draft} synced={synced} close={() => edit(null)} save={saved} />}
    </div>
  );
}
function BrandGallery({ brand, back, edit }: { brand: Brand; back: () => void; edit: () => void }) {
  const { toast } = useApp();
  const [assets, setAssets] = useState<Map<string, Asset> | null>(null);
  const [query, search] = useState("");
  const [scene, pickScene] = useState("");
  const [at, view] = useState<number | null>(null);
  const [uses, setUses] = useState<Record<
    string,
    {
      n: number;
      last: number;
    }
  > | null>(null);
  const [sort, setSort] = useState("");
  useEffect(() => {
    api
      .photoUses()
      .then(setUses)
      .catch((e) => toast(e.message));
  }, [toast]);
  const ids = brand.images.map((i) => i.id).join(",");
  useEffect(() => {
    setAssets(null);
    api
      .assetsByIds(ids ? ids.split(",") : [])
      .then((list) => setAssets(new Map(list.map((a) => [a.id, a]))))
      .catch((e) => {
        setAssets(new Map());
        toast(e.message);
      });
  }, [ids, toast]);
  const items = brand.images.map((i) => {
    const a = assets?.get(i.id);
    return { ...i, a, scene: sceneOf(i.description, a?.name), text: describe(i.description) };
  });
  const scenes = [...new Set(items.map((x) => x.scene).filter(Boolean))].sort();
  const list = items.filter(
    (x) => (!scene || x.scene === scene) && matches(query, x.text, x.a?.name || "", x.scene, x.credit?.by || ""),
  );
  const n = (id: string) => uses?.[id]?.n ?? 0;
  if (sort && uses) list.sort((x, y) => (sort === "least" ? n(x.id) - n(y.id) : n(y.id) - n(x.id)));
  const cur = at == null ? null : list[at];
  useEffect(() => {
    if (at == null) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") view(null);
      if (e.key === "ArrowRight") view((n) => (n == null ? n : Math.min(list.length - 1, n + 1)));
      if (e.key === "ArrowLeft") view((n) => (n == null ? n : Math.max(0, n - 1)));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [at, list.length]);
  return (
    <div className="gs-gallery-page">
      <BrowseBar
        title={brand.name}
        count={list.length}
        query={query}
        change={search}
        hint="Search descriptions, scenes, credits"
      >
        <select aria-label="Scene" value={scene} onChange={(e) => pickScene(e.target.value)}>
          <option value="">All scenes</option>
          {scenes.map((s) => (
            <option key={s} value={s}>
              {s} · {items.filter((x) => x.scene === s).length}
            </option>
          ))}
        </select>
        <select aria-label="Order" value={sort} disabled={!uses} onChange={(e) => setSort(e.target.value)}>
          <option value="">Library order</option>
          <option value="least">Least used first</option>
          <option value="most">Most used first</option>
        </select>
        <button className="btn sm" onClick={back}>
          ← All brands
        </button>
        <button className="btn primary" onClick={edit}>
          Edit brand
        </button>
      </BrowseBar>
      {assets === null ? (
        <span className="spin" />
      ) : !list.length ? (
        <div className="empty">No photos match.</div>
      ) : (
        <div className="gs-gallery" role="list" aria-label={`${brand.name} photos`}>
          {list.map((x, k) => (
            <button key={x.id} role="listitem" className="gs-gallery-tile" onClick={() => view(k)} title={x.text}>
              {x.a ? (
                <img src={x.a.thumb || x.a.url} alt={x.text || x.a.name} loading="lazy" decoding="async" />
              ) : (
                <span className="muted">Missing photo</span>
              )}
              {x.scene && <span className="gs-scene">{x.scene}</span>}
              {uses && <span className="gs-uses">{usesLabel(n(x.id))}</span>}
            </button>
          ))}
        </div>
      )}
      {cur && (
        <>
          <div className="scrim on" onClick={() => view(null)} />
          <div className="dialog gs-lightbox" role="dialog" aria-label="Photo">
            <div className="dhead">
              <h2>{cur.a?.name || cur.id}</h2>
              <span className="muted">
                {at! + 1} / {list.length}
              </span>
              <button className="btn sm" aria-label="Previous photo" disabled={at === 0} onClick={() => view(at! - 1)}>
                ←
              </button>
              <button
                className="btn sm"
                aria-label="Next photo"
                disabled={at === list.length - 1}
                onClick={() => view(at! + 1)}
              >
                →
              </button>
              <button className="btn sm" onClick={() => view(null)}>
                Close
              </button>
            </div>
            <div className="dbody">
              {cur.a && <img className="gs-lightbox-img" src={cur.a.image || cur.a.url} alt={cur.text || cur.a.name} />}
              <div className="gs-lightbox-meta">
                <div>
                  <span className="gs-scene">{cur.scene || "no scene tag"}</span>
                  {cur.a?.meta.w ? (
                    <span className="muted">
                      {" "}
                      {cur.a.meta.w}×{cur.a.meta.h}
                    </span>
                  ) : null}
                  {uses && (
                    <span className="muted">
                      {" "}
                      ·{" "}
                      {n(cur.id)
                        ? `used in ${n(cur.id)} video${n(cur.id) === 1 ? "" : "s"}, last ${new Date(uses[cur.id].last).toLocaleDateString()}`
                        : "not used"}
                    </span>
                  )}
                </div>
                {cur.text && <p>{cur.text}</p>}
                <p className="gs-credit">
                  {cur.credit ? (
                    <>
                      {cur.credit.by ? <>Photo: {cur.credit.by} · </> : null}
                      {cur.credit.licenseUrl ? (
                        <a href={cur.credit.licenseUrl} target="_blank" rel="noreferrer">
                          {cur.credit.license}
                        </a>
                      ) : (
                        cur.credit.license
                      )}
                      {cur.credit.source ? <> · {cur.credit.source}</> : null}
                      {cur.credit.url ? (
                        <>
                          {" "}
                          ·{" "}
                          <a href={cur.credit.url} target="_blank" rel="noreferrer">
                            source page
                          </a>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <span className="muted">
                      Credit not recorded{cur.a?.created_by ? ` (added by ${cur.a.created_by})` : ""}.
                    </span>
                  )}
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
export function BrandPicker({
  id,
  select,
  compact = false,
}: {
  id?: string | null;
  select: (id: string | null) => void;
  compact?: boolean;
}) {
  const { brands, draft, edit, saved, synced } = useBrands();
  const current = brands.find((b) => b.id === id);
  return (
    <div className={compact ? "gs-brand-compact" : "psec pl-brand"}>
      <h3>Brand images</h3>
      <div className="btnrow">
        <select aria-label="Brand library" value={id || ""} onChange={(e) => select(e.target.value || null)}>
          <option value="">No brand</option>
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} · {b.images.length}
            </option>
          ))}
        </select>
        {current && (
          <button className="btn sm" onClick={() => edit(current)}>
            Edit
          </button>
        )}
        <button className="btn sm" onClick={() => edit({ id: "", name: "", rev: 0, images: [] })}>
          New brand
        </button>
      </div>
      {!compact && current && <span className="muted">New scenes use matching photos from {current.name}.</span>}
      {draft && (
        <BrandEditor
          initial={draft}
          synced={synced}
          close={() => edit(null)}
          save={(b) => {
            saved(b);
            select(b.id);
          }}
        />
      )}
    </div>
  );
}
function BrandEditor({
  initial,
  close,
  save,
  synced,
}: {
  synced: (b: Brand) => void;
  initial: Brand;
  close: () => void;
  save: (b: Brand) => void;
}) {
  const lib = useAssets(),
    { toast } = useApp();
  const [filter, find] = useState("");
  const [brand, set] = useState(initial),
    [busy, wait] = useState(false);
  const images = lib.assets?.filter((a) => a.kind === "image" && a.status === "ready") || [];
  const [own, setOwn] = useState<Map<string, Asset> | null>(initial.images.length ? null : new Map());
  useEffect(() => {
    if (!initial.images.length) return;
    api
      .assetsByIds(initial.images.map((i) => i.id))
      .then((list) => setOwn(new Map(list.map((a) => [a.id, a]))))
      .catch((e) => {
        setOwn(new Map());
        toast(e.message);
      });
  }, [initial.id, toast]);
  const photo = (id: string) => lib.assets?.find((x) => x.id === id) || own?.get(id);
  const [uploading, setUploading] = useState(false);
  const revision = useRef(initial.rev);
  const [states, setStates] = useState<Record<string, "working" | "failed" | "done">>({});
  const active = useRef(new Set<string>());
  const touched = useRef(new Set<string>());
  const queue = useRef(Promise.resolve());
  const locked = busy || uploading;
  const cancel = () => {
    if (!locked) close();
  };
  const addUpload = (file: Asset) => {
    const add = async () => {
      let asset = file;
      if (!asset.type.startsWith("image/") && asset.kind !== "image") {
        if (/^(audio|video)\//.test(asset.type)) throw new Error("Choose an image. This file is in the library.");
        for (let i = 0; i < 30 && asset.status !== "failed" && asset.status !== "ready"; i++) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          asset = await api.asset(file.id);
        }
        if (asset.kind !== "image") throw new Error("Could not verify this image. Check the library.");
      }
      if (initial.id) {
        const { brand: updated } = await call<{
          brand: Brand;
        }>("POST", "/api/plans/brands/add", {
          brandId: initial.id,
          asset: asset.id,
          rev: revision.current,
        });
        revision.current = updated.rev;
        synced(updated);
      }
      const rev = revision.current;
      set((prev) => ({
        ...prev,
        rev,
        images: prev.images.some((x) => x.id === asset.id)
          ? prev.images
          : [...prev.images, { id: asset.id, description: "" }],
      }));
      await lib.load();
    };
    const next = queue.current.then(add);
    queue.current = next.catch(() => {});
    return next;
  };
  useEffect(() => {
    for (const i of brand.images) {
      if (active.current.size >= 2) break;
      if (
        i.description ||
        states[i.id] ||
        active.current.has(i.id) ||
        touched.current.has(i.id) ||
        photo(i.id)?.status !== "ready"
      )
        continue;
      active.current.add(i.id);
      setStates((prev) => ({ ...prev, [i.id]: "working" }));
      const describe = async () => {
        for (let n = 0; n < 35; n++) {
          const result = await call<{
            description?: string;
            pending?: boolean;
          }>("POST", "/api/plans/brands/describe/" + i.id);
          if (result.description) {
            const description = result.description;
            if (!touched.current.has(i.id))
              set((prev) => ({
                ...prev,
                images: prev.images.map((x) => (x.id === i.id && !x.description ? { ...x, description } : x)),
              }));
            return;
          }
          if (!result.pending) break;
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
        throw new Error("Description timed out");
      };
      describe()
        .then(
          () => setStates((prev) => ({ ...prev, [i.id]: "done" })),
          () => setStates((prev) => ({ ...prev, [i.id]: "failed" })),
        )
        .finally(() => active.current.delete(i.id));
    }
  }, [brand.images, images, own, states]);
  const remove = (id: string) => {
    touched.current.delete(id);
    setStates((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    set((prev) => ({ ...prev, images: prev.images.filter((i) => i.id !== id) }));
  };
  async function submit() {
    wait(true);
    try {
      save(
        (
          await call<{
            brand: Brand;
          }>("POST", "/api/plans/brands", brand)
        ).brand,
      );
    } catch (e) {
      toast((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="scrim on" onClick={cancel} />
      <div className="dialog" role="dialog" aria-label="Brand images">
        <div className="dhead">
          <h2>Brand images</h2>
          <button className="btn sm" disabled={locked} onClick={cancel}>
            {initial.id ? "Close" : "Cancel"}
          </button>
        </div>
        <div className="dbody">
          <input
            type="text"
            className="field"
            placeholder="Brand name"
            aria-label="Brand name"
            maxLength={80}
            value={brand.name}
            onChange={(e) => set({ ...brand, name: e.target.value })}
          />
          <p className="muted">
            {initial.id
              ? "Uploads and links are added immediately. Save other edits below."
              : "Uploads and links are selected automatically. Save to create this brand."}{" "}
            Ollama describes each photo. You can edit the text.
          </p>
          <Uploader compact accept="image/*" onBusy={setUploading} onAdded={addUpload} />
          {brand.images.map((i) => {
            const a = photo(i.id);
            const failed = a?.status === "failed" || (a?.status === "ready" && a.kind !== "image");
            const status = failed
              ? "Invalid image — remove it"
              : !a
                ? "Loading photo…"
                : a.status !== "ready"
                  ? "Preparing photo…"
                  : states[i.id] === "failed"
                    ? "Description unavailable"
                    : states[i.id] === "done"
                      ? a.name
                      : "Describing photo…";
            return (
              <div className="gs-brand-row" key={i.id}>
                {a && !failed ? (
                  <img alt={a.name} src={a.thumb || a.url} />
                ) : (
                  <span>{lib.assets && own ? "Missing" : "…"}</span>
                )}
                <textarea
                  rows={3}
                  className="grow"
                  placeholder={status}
                  aria-label={"Describe " + i.id}
                  value={i.description}
                  maxLength={250}
                  onChange={(e) => {
                    touched.current.add(i.id);
                    const description = e.target.value;
                    set((prev) => ({
                      ...prev,
                      images: prev.images.map((x) => (x.id === i.id ? { ...x, description } : x)),
                    }));
                  }}
                />
                {states[i.id] === "failed" && !i.description && (
                  <button
                    className="linkbtn"
                    onClick={() => {
                      touched.current.delete(i.id);
                      setStates((prev) => {
                        const next = { ...prev };
                        delete next[i.id];
                        return next;
                      });
                    }}
                  >
                    Retry
                  </button>
                )}
                <button className="linkbtn" onClick={() => remove(i.id)}>
                  Remove
                </button>
              </div>
            );
          })}

          <BrowseBar title="Library" count={images.length} query={filter} change={find} hint="Search photos" />
          <div className="agrid small">
            {images
              .filter((a) => matches(filter, a.name, a.meta.brandDescription))
              .map((a) => {
                const on = brand.images.some((i) => i.id === a.id);
                return (
                  <AssetTile
                    key={a.id}
                    a={a}
                    on={on}
                    onClick={() =>
                      on ? remove(a.id) : set({ ...brand, images: [...brand.images, { id: a.id, description: "" }] })
                    }
                  />
                );
              })}
          </div>
        </div>
        <div className="dhead">
          <button
            className="btn primary"
            disabled={locked || !brand.name.trim() || !brand.images.length}
            onClick={submit}
          >
            Save brand · {brand.images.length} images
          </button>
        </div>
      </div>
    </>
  );
}
