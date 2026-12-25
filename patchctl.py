"""Apply the local series to a fresh immutable Yarn installation."""
import os
import sys
import patchstats
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PATCHES = ROOT / "patches"
SDK = Path("node_modules/@vultisig/core-chain")
MPC = Path("node_modules/@vultisig/core-mpc")
SDK_FILES = [
    SDK / "dist/swap/native/limitSwapMemo.js",
    SDK / "dist/swap/quote/findSwapQuote.js",
    SDK / "dist/swap/general/lifi/api/getLifiSwapQuote.js",
    SDK / "dist/swap/general/swapkit/api/getSwapKitQuote.js",
    MPC / "dist/security/blockaid/tx/validation/input/resolvers/evm.js",
    MPC / "dist/security/blockaid/tx/simulation/input/resolvers/evm.js",
]


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def git(src, *args):
    return subprocess.check_output(["git", *args], cwd=src, text=True).strip()


def series():
    files = sorted(PATCHES.glob("*.patch"))
    if not files:
        raise ValueError("No release patches")
    for n, path in enumerate(files, 1):
        if not path.name.startswith(f"{n:04d}-") or not path.with_suffix(".md").is_file():
            raise ValueError(f"Bad order or missing rationale: {path.name}")
    return files


def apply(src, pin, state):
    revision = (pin.get("backports") or [pin["commit"]])[-1]
    if git(src, "rev-parse", "HEAD") != revision or git(src, "status", "--porcelain"):
        raise ValueError("Expected a clean checkout of the pinned commit")
    if json.loads((src / SDK / "package.json").read_text())["version"] != pin["core_chain"]:
        raise ValueError("Review the new SDK version and its quote providers")
    if json.loads((src / MPC / "package.json").read_text())["version"] != pin["core_mpc"]:
        raise ValueError("Review the new MPC SDK version and its Blockaid inputs")
    for file in SDK_FILES:
        path = src / file
        if path.resolve() != path or path.stat().st_nlink != 1:
            raise ValueError(f"Expected a private copy of {file}")
    # Track only the patched SDK modules in this disposable Git index.
    git(src, "add", "-f", "--", *SDK_FILES)
    base = git(src, "write-tree")
    files = series()
    hashes = {p.name: sha(p) for p in files}
    result = {}
    for patch in files:
        print("Applying", patch.name, flush=True)
        try:
            subprocess.run(["git", "apply", "--index", "--whitespace=error", patch],
                           cwd=src, env=dict(os.environ, LC_ALL="C"), check=True,
                           stderr=subprocess.PIPE, text=True, errors="replace")
        except subprocess.CalledProcessError as error:
            print(error.stderr, file=sys.stderr, end="")
            patchstats.record(state, pin["tag"], revision, hashes, patch.name, error.stderr, paths=files)
            (state / "conflict.json").write_text(json.dumps({
                "upstream": pin, "patch": patch.name, "sha256": sha(patch)
            }, indent=2) + "\n")
            raise
        result[patch.name] = sha(patch)
    patchstats.record(state, pin["tag"], revision, result, paths=files)
    git(src, "diff", "--cached", "--check", base)
    print(git(src, "diff", "--cached", "--stat", base), flush=True)
    return result
