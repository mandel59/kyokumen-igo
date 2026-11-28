"""Attach root-player expected scores from full curve searches, preserving the parent split."""
import gzip
import hashlib
import json
import math
import sys
from collections import Counter
from pathlib import Path

plan = json.loads((Path(__file__).resolve().parents[1] / "plan.json").read_bytes())
cfg = plan["training"]
parent = Path(cfg["parent"])
manifest = json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))
for model in [parent, Path(plan["baseline"])]:
    assert hashlib.sha256((model / "model.onnx").read_bytes()).hexdigest() == manifest["sha256"] == plan["baseModel"]
train, valid = (set(manifest[key]) for key in ("trainGames", "validationGames"))
assert train.isdisjoint(valid)
dest = Path(sys.argv[1])
counts = Counter()
seen = set()
origins = {"train": set(), "validation": set()}
dest.parent.mkdir(parents=True, exist_ok=True)
with gzip.open(cfg["teacher"], "rt", encoding="utf-8") as source, dest.open("xb") as raw:
    with gzip.GzipFile(fileobj=raw, mode="wb", filename="", mtime=0) as output:
        for line in source:
            row = json.loads(line)
            t = row["targetSearch"]
            assert row["kind"] in ("sphere", "torus")
            assert t["model"] == cfg["teacherSha"] and t["wasm"] == cfg["teacherWasm"]
            assert t["requestedVisits"] == cfg["visits"] and not t["noise"]
            key = (row["gameId"], row["ply"])
            assert key not in seen
            seen.add(key)
            if t["provenLoss"] or t["decisionReason"] not in ("normal", "tactics-pruned"):
                continue
            d = t["diagnostics"]
            visits, values = d["rawVisits"], d["rootQ"]
            assert len(visits) == len(values) == len(row["legal"])
            if t["completedVisits"] != cfg["visits"] or sum(visits) != cfg["visits"] - 1:
                continue
            assert d["rootVisits"] == cfg["visits"]
            assert all(isinstance(n, int) and n >= 0 and (not n or legal) for n, legal in zip(visits, row["legal"]))
            assert all(math.isfinite(q) and -1 <= q <= 1 for q, n in zip(values, visits) if n)
            rate = (1 + sum(n * q for n, q in zip(visits, values) if n) / sum(visits)) / 2
            assert (row["gameId"] in train) != (row["gameId"] in valid)
            part = "train" if row["gameId"] in train else "validation"
            origins[part].add(row["originGameId"])
            counts[(row["kind"] + str(row["size"]), part)] += 1
            row["teacherValue"] = {"winrate": rate, "perspective": "side-to-move"}
            output.write((json.dumps(row, separators=(",", ":")) + "\n").encode())
assert origins["train"].isdisjoint(origins["validation"])
print(sorted(counts.items()), "origin games", {p: len(ids) for p, ids in origins.items()})
