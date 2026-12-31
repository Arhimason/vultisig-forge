import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import forge
import patchctl
import verify


class ForgeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.state = self.root / "state"
        self.state.mkdir()
        self.src = self.root / "src"
        self.src.mkdir()
        self.target = self.root / "dist"
        self.pin = dict(tag="v1.0.0", core_chain="1.2.3", core_mpc="5.2.0")
        state = patch.object(forge, "STATE", self.state)
        state.start()
        self.addCleanup(state.stop)

    def pack(self):
        ext = self.src / "clients/extension/dist"
        ext.mkdir(parents=True)
        forge.dump(ext / "manifest.json", {
            "manifest_version": 3, "version": "0.1.0",
            "action": {"default_popup": "popup.html?view=popup"},
            "background": {"service_worker": "background.js"},
            "content_scripts": [{"js": ["content.js"]}],
        })
        for file in ["popup.html", "background.js", "content.js"]:
            (ext / file).write_text("fixture")
        (self.src / "LICENSE").write_text("fixture")
        forge.dump(self.src / "package.json", {"packageManager": "yarn@4"})
        self.target.mkdir()
        forge.pack(self.src, self.target, self.pin, {})

    def test_verify_all_files_and_patch_hashes(self):
        self.pack()
        verify.verify(self.target, self.pin, {})
        with self.assertRaisesRegex(ValueError, "Patch series"):
            verify.verify(self.target, self.pin, {"0001.patch": "changed"})
        (self.target / "extension/content.js").write_text("changed")
        with self.assertRaisesRegex(ValueError, "File mismatch"):
            verify.verify(self.target, self.pin, {})
        next(self.target.glob("*.zip")).write_bytes(b"truncated")
        with self.assertRaisesRegex(ValueError, "checksum"):
            verify.verify(self.target, self.pin, {})

    def test_forge_version(self):
        self.pack()
        manifest = self.target / "extension/manifest.json"
        data = json.loads(manifest.read_text())
        self.assertEqual(data["version_name"], "v1.0.0-forge.18")
        self.assertEqual(data["version"], "1.0.0.18")
        forge.dump(manifest, dict(data, version="0.2.1"))
        with self.assertRaisesRegex(ValueError, "Forge version"):
            verify.verify(self.target, self.pin, {})

    def test_failed_promotion_restores_previous_release(self):
        self.pack()
        with self.assertRaises(FileNotFoundError):
            forge.promote(self.root / "missing", self.target)
        verify.verify(self.target, self.pin, {})

    def test_never_replace_unmanaged_directory(self):
        self.target.mkdir()
        with self.assertRaisesRegex(ValueError, "unmanaged"):
            forge.promote(self.root / "other", self.target)
        self.assertTrue(self.target.is_dir())

    def test_real_series(self):
        self.assertEqual([p.stem for p in patchctl.series()], [
            "0001-zero-swap-fees",
            "0002-advanced-settings",
            "0003-no-promotions",
            "0004-clean-settings",
            "0005-lazy-defi",
            "0006-extended-password-cache",
            "0007-skip-transfer-checkboxes",
            "0008-solana-swap-quotes",
            "0009-magic-payments",
            "0010-magic-invoice",
            "0011-magic-auto-fast-sign",
            "0012-forge-updates",
            "0013-blockaid-token-value",
            "0014-forge-diagnostics",
            "0015-vault-setup-fallback",
            "0016-rive-canvas",
            "0017-magic-enable-asset",
            "0018-magic-time",
            "0019-utxo-swap-amount",
        ])

    def test_patch_conflict_records_first_failure(self):
        git = lambda *args: patchctl.git(self.src, *args)
        git("init", "-q")
        (self.src / ".gitignore").write_text("node_modules/\n")
        git("add", ".gitignore")
        git("-c", "user.name=fixture", "-c", "user.email=qa@example.org", "commit", "-qm", "fixture")
        self.pin["commit"] = git("rev-parse", "HEAD")
        for file in patchctl.SDK_FILES:
            (self.src / file).parent.mkdir(exist_ok=True, parents=True)
            (self.src / file).write_text("fixture")
        forge.dump(self.src / patchctl.SDK / "package.json", {"version": self.pin["core_chain"]})
        forge.dump(self.src / patchctl.MPC / "package.json", {"version": self.pin["core_mpc"]})
        with self.assertRaisesRegex(ValueError, "MPC SDK"):
            patchctl.apply(self.src, dict(self.pin, core_mpc="5.3.0"), self.state)
        with patch.object(patchctl, "PATCHES", self.root):
            diff = self.root / "0001-invalid.patch"
            diff.write_text("--- a/.gitignore\n+++ b/.gitignore\n@@ -1 +1 @@\n-wrong\n+new\n")
            diff.with_suffix(".md").write_text("fixture")
            with self.assertRaises(subprocess.CalledProcessError):
                patchctl.apply(self.src, self.pin, self.state)
        record = json.loads((self.state / "conflict.json").read_text())
        self.assertEqual(record["patch"], diff.name)
        report = patchctl.patchstats.summarize(patchctl.patchstats.history(self.state))
        self.assertEqual(report["conflictsByFile"], {".gitignore": 1})
        self.assertEqual(report["pending"][0]["locations"][0]["line"], 1)
        self.assertEqual(record["upstream"], self.pin)
        self.assertEqual((self.src / ".gitignore").read_text(), "node_modules/\n")
        git("reset", "--quiet", "HEAD", "--", *patchctl.SDK_FILES)
        diff.write_text(diff.read_text().replace("-wrong", "-node_modules/"))
        with patch.object(patchctl, "PATCHES", self.root):
            patchctl.apply(self.src, self.pin, self.state)
        report = patchctl.patchstats.summarize(patchctl.patchstats.history(self.state))
        self.assertFalse(report["pending"])
        self.assertEqual(report["repairs"][0]["changed"], [diff.name])


if __name__ == "__main__":
    unittest.main()
