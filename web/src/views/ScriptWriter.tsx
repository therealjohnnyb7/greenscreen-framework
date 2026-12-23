import { spokenNumbers } from "../lib/spokenNumbers";
import { useState } from "react";
import { call } from "../lib/api";
import { autoDur, splitScript, words, type PlanData } from "../lib/plan";
import { VIDEO_STYLES } from "../lib/videoStyle";
export function ScriptWriter({ data, apply }: { data: PlanData; apply: (script: string, lines: string[]) => void }) {
  const [brief, setBrief] = useState("");
  const [seconds, setSeconds] = useState("30");
  const [useSource, setSource] = useState(true);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, wait] = useState(false);
  const [error, setError] = useState("");
  const lines = splitScript(draft ?? "", data.settings);
  const duration = lines.reduce((total, t) => total + autoDur(t, data.settings), 0);
  const source = useSource ? data.script.trim() : "";
  async function generate(refine = false) {
    wait(true);
    setError("");
    try {
      const answer = await call<{
        script: string;
      }>("POST", "/api/plans/script", {
        brief,
        seconds: Number(seconds),
        source: refine ? draft : source,
        settings: data.settings,
        style: data.style,
        brandId: data.brandId,
        personaId: data.personaId,
        avatarId: data.avatarId,
        intro: data.intro,
      });
      setDraft(answer.script);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const invalid = lines.length > 50 || lines.some((t) => !words(t) || t.length > 4000);
  return (
    <section className="script-writer" aria-label="AI script writer">
      <div className="btnrow">
        <b className="grow">Write with AI</b>
        <label>
          Target{" "}
          <input
            className="num"
            disabled={busy}
            type="number"
            min={5}
            max={180}
            value={seconds}
            onChange={(e) => setSeconds(e.target.value)}
          />{" "}
          s
        </label>
      </div>
      <textarea
        aria-label="Script brief"
        maxLength={4000}
        value={brief}
        disabled={busy}
        placeholder="What should the video say? Include the hook, facts, tone and call to action."
        onChange={(e) => setBrief(e.target.value)}
      />
      {data.script.trim() && (
        <label>
          <input type="checkbox" checked={useSource} disabled={busy} onChange={(e) => setSource(e.target.checked)} />{" "}
          Revise the current script
        </label>
      )}
      {data.style && (
        <span className="muted">
          {VIDEO_STYLES[data.style].name}: {VIDEO_STYLES[data.style].script}
        </span>
      )}
      {data.brandId && <span className="muted">Uses the selected brand and photo descriptions.</span>}
      <button
        className="btn sm"
        onClick={() => generate()}
        disabled={busy || (!brief.trim() && !source) || !Number.isInteger(+seconds) || +seconds < 5 || +seconds > 180}
      >
        {busy ? "Writing…" : draft ? "Try another draft" : source ? "Rewrite script" : "Generate script"}
      </button>
      {error && (
        <span className="pl-bad" role="alert">
          {error}
        </span>
      )}
      {draft !== null && (
        <>
          <label>
            Draft · {words(draft)} words · {lines.length} clips · ~{duration}s
            <textarea
              aria-label="Script draft"
              maxLength={40000}
              rows={7}
              disabled={busy}
              value={draft}
              onBlur={(e) => setDraft(spokenNumbers(e.target.value))}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button className="linkbtn" disabled={busy || !brief.trim() || !draft.trim()} onClick={() => generate(true)}>
            Revise draft using brief
          </button>
          {invalid && <span className="pl-bad">Use up to 50 clips with spoken text in each.</span>}
          <button
            className="btn primary"
            disabled={busy || invalid || !lines.length}
            onClick={() => {
              if (
                data.segments.length &&
                !confirm("Replace the current script and draft clips? This resets their timing and backgrounds.")
              )
                return;
              apply(spokenNumbers(draft.trim()), lines);
            }}
          >
            {data.segments.length ? "Replace script and clips" : "Use script & split"}
          </button>
        </>
      )}
    </section>
  );
}
