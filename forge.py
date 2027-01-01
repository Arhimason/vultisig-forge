"""Build an isolated Vultisig Chrome extension, retaining the last good release."""
import patchstats
import argparse
import fcntl
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from patchctl import ROOT, apply, git, series, sha
from verify import verify
from version import versions

STATE = ROOT / ".forge"
DIST = ROOT / "dist"
PIN = ROOT / "upstream.json"


def run(cwd, *args):
    print("+", *args, flush=True)
    subprocess.run(args, cwd=cwd, check=True)


def latest():
    with urllib.request.urlopen("https://api.github.com/repos/vultisig/vultisig-windows/releases/latest", timeout=25) as response:
        return json.load(response)["tag_name"]


def resolve(repo, tag):
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ValueError(f"Bad release tag: {tag}")
    ref = "refs/tags/" + tag
    entries = git(ROOT, "ls-remote", "--exit-code", repo, ref, ref + "^{}")
    refs = {line.split()[1]: line.split()[0] for line in entries.splitlines()}
    return refs.get(ref + "^{}") or refs[ref]


def dump(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def pack(src, output, pin, patches):
    extension = output / "extension"
    shutil.copytree(src / "clients/extension/dist", extension)
    manifest = json.loads((extension / "manifest.json").read_text())
    if manifest["manifest_version"] != 3:
        raise ValueError("Expected Chrome MV3")
    entries = [manifest["background"]["service_worker"], manifest["action"]["default_popup"].split("?")[0]]
    entries.extend(js for item in manifest["content_scripts"] for js in item.get("js", []))
    for name in entries:
        if not (extension / name).is_file():
            raise ValueError(f"Missing extension entry: {name}")
    tag, version = versions(pin)
    manifest.update(name="Vultisig Forge (unofficial)", short_name="Forge",
                    version=version, version_name=tag,
                    description="Unofficial Vultisig wallet fork with Magic payments. Experimental. Review the changes before use.")
    manifest.pop("author", None)
    dump(extension / "manifest.json", manifest)
    shutil.copyfile(src / "LICENSE", extension / "LICENSE.upstream")
    shutil.copyfile(ROOT / "NOTICE", extension / "NOTICE")
    archive = output / f"vultisig-forge-{tag}.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in sorted(extension.rglob("*")):
            if f.is_file():
                z.write(f, f.relative_to(extension))
    digest = sha(archive)
    dump(output / "upstream.json", pin)
    dump(output / "release.json", {
        "upstream": pin, "patches": patches, "version": version, "tag": tag,
        "node": subprocess.check_output(["node", "-v"], text=True).strip(),
        "yarn": json.loads((src / "package.json").read_text())["packageManager"],
        "archive": archive.name, "sha256": digest,
    })
    (output / "SHA256SUMS").write_text(f"{digest}  {archive.name}\n")
    shutil.copyfile(src / "LICENSE", output / "LICENSE.upstream")


def promote(output, target):
    previous = STATE / ("previous-" + target.name)
    if target.exists():
        if not (target / "release.json").is_file() or target.is_symlink():
            raise ValueError(f"Refusing to replace unmanaged directory {target}")
        if previous.exists():
            shutil.rmtree(previous)
        target.rename(previous)
    try:
        output.rename(target)
    except BaseException:
        if not target.exists() and previous.exists():
            previous.rename(target)
        raise


def run_test(src, name, options=(), args=(), directory="."):
    # Resolve the exact workspace packages without adding fixtures to the build graph.
    target = src / directory / ("forge-" + name)
    if target.exists():
        raise FileExistsError(target)
    shutil.copyfile(ROOT / "tests" / name, target)
    try:
        run(src, "node", *options, target.relative_to(src), *args)
    finally:
        target.unlink()


def checkout_backports(src, pin):
    commits = pin.get("backports", [])
    if not commits:
        return
    if not all(re.fullmatch(r"[0-9a-f]{40}", sha) for sha in commits):
        raise ValueError("Expected full backport SHAs")
    tip = commits[-1]
    run(src, "git", "fetch", "--no-tags", "--depth", str(len(commits) + 1), "origin", tip)
    parent = pin["commit"]
    for commit in commits:
        if git(src, "show", "-s", "--format=%P", commit) != parent:
            raise ValueError(f"Unexpected backport parent for {commit}")
        parent = commit
    run(src, "git", "checkout", "--detach", tip)


def build(pin, trial, live):
    state_tmp = STATE / "tmp"
    state_tmp.mkdir(exist_ok=True)
    os.environ.update(TMPDIR=str(state_tmp), YARN_ENABLE_TELEMETRY="0",
                      YARN_ENABLE_PROGRESS_BARS="0", PLAYWRIGHT_BROWSERS_PATH=str(STATE / "browsers"),
                      YARN_NM_MODE="classic", GOMAXPROCS="2", RAYON_NUM_THREADS="2")
    if subprocess.check_output(["node", "-p", "process.versions.node.split('.')[0]"], text=True).strip() != "24":
        raise ValueError("Node.js 24 required")
    with tempfile.TemporaryDirectory(prefix="build-", dir=STATE) as work:
        src = Path(work) / "source"
        run(ROOT, "git", "clone", "--depth", "1", "--single-branch", "--branch", pin["tag"], pin["repository"], src)
        if git(src, "rev-parse", "HEAD") != pin["commit"]:
            raise ValueError("Tag moved, refusing to install")
        checkout_backports(src, pin)
        pm = json.loads((src / "package.json").read_text())["packageManager"]
        yarn = ["node", ".yarn/releases/" + pm.replace("@", "-") + ".cjs"]
        run(src, *yarn, "install", "--immutable")
        lock = sha(src / "yarn.lock")
        patches = apply(src, pin, STATE)
        if sha(src / "yarn.lock") != lock:
            run(src, *yarn, "install", "--immutable")
            # A relink must preserve the staged SDK patches byte for byte.
            git(src, "diff", "--exit-code")
        run_test(src, "fees.test.mjs", options=["--test"])
        run_test(src, "utxo-swap.test.mts", options=["--import", "tsx", "--test"])
        run_test(src, "swap-funding.test.mts", options=["--import", "tsx", "--test"])
        run_test(src, "swap-reserve.test.ts", options=["node_modules/vitest/vitest.mjs", "run"],
                 directory="core/ui/vault/swap")
        run_test(src, "blockaid.test.mjs", options=["--test"])
        run_test(src, "diagnostics.test.mts", options=["--import", "tsx", "--test"])
        run_test(src, "solana-quotes.test.mjs", options=["--test"])
        run_test(src, "magic.test.mts", options=["--test"])
        run_test(src, "magic-reserve.test.ts", options=["node_modules/vitest/vitest.mjs", "run"],
                 directory="core/ui/vault/swap/magic")
        run_test(src, "invoice.test.mts", options=["--import", "tsx", "--test"])
        run_test(src, "magic-track.test.ts", options=["node_modules/vitest/vitest.mjs", "run"],
                 directory="core/ui/vault/swap/magic")
        run_test(src, "magic-auto.test.tsx", options=["node_modules/vitest/vitest.mjs", "run"],
                 directory="core/ui/vault/swap/magic")
        run_test(src, "magic-review.test.tsx", options=["node_modules/vitest/vitest.mjs", "run"],
                 directory="core/ui/vault/swap/magic")
        run_test(src, "home-total.test.mts", options=["--import", "tsx", "--test"])
        run(src, *yarn, "test", "--maxWorkers=3", "core/ui/vault/swap",
            "core/inpage-provider/popup/view/resolvers/sendTx/core/solana",
            "core/ui/chain/security/blockaid",
            "core/ui/vault/settings/advanced/customRpc", "core/ui/vult/discount",
            "core/ui/defi", "core/ui/storage/defi", "core/ui/storage/dismissedBanners",
            "core/ui/vault/chain/tron", "core/ui/vault/deposit/tron",
            "core/ui/vault/create/setup-vault", "core/ui/vault/queries",
            "core/ui/chain/coin/price/queries", "core/ui/mpc/fast/passwordCache.test.ts")
        run(src, *yarn, "workspace", "@clients/extension", "test:unit", "--maxWorkers=3")
        if live:
            run_test(src, "quotes.mjs")
        run(src, *yarn, "build:extension")
        run(src, "node", "node_modules/playwright/cli.js", "install", "chromium", "--no-shell")
        output = Path(work) / "release"
        output.mkdir()
        pack(src, output, pin, patches)
        for scenario in ("Litecoin", "BSC", "Limit"):
            run_test(src, "swap-browser.mts", options=["--import", "tsx"], args=[output / "extension", scenario])
        run_test(src, "magic-start.mts", options=["--import", "tsx"], args=[output / "extension"])
        run_test(src, "smoke.mts", options=["--import", "tsx"], args=[output / "extension"])
        run_test(src, "magic-gas.mts", options=["--import", "tsx"], args=[output / "extension"])
        run_test(src, "magic-panel.mts", options=["--import", "tsx"], args=[output / "extension"])
        run_test(src, "magic-pages.mts", options=["--import", "tsx"], args=[output / "extension"])
        run_test(src, "home.mts", options=["--import", "tsx"], args=[output / "extension"])
        git(src, "diff", "--exit-code")
        if patches != {p.name: sha(p) for p in series()}:
            raise ValueError("Patch series changed during build")
        verify(output, pin, patches)
        target = STATE / "candidate" if trial else DIST
        promote(output, target)
        conflict = STATE / "conflict.json"
        if conflict.exists() and json.loads(conflict.read_text())["upstream"] == pin:
            conflict.unlink()
        print("Verified:", target / "extension")


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("action", choices=["build", "check", "trial", "stats"], nargs="?", default="build")
    cli.add_argument("--tag", help="stable tag for check/trial (default: latest release)")
    cli.add_argument("--live", action="store_true", help="also request quotes for synthetic addresses")
    args = cli.parse_args()
    if args.action == "stats":
        print(json.dumps(patchstats.summarize(patchstats.history(STATE)), indent=2))
        return
    pin = json.loads(PIN.read_text())
    if args.action != "build":
        tag = args.tag or latest()
        commit = resolve(pin["repository"], tag)
        print("Pinned:", pin["tag"], pin["commit"], "\nCandidate:", tag, commit, flush=True)
        if pin.get("backports"):
            print("Pinned with backports:", pin["backports"][-1], flush=True)
        if pin["tag"] == tag and pin["commit"] != commit:
            raise ValueError("Tag moved")
        if args.action == "check":
            return
        if tag != pin["tag"]:
            pin.pop("backports", None)
        pin.update(tag=tag, commit=commit)
    elif args.tag:
        cli.error("Use trial --tag VERSION for unpinned builds")
    STATE.mkdir(exist_ok=True)
    with (STATE / "build.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        build(pin, args.action == "trial", args.live)


if __name__ == "__main__":
    main()
