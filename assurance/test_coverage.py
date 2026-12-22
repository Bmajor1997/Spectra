"""docs/ASSURANCE_COVERAGE.md may only name tests and scripts that exist (master brief §40)."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOC = ROOT / 'docs' / 'ASSURANCE_COVERAGE.md'
WORKFLOW = ROOT / '.github' / 'workflows' / 'assurance.yml'
TEST_ATTR = re.compile(r'#\[(?:tokio::)?test\]')


def references(text):
    """`path::name` and bare `path` references to files in the repository."""
    for ref in re.findall(r'`([^`\s]+)`', text):
        path, _, name = ref.partition('::')
        if '/' in path and Path(path).suffix in {'.rs', '.ts', '.mjs', '.sh', '.ps1'}:
            yield path, name or None


def rust_test_exists(source, name):
    match = re.search(r'\bfn\s+' + re.escape(name) + r'\s*\(', source)
    if not match:
        return False
    # The attributes and comments directly above the function must include #[test].
    above = source[: source.rfind('\n', 0, match.start()) + 1]
    for line in reversed(above.splitlines()):
        line = line.strip()
        if TEST_ATTR.search(line):
            return True
        if not (line.startswith('#[') or line.startswith('//')):
            return False
    return False


class CoverageDocument(unittest.TestCase):
    def test_every_named_test_and_script_exists(self):
        refs = list(references(DOC.read_text(encoding='utf-8')))
        self.assertGreater(len(refs), 60, 'the coverage table should name its tests')
        missing = []
        for path, name in refs:
            file = ROOT / path
            if not file.is_file():
                missing.append(path)
            elif name and not rust_test_exists(file.read_text(encoding='utf-8'), name):
                missing.append(f'{path}::{name}')
        self.assertEqual(missing, [], 'named in docs/ASSURANCE_COVERAGE.md but not found as a test')

    def test_the_browser_gates_it_describes_run_in_assurance(self):
        workflow = WORKFLOW.read_text(encoding='utf-8')
        for command in ('npm run e2e', 'npm run a11y', 'scripts/verify-install-linux.sh', 'verify-install-windows.ps1'):
            self.assertIn(command, workflow)
        for launch in ('Windows desktop launch smoke', 'macOS desktop launch smoke'):
            self.assertIn(launch, workflow)

    def test_a_renamed_test_is_caught(self):
        source = '#[test]\nfn real_one() {}\nfn helper() {}\n'
        self.assertTrue(rust_test_exists(source, 'real_one'))
        self.assertFalse(rust_test_exists(source, 'helper'), 'a helper is not a test')
        self.assertFalse(rust_test_exists(source, 'real'), 'a prefix is not the name')


if __name__ == '__main__':
    unittest.main()
