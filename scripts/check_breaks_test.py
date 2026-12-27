"""Breaks the product itself in a temporary copy, one thing at a time, and expects the check of that criterion to fail.

scripts/check_breaks.json lists the changes. Each check must pass before the change, fail with it, and pass again
after it is undone. The checkout is never changed."""
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from check_evidence_test import finish

ROOT = Path(__file__).resolve().parents[1]
BREAKS = json.loads((ROOT / "scripts/check_breaks.json").read_text())
INVENTORY = json.loads((ROOT / "docs/PRODUCT_CAPABILITIES.json").read_text())
LIMIT = 300


def command(path, case):
    """How the repository itself runs this one check, and from where."""
    exact = "^" + re.escape(case) + "$"
    if path.startswith("browser/"):
        return ["npx", "playwright", "test", path, "--trace", "off", "-g", re.escape(case)], "."
    if path.endswith(".test.js"):
        return ["node", "--test", "--test-isolation=none", f"--test-name-pattern={exact}", path], "."
    if path.endswith(".rs"):
        return ["cargo", "test", "--locked", "-p", "spectra-core", case], "src-tauri"
    base = "apps/mobile" if path.startswith("apps/mobile/") else "."
    inner = path.removeprefix("apps/mobile/")
    if (ROOT / base / "jest.config.js").exists():
        return ["npx", "jest", inner, "-t", re.escape(case)], base
    return ["npx", "vitest", "run", inner, "-t", re.escape(case)], base


def ran_one(output):
    """A check that was not found also ends without a failure, so the output must show that one passed."""
    text = re.sub(r"\x1b\[[0-9;]*m", "", output)
    return re.search(r"(?m)^\s*(?:(?:#|ℹ) pass [1-9]|Tests:?\s.*[1-9]\d* passed|test result: ok\. [1-9]|[1-9]\d* passed)", text)


class Copy:
    """The tracked files, with the installed packages linked file by file."""

    def __enter__(self):
        self.folder = Path(tempfile.mkdtemp(prefix=".functional-breaks-", dir=ROOT.parent))
        files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT, text=True).split("\0")
        for name in filter(None, files):
            if (ROOT / name).is_file():
                (self.folder / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / name, self.folder / name)
        for place in (".", "apps/mobile"):
            packages = ROOT / place / "node_modules"
            if packages.exists():
                shutil.copytree(packages.resolve(), self.folder / place / "node_modules", symlinks=True, copy_function=os.link)
        return self

    def __exit__(self, *_):
        shutil.rmtree(self.folder)

    def check(self, path, case):
        args, base = command(path, case)
        env = dict(os.environ, CI="1", CARGO_TARGET_DIR=os.environ.get("CARGO_TARGET_DIR") or str(self.folder / "target"))
        for name in ("GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_RUNTIME_TOKEN"):
            env.pop(name, None)
        run = subprocess.run(args, cwd=self.folder / base, env=env, capture_output=True, text=True, timeout=LIMIT)
        output = run.stdout + run.stderr
        return run.returncode == 0 and bool(ran_one(output)), output[-3000:]


class Controls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.copy = Copy()
        cls.enterClassContext(cls.copy)

    def test_every_break_names_a_criterion_and_its_own_check(self):
        proves = {(t["path"], t["case"]): t["criteria"] for cap in INVENTORY for t in cap["verification"]}
        for item in BREAKS:
            with self.subTest(item["kind"]):
                self.assertIn(item["criterion"], proves[item["path"], item["case"]])
                self.assertEqual((ROOT / item["file"]).read_text().count(item["find"]), 1, "The code to break must be there exactly once")
                self.assertNotEqual(item["find"], item["replace"])


def control(item):
    def test(self):
        file = self.copy.folder / item["file"]
        whole = file.read_text()
        passed, output = self.copy.check(item["path"], item["case"])
        self.assertTrue(passed, "The check fails without any change:\n" + output)
        try:
            file.write_text(whole.replace(item["find"], item["replace"]))
            passed, _ = self.copy.check(item["path"], item["case"])
        finally:
            file.write_text(whole)
        self.assertFalse(passed, f"Nothing noticed this change: {item['kind']} in {item['file']}")
        passed, output = self.copy.check(item["path"], item["case"])
        self.assertTrue(passed, "The check fails after the change was undone:\n" + output)
    test.__doc__ = f"{item['criterion']}: {item['kind']}"
    return test


for entry in BREAKS:
    setattr(Controls, "test_broken_" + entry["kind"].replace(" ", "_"), control(entry))

if __name__ == "__main__":
    finish(Controls)
