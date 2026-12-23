import { useEffect, useRef, useState } from "react";
import { href, useApp } from "../App";
import { Icon } from "../icons";
import { ago, api } from "../lib/api";
import type { Plan, PlanStatus } from "../lib/plan";
import { selectedPersona, usePersonas } from "./Persona";
import { matches } from "./Browse";
import { BrandPicker } from "./PlanBackgrounds";
import "../plans.css";
const statuses: Record<PlanStatus, string> = {
  draft: "Draft",
  generating: "Making clips",
  assembling: "Assembling",
  attention: "Needs review",
  done: "Completed",
};
const sorts = {
  "Last updated": (a: Plan, b: Plan) => b.updated_at - a.updated_at,
  "Newest first": (a: Plan, b: Plan) => b.created_at - a.created_at,
  "Oldest first": (a: Plan, b: Plan) => a.created_at - b.created_at,
  "Name A–Z": (a: Plan, b: Plan) => a.name.localeCompare(b.name, undefined, { numeric: true }),
};
function NewPlan({ close }: { close: () => void }) {
  const { go, toast } = useApp();
  const [brandId, setBrandId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const plan = await api.createPlan({ brandId, name: name.trim() || "Untitled plan" });
      go({ view: "plan", id: plan.id });
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="pl-new" aria-label="Create plan" id="create-plan">
      <label>
        Plan name
        <input
          autoFocus
          placeholder="Untitled plan"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) create();
            if (e.key === "Escape" && !busy) close();
          }}
        />
      </label>
      <BrandPicker compact id={brandId} select={setBrandId} />
      <div className="btnrow">
        <button className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy} onClick={create}>
          {busy ? "Creating…" : "Create plan"}
        </button>
      </div>
    </section>
  );
}
const covers = [
  ["#d9d4ff", "#9890eb", "#6456bf"],
  ["#ffdbc4", "#fcab82", "#dc6854"],
  ["#c2e9db", "#73c7b1", "#28877b"],
  ["#cce2ff", "#86b6ee", "#476ec2"],
  ["#f8d3e2", "#e79ac1", "#b94f87"],
  ["#ffeab3", "#f7c35f", "#d88b32"],
];
function Cover({ id, thumb }: { id: string; thumb?: string }) {
  const [failed, setFailed] = useState(false);
  const hash = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  const [paper, mid, ink] = covers[hash % covers.length];
  return (
    <span className="plans-cover" aria-hidden="true">
      {thumb && !failed ? (
        <img loading="lazy" src={thumb} alt="" onError={() => setFailed(true)} />
      ) : (
        <svg viewBox="0 0 52 64" fill="none">
          <path fill={paper} d="M0 0h52v64H0z" />
          <g transform={hash & 8 ? "translate(52 0) scale(-1 1)" : undefined}>
            <path fill={mid} d={hash & 16 ? "M0 19Q16 49 52 30V64H0Z" : "M0 45C29 47 20 24 52 23V64H0Z"} />
            <path fill={ink} d={hash & 32 ? "M0 59Q16 35 52 43V64H0Z" : "M0 42C16 39 29 60 52 48V64H0Z"} />
          </g>
          <path stroke={ink} strokeWidth="2.4" strokeLinecap="round" d="M13 11h23M13 17h15" />
          <path fill="#141034" opacity=".09" d="M0 0h6v64H0z" />
          <path stroke="white" opacity=".4" d="M6 0v64" />
        </svg>
      )}
    </span>
  );
}
const coverId = (plan: Plan) => plan.data.segments.find((s) => s.asset)?.asset;
function PlanEntry({
  plan,
  person,
  thumb,
}: {
  plan: Plan;
  person?: {
    name: string;
    photos: {
      url: string;
    }[];
  };
  thumb?: string;
}) {
  const clips = plan.data.segments;
  const seconds = Math.round(clips.reduce((total, c) => total + c.dur, 0));
  const ready = clips.filter((c) => c.status === "succeeded").length;
  const excerpt =
    plan.data.script.trim() ||
    clips
      .map((c) => c.text)
      .join(" ")
      .trim();
  const portrait = person?.photos[0]?.url;
  return (
    <a
      className="plans-entry"
      aria-label={`${plan.name} · ${statuses[plan.status]} · ${clips.length} clips`}
      href={href({ view: "plan", id: plan.id })}
    >
      <Cover id={plan.id} thumb={thumb} />
      <span className="plans-copy">
        <strong title={plan.name}>{plan.name}</strong>
        <span>{excerpt.slice(0, 320) || "No script yet"}</span>
      </span>
      <span className="plans-person">
        {portrait ? <img src={portrait} loading="lazy" alt="" /> : <Icon n="user" />}
        <span>
          {person?.name ||
            (plan.data.personaId
              ? "Persona #" + plan.data.personaId
              : plan.data.avatarId
                ? "Saved look"
                : plan.data.avatar
                  ? "Photo"
                  : "Unassigned")}
        </span>
      </span>
      <span className="plans-length">
        <span>
          {ready > 0 && ready < clips.length
            ? `${ready}/${clips.length} ready`
            : `${clips.length} clip${clips.length === 1 ? "" : "s"}`}
        </span>
        {!!clips.length && (
          <span>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
        )}
      </span>
      <span className={"plans-state is-" + plan.status}>{statuses[plan.status]}</span>
      <time
        title={new Date(plan.updated_at).toLocaleString() + " · " + plan.updated_by}
        dateTime={new Date(plan.updated_at).toISOString()}
      >
        {ago(plan.updated_at)}
      </time>
      <Icon n="back" className="ico plans-open" />
    </a>
  );
}
export function PlansView() {
  const { people } = usePersonas();
  const [list, setList] = useState<Plan[]>();
  const [error, setError] = useState("");
  const [query, search] = useState("");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<keyof typeof sorts>("Last updated");
  const [grid, setGrid] = useState(() => localStorage.getItem("gs.plans.view") === "grid");
  const [creating, setCreating] = useState(false);
  const [thumbs, setThumbs] = useState(new Map<string, string>());
  const trigger = useRef<HTMLButtonElement>(null);
  const load = () => {
    setError("");
    api
      .plans()
      .then(setList)
      .catch((e) => setError(e.message));
  };
  useEffect(load, []);
  const ids = list?.map(coverId).filter(Boolean).join(",");
  useEffect(() => {
    if (!ids) return;
    api
      .assetsByIds(ids.split(","))
      .then((assets) => setThumbs(new Map(assets.filter((a) => a.thumb).map((a) => [a.id, a.thumb!]))))
      .catch(() => {});
  }, [ids]);
  const person = (p: Plan) => selectedPersona(people, p.data.personaId, p.data.avatarId);
  const results =
    list?.filter((p) =>
      matches(query, p.name, p.data.script, person(p)?.name, p.updated_by, ...p.data.segments.map((c) => c.text)),
    ) ?? [];
  const visible = results.filter((p) => !filter || filter === p.status).sort(sorts[sort]);
  const tabs = [["", "All plans"], ...Object.entries(statuses).filter(([key]) => list?.some((p) => p.status === key))];
  return (
    <div className="pad plans-home">
      <div className="plans-heading">
        <h2>Plans</h2>
        <label className="plans-search">
          <Icon n="search" />
          <input
            type="search"
            aria-label="Search plans"
            placeholder="Name, script or persona…"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button
          ref={trigger}
          className="btn primary"
          aria-expanded={creating}
          aria-controls={creating ? "create-plan" : undefined}
          onClick={() => setCreating(!creating)}
        >
          <Icon n="plus" />
          New plan
        </button>
      </div>
      {creating && (
        <NewPlan
          close={() => {
            setCreating(false);
            trigger.current?.focus();
          }}
        />
      )}
      <div className="plans-bar">
        <div className="plans-tabs" role="group" aria-label="Filter plans by status">
          {tabs.map(([key, title]) => (
            <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>
              {key === "draft" ? "Drafts" : title}
              {list && <span>{key ? results.filter((p) => p.status === key).length : results.length}</span>}
            </button>
          ))}
        </div>
        <label className="plans-sort">
          <Icon n="sort" />
          <select aria-label="Sort plans" value={sort} onChange={(e) => setSort(e.target.value as keyof typeof sorts)}>
            {Object.keys(sorts).map((key) => (
              <option key={key}>{key}</option>
            ))}
          </select>
          <Icon n="chev" />
        </label>
        <div className="plans-toggle" role="group" aria-label="View">
          {["list", "grid"].map((view) => (
            <button
              key={view}
              aria-label={view === "grid" ? "Grid view" : "List view"}
              aria-pressed={grid === (view === "grid")}
              onClick={() => {
                setGrid(view === "grid");
                localStorage.setItem("gs.plans.view", view);
              }}
            >
              <Icon n={view} />
            </button>
          ))}
        </div>
      </div>
      {error ? (
        <div className="empty" role="alert">
          {error}
          <button className="btn" onClick={load}>
            Try again
          </button>
        </div>
      ) : !list ? (
        <div className="empty" role="status">
          <span className="spin" />
          Loading plans…
        </div>
      ) : !list.length ? (
        <div className="empty">
          <b>No plans yet</b>Choose New plan to start a script.
        </div>
      ) : !visible.length ? (
        <div className="empty" role="status">
          No matching plans
          <button
            className="linkbtn"
            onClick={() => {
              search("");
              setFilter("");
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className={grid ? "plans-grid" : "plans-list"}>
          {!grid && (
            <div className="plans-columns" aria-hidden="true">
              <span>Plan</span>
              <span>Persona</span>
              <span>Clips</span>
              <span>Status</span>
              <span>Updated</span>
            </div>
          )}
          {visible.map((p) => (
            <PlanEntry key={p.id} plan={p} person={person(p)} thumb={thumbs.get(coverId(p) || "")} />
          ))}
        </div>
      )}
    </div>
  );
}
