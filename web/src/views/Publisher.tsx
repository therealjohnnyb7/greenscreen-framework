import { useCallback, useEffect, useState } from "react";
import { useApp } from "../App";
import { Icon } from "../icons";
import {
  api,
  fmtSize,
  type Job,
  type ProjectSummary,
  type PublishActivity,
  type PublishPool,
  type PublishSend,
} from "../lib/api";
const STATUS: Record<string, string> = {
  queued: "waiting to send",
  exporting: "exporting first",
  sending: "sending to the publisher",
  waiting: "in the pool",
  assigned: "given to an account",
  published: "posted",
  failed: "failed",
  expired: "expired in the pool",
  overflow: "no slot in time",
  cancelled: "cancelled",
};
const statusClass = (s: string) =>
  s === "published" ? "pass" : ["failed", "expired", "overflow"].includes(s) ? "fail" : s === "cancelled" ? "" : "warn";
const QUEUED_EVENT = "publish-queued";
const POOL_KEY = "gs.publish.pool";
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
export function usePublishSends(projectId: string) {
  const on = useApp().features.publisher;
  const [sends, setSends] = useState<PublishSend[]>([]);
  const load = useCallback(() => {
    if (on)
      api
        .publishSends(projectId)
        .then(setSends)
        .catch(() => {});
  }, [projectId, on]);
  useEffect(() => {
    load();
    window.addEventListener(QUEUED_EVENT, load);
    return () => window.removeEventListener(QUEUED_EVENT, load);
  }, [load]);
  const open = sends.some((s) => ["queued", "exporting", "sending"].includes(s.status));
  useEffect(() => {
    if (!open) return;
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [open, load]);
  return { sends, load };
}
export function PublishSends({ sends, job, reload }: { sends: PublishSend[]; job: string; reload: () => void }) {
  const { toast } = useApp();
  const mine = sends.filter((s) => s.job_id === job);
  if (!mine.length) return null;
  const cancel = async (s: PublishSend) => {
    try {
      await api.publishCancel(s.id);
      reload();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div className="pubsends">
      {mine.map((s) => (
        <div key={s.id} className="publine" title={s.note || s.caption || ""}>
          <Icon n="send" />
          <span className="grow">
            Publisher · {s.pool_name || "pool"}
            {s.account ? ` · ${s.account}` : ""}
            {s.post_at && s.status !== "waiting" ? ` · ${when(s.post_at)}` : ""}
          </span>
          {s.permalink && (
            <a className="linkbtn" href={s.permalink} target="_blank" rel="noreferrer">
              open
            </a>
          )}
          <span className={"chip " + statusClass(s.status)}>{STATUS[s.status] || s.status}</span>
          {(s.status === "queued" || s.status === "exporting" || s.status === "waiting") && (
            <button
              className="iconbtn"
              aria-label="Take it out of the pool"
              title="Take it out"
              onClick={() => cancel(s)}
            >
              <Icon n="x" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
function usePools() {
  const [pools, setPools] = useState<PublishPool[] | null>(null);
  const [failed, setFailed] = useState("");
  const [pool, setPoolRaw] = useState(() => {
    try {
      return localStorage.getItem(POOL_KEY) || "";
    } catch {
      return "";
    }
  });
  const setPool = (id: string) => {
    setPoolRaw(id);
    try {
      localStorage.setItem(POOL_KEY, id);
    } catch {}
  };
  useEffect(() => {
    api
      .publishPools()
      .then((list) => {
        setPools(list);
        setPoolRaw((cur) =>
          list.some((p) => p.id === cur) ? cur : (list.find((p) => p.status === "active") || list[0])?.id || "",
        );
      })
      .catch((e) => setFailed((e as Error).message));
  }, []);
  return { pools, failed, pool, setPool, chosen: pools?.find((p) => p.id === pool) };
}
function PoolPick({ pools, pool, setPool, chosen, failed }: ReturnType<typeof usePools>) {
  return (
    <>
      <label className="lbl" htmlFor="pubpool">
        Pool
      </label>
      {failed ? (
        <div className="note bad">The publisher did not answer: {failed}</div>
      ) : pools === null ? (
        <span className="spin" />
      ) : !pools.length ? (
        <div className="note bad">No pools yet. Make one in your publisher service.</div>
      ) : (
        <select id="pubpool" value={pool} onChange={(e) => setPool(e.target.value)}>
          {pools.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.status === "paused" ? " (paused)" : ""} · {p.accounts.length} account
              {p.accounts.length === 1 ? "" : "s"} · {p.waiting} waiting
            </option>
          ))}
        </select>
      )}
      {chosen && (
        <div className="muted">
          {chosen.accounts.length ? chosen.accounts.join(", ") : "Projects wait until you add an account."}
          {chosen.status === "paused" ? " Projects wait until you resume the pool." : ""}
        </div>
      )}
    </>
  );
}
export function PublishDialog({
  project,
  rev,
  name,
  job,
  onClose,
  onSent,
  slideshow,
}: {
  project: string;
  rev: number;
  name: string;
  job?: Job;
  slideshow?: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { toast } = useApp();
  const pp = usePools();
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api.publishQueue({ pool: pp.pool, items: [{ project, rev, title, caption }] });
      const x = r.results[0];
      if (x?.result === "failed") throw new Error(x.error || "failed");
      window.dispatchEvent(new Event(QUEUED_EVENT));
      toast(
        x?.result === "already in pool"
          ? "This export is already in that pool."
          : "Queued for the publisher. You can close this window.",
      );
      onSent();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      <div className="scrim on" onClick={busy ? undefined : onClose} />
      <div className="dialog pubdlg" role="dialog" aria-label="Send to publisher">
        <div className="dhead">
          <h2>Send to publisher</h2>
          <button className="iconbtn" aria-label="Close" onClick={busy ? undefined : onClose}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody" style={busy ? { pointerEvents: "none", opacity: 0.6 } : undefined}>
          <b>{name}</b>
          {slideshow && <div className="note">One pool item with the 4:5 photos and the 9:16 MP4.</div>}
          <div className="muted">
            {job?.status === "done"
              ? `Final export ready · ${job.result?.filename || "MP4"}${job.result?.size ? " · " + fmtSize(job.result.size) : ""}`
              : job
                ? "The final export is in progress. It goes to the publisher when it is ready."
                : "Green Screen exports this version first at Max quality, then sends it."}
          </div>
          {error && (
            <div role="alert" className="note bad">
              {error}
            </div>
          )}
          <PoolPick {...pp} />
          <div className="muted">
            Each export includes a thumbnail. Green Screen fills blank titles and captions from the saved scenes.
          </div>
          <label className="lbl" htmlFor="pubtitle">
            Title
          </label>
          <input
            id="pubtitle"
            maxLength={100}
            placeholder="Leave blank to generate a title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <label className="lbl" htmlFor="pubcap">
            Caption
          </label>
          <textarea
            id="pubcap"
            rows={4}
            maxLength={2200}
            placeholder="Leave blank to generate a caption"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
          />
          <div className="muted">The publisher assigns a free slot and posts it.</div>
        </div>
        <div className="dfoot">
          <span className="muted grow">{busy ? "Saving…" : "You can close the window once queued."}</span>
          <button className="btn" onClick={busy ? undefined : onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !pp.pool} onClick={send}>
            {busy ? <span className="spin" /> : <Icon n="send" />}Send to publisher
          </button>
        </div>
      </div>
    </>
  );
}
export function BulkPublishDialog({ projects, onClose }: { projects: ProjectSummary[]; onClose: () => void }) {
  const { toast } = useApp();
  const pp = usePools();
  const [rows, setRows] = useState(() => projects.map((p) => ({ project: p, title: "", caption: "" })));
  const [allCap, setAllCap] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = (p: ProjectSummary) =>
    p.last_render?.quality === "final" && p.last_render.project_rev === p.rev && p.last_render.result?.preset === "max";
  const setRow = (
    i: number,
    ch: Partial<{
      title: string;
      caption: string;
    }>,
  ) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...ch } : x)));
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.publishQueue({
        pool: pp.pool,
        items: rows.map((x) => ({ project: x.project.id, rev: x.project.rev, title: x.title, caption: x.caption })),
      });
      const bad = r.results.filter((x) => x.result === "failed");
      const dup = r.results.filter((x) => x.result === "already in pool").length;
      window.dispatchEvent(new Event(QUEUED_EVENT));
      toast(
        `Queued ${r.results.length - bad.length - dup} for the publisher${dup ? ` · ${dup} already in the pool` : ""}${bad.length ? ` · ${bad.length} failed: ${bad[0].error}` : ""}`,
      );
      onClose();
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <>
      <div className="scrim on" onClick={busy ? undefined : onClose} />
      <div className="dialog pubdlg bulkdlg" role="dialog" aria-label="Send to publisher">
        <div className="dhead">
          <h2>Send {projects.length} to the publisher</h2>
          <button className="iconbtn" aria-label="Close" onClick={busy ? undefined : onClose}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody" style={busy ? { pointerEvents: "none", opacity: 0.6 } : undefined}>
          <PoolPick {...pp} />
          <div className="muted">
            Each export includes a thumbnail. Green Screen fills blank titles and captions from the saved scenes.
          </div>
          <div className="prow">
            <label htmlFor="puball">Same caption for all</label>
            <input
              id="puball"
              maxLength={2200}
              placeholder="Type, then press Set"
              value={allCap}
              onChange={(e) => setAllCap(e.target.value)}
            />
            <button
              className="btn sm"
              disabled={!allCap}
              onClick={() => setRows((r) => r.map((x) => ({ ...x, caption: allCap })))}
            >
              Set
            </button>
          </div>
          <div className="bulkrows">
            {rows.map((r, i) => (
              <div key={r.project.id} className="bulkrow">
                <div className="bulkname">
                  <b>{r.project.name}</b>
                  <span>{r.project.media_type === "slideshow" ? "Carousel + vertical video" : "Video"}</span>
                  <span className="muted">{ready(r.project) ? "Export ready" : "Exports first (a few minutes)"}</span>
                  {r.project.status && r.project.status !== "draft" && (
                    <span className="chip warn">{r.project.status === "posted" ? "posted before" : "sent before"}</span>
                  )}
                </div>
                <div className="bulkctl">
                  <input
                    placeholder="Automatic title"
                    maxLength={100}
                    value={r.title}
                    onChange={(e) => setRow(i, { title: e.target.value })}
                    aria-label={`Title for ${r.project.name}`}
                  />
                  <input
                    placeholder="Automatic caption"
                    maxLength={2200}
                    value={r.caption}
                    onChange={(e) => setRow(i, { caption: e.target.value })}
                    aria-label={`Caption for ${r.project.name}`}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="muted">
            Each project goes into the pool once. The publisher spreads them over the pool's accounts under each
            account's posting rules.
          </div>
        </div>
        <div className="dfoot">
          <span className="muted grow">{busy ? "Saving…" : "You can close the window once queued."}</span>
          <button className="btn" onClick={busy ? undefined : onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !pp.pool} onClick={send}>
            {busy ? <span className="spin" /> : <Icon n="send" />}Send {projects.length} to the publisher
          </button>
        </div>
      </div>
    </>
  );
}
const moving = (x: PublishActivity) => ["queued", "exporting", "sending"].includes(x.status);
const bad = (x: PublishActivity) => ["failed", "expired", "overflow"].includes(x.status);
const labels: Record<string, string> = {
  queued: "Queued",
  exporting: "Exporting",
  sending: "Sending",
  waiting: "In pool",
  assigned: "Planned",
  published: "Posted",
  failed: "Failed",
  expired: "Expired",
  overflow: "No slot",
  cancelled: "Cancelled",
};
export function PublishCorner() {
  const [rows, setRows] = useState<PublishActivity[]>([]);
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return Number(localStorage.getItem("gs.publish.dismissed") || 0);
    } catch {
      return 0;
    }
  });
  useEffect(() => {
    let timer: number,
      version = 0;
    const refresh = async () => {
      clearTimeout(timer);
      const current = ++version;
      if (document.hidden) return;
      try {
        const items = await api.publishActivity();
        if (version !== current) return;
        setOffline(false);
        setRows(items);
        timer = window.setTimeout(refresh, items.some(moving) ? 5000 : 60000);
      } catch {
        if (current !== version) return;
        setOffline(true);
        timer = window.setTimeout(refresh, 15000);
      }
    };
    refresh();
    window.addEventListener(QUEUED_EVENT, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      version++;
      clearTimeout(timer);
      window.removeEventListener(QUEUED_EVENT, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const items = rows.filter((x) => moving(x) || x.updated_at > dismissed);
  if (!items.length) return null;
  const active = items.filter(moving).length;
  const failed = items.filter(bad).length;
  const sent = items.length - active - failed;
  const clear = () => {
    const time = Math.max(...items.map((x) => x.updated_at));
    try {
      localStorage.setItem("gs.publish.dismissed", String(time));
    } catch {}
    setDismissed(time);
    if (!active) setOpen(false);
  };
  return (
    <aside className="pubcorner" aria-label="Publisher sends">
      {open && (
        <div className="pubdetails">
          {items.map((x) => (
            <div key={x.id}>
              <a href={"#/p/" + x.project_id} onClick={() => setOpen(false)}>
                {x.name}
              </a>
              <span className={"chip " + statusClass(x.status)}>
                {labels[x.status] || x.status}
                {x.status === "exporting" && " " + Math.round(100 * x.progress) + "%"}
              </span>
              <small>
                {x.pool_name}
                {x.account ? " · " + x.account : ""}
                {x.note && " · " + x.note}
              </small>
            </div>
          ))}
          {sent + failed > 0 && (
            <button className="btn sm" onClick={clear}>
              Clear finished
            </button>
          )}
        </div>
      )}
      <div className="pubsummary">
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          {active ? <span className="spin" /> : <Icon n="send" />}
          <span role="status">
            Publisher · {sent}/{items.length} sent{failed > 0 && <strong> · {failed} failed</strong>}
            {offline && " · Offline"}
          </span>
        </button>
        {!active && (
          <button aria-label="Dismiss finished sends" onClick={clear}>
            <Icon n="x" />
          </button>
        )}
      </div>
      {!!active && <progress max={items.length} value={sent + failed} aria-label="Finished sends" />}
    </aside>
  );
}
