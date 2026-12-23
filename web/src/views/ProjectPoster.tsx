import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectSummary } from "../lib/api";
import { normalizeSpec } from "../lib/spec";
import { Icon } from "../icons";
import { MiniCanvas } from "./MiniCanvas";
export function ProjectPoster({ project }: { project: ProjectSummary }) {
  const poster = project.last_render?.poster;
  if (poster) return <img loading="lazy" src={poster} alt="" />;
  if (!project.draft_poster) return <Icon n={project.media_type === "slideshow" ? "copy" : "film"} />;
  return <DraftPoster format={project.format} draft={project.draft_poster} />;
}
function DraftPoster({ format, draft }: { format: string; draft: NonNullable<ProjectSummary["draft_poster"]> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, show] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") {
      show(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          show(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const spec = useMemo(() => normalizeSpec({ format, scenes: [{ ...draft.scene, enter: "none" }] }), [format, draft]);
  const assets = useMemo(() => new Map(draft.assets.map((a) => [a.id, a])), [draft]);
  return (
    <span className="draft-poster" ref={ref} aria-hidden="true">
      {visible && <MiniCanvas spec={spec} sc={spec.scenes[0]} assets={assets} />}
    </span>
  );
}
