"""Append-only observations of patch application. No source text or raw stderr."""
import datetime as dt
import json
import re
import sys


def footprint(paths):
    """Count text hunks in existing files, excluding files added earlier in the series."""
    created = set()
    sizes = {}
    for path in paths:
        touched = set()
        added = removed = 0
        source = None
        in_hunk = False
        for line in path.read_bytes().splitlines():
            if line.startswith(b"diff --git ") or line == b"-- ":
                source = None
                in_hunk = False
            elif line.startswith(b"@@ "):
                in_hunk = True
            elif in_hunk:
                if source is not None and source not in created:
                    touched.add(source)
                    added += line.startswith(b"+")
                    removed += line.startswith(b"-")
            elif line.startswith(b"--- a/"):
                source = line[6:]
            elif line.startswith(b"+++ b/") and source is None:
                created.add(line[6:])
        sizes[path.name] = dict(files=len(touched), added=added, removed=removed)
    return sizes


def record(state, version, upstream, hashes, failed=None, diagnostic="", incident=None, *, paths=()):
    locations = []
    for line in diagnostic.splitlines():
        match = re.fullmatch(r"error: patch failed: (.+):(\d+)", line)
        if match:
            locations.append({"file": match[1], "line": int(match[2])})
        else:
            match = re.fullmatch(
                r"error: (.+): (?:patch does not apply|does not exist in index|already exists in index)", line
            )
            if match and not any(loc["file"] == match[1] for loc in locations):
                locations.append({"file": match[1]})
    row = dict(time=dt.datetime.now(dt.UTC).isoformat(), version=version, upstream=upstream,
               hashes=hashes, failed=failed, locations=locations, incidentId=incident)
    try:
        row["sizes"] = footprint(paths)
        with (state / "patch-checks.jsonl").open("a") as stream:
            stream.write(json.dumps(row) + "\n")
    except OSError as exc:
        print("Patch statistics unavailable:", exc, file=sys.stderr)


def history(state):
    path = state / "patch-checks.jsonl"
    if path.exists():
        with path.open() as stream:
            yield from parse(stream)


def parse(lines):
    for line in lines:
        try:
            row = json.loads(line)
            if not isinstance(row, dict) or not {"upstream", "failed", "hashes", "time", "locations"} <= row.keys():
                raise ValueError("Missing observation fields")
            yield row
        except ValueError:
            print("Skipping damaged patch observation", file=sys.stderr)


def summarize(rows):
    checked, conflicts, files, pending, repairs = {}, {}, {}, {}, []
    failures, errors, sizes, accompanying = {}, {}, {}, {}
    for row in rows:
        sha, failed = row["upstream"], row["failed"]
        key = row.get("incidentId") or sha
        sizes.update(row.get("sizes", {}))
        for name in row["hashes"]:
            checked.setdefault(name, set()).add(sha)
            if name == failed:
                break
        if failed:
            if not row["locations"]:
                errors[failed] = errors.get(failed, 0) + 1
                continue
            failures[failed] = failures.get(failed, 0) + 1
            conflicts.setdefault(failed, set()).add(key)
            for loc in row["locations"]:
                files.setdefault(loc["file"], set()).add(key)
            case = pending.setdefault(key, dict(first=row["time"], firstPatch=failed, version=row["version"],
                                                firstSha=sha, attempts=0, hashes=row["hashes"],
                                                sizes=row.get("sizes", {}), causes=[], locations=[]))
            case["attempts"] += 1
            if failed not in case["causes"]:
                case["causes"].append(failed)
            for loc in row["locations"]:
                entry = dict(loc, patch=failed, upstream=sha)
                if entry not in case["locations"]:
                    case["locations"].append(entry)
            case["upstream"] = sha
            continue
        for ident, case in list(pending.items()):
            if ident != key and case["upstream"] != sha:
                continue
            changed = sorted(n for n in case["hashes"].keys() | row["hashes"].keys()
                             if row["hashes"].get(n) != case["hashes"].get(n))
            elapsed = dt.datetime.fromisoformat(row["time"]) - dt.datetime.fromisoformat(case["first"])
            others = sorted(set(changed) - set(case["causes"]))
            for name in others:
                accompanying[name] = accompanying.get(name, 0) + 1
            changes = {n: dict(before=case["sizes"].get(n), after=row.get("sizes", {}).get(n))
                       for n in changed}
            repairs.append(dict(id=ident, **details(case), changed=changed, accompanying=others,
                                sizes=changes, appliedSha=sha, secondsToApply=int(elapsed.total_seconds())))
            del pending[ident]
    return dict(patches={n: dict(revisions=len(shas), conflicts=len(conflicts.get(n, ())),
                                 failedAttempts=failures.get(n, 0), otherErrors=errors.get(n, 0),
                                 accompanying=accompanying.get(n, 0), size=sizes.get(n))
                         for n, shas in sorted(checked.items())},
                conflictsByFile={n: len(ids) for n, ids in sorted(files.items())},
                repairs=repairs, pending=[dict(id=k, **details(v)) for k, v in pending.items()])


def details(case):
    return {k: v for k, v in case.items() if k not in ("hashes", "sizes")}
