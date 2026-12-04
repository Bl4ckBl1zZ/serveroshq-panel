#!/usr/bin/env python3
"""Host-side manifest steps (no PHP needed): merge route dumps, map pages,
list tests, write the summary. Run from generate.sh, or alone:

    python3 port/scripts/manifest.py routes|pages|tests|summary
"""
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAN = ROOT / "port" / "manifest"
_laravel = None


def laravel():
    """The last Laravel commit's tree (port/oracle/tree.sh): app/, resources/js, tests/, database/."""
    global _laravel
    if _laravel is None:
        import subprocess
        _laravel = Path(subprocess.check_output([str(ROOT / "port/oracle/tree.sh")], text=True).strip())
    return _laravel

CACHE = ROOT / "port" / "oracle" / ".cache"
EDITIONS = ["cloud", "self-hosted"]


def load(p):
    with open(p) as f:
        return json.load(f)


def write(name, data):
    MAN.mkdir(parents=True, exist_ok=True)
    with open(MAN / name, "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


# ---------------------------------------------------------------- routes
def routes():
    merged = {}
    order = []
    for ed in EDITIONS:
        declared = load(CACHE / f"routes-{ed}.json")
        resolved = load(CACHE / f"routes-{ed}-vv.json")
        rmap = {(r["domain"], r["method"], r["uri"]): r for r in resolved}
        seen = {}
        for r in declared:
            rkey = (r["domain"], r["method"], r["uri"])
            # The workspace host differs per edition (cloud.<APP_DOMAIN> vs APP_DOMAIN), so merge on everything but the domain.
            base = (r["method"], r["uri"], r["name"], r["action"])
            seen[base] = seen.get(base, 0) + 1
            key = base + (seen[base],)  # same route on two hosts: matched by order
            if key not in merged:
                order.append(key)
                merged[key] = {
                    "domain": {},
                    "method": r["method"],
                    "uri": r["uri"],
                    "name": r["name"],
                    "action": r["action"],
                    "middleware": r["middleware"],
                    "middleware_resolved": rmap.get(rkey, {}).get("middleware"),
                    "editions": [],
                }
            merged[key]["editions"].append(ed)
            merged[key]["domain"][ed] = r["domain"]
    out = [merged[k] for k in order]
    prod = {(r["method"], r["uri"]) for r in load(CACHE / "routes-cloud.json")}
    local_only = [{"method": r["method"], "uri": r["uri"], "name": r["name"], "action": r["action"]} for r in load(CACHE / "routes-cloud-local.json") if (r["method"], r["uri"]) not in prod]
    write("routes.json", {
        "generated_with": {
            "command": "php artisan route:list --json (declared) and -vv (groups expanded)",
            "domain": "per edition; {workspace}-prefixed routes sit on Dashboard::host(): cloud.<APP_DOMAIN> on cloud, APP_DOMAIN self-hosted (app/Support/Workspaces/Dashboard.php). Values here use APP_URL=http://localhost from .env.example.",
            "env": "APP_ENV=production DB_CONNECTION=sqlite DB_DATABASE=:memory: SERVEROS_EDITION=<edition> (local_only_routes: diff against APP_ENV=local), APP_URL/APP_DOMAIN from .env (.env.example defaults)",
            "editions": EDITIONS,
            "note": "routes/installer.php is only loaded when SERVEROS_EDITION=self-hosted (bootstrap/app.php). Extension packages (panel-ee, serveros.com) add routes not listed here.",
        },
        "local_only_routes": local_only,
        "count": len(out),
        "count_by_edition": {ed: sum(1 for r in out if ed in r["editions"]) for ed in EDITIONS},
        "routes": out,
    })


# ---------------------------------------------------------------- pages
FUNC_RE = re.compile(r"function\s+(\w+)\s*\(")
CLASS_RE = re.compile(r"^\s*(?:final\s+|abstract\s+|readonly\s+)*class\s+(\w+)", re.M)
NS_RE = re.compile(r"^namespace\s+([\w\\]+);", re.M)


def php_files():
    for base in ("app", "routes", "bootstrap"):
        for p in (laravel() / base).rglob("*.php"):
            yield p


def enclosing(text, pos):
    """Class FQN and method name enclosing a byte offset (best effort)."""
    ns = NS_RE.search(text)
    cls = None
    for m in CLASS_RE.finditer(text):
        if m.start() < pos:
            cls = m.group(1)
    meth = None
    for m in FUNC_RE.finditer(text, 0, pos):
        meth = m.group(1)
    fqn = (ns.group(1) + "\\" + cls) if ns and cls else cls
    return fqn, meth


FORTIFY_VIEWS = {
    "loginView": "login", "registerView": "register", "requestPasswordResetLinkView": "password.request",
    "resetPasswordView": "password.reset", "verifyEmailView": "verification.notice",
    "twoFactorChallengeView": "two-factor.login", "confirmPasswordView": "password.confirm",
}


def pages():
    page_dir = laravel() / "resources/js/pages"
    files = sorted(str(p.relative_to(page_dir))[:-4] for p in page_dir.rglob("*.vue"))
    routes_doc = load(MAN / "routes.json")
    by_action = {}
    for r in routes_doc["routes"]:
        by_action.setdefault(r["action"], []).append(r)

    sources = {p: p.read_text(errors="replace") for p in php_files()}
    # Every PHP string literal that names a page component.
    lit_re = re.compile(r"""(['"])([A-Za-z0-9_/-]+)\1""")
    refs = {}
    for p, text in sources.items():
        rel = str(p.relative_to(laravel()))
        for m in lit_re.finditer(text):
            name = m.group(2)
            if "/" not in name and name not in files:
                continue
            if name not in files:
                continue
            line = text.count("\n", 0, m.start()) + 1
            linetext = text.splitlines()[line - 1].strip()
            fqn, meth = enclosing(text, m.start())
            refs.setdefault(name, []).append({"file": f"{rel}:{line}", "class": fqn, "method": meth, "code": linetext[:200]})

    render_re = re.compile(r"""(Inertia::render|inertia|Route::inertia)\(\s*(?:'[^']*'\s*,\s*)?(['"])([^'"]+)\2""")
    rendered = set()
    for p, text in sources.items():
        for m in render_re.finditer(text):
            rendered.add(m.group(3))

    out = []
    for name in files:
        entry = {"component": name, "file": f"resources/js/pages/{name}.vue", "references": [], "routes": []}
        for ref in refs.get(name, []):
            entry["references"].append(ref)
            action = f"{ref['class']}@{ref['method']}" if ref["class"] and ref["method"] else None
            cands = []
            if action and action in by_action:
                cands = by_action[action]
            elif ref["class"] and ref["method"] == "__invoke" and ref["class"] in by_action:
                cands = by_action[ref["class"]]
            fm = re.search(r"Fortify::(\w+View)", ref["code"])
            if not cands and fm and fm.group(1) in FORTIFY_VIEWS:
                cands = [r for r in routes_doc["routes"] if r["name"] == FORTIFY_VIEWS[fm.group(1)] and "GET" in r["method"]]
            im = re.search(r"Route::inertia\(\s*'([^']+)'", ref["code"])
            if not cands and im:
                cands = [r for r in routes_doc["routes"] if r["action"] == "Inertia\\Controller" and r["uri"] == im.group(1).strip("/")]
            for r in cands:
                entry["routes"].append({"method": r["method"], "uri": r["uri"], "name": r["name"], "domain": r["domain"], "action": r["action"], "editions": r["editions"]})
        out.append(entry)
    no_renderer = [e["component"] for e in out if not e["references"]]
    no_route = [e["component"] for e in out if e["references"] and not e["routes"]]
    missing_files = sorted(n for n in rendered if n not in files)
    write("pages.json", {
        "count": len(out),
        "pages_without_php_reference": no_renderer,
        "pages_referenced_but_no_direct_route": no_route,
        "rendered_names_without_page_file": missing_files,
        "note": "references = every PHP string literal equal to the component name (Inertia::render, Route::inertia, Fortify view callbacks, helpers). routes = routes whose action is the enclosing Class@method. 'no direct route' usually means a helper (ErrorPage, Fortify views, shared method) renders it.",
        "pages": out,
    })


# ---------------------------------------------------------------- tests
def tests():
    declared = load(CACHE / "tests-declared.json")
    out = declared["suites"]
    total = declared["declared_tests"]
    listed = []
    lt = CACHE / "pest-list-tests.txt"
    if lt.exists():
        for line in lt.read_text().splitlines():
            line = re.sub(r"\x1b\[[0-9;]*m", "", line)
            if line.startswith(" - "):
                listed.append(line[3:])

    junit = CACHE / "runs" / "junit.xml"
    results = None
    tree = None
    if junit.exists():
        try:
            tree = ET.parse(junit)
        except ET.ParseError:
            tree = None
    if tree is not None:
        cases = []
        for tc in tree.iter("testcase"):
            status = "passed"
            msg = None
            for child in tc:
                if child.tag in ("failure", "error"):
                    status = "failed"
                    msg = (child.get("message") or child.text or "")[:300]
                elif child.tag == "skipped":
                    status = "skipped"
                    msg = (child.get("message") or child.text or "")[:300]
            cases.append({"file": (tc.get("file") or "").replace("/app/", "", 1), "class": tc.get("class") or tc.get("classname"), "name": tc.get("name"), "status": status, "message": msg, "time": float(tc.get("time") or 0)})
        results = {
            "source": "port/oracle/.cache/runs/junit.xml (php artisan test --log-junit)",
            "executed_cases": len(cases),
            "by_status": {s: sum(1 for c in cases if c["status"] == s) for s in ("passed", "failed", "skipped")},
            "not_passed": [c for c in cases if c["status"] != "passed"],
        }
        write("test_results.json", {**results, "cases": cases})
    js = sorted(str(p.relative_to(laravel())) for p in (laravel() / "tests/js").glob("*.mjs"))
    write("tests.json", {
        "files": len(out),
        "declared_tests": total,
        "note": "declared_tests counts it()/test() calls in source (port/scripts/tests.php, PHP tokenizer; describe path and chained modifiers like with/skip/todo). pest_list_tests is `vendor/bin/pest --list-tests` (datasets expanded, Pest-mangled names): the run-time ground truth. Support files in tests/Support (fakes) and tests/Pest.php helpers are not tests. tests/Pest.php also pulls tests from vendor/serveroshq/{serveros.com,panel-ee}/tests/Feature when those packages are installed (they are not in the community repo).",
        "js_tests": js,
        "pest_list_tests_count": len(listed) or None,
        "pest_list_tests": listed or None,
        "run_results": {k: v for k, v in (results or {}).items() if k != "not_passed"} or None,
        "suites": out,
    })


# ---------------------------------------------------------------- summary
def summary():
    def j(n):
        p = MAN / n
        return load(p) if p.exists() else None

    r = j("routes.json"); t = j("tests.json"); pg = j("pages.json"); m = j("models.json")
    jobs = j("jobs.json"); cmds = j("commands.json"); sch = j("schedule.json"); mail = j("mail.json")
    mcp = j("mcp_tools.json"); api = j("api_v1.json"); ev = j("events.json"); mw = j("middleware.json"); env = j("config_env.json")
    tr = j("test_results.json")
    lines = ["# Parity manifest summary", "", "Generated by `port/scripts/generate.sh` (PHP oracle in Docker, APP_ENV=production, DB sqlite :memory:, SERVEROS_EDITION=cloud unless split by edition; APP_URL/APP_DOMAIN from .env.example). Community repo only: extension packages (panel-ee, serveros.com) add routes, pages, tools and tests not counted here.", ""]
    lines.append("| Category | Count | File |")
    lines.append("|---|---|---|")
    if r:
        lines.append(f"| Routes (union of editions) | {r['count']} (cloud {r['count_by_edition']['cloud']}, self-hosted {r['count_by_edition']['self-hosted']}) | routes.json |")
        named = sum(1 for x in r["routes"] if x["name"])
        lines.append(f"| Named routes | {named} | routes.json |")
    if t:
        lines.append(f"| Pest test files | {t['files']} | tests.json |")
        lines.append(f"| Declared tests (it/test in source) | {t['declared_tests']} | tests.json |")
        lines.append(f"| JS tests (node) | {len(t['js_tests'])} files | tests.json |")
    if tr:
        bs = tr["by_status"]
        lines.append(f"| Executed test cases (oracle run) | {tr['executed_cases']} (passed {bs['passed']}, failed {bs['failed']}, skipped {bs['skipped']}) | test_results.json |")
    if pg:
        lines.append(f"| Inertia pages | {pg['count']} (no PHP reference: {len(pg['pages_without_php_reference'])}) | pages.json |")
    if m:
        enc = sum(1 for x in m if x["sensitive_casts"])
        lines.append(f"| Models | {len(m)} ({enc} with encrypted/hashed casts, {sum(len(x['relations']) for x in m)} relations) | models.json |")
    if jobs:
        lines.append(f"| Jobs | {len(jobs)} ({sum(1 for x in jobs if x['queued'])} ShouldQueue) | jobs.json |")
    if cmds:
        lines.append(f"| Artisan commands (app + closures) | {len(cmds)} | commands.json |")
    if sch:
        for ed, evs in sch["by_edition"].items():
            lines.append(f"| Scheduled entries ({ed}) | {len(evs)} | schedule.json |")
    if mail:
        lines.append(f"| Mailables / Notifications | {len(mail['mailables'])} / {len(mail['notifications'])} | mail.json |")
    if mcp:
        lines.append(f"| MCP tools | {len(mcp)} | mcp_tools.json |")
    if api:
        lines.append(f"| REST /api/v1 routes generated from MCP tools | {api['count']} | api_v1.json |")
    if r and r.get("local_only_routes") is not None:
        lines.append(f"| Local-only routes (APP_ENV=local, not counted above) | {len(r['local_only_routes'])} | routes.json |")
    if cmds:
        lines.append(f"| Dev-only commands (APP_ENV=local) | {sum(1 for c in cmds if c.get('dev_only'))} | commands.json |")
    if ev:
        lines.append(f"| Events / listeners classes / registered event bindings | {len(ev['event_classes'])} / {len(ev['listener_classes'])} / {len(ev['registered_listeners'])} | events.json |")
    if mw:
        lines.append(f"| Middleware classes (app) / aliases / groups | {len(mw['app_middleware_classes'])} / {len(mw['aliases'])} / {len(mw['groups'])} | middleware.json |")
    if env:
        lines.append(f"| env() calls in config/ (distinct keys) | {len(env)} ({len({x['env'] for x in env})}) | config_env.json |")
    for f, label in (("schema.sql", "SQLite schema"), ("schema.pgsql.sql", "PostgreSQL schema")):
        p = MAN / f
        if p.exists():
            txt = p.read_text()
            n = len([t for t in re.findall(r'CREATE TABLE (?:IF NOT EXISTS )?"?(?:public\.)?([A-Za-z0-9_]+)', txt, re.I) if t != "sqlite_sequence"])
            lines.append(f"| {label} tables | {n} | {f} |")
    sp = MAN / "schema.sql"
    if sp.exists() and m:
        tables = sorted(t for t in re.findall(r'CREATE TABLE (?:IF NOT EXISTS )?"?([A-Za-z0-9_]+)', sp.read_text()) if t != "sqlite_sequence")
        modeled = {x["table"] for x in m}
        lines.append(f"| Tables without an app model | {len([t for t in tables if t not in modeled])}: {', '.join(t for t in tables if t not in modeled)} | schema.sql |")
    mig = len(list((laravel() / "database/migrations").glob("*.php")))
    lines.append(f"| Migrations | {mig} | database/migrations |")
    lines.append("")
    (MAN / "summary.md").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    for step in sys.argv[1:] or ["routes", "pages", "tests", "summary"]:
        globals()[step]()
