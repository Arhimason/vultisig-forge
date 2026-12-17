"""Apply the local series to a fresh immutable Yarn installation."""
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PATCHES = ROOT / "patches"
SDK = Path("node_modules/@vultisig/core-chain")
SDK_FILES = [
    SDK / "dist/swap/native/limitSwapMemo.js",
    SDK / "dist/swap/quote/findSwapQuote.js",
    SDK / "dist/swap/general/swapkit/api/getSwapKitQuote.js",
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
    if git(src, "rev-parse", "HEAD") != pin["commit"] or git(src, "status", "--porcelain"):
        raise ValueError("Expected a clean checkout of the pinned commit")
    if json.loads((src / SDK / "package.json").read_text())["version"] != pin["core_chain"]:
        raise ValueError("Review the new SDK version and its quote providers")
    for file in SDK_FILES:
        path = src / file
        if path.resolve() != path or path.stat().st_nlink != 1:
            raise ValueError(f"Expected a private copy of {file}")
    # Track only the patched SDK modules in this disposable Git index.
    git(src, "add", "-f", "--", *SDK_FILES)
    base = git(src, "write-tree")
    result = {}
    for patch in series():
        print("Applying", patch.name, flush=True)
        try:
            git(src, "apply", "--index", "--whitespace=error", patch)
        except subprocess.CalledProcessError:
            (state / "conflict.json").write_text(json.dumps({
                "upstream": pin, "patch": patch.name, "sha256": sha(patch)
            }, indent=2) + "\n")
            raise
        result[patch.name] = sha(patch)
    git(src, "diff", "--cached", "--check", base)
    print(git(src, "diff", "--cached", "--stat", base), flush=True)
    return result
