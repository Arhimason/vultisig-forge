import tempfile
import unittest
from pathlib import Path

from forge import checkout_backports
from patchctl import git


class BackportTests(unittest.TestCase):
    def test_requires_exact_chain_from_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            origin = Path(tmp) / "origin"
            origin.mkdir()
            git(origin, "init", "-q")
            commits = []
            for message in ("release", "first", "second"):
                git(origin, "-c", "user.name=fixture", "-c", "user.email=qa@example.org",
                    "commit", "--allow-empty", "-qm", message)
                commits.append(git(origin, "rev-parse", "HEAD"))
            base, first, second = commits
            git(origin, "tag", "v1.0.0", base)
            src = Path(tmp) / "src"
            git(origin, "clone", "-q", "--depth", "1", "--branch", "v1.0.0", origin.as_uri(), src)
            pin = {"commit": base}
            checkout_backports(src, pin)
            for invalid in ([second], [first, first], ["main"]):
                with self.assertRaises(ValueError):
                    checkout_backports(src, dict(pin, backports=invalid))
                self.assertEqual(git(src, "rev-parse", "HEAD"), base)
            checkout_backports(src, dict(pin, backports=[first, second]))
            self.assertEqual(git(src, "rev-parse", "HEAD"), second)
