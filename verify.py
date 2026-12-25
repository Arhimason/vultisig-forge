"""Verify the built zip, the unpacked extension and the active local series."""
import json
import zipfile
from pathlib import Path

from version import versions
from patchctl import ROOT, series, sha


def verify(output: Path, pin: dict, hashes: dict):
    release = json.loads((output / "release.json").read_text())
    if release["upstream"] != pin or json.loads((output / "upstream.json").read_text()) != pin:
        raise ValueError("Different upstream pin")
    if release["patches"] != hashes:
        raise ValueError("Patch series differs from release")
    tag, version = versions(pin)
    manifest = json.loads((output / "extension/manifest.json").read_text())
    if (release.get("tag"), release["version"], manifest.get("version_name"), manifest["version"]) != (
            tag, version, tag, version):
        raise ValueError("Forge version mismatch")
    name = f"vultisig-forge-{tag}.zip"
    archive = output / name
    digest = sha(archive)
    if release["archive"] != name or digest != release["sha256"]:
        raise ValueError("Archive checksum mismatch")
    if (output / "SHA256SUMS").read_text() != f"{digest}  {name}\n":
        raise ValueError("SHA256SUMS mismatch")
    directory = output / "extension"
    files = {file.relative_to(directory).as_posix() for file in directory.rglob("*") if file.is_file()}
    with zipfile.ZipFile(archive) as z:
        if len(files) != len(z.namelist()) or files != set(z.namelist()) or "manifest.json" not in files:
            raise ValueError("ZIP contents differ from extension directory")
        for name in files:
            path = directory / name
            if path.is_symlink() or z.read(name) != path.read_bytes():
                raise ValueError(f"File mismatch: {name}")
    print(f"Verified {len(files)} files, SHA256 {digest}")


if __name__ == "__main__":
    verify(ROOT / "dist", json.loads((ROOT / "upstream.json").read_text()),
           {p.name: sha(p) for p in series()})
