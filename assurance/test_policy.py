import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]

class PolicyTests(unittest.TestCase):
    def test_required_gate(self):
        workflow = (ROOT / ".github/workflows/assurance.yml").read_text()
        for job in ("BASELINE", "FRONTEND", "NATIVE"):
            self.assertIn(f'test "${job}" = success', workflow)
        self.assertIn("if: always()", workflow)

    def test_review_identity_and_revision(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        for requirement in ("state?.commit_sha === head", "claudeId > 0",
                            "item.commit_id === head", "unresolved.length === 0",
                            "unavailable && !current", 'publish_status("failure"'):
            self.assertIn(requirement, workflow)
        self.assertNotIn("actions/checkout@", workflow)

if __name__ == "__main__":
    unittest.main()
