import { AccessoriesView } from "./views/Accessories";
import { BrandsView } from "./views/PlanBackgrounds";
import { Hooks, HookStyles } from "./views/Hooks";
import { PublishCorner } from "./views/Publisher";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Icon } from "./icons";
import { api, type Features, type Me } from "./lib/api";
import { ProjectsView } from "./views/Projects";
import { LibraryView } from "./views/Library";
import { Editor } from "./views/Editor";
import { ApiView } from "./views/ApiView";
import { PlanEditor } from "./views/Planner";
import { PlansView } from "./views/Plans";
import { AvatarsView, AvatarEditor } from "./views/Avatars";
export type Route =
  | {
      view: "brands";
    }
  | {
      view: "hooks";
      id: string;
    }
  | {
      view: "styles";
    }
  | {
      view: "accessories";
    }
  | {
      view: "projects";
      folder?: string;
      archived?: boolean;
    }
  | {
      view: "project";
      id: string;
    }
  | {
      view: "library";
    }
  | {
      view: "api";
    }
  | {
      view: "plans";
    }
  | {
      view: "plan";
      id: string;
    }
  | {
      view: "avatars";
    }
  | {
      view: "avatar";
      id: string;
    };
function parseHash(hash: string): Route {
  const p = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (p[0] === "hooks") return { view: "hooks", id: p[1] || "new" };
  if (p[0] === "brands") return { view: "brands" };
  if (p[0] === "accessories") return { view: "accessories" };
  if (p[0] === "styles") return { view: "styles" };
  if (p[0] === "p" && p[1]) return { view: "project", id: p[1] };
  if (p[0] === "f" && p[1]) return { view: "projects", folder: p[1] };
  if (p[0] === "archived") return { view: "projects", archived: true };
  if (p[0] === "plan" && p[1]) return { view: "plan", id: p[1] };
  if (p[0] === "plans") return { view: "plans" };
  if (p[0] === "avatar" && p[1]) return { view: "avatar", id: p[1] };
  if (p[0] === "avatars") return { view: "avatars" };
  if (p[0] === "library") return { view: "library" };
  if (p[0] === "api") return { view: "api" };
  return { view: "projects" };
}
export const href = (r: Route) =>
  r.view === "hooks"
    ? `#/hooks/${r.id}`
    : r.view === "project"
      ? `#/p/${r.id}`
      : r.view === "plan"
        ? `#/plan/${r.id}`
        : r.view === "avatar"
          ? `#/avatar/${r.id}`
          : r.view === "projects"
            ? r.archived
              ? "#/archived"
              : r.folder
                ? `#/f/${r.folder}`
                : "#/"
            : `#/${r.view}`;
const NO_FEATURES: Features = { video: false, ai: false, publisher: false, similar: false };
const NEEDS: Partial<Record<Route["view"], (f: Features) => boolean>> = {
  plans: (f) => f.video,
  plan: (f) => f.video,
  avatars: (f) => f.video,
  avatar: (f) => f.video,
  accessories: (f) => f.video,
  hooks: (f) => f.video && f.ai,
  styles: (f) => f.video && f.ai,
  brands: (f) => f.video || f.ai,
};
interface Ctx {
  toast: (msg: string) => void;
  go: (r: Route) => void;
  me: Me | null;
  features: Features;
}
const AppCtx = createContext<Ctx>({ toast: () => {}, go: () => {}, me: null, features: NO_FEATURES });
export const useApp = () => useContext(AppCtx);
export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  const [navOpen, setNavOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch((e) => setMsg((e as Error).message))
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 6000);
    return () => clearTimeout(t);
  }, [msg]);
  const go = useCallback((r: Route) => {
    const h = href(r);
    if (location.hash !== h) history.pushState(null, "", h);
    setRoute(r);
    setNavOpen(false);
  }, []);
  const toast = useCallback((m: string) => setMsg(m), []);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const mine = [...document.scripts].map((s) => s.src.match(/\/assets\/index-[^/]+\.js/)?.[0]).find(Boolean);
    if (!mine) return;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const html = await (await fetch("/", { cache: "no-store", credentials: "same-origin" })).text();
        const live = html.match(/\/assets\/index-[^"']+\.js/)?.[0];
        if (live && live !== mine) setStale(true);
      } catch {}
    };
    const t = setInterval(check, 5 * 60000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  const features: Features = { ...NO_FEATURES, ...me?.features };
  const open = (view: Route["view"]) => NEEDS[view]?.(features) ?? true;
  const editing = route.view === "project";
  useEffect(() => {
    document.querySelector(".main > .scroll")?.scrollTo(0, 0);
    setNavOpen(false);
  }, [route]);
  useEffect(() => {
    document.body.classList.toggle("ed", editing);
  }, [editing]);
  return (
    <AppCtx.Provider value={{ toast, go, me, features }}>
      <div className={"app" + (editing ? " ed" : "")}>
        {editing ? (
          <Editor key={route.id} id={route.id} />
        ) : (
          <>
            <header className="top">
              <button
                className="iconbtn navtoggle"
                aria-expanded={navOpen}
                aria-label="Menu"
                onClick={() => setNavOpen(!navOpen)}
              >
                <Icon n="list" />
              </button>
              <h1>
                <a href="#/" style={{ textDecoration: "none" }}>
                  Green Screen
                </a>
                <span className="crumb">
                  {route.view === "brands"
                    ? "Brand images"
                    : route.view === "hooks"
                      ? "Hook Creator"
                      : route.view === "styles"
                        ? "Hook styles"
                        : route.view === "accessories"
                          ? "Accessories"
                          : route.view === "library"
                            ? "Library"
                            : route.view === "api"
                              ? "API"
                              : route.view === "plans" || route.view === "plan"
                                ? "Plans"
                                : route.view === "avatars" || route.view === "avatar"
                                  ? "Personas"
                                  : "Projects"}
                </span>
              </h1>
              <div className="grow" />
            </header>
            <div className="body">
              <nav className={"nav" + (navOpen ? " open" : "")} aria-label="Green Screen">
                <h4>Make</h4>
                <NavLink
                  icon="film"
                  name="Projects"
                  on={route.view === "projects"}
                  onClick={() => go({ view: "projects" })}
                />
                {open("plans") && (
                  <NavLink
                    icon="sparkle"
                    name="Plans"
                    on={route.view === "plans" || route.view === "plan"}
                    onClick={() => go({ view: "plans" })}
                  />
                )}
                {open("hooks") && (
                  <NavLink
                    icon="sparkle"
                    name="Hook Creator"
                    on={route.view === "hooks"}
                    onClick={() => go({ view: "hooks", id: "new" })}
                  />
                )}
                <h4>Assets</h4>
                {open("brands") && (
                  <NavLink
                    icon="images"
                    name="Brand images"
                    on={route.view === "brands"}
                    onClick={() => go({ view: "brands" })}
                  />
                )}
                {open("styles") && (
                  <NavLink
                    icon="list"
                    name="Hook styles"
                    on={route.view === "styles"}
                    onClick={() => go({ view: "styles" })}
                  />
                )}
                {open("avatars") && (
                  <NavLink
                    icon="user"
                    name="Personas"
                    on={route.view === "avatars" || route.view === "avatar"}
                    onClick={() => go({ view: "avatars" })}
                  />
                )}
                {open("accessories") && (
                  <NavLink
                    icon="glasses"
                    name="Accessories"
                    on={route.view === "accessories"}
                    onClick={() => go({ view: "accessories" })}
                  />
                )}
                <NavLink
                  icon="images"
                  name="Library"
                  on={route.view === "library"}
                  onClick={() => go({ view: "library" })}
                />
                <h4>Agents</h4>
                <NavLink icon="bot" name="API & CLI" on={route.view === "api"} onClick={() => go({ view: "api" })} />
              </nav>
              {navOpen && <div className="scrim on" style={{ zIndex: 35 }} onClick={() => setNavOpen(false)} />}
              <main className="main">
                <div className="scroll">
                  {!open(route.view) ? (
                    ready ? (
                      <div className="empty">
                        <b>Not set up</b>This page needs an optional integration. See the README for the setup steps.
                      </div>
                    ) : (
                      <div className="empty">
                        <span className="spin" />
                      </div>
                    )
                  ) : (
                    <>
                      {route.view === "projects" && (
                        <ProjectsView
                          key={route.archived ? "archived" : route.folder || "top"}
                          folder={route.folder || null}
                          archived={!!route.archived}
                        />
                      )}
                      {route.view === "hooks" && <Hooks key={route.id} id={route.id} />}
                      {route.view === "styles" && <HookStyles />}
                      {route.view === "brands" && <BrandsView />}
                      {route.view === "plans" && <PlansView />}
                      {route.view === "plan" && <PlanEditor key={route.id} id={route.id} />}
                      {route.view === "accessories" && <AccessoriesView />}
                      {route.view === "avatars" && <AvatarsView />}
                      {route.view === "avatar" && <AvatarEditor key={route.id} id={route.id} />}
                      {route.view === "library" && <LibraryView />}
                      {route.view === "api" && <ApiView />}
                    </>
                  )}
                </div>
              </main>
            </div>
          </>
        )}
        {features.publisher && <PublishCorner />}
        {stale && (
          <div className="toast" role="status">
            <span>Green Screen was updated.</span>
            <button className="btn sm primary" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        )}
        {msg && (
          <div className="toast" role="alert">
            <span>{msg}</span>
            <button className="iconbtn" aria-label="Dismiss" onClick={() => setMsg(null)}>
              <Icon n="x" />
            </button>
          </div>
        )}
      </div>
    </AppCtx.Provider>
  );
}
function NavLink({ icon, name, on, onClick }: { icon: string; name: string; on: boolean; onClick: () => void }) {
  return (
    <button className={"nl" + (on ? " on" : "")} onClick={onClick}>
      <Icon n={icon} />
      <span className="nm">{name}</span>
    </button>
  );
}
