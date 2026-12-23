import { usePersonas, selectedPersona, PersonaCard, unlinkedLooks } from "./Persona";
import { spokenNumbers } from "../lib/spokenNumbers";
import { useEffect, useRef, useState } from "react";
import { api, call, type Avatar, type Retake } from "../lib/api";
import { autoDur, modelLimits, type PlanSettings } from "../lib/plan";
import "../retake.css";
type Draft = {
  text: string;
  prompt: string;
  personaId: number | null;
  avatarId: string | null;
  avatar: string | null;
  dur: number;
  settings: PlanSettings;
};
type Quote = {
  id: string;
  total: number;
  enough: boolean | null;
  prompt: string;
};
export function SceneRetake({
  project,
  scene,
  clip,
  number,
  close,
  started,
}: {
  project: string;
  scene: string;
  clip: string;
  number: number;
  close: () => void;
  started: (take: Retake) => void;
}) {
  const directory = usePersonas();
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Draft>();
  const limits = modelLimits(draft?.settings.model ?? "");
  const person = selectedPersona(directory.people, draft?.personaId, draft?.avatarId);
  const [avatars, setAvatars] = useState<Avatar[]>([]);
  const [quote, setQuote] = useState<Quote>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    let active = true;
    const dialog = ref.current!;
    dialog.showModal();
    Promise.all([call<Draft>("POST", "/api/plans/retake", { project, scene, clip }), api.avatars()])
      .then(([source, list]) => {
        if (active) {
          setDraft(source);
          setAvatars(list);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
      dialog.close();
    };
  }, [project, scene, clip]);
  const update = (patch: Partial<Draft>) => {
    setDraft((d) => d && { ...d, ...patch });
    setQuote(undefined);
    setError("");
  };
  async function submit() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      if (!quote) {
        setQuote(
          await call<Quote>("POST", "/api/plans/retake/quote", {
            project,
            scene,
            clip,
            text: draft.text,
            dur: draft.dur,
            personaId: draft.personaId,
            avatarId: draft.avatarId,
            prompt: draft.prompt,
          }),
        );
      } else {
        const result = await api.sendPlan(quote.id, quote.total);
        const seg = result.plan.data.segments[0];
        if (seg.status === "failed") throw Error(seg.error || "Generation failed.");
        started({ id: quote.id, scene, clip, status: "generating", error: null });
      }
    } catch (e) {
      setError((e as Error).message);
      setQuote(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      role="dialog"
      className="retake"
      aria-labelledby="retake-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <h2 id="retake-title">Regenerate scene {number}</h2>
      <p>
        Only this talking clip will change. Its trim and captions will be rebuilt. The original stays in the Library.
      </p>
      {!draft && !error && <span className="spin" />}
      {draft && (
        <fieldset disabled={busy}>
          <label>
            Scene script
            <textarea
              autoFocus
              maxLength={4000}
              rows={5}
              value={draft.text}
              onBlur={(e) => {
                const text = spokenNumbers(e.target.value);
                if (text !== e.target.value) update({ text });
              }}
              onChange={(e) =>
                update({ text: e.target.value, ...(manual ? {} : { dur: autoDur(e.target.value, draft.settings) }) })
              }
            />
          </label>
          <small>
            Use {"{braces}"} for actions or delivery. {draft.settings.model} · {draft.settings.resolution} ·{" "}
            {draft.settings.aspect}
          </small>
          {directory.error && <div className="note bad">{directory.error}</div>}
          {person && <PersonaCard person={person} />}
          <div className="take-options">
            <label>
              Persona
              <select
                value={draft.personaId ? String(draft.personaId) : person ? String(person.id) : draft.avatarId || ""}
                onChange={(e) => {
                  const value = e.target.value;
                  update({ personaId: Number(value) || null, avatarId: value.startsWith("v") ? value : null });
                }}
              >
                <option value="" disabled={!draft.avatar}>
                  {draft.avatar ? "Original reference image" : "Choose a persona"}
                </option>
                {directory.people?.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.photos.length}>
                    {p.name}
                  </option>
                ))}
                {(unlinkedLooks(directory.people, avatars) ?? avatars.filter((a) => a.id === draft.avatarId)).map(
                  (a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              Seconds
              <input
                type="number"
                min={limits.min}
                max={limits.max}
                step={1}
                value={draft.dur || ""}
                onChange={(e) => {
                  setManual(true);
                  update({ dur: Number(e.target.value) });
                }}
              />
            </label>
          </div>
          <details>
            <summary>Video prompt</summary>
            <textarea
              aria-label="Video prompt"
              maxLength={19000}
              rows={4}
              value={draft.prompt}
              onChange={(e) => update({ prompt: e.target.value })}
            />
            <small>
              Keep {"{script}"} where the scene script should go. Persona instructions are added automatically.
            </small>
          </details>
          {quote && (
            <details>
              <summary>Full prompt for this take</summary>
              <pre>{quote.prompt}</pre>
            </details>
          )}
          {quote?.enough === false && <p role="alert">Insufficient VidLab credit.</p>}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="btnrow">
        <button className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={
            busy ||
            !draft?.text.trim() ||
            !draft.prompt.trim() ||
            !Number.isInteger(draft.dur) ||
            draft.dur < limits.min ||
            draft.dur > limits.max ||
            !(draft.personaId || draft.avatarId || draft.avatar) ||
            quote?.enough === false
          }
          onClick={submit}
        >
          {busy ? "Working…" : quote ? "Generate and replace · $" + quote.total.toFixed(3) : "Get price"}
        </button>
      </div>
    </dialog>
  );
}
