"""Controls for check-surfaces.mjs. Each one builds a small product, changes one thing, and expects exactly that to be noticed."""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from check_evidence_test import finish

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/check-surfaces.mjs"
PARSER = [str(ROOT / folder) for folder in json.loads((ROOT / "docs/PRODUCT_SURFACES.json").read_text())["read"]["parser"]]
NODE = os.path.realpath(shutil.which("node"))
FILES = {
    "server.js": """
const routes = { "/api/save": save, "GET /api/list": list };
if (url.pathname.startsWith("/api/action/")) run(url);
if (req.method === "POST" && url.pathname === "/api/upload") store(req);
const most = url.pathname === "/api/upload" ? 9000 : 10;
if (!["/api/upload", "/api/save"].includes(url.pathname) && large(req)) refuse();
if (["/api/upload"].includes(url.pathname) && !agreed(req)) throw new Error("Agree first");
db.exec("CREATE TABLE IF NOT EXISTS notes (id TEXT)");
""",
    "app/index.jsx": """
export default () => <Button onPress={() => router.push("/note/1")} title="Open" />;
""",
    "app/note/[id].jsx": """
export default () => <Pressable onPress={() => request("/api/save")}><Text>Save</Text></Pressable>;
export const load = () => request(`/api/list?month=${month}`);
""",
    "app/_layout.jsx": "export default () => <Stack />;\n",
    "page.js": """
api(done ? "save" : "list");
const form = { action: "note-add" };
const reports = { Notes: { Totals: "note-totals" } };
const goals = `<section data-report="note-goals"></section>`;
api("upload");
const html = `<form data-form="save"><button type="submit">Save</button></form>`;
""",
    "actions.mjs": 'const more = { "note-remove": 1 };\nexport const actions = { "note-add": 1, ...more };\n',
    "views.mjs": 'export const views = { "note-totals": 1, "note-goals": 2 };\n',
    "native.rs": "tauri::generate_handler![notes::read_note, // reads\n notes::write_note,]",
    "bridge.js": 'export const read = () => invoke("read_note");\nexport const write = (n) => poll("write_note", n);\n',
    "modules/audio/index.js": "",
    "tests/note.test.js": """
jest.mock("../other");
it("keeps a note", () => { press("Save"); expect(saved()).toEqual(["a"]); });
""",
}
READ = dict(parser=PARSER, endpoints=["server.js"], requests=dict(files=["app", "page.js"], call="api"), screens="app",
            objects=[dict(kind="action", file="actions.mjs", object="actions", used_in=["page.js"], keys=["action"]),
                     dict(kind="view", file="views.mjs", object="views", used_in=["page.js"], keys=[], table="reports", attribute="data-report")],
            commands=dict(handler="native.rs", callers=["bridge.js"]), source=["app", "page.js"], tables=["server.js"], native=["modules"])
SURFACES = ["action:note-add", "action:note-remove", "command:read_note", "command:write_note", "endpoint:/api/action/", "endpoint:/api/list",
            "endpoint:/api/save", "endpoint:/api/upload", "native:audio", "screen:/", "screen:/note/[id]", "table:notes",
            "view:note-goals", "view:note-totals"]
CAPS = [dict(id="X-NOTE-001", implementation=["src/note.js"], verification=[dict(path="tests/note.test.js", case="keeps a note")])]
KNOWN = [dict(rule="action no form names", text="note-remove", reason="Another page of the product offers it."),
         dict(rule="endpoint the app never asks", text="/api/action/", reason="Forms reach it through their action name.")]


def look(changes=None, surfaces=SURFACES, reviewed=KNOWN, groups=None):
    """What the script finds in the small product after the changes. None as a text removes a file."""
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        files = dict(FILES, **(changes or {}))
        files["docs/PRODUCT_CAPABILITIES.json"] = json.dumps(CAPS)
        files["docs/PRODUCT_SURFACES.json"] = json.dumps(dict(
            read=READ, groups=groups or [{"class": "established critical capability", "capability": "X-NOTE-001", "surfaces": list(surfaces)}],
            reviewed=list(reviewed)))
        for name, text in files.items():
            if text is not None:
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_text(text)
        run = subprocess.run([NODE, SCRIPT, "--root", root], capture_output=True, text=True)
        out = root / "functional-surfaces.json"
        if not out.exists():
            raise AssertionError(run.stderr)
        return dict(json.loads(out.read_text()), code=run.returncode)


def after(name, old, new):
    text = FILES[name]
    assert text.count(old) == 1, (name, old)
    return {name: text.replace(old, new)}


def problems(found):
    return {(item["problem"], item["name"]) for item in found["broken"]}


def hints(found):
    return {(item["rule"], item.get("path")) for item in found["candidates"]}


class Controls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.whole = look()

    def test_an_intact_product_has_no_findings(self):
        self.assertEqual([s["name"] for s in self.whole["surfaces"]], SURFACES)
        for name in ("broken", "unlisted", "candidates", "problems"):
            self.assertEqual(self.whole[name], [], name)
        self.assertEqual(self.whole["code"], 0)

    def test_a_removed_surface_of_a_capability_is_broken(self):
        for change, name in ((after("server.js", '"GET /api/list": list', ""), "endpoint:/api/list"),
                             (after("server.js", 'if (req.method === "POST" && url.pathname === "/api/upload") store(req);', ""), "endpoint:/api/upload"),
                             (after("views.mjs", ', "note-goals": 2', ""), "view:note-goals"),
                             ({"app/note/[id].jsx": None}, "screen:/note/[id]"),
                             (after("server.js", "IF NOT EXISTS notes", "IF NOT EXISTS other"), "table:notes"),
                             (after("native.rs", "notes::write_note,", ""), "command:write_note"),
                             (after("actions.mjs", '"note-add": 1, ', ""), "action:note-add")):
            with self.subTest(name):
                found = look(change)
                self.assertIn(("listed surface is gone", name), problems(found))
                self.assertIn("X-NOTE-001", [item.get("capability") for item in found["broken"]])

    def test_a_request_a_link_and_a_command_must_lead_somewhere(self):
        for change, expected in ((after("app/note/[id].jsx", 'request("/api/save")', 'request("/api/sav")'), ("request without an endpoint", "/api/sav")),
                                 (after("page.js", 'done ? "save"', 'done ? "store"'), ("request without an endpoint", "/api/store")),
                                 (after("page.js", 'data-form="save"', 'data-form="store"'), ("request without an endpoint", "/api/store")),
                                 (after("app/index.jsx", "/note/1", "/nota/1"), ("navigation to a missing screen", "/nota/1")),
                                 (after("bridge.js", 'invoke("read_note")', 'invoke("read_nota")'), ("command that does not exist", "read_nota")),
                                 (after("page.js", '"note-add"', '"note-ad"'), ("action that does not exist", "note-ad")),
                                 (after("page.js", '"note-totals"', '"note-total"'), ("view that does not exist", "note-total")),
                                 (after("page.js", 'data-report="note-goals"', 'data-report="note-goal"'), ("view that does not exist", "note-goal"))):
            with self.subTest(expected):
                self.assertIn(expected, problems(look(change)))

    def test_a_new_surface_asks_for_a_place_without_stopping_anything(self):
        found = look(after("server.js", '"/api/save": save', '"/api/save": save, "/api/new": add'))
        self.assertEqual((found["unlisted"], found["broken"], found["code"]), (["endpoint:/api/new"], [], 0))

    def test_unfinished_code_is_found_by_its_structure(self):
        page = "app/index.jsx"
        for code, rule in (("<Pressable onPress={() => {}} />", "handler does nothing"),
                           ("<Pressable><Text>Save</Text></Pressable>", "control without an action"),
                           ("async () => { try { await save(); } catch {} }", "failure is hidden"),
                           ("() => save().catch(() => {})", "failure is hidden"),
                           ("async () => { try { await save(); } catch { return { ok: true }; } }", "failure is reported as success"),
                           ('() => { throw new Error("Not implemented yet"); }', "not implemented")):
            with self.subTest(code):
                self.assertIn((rule, page), hints(look({page: FILES[page] + f"export const extra = {code};\n"})))
        self.assertIn(("sample data in the product", page), hints(look({page: 'import { notes } from "./sample-data";\n' + FILES[page]})))

    def test_finished_code_gives_no_false_alarm(self):
        page = "app/index.jsx"
        for code in ('<Pressable onPress={() => { /* The page behind must not react to this tap. */ }} />', "<Pressable {...rest} />",
                     "() => haptic().catch(() => {})", "async () => { try { await save(); } catch (error) { show(error); } }",
                     '<Text>Coming soon</Text>', '() => { const empty = () => {}; return empty; }', '"onPress={() => {}}"'):
            with self.subTest(code):
                self.assertEqual(look({page: FILES[page] + f"export const extra = {code};\n"})["candidates"], [])

    def test_a_screen_nobody_can_open_is_a_hint(self):
        change = {"app/lost.jsx": "export default () => null;\n"}
        self.assertIn(("screen nothing opens", "app/lost.jsx"), hints(look(change)))
        self.assertEqual(look(change)["broken"], [])

    def test_a_check_that_proves_little_is_a_hint(self):
        path = "tests/note.test.js"
        shown = 'it("keeps a note", () => { render(); expect(screen.getByText("Save")).toBeTruthy(); });\n'
        self.assertIn(("check only looks that something is shown", path), hints(look({path: shown})))
        self.assertIn(("check replaces the code it should prove", path), hints(look(after(path, "../other", "../src/note"))))

    def test_the_list_must_give_a_capability_or_a_reason(self):
        for group in ({"class": "established critical capability", "capability": "X-GONE-001"}, {"class": "noncritical", "reason": "no"}, {"class": "unknown"}):
            with self.subTest(group):
                self.assertEqual(look(groups=[dict(group, surfaces=SURFACES)])["code"], 1)
        self.assertEqual(look(reviewed=[*KNOWN, dict(rule="handler does nothing", text="gone", reason="This was fixed a while ago.")])["code"], 1)


if __name__ == "__main__":
    finish(Controls)
