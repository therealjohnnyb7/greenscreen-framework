import type { ReactNode } from "react";
export function matches(query: string, ...fields: (string | null | undefined)[]) {
  const haystack = fields.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}
export function BrowseBar({
  title,
  count,
  query,
  change,
  hint,
  children,
}: {
  title: string;
  count?: number;
  query: string;
  change: (value: string) => void;
  hint: string;
  children?: ReactNode;
}) {
  return (
    <div className="browse-bar">
      <h2>
        {title} {count != null && <span className="pl-count">{count}</span>}
      </h2>
      <input
        type="search"
        className="browse-search"
        aria-label={hint}
        placeholder={hint}
        value={query}
        onChange={(e) => change(e.target.value)}
      />
      {children}
    </div>
  );
}
export function NoMatches({ clear }: { clear: () => void }) {
  return (
    <div className="empty no-matches">
      No matches{" "}
      <button className="linkbtn" onClick={clear}>
        Clear search
      </button>
    </div>
  );
}
