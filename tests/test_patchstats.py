import tempfile
import unittest
from pathlib import Path

import patchstats


class PatchStats(unittest.TestCase):
    def test_followup_is_not_a_cause_and_unreached_patch_is_not_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            hashes = {"a": "1", "b": "2", "c": "3"}
            for _ in range(2):
                patchstats.record(state, "v1", "sha", hashes, "b", "error: patch failed: file:7")
            first = patchstats.summarize(patchstats.history(state))
            self.assertNotIn("c", first["patches"])
            self.assertEqual(first["conflictsByFile"], {"file": 1})
            patchstats.record(state, "v1", "sha", dict(hashes, b="4", c="5"))
            result = patchstats.summarize(patchstats.history(state))
            self.assertFalse(result["pending"])
            self.assertEqual(result["repairs"][0]["accompanying"], ["c"])
            self.assertEqual(result["patches"]["c"]["conflicts"], 0)
            self.assertEqual(result["patches"]["b"]["failedAttempts"], 2)
            self.assertEqual(result["patches"]["b"]["revisions"], 1)

    def test_exclude_fork_files_across_series(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = Path(tmp) / "a", Path(tmp) / "b"
            a.write_text("diff --git a/new b/new\n--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+new\n")
            b.write_text("diff --git a/new b/new\n--- a/new\n+++ b/new\n@@ -1 +1 @@\n-new\n+edit\n"
                         "diff --git a/old b/old\n--- a/old\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n")
            self.assertEqual(patchstats.footprint([a, b])["b"], dict(files=1, added=0, removed=1))
