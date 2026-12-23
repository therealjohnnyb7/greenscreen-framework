import { useEffect, useState } from "react";
import { useApp } from "../App";
import { api } from "../lib/api";
const CLI = `# export GREENSCREEN_URL=${location.origin}   (token in ~/.config/greenscreen/agent.token)
greenscreen upload talk1.mp4 talk2.mp4 photo1.jpg photo2.png   # -> asset ids, waits until prepared
greenscreen make "My first video" \\
    --scene talk1.mp4:photo1.jpg --scene talk2.mp4:photo2.png:left \\
    --render final --out video.mp4                               # files, https links or asset ids
greenscreen example > spec.json                                 # every field: edit it (files/links allowed for clip, background, music)
greenscreen make "Full control" --spec spec.json --render final --out x.mp4
greenscreen patch PROJECT_ID '{"scenes": {"1": {"keys": [{"t": 2, "x": 0.2, "y": -0.1, "h": 0.7, "ease": "drag"}]}}}'
greenscreen patch PROJECT_ID '{"style": {"captions": {"lines": 2, "maxWords": 7}}, "scenes": {"0": {"capPos": {"x": 0.5, "y": 0.3}}}}'
greenscreen render PROJECT_ID --quality preview --out p.mp4     # render an existing project
greenscreen download JOB_ID                                     # save the finished file
greenscreen get PROJECT_ID > spec.json ; greenscreen put PROJECT_ID spec.json
greenscreen list | assets | jobs | help`;
const CURL = `T=$(cat ~/.config/greenscreen/agent.token); H="Authorization: Bearer $T"; U=${location.origin}
curl -s -H "$H" -H "Content-Type: video/mp4" --data-binary @talk.mp4 "$U/api/assets?name=talk.mp4"
curl -s -H "$H" "$U/api/assets/ASSET_ID"                    # wait for status "ready"
curl -s -H "$H" -H "Content-Type: application/json" -d '{"name":"Test","spec":{"scenes":[{"clip":"CLIP_ID","background":"BG_ID"}]}}' $U/api/projects
curl -s -X PATCH -H "$H" -H "Content-Type: application/json" -d '{"scenes":{"0":{"crop":{"b":0.15}}}}' $U/api/projects/PROJECT_ID
curl -s -H "$H" -H "Content-Type: application/json" -d '{"quality":"final"}' $U/api/projects/PROJECT_ID/render
curl -s -H "$H" "$U/api/jobs/JOB_ID"                        # wait for status "done"
curl -s -H "$H" -OJ "$U/api/jobs/JOB_ID/download"   # -OJ keeps the file name`;
export function ApiView() {
  const { toast } = useApp();
  const [help, setHelp] = useState<Record<string, unknown>>();
  const [failed, fail] = useState(false);
  const [section, choose] = useState("CLI");
  const [topic, select] = useState("");
  useEffect(() => {
    api
      .help()
      .then(setHelp)
      .catch(() => fail(true));
  }, []);
  const text =
    section === "CLI"
      ? CLI
      : section === "curl"
        ? CURL
        : JSON.stringify(section === "Example spec" ? help?.example_spec : topic ? help?.[topic] : help, null, 2);
  return (
    <div className="pad api-page">
      <h2>API &amp; CLI</h2>
      <p className="muted">
        Agents use a token (<code>gsa_…</code>); the browser uses the site sign-in. The complete reference is available
        at{" "}
        <a href="/api/help" target="_blank" rel="noreferrer">
          /api/help
        </a>
        .
      </p>
      <section className="agentcard">
        <div className="api-tools">
          <div className="seg" role="group" aria-label="Documentation">
            {["CLI", "curl", "Example spec", "API reference"].map((label) => (
              <button key={label} aria-pressed={section === label} onClick={() => choose(label)}>
                {label}
              </button>
            ))}
          </div>
          {section === "API reference" && help && (
            <select aria-label="Reference topic" value={topic} onChange={(e) => select(e.target.value)}>
              <option value="">All topics</option>
              {Object.keys(help).map((key) => (
                <option key={key} value={key}>
                  {key.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn sm"
            disabled={!text}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                toast("Copied " + section);
              } catch {
                toast("Select and copy the text below.");
              }
            }}
          >
            Copy {section}
          </button>
        </div>
        {text ? (
          <pre className="code" tabIndex={0}>
            {text}
          </pre>
        ) : failed ? (
          "Could not load the reference. Reload to try again."
        ) : (
          <span className="spin" />
        )}
      </section>
    </div>
  );
}
