#!/usr/bin/env python3
"""greenscreen: Green Screen from the command line, for people and agents.

  greenscreen upload FILE|URL ...            upload (big files in parts), wait until prepared, print asset ids
  greenscreen make NAME --scene CLIP[:BG[:SIDE]] ... [--format 9:16] [--style JSON] [--render preview|final] [--out FILE]
                                             CLIP/BG = local file, https link or asset id; SIDE = left|center|right;
                                             --scene none:BG:SECONDS = a scene with no person (background + captions)
  greenscreen make NAME --spec SPEC.json [--render final --out FILE]
                                             full spec (see `example`); clip/background/music may be files or links: uploaded first
  greenscreen patch PROJECT JSON|@FILE       partial change, deep-merged, e.g. '{"scenes": {"1": {"capPos": {"x": 0.5, "y": 0.3}}}}'
  greenscreen render PROJECT [--quality final|preview] [--size max|small] [--out FILE] [--no-wait]
                                             --size sets the project's export quality first (style.size; default max)
  greenscreen check FOLDER|PROJECT|JOB ... [--against FOLDER|PROJECT|JOB ...]
                                             how alike the newest final renders are, compared on this machine by
                                             render/similar.py (words, hook, voice, picture): one line per pair, then one
                                             PASS/FLAG per video. --against = older videos to compare with
  greenscreen get PROJECT                    project spec JSON (stdout)
  greenscreen put PROJECT SPEC.json          replace the spec (uses the current rev)
  greenscreen new NAME [--spec SPEC.json]    empty or given project -> id
  greenscreen example                        a full example spec (every field)
  greenscreen duplicate PROJECT [--name N]   copy a project (same folder) -> new id
  greenscreen folders                        folders (id, projects, name)
  greenscreen folder-new NAME                new folder -> id
  greenscreen move PROJECT FOLDER|none       put a project in a folder (none = top level)
  greenscreen archive PROJECT | unarchive PROJECT   hide from Projects (listed under Archived) / restore
  greenscreen plans | plan PLAN              planner plans / one plan as JSON (sending is paid: use the API with max_usd)
  greenscreen list | assets [--kind K] | jobs [--project P] | job JOB | download JOB [OUT] | help

  greenscreen token agent|worker NAME [--out FILE] [--force]
                                             make a token file and print its NAME:SHA256 entry for the server secret
                                             AGENT_TOKENS (agent, gsa_) or WORKER_TOKENS (worker, gsw_); entries are
                                             joined with commas. The token itself is never printed

Server: env GREENSCREEN_URL (required), e.g. https://greenscreen.example.com
Token:  ~/.config/greenscreen/agent.token (gsa_...), or env GREENSCREEN_TOKEN. Optional env GREENSCREEN_AGENT = your name (shown as the author).
"""
import argparse
import hashlib
import json
import mimetypes
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("GREENSCREEN_URL", "").rstrip("/")
CONFIG = os.path.expanduser("~/.config/greenscreen")
PART = 50 * 1024 * 1024
ID_RE = re.compile(r"^a[a-z0-9]{11}$")


def token():
    t = os.environ.get("GREENSCREEN_TOKEN")
    if t:
        return t.strip()
    path = os.path.join(CONFIG, "agent.token")
    if not os.path.isfile(path):
        sys.exit(f"error: no token: set GREENSCREEN_TOKEN or make {path} with: greenscreen token agent NAME")
    with open(path) as fh:
        return fh.read().strip()


def new_token(role, name, out=None, force=False):
    """Write a new token file (owner only); returns (path, server entry)."""
    if not re.fullmatch(r"[a-z0-9-]{2,30}", name):
        sys.exit("error: NAME is 2-30 characters: a-z 0-9 -")
    path = os.path.abspath(out or os.path.join(CONFIG, f"{role}.token"))
    if os.path.exists(path) and not force:
        sys.exit(f"error: {path} exists: give --out FILE, or --force to replace it")
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tok = {"agent": "gsa_", "worker": "gsw_"}[role] + secrets.token_urlsafe(36)
    fd = os.open(path + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(tok)
    os.replace(path + ".new", path)
    return path, f"{name}:{hashlib.sha256(tok.encode()).hexdigest()}"


def call(method, path, body=None, data=None, ctype=None, raw=False, timeout=300):
    if not BASE:
        sys.exit("error: set GREENSCREEN_URL to the address of your Green Screen server, e.g. https://greenscreen.example.com")
    h = {"Authorization": f"Bearer {token()}", "User-Agent": "greenscreen-cli/1.0", "X-Agent-Name": os.environ.get("GREENSCREEN_AGENT", "")}
    if body is not None:
        data, ctype = json.dumps(body).encode(), "application/json"
    if ctype:
        h["Content-Type"] = ctype
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={k: v for k, v in h.items() if v})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            out = r.read()
    except urllib.error.HTTPError as e:
        msg = e.read().decode("utf-8", "replace")
        try:
            msg = json.loads(msg).get("error", msg)
        except ValueError:
            pass
        sys.exit(f"error: {method} {path}: {e.code} {msg}")
    except urllib.error.URLError as e:
        sys.exit(f"error: cannot reach {BASE}: {e.reason}")
    return out if raw else json.loads(out or b"{}")


def final_jobs(targets):
    """Newest finished final render of each project, folder or job id: {job id: name}."""
    out = {}
    for t in targets:
        if re.fullmatch(r"j[a-z0-9]{11}", t):
            out[t] = t
            continue
        for p in projects_of([t]):
            jobs = call("GET", f"/api/projects/{p['id']}")["jobs"]
            final = next((j for j in jobs if j["quality"] == "final" and j["status"] == "done"), None)
            if final:
                out[final["id"]] = p["name"]
            else:
                print(f"skip {p['id']} {p['name']}: no final render", file=sys.stderr)
    return out


def check(targets, against):
    """Compare final renders with render/similar.py on this machine; prints its JSON lines with names added."""
    new = final_jobs(targets)
    old = {k: v for k, v in final_jobs(against).items() if k not in new}
    if not new or len(new) + len(old) < 2:
        sys.exit("error: need at least 2 final renders")
    names = {**new, **old}
    runner = os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", "render", "run.sh")
    with tempfile.TemporaryDirectory(prefix="greenscreen-check-") as tmp:
        files = {}
        for j in names:
            files[j] = os.path.join(tmp, f"{j}.mp4")
            with open(files[j], "wb") as fh:
                fh.write(call("GET", f"/api/jobs/{j}/download", raw=True, timeout=900))
        cmd = [runner, "similar", *(files[j] for j in new)] + (["--against", *(files[j] for j in old)] if old else [])
        p = subprocess.run(cmd, stdout=subprocess.PIPE, text=True)
    for line in p.stdout.splitlines():
        if line.startswith("{"):
            row = json.loads(line)
            for k in ("a", "b", "video", "vs"):
                if row.get(k):
                    row[k] = row[k].removesuffix(".mp4")
                    row[f"{k}_name"] = names.get(row[k])
            print(json.dumps(row))
    return p.returncode


def projects_of(targets):
    projects = []
    for t in targets:
        if t.startswith("f"):
            projects += [p for p in call("GET", "/api/projects")["projects"] if p.get("folder_id") == t and not p.get("archived_at")]
        else:
            projects.append(call("GET", f"/api/projects/{t}")["project"])
    return projects


def upload_one(src):
    """Local file or https link -> asset dict (not waited for)."""
    if src.startswith("https://"):
        return call("POST", "/api/assets/from-url", {"url": src})["asset"]
    if not os.path.isfile(src):
        sys.exit(f"error: no such file: {src}")
    name = os.path.basename(src)
    ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
    size = os.path.getsize(src)
    if size <= 90 * 1024 * 1024:
        with open(src, "rb") as fh:
            return call("POST", f"/api/assets?name={urllib.parse.quote(name)}", data=fh.read(), ctype=ctype, timeout=900)["asset"]
    up = call("POST", "/api/uploads", {"name": name, "type": ctype, "size": size})
    parts = []
    with open(src, "rb") as fh:
        n = 1
        while True:
            chunk = fh.read(PART)
            if not chunk:
                break
            r = call("PUT", f"/api/uploads/{urllib.parse.quote(up['upload_id'], safe='')}/{n}?key={urllib.parse.quote(up['key'])}", data=chunk,
                     ctype="application/octet-stream", timeout=900)
            parts.append({"part": n, "etag": r["etag"]})
            print(f"  {name}: part {n} ({min(size, n * PART) * 100 // size}%)", file=sys.stderr)
            n += 1
    return call("POST", f"/api/uploads/{urllib.parse.quote(up['upload_id'], safe='')}/complete", {"key": up["key"], "parts": parts})["asset"]


def wait_assets(ids, quiet=False):
    """Wait until every asset is ready (or failed). Returns the asset dicts."""
    pending, out, last = set(ids), {}, ""
    while pending:
        for i in list(pending):
            a = call("GET", f"/api/assets/{i}")["asset"]
            out[i] = a
            if a["status"] in ("ready", "failed"):
                pending.discard(i)
                if a["status"] == "failed":
                    print(f"  {a['name']}: FAILED {a.get('error')}", file=sys.stderr)
        if pending:
            line = ", ".join(f"{out[i]['name']}: {out[i].get('message') or out[i]['status']} {int((out[i].get('progress') or 0) * 100)}%" for i in pending)
            if line != last and not quiet:
                print("  " + line, file=sys.stderr)
                last = line
            time.sleep(3)
    return [out[i] for i in ids]


def resolve(ref, cache):
    if not ref:
        return None
    if ID_RE.match(ref):
        return ref
    if ref not in cache:
        a = upload_one(ref)
        print(f"  uploaded {ref} -> {a['id']}", file=sys.stderr)
        cache[ref] = a["id"]
    return cache[ref]


def resolve_spec(spec, cache):
    """Upload any clip/background/music given as a local file or https link; returns the spec with asset ids."""
    for sc in spec.get("scenes") or []:
        for k in ("clip", "background"):
            if sc.get(k):
                sc[k] = resolve(sc[k], cache)
    au = (spec.get("style") or {}).get("audio") or {}
    if au.get("music"):
        au["music"] = resolve(au["music"], cache)
    ids = [x for sc in spec.get("scenes") or [] for x in (sc.get("clip"), sc.get("background")) if x] + ([au["music"]] if au.get("music") else [])
    if ids:
        wait_assets(list(dict.fromkeys(ids)))
    return spec


def wait_job(jid, out=None):
    last = ""
    while True:
        j = call("GET", f"/api/jobs/{jid}")["job"]
        line = f"  {j['status']} {int(j['progress'] * 100)}% {j.get('message') or ''}"
        if line != last:
            print(line, file=sys.stderr)
            last = line
        if j["status"] in ("done", "failed", "cancelled"):
            break
        time.sleep(3)
    if j["status"] != "done":
        sys.exit(f"error: render {j['status']}: {j.get('error')}")
    if out:
        with open(out, "wb") as fh:
            fh.write(call("GET", f"/api/jobs/{jid}/download", raw=True, timeout=900))
        print(f"  saved {out}", file=sys.stderr)
    return j


def main():
    ap = argparse.ArgumentParser(prog="greenscreen", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("upload"); p.add_argument("files", nargs="+"); p.add_argument("--no-wait", action="store_true")
    p = sub.add_parser("make"); p.add_argument("name"); p.add_argument("--scene", action="append"); p.add_argument("--spec")
    p.add_argument("--format", default="9:16"); p.add_argument("--style", default="{}"); p.add_argument("--render", choices=["preview", "final"])
    p.add_argument("--out")
    p = sub.add_parser("patch"); p.add_argument("project"); p.add_argument("json")
    sub.add_parser("example")
    p = sub.add_parser("render"); p.add_argument("project"); p.add_argument("--quality", default="final", choices=["preview", "final"])
    p.add_argument("--size", choices=["max", "small"])
    p.add_argument("--out"); p.add_argument("--no-wait", action="store_true")
    p = sub.add_parser("get"); p.add_argument("project")
    p = sub.add_parser("put"); p.add_argument("project"); p.add_argument("spec")
    p = sub.add_parser("new"); p.add_argument("name"); p.add_argument("--spec")
    sub.add_parser("list")
    p = sub.add_parser("duplicate"); p.add_argument("project"); p.add_argument("--name")
    sub.add_parser("folders")
    p = sub.add_parser("folder-new"); p.add_argument("name")
    p = sub.add_parser("move"); p.add_argument("project"); p.add_argument("folder")
    p = sub.add_parser("archive"); p.add_argument("project")
    p = sub.add_parser("unarchive"); p.add_argument("project")
    p = sub.add_parser("check"); p.add_argument("targets", nargs="+"); p.add_argument("--against", nargs="+", default=[])
    p = sub.add_parser("token"); p.add_argument("role", choices=["agent", "worker"]); p.add_argument("name")
    p.add_argument("--out"); p.add_argument("--force", action="store_true")
    sub.add_parser("plans")
    p = sub.add_parser("plan"); p.add_argument("plan")
    p = sub.add_parser("assets"); p.add_argument("--kind")
    p = sub.add_parser("jobs"); p.add_argument("--project")
    p = sub.add_parser("job"); p.add_argument("job")
    p = sub.add_parser("download"); p.add_argument("job"); p.add_argument("out", nargs="?")
    sub.add_parser("help")
    a = ap.parse_args()

    if a.cmd == "upload":
        assets = [upload_one(f) for f in a.files]
        if not a.no_wait:
            assets = wait_assets([x["id"] for x in assets])
        for x in assets:
            m = x.get("meta") or {}
            print(f"{x['id']}\t{x['kind']}\t{x['status']}\t{x['name']}\t{m.get('w', '')}x{m.get('h', '')}\t{m.get('duration', '')}")
    elif a.cmd == "make":
        cache = {}
        if a.spec:
            with open(a.spec) as fh:
                spec = resolve_spec(json.load(fh), cache)
        elif a.scene:
            scenes = []
            for s in a.scene:
                parts = re.split(r":(?!//)", s)  # keeps https:// links whole
                clip = parts[0] if parts[0] not in ("", "-", "none") else None  # "none" = no person (background + captions)
                bg = parts[1] if len(parts) > 1 and parts[1] else None
                side = parts[2] if len(parts) > 2 and parts[2] else None
                if bg in ("left", "right", "center") and side is None:
                    bg, side = None, bg
                sc = {"clip": clip, "background": bg, "side": side}
                if not clip and side and re.fullmatch(r"\d+(\.\d+)?s?", side):  # none:BG:SECONDS
                    sc["side"], sc["dur"] = None, float(side.rstrip("s"))
                scenes.append(sc)
            spec = resolve_spec({"format": a.format, "style": json.loads(a.style), "scenes": scenes}, cache)
        else:
            sys.exit("error: give --scene CLIP[:BG[:SIDE]] (one or more) or --spec SPEC.json")
        pr = call("POST", "/api/projects", {"name": a.name, "spec": spec})["project"]
        print(pr["id"])
        print(f"  {BASE}/#/p/{pr['id']}", file=sys.stderr)
        if a.render:
            j = call("POST", f"/api/projects/{pr['id']}/render", {"quality": a.render})["job"]
            print(f"  render job {j['id']}", file=sys.stderr)
            wait_job(j["id"], a.out)
    elif a.cmd == "render":
        if a.size:
            call("PATCH", f"/api/projects/{a.project}", {"style": {"size": a.size}})
        j = call("POST", f"/api/projects/{a.project}/render", {"quality": a.quality})["job"]
        print(j["id"])
        if not a.no_wait:
            wait_job(j["id"], a.out)
    elif a.cmd == "get":
        print(json.dumps(call("GET", f"/api/projects/{a.project}")["project"]["spec"], indent=2))
    elif a.cmd == "put":
        cur = call("GET", f"/api/projects/{a.project}")["project"]
        with open(a.spec) as fh:
            spec = json.load(fh)
        pr = call("PUT", f"/api/projects/{a.project}", {"spec": spec, "rev": cur["rev"]})["project"]
        print(f"saved rev {pr['rev']}")
    elif a.cmd == "new":
        spec = json.load(open(a.spec)) if a.spec else None
        print(call("POST", "/api/projects", {"name": a.name, "spec": spec})["project"]["id"])
    elif a.cmd == "list":
        names = {f["id"]: f["name"] for f in call("GET", "/api/folders")["folders"]}
        for p in call("GET", "/api/projects")["projects"]:
            print(f"{p['id']}\t{p['format']}\t{p['scenes']} scenes\t{names.get(p.get('folder_id'), '-')}\t{p['name']}" + ("\t[archived]" if p.get("archived_at") else ""))
    elif a.cmd == "duplicate":
        pr = call("POST", f"/api/projects/{a.project}/duplicate", {"name": a.name} if a.name else {})["project"]
        print(pr["id"])
        print(f"  {pr['name']}  {BASE}/#/p/{pr['id']}", file=sys.stderr)
    elif a.cmd == "folders":
        for f in call("GET", "/api/folders")["folders"]:
            print(f"{f['id']}\t{f['projects']} projects\t{f['name']}")
    elif a.cmd == "folder-new":
        print(call("POST", "/api/folders", {"name": a.name})["folder"]["id"])
    elif a.cmd == "move":
        call("POST", f"/api/projects/{a.project}/move", {"folder": None if a.folder in ("none", "-", "") else a.folder})
        print("moved")
    elif a.cmd in ("archive", "unarchive"):
        call("POST", f"/api/projects/{a.project}/archive", {"archived": a.cmd == "archive"})
        print(a.cmd + "d")
    elif a.cmd == "check":
        sys.exit(check(a.targets, a.against))
    elif a.cmd == "token":
        path, entry = new_token(a.role, a.name, a.out, a.force)
        print(entry)
        print(f"  saved {path}; add the line above to the server secret {a.role.upper()}_TOKENS", file=sys.stderr)
    elif a.cmd == "plans":
        for p in call("GET", "/api/plans")["plans"]:
            print(f"{p['id']}\t{p['status']}\t{len(p['data']['segments'])} clips\t{p.get('project_id') or '-'}\t{p['name']}")
    elif a.cmd == "plan":
        print(json.dumps(call("GET", f"/api/plans/{a.plan}"), indent=2))
    elif a.cmd == "assets":
        for x in call("GET", "/api/assets" + (f"?kind={a.kind}" if a.kind else ""))["assets"]:
            print(f"{x['id']}\t{x['kind']}\t{x['status']}\t{x['name']}")
    elif a.cmd == "jobs":
        for j in call("GET", "/api/jobs" + (f"?project={a.project}" if a.project else ""))["jobs"]:
            print(f"{j['id']}\t{j['kind']}\t{j['quality']}\t{j['status']}\t{int(j['progress'] * 100)}%\t{j.get('project_id') or j.get('asset_id') or ''}")
    elif a.cmd == "job":
        print(json.dumps(call("GET", f"/api/jobs/{a.job}")["job"], indent=2))
    elif a.cmd == "download":
        out = a.out or (call("GET", f"/api/jobs/{a.job}")["job"].get("result") or {}).get("filename") or f"{a.job}.mp4"
        with open(out, "wb") as fh:
            fh.write(call("GET", f"/api/jobs/{a.job}/download", raw=True, timeout=900))
        print(out)
    elif a.cmd == "patch":
        body = json.load(open(a.json[1:])) if a.json.startswith("@") else json.loads(a.json)
        pr = call("PATCH", f"/api/projects/{a.project}", body)["project"]
        print(f"saved rev {pr['rev']}")
    elif a.cmd == "example":
        print(json.dumps(call("GET", "/api/help")["example_spec"], indent=2))
    elif a.cmd == "help":
        print(json.dumps(call("GET", "/api/help"), indent=2))
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
