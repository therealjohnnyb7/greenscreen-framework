import { BrowseBar, NoMatches, matches } from "./Browse";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../App";
import { Icon } from "../icons";
import { api, fmtDur, fmtSize, uploadFile, type Asset } from "../lib/api";
export type Kind = "video" | "image" | "audio";
export function useAssets() {
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const load = useCallback(
    () =>
      api
        .assets()
        .then(setAssets)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  const busy = !!assets?.some((a) => a.status !== "ready" && a.status !== "failed");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [busy, load]);
  return { assets, load, setAssets };
}
export function statusChip(a: Asset) {
  if (a.status === "ready") return null;
  if (a.status === "failed")
    return (
      <span className="chip fail" title={a.error || ""}>
        failed
      </span>
    );
  const pct = a.progress ? ` ${Math.round(a.progress * 100)}%` : "";
  return <span className="chip warn">{a.status === "preparing" ? (a.message || "preparing") + pct : a.status}</span>;
}
export const usesLabel = (n: number) => (n ? `used ${n}×` : "not used");
export function AssetTile({
  a,
  on,
  onClick,
  num,
  uses,
}: {
  a: Asset;
  on?: boolean;
  onClick?: () => void;
  num?: number;
  uses?: number;
}) {
  const src = a.thumb || (a.kind === "image" ? a.url : null);
  return (
    <button className={"atile" + (on ? " on" : "")} onClick={onClick} title={a.name}>
      <span className="aimg">
        {src ? (
          <img src={src} alt="" loading="lazy" />
        ) : (
          <Icon n={a.kind === "audio" ? "mic" : a.kind === "video" ? "film" : "image"} />
        )}
        <span className="akind">
          {a.kind === "unknown" ? "…" : a.kind}
          {a.meta.duration ? " · " + fmtDur(a.meta.duration) : ""}
        </span>
        {num != null && <span className="ordn">{num}</span>}
        {uses != null && <span className="gs-uses">{usesLabel(uses)}</span>}
      </span>
      <span className="aname">{a.name}</span>
      <span className="ameta">
        {statusChip(a) || (
          <span>
            {a.meta.w ? `${a.meta.w}×${a.meta.h}` : fmtSize(a.size)}
            {a.kind === "video" && a.meta.fps ? ` · ${Math.round(a.meta.fps)} fps` : ""}
          </span>
        )}
      </span>
    </button>
  );
}
export function Uploader({
  onAdded,
  accept,
  compact,
  onBusy,
}: {
  onBusy?: (busy: boolean) => void;
  onAdded: (a: Asset) => void | Promise<void>;
  accept?: string;
  compact?: boolean;
}) {
  const { toast } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<
    {
      name: string;
      f: number;
    }[]
  >([]);
  const [over, setOver] = useState(false);
  const [link, setLink] = useState("");
  const count = useRef(0);
  const send = async (files: File[]) => {
    count.current++;
    onBusy?.(true);
    for (const file of files) {
      setBusy((b) => [...b, { name: file.name, f: 0 }]);
      try {
        const a = await uploadFile(file, (f) => setBusy((b) => b.map((x) => (x.name === file.name ? { ...x, f } : x))));
        await onAdded(a);
      } catch (e) {
        toast(`${file.name}: ${(e as Error).message}`);
      } finally {
        setBusy((b) => b.filter((x) => x.name !== file.name));
      }
    }
    count.current--;
    onBusy?.(count.current > 0);
  };
  const importLink = async () => {
    const u = link.trim();
    if (!u) return;
    count.current++;
    onBusy?.(true);
    setBusy((b) => [...b, { name: u, f: 0.5 }]);
    try {
      await onAdded(await api.fromUrl(u));
      setLink("");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      count.current--;
      onBusy?.(count.current > 0);
      setBusy((b) => b.filter((x) => x.name !== u));
    }
  };
  return (
    <div
      className={"uploader" + (over ? " over" : "") + (compact ? " compact" : "")}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        send([...e.dataTransfer.files]);
      }}
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={accept || "video/*,image/*,audio/*"}
        onChange={(e) => {
          send([...(e.target.files || [])]);
          e.target.value = "";
        }}
      />
      <div className="uprow">
        <button className="btn primary" onClick={() => input.current?.click()}>
          <Icon n="upload" />
          Upload files
        </button>
        <span className="muted">
          {accept?.startsWith("image/") && !accept.includes("video") ? "or drop photos here" : "or drop files here"}
        </span>
      </div>
      <div className="uprow">
        <input
          type="text"
          className="linkin"
          placeholder="…or paste a link to a file (https://…)"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && importLink()}
        />
        <button className="btn" disabled={!link.trim()} onClick={importLink}>
          <Icon n="link" />
          Import
        </button>
      </div>
      {busy.map((b) => (
        <div className="upbar" key={b.name}>
          <span>{b.name}</span>
          <i style={{ width: `${Math.round(b.f * 100)}%` }} />
        </div>
      ))}
    </div>
  );
}
export function LibraryView() {
  const { toast } = useApp();
  const { assets, load, setAssets } = useAssets();
  const [kind, setKind] = useState<"all" | Kind>("all");
  const [query, search] = useState("");
  const [sel, setSel] = useState<Asset | null>(null);
  const shown = (assets || []).filter(
    (a) => (kind === "all" || a.kind === kind) && matches(query, a.name, a.meta.brandDescription),
  );
  return (
    <div className="pad browse-page library-page">
      <Uploader
        onAdded={(a) => {
          setAssets((x) => [a, ...(x || [])]);
          load();
        }}
      />
      <BrowseBar
        title="Library"
        count={shown.length}
        query={query}
        change={search}
        hint="Search files or photo descriptions"
      >
        <div className="seg">
          {(["all", "video", "image", "audio"] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "all" ? "All" : k === "video" ? "Videos" : k === "image" ? "Images" : "Audio"}
            </button>
          ))}
        </div>
      </BrowseBar>
      {assets === null ? (
        <div className="empty">
          <span className="spin" />
        </div>
      ) : !shown.length && query ? (
        <NoMatches clear={() => search("")} />
      ) : !shown.length ? (
        <div className="empty">
          <b>Nothing here yet</b>Upload a talking clip and a background.
        </div>
      ) : (
        <div className="agrid">
          {shown.map((a) => (
            <AssetTile key={a.id} a={a} onClick={() => setSel(a)} />
          ))}
        </div>
      )}
      {sel && (
        <AssetDialog
          a={sel}
          onClose={() => setSel(null)}
          onChange={(a) => {
            setSel(a);
            load();
          }}
          onDelete={async () => {
            await api.deleteAsset(sel.id).catch((e) => toast(e.message));
            setSel(null);
            load();
          }}
        />
      )}
    </div>
  );
}
function AssetDialog({
  a,
  onClose,
  onChange,
  onDelete,
}: {
  a: Asset;
  onClose: () => void;
  onChange: (a: Asset) => void;
  onDelete: () => void;
}) {
  const { toast } = useApp();
  const [name, setName] = useState(a.name);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <div className="scrim on" onClick={onClose} />
      <div className="dialog" role="dialog" aria-label={a.name}>
        <div className="dhead">
          <h2>{a.name}</h2>
          <button className="iconbtn" aria-label="Close" onClick={onClose}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          {a.kind === "video" ? (
            <video className="amedia" src={a.url} controls playsInline poster={a.thumb || undefined} />
          ) : a.kind === "audio" ? (
            <audio src={a.url} controls style={{ width: "100%" }} />
          ) : (
            <img className="amedia" src={a.image || a.url} alt="" />
          )}
          <div className="prow">
            <label>Name</label>
            <input type="text" className="grow" value={name} onChange={(e) => setName(e.target.value)} />
            <button
              className="btn sm"
              disabled={name === a.name || !name.trim()}
              onClick={async () => {
                try {
                  onChange(await api.renameAsset(a.id, name));
                } catch (e) {
                  toast((e as Error).message);
                }
              }}
            >
              Save
            </button>
          </div>
          {a.meta.brandDescription && <div className="muted">{a.meta.brandDescription}</div>}
          <div className="facts">
            <span className="chip">{a.kind}</span>
            {statusChip(a)}
            {a.meta.w ? (
              <span className="chip">
                {a.meta.w}×{a.meta.h}
              </span>
            ) : null}
            {a.meta.duration ? <span className="chip">{fmtDur(a.meta.duration)}</span> : null}
            {a.meta.fps ? <span className="chip">{a.meta.fps} fps source</span> : null}
            {a.meta.variants?.rife ? (
              <span className="chip pass">RIFE 60 fps · {a.meta.variants.rife.repaired || 0} frozen frames fixed</span>
            ) : null}
            <span className="chip">{fmtSize(a.size)}</span>
          </div>
          {a.error && <div className="note bad">{a.error}</div>}
          {a.cutout && (
            <div className="cutrow">
              <img src={a.cutout} alt="cutout" />
              <span className="muted">
                Cutout frame (what the editor places). The render uses the full matte with the mask look you pick.
              </span>
            </div>
          )}
          {a.words.length > 0 && <div className="note">{a.words.map((w) => w.w).join(" ")}</div>}
        </div>
        <div className="dfoot">
          <a className="btn sm" href={a.url} download={a.name}>
            <Icon n="download" />
            Original
          </a>
          <button
            className="btn sm"
            onClick={async () => {
              try {
                onChange(await api.prepareAsset(a.id));
                toast("Preparing again");
              } catch (e) {
                toast((e as Error).message);
              }
            }}
          >
            <Icon n="refresh" />
            Prepare again
          </button>
          <div className="grow" />
          {confirm ? (
            <>
              <span className="muted">Delete?</span>
              <button className="btn sm danger" onClick={onDelete}>
                Yes, delete
              </button>
              <button className="btn sm" onClick={() => setConfirm(false)}>
                No
              </button>
            </>
          ) : (
            <button className="btn sm danger" onClick={() => setConfirm(true)}>
              <Icon n="trash" />
              Delete
            </button>
          )}
        </div>
      </div>
    </>
  );
}
