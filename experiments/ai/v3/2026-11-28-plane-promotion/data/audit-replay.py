"""Compare the candidate's plane training examples with those available to its parent."""
import gzip
import hashlib
import json
import sys
from pathlib import Path

root = Path("experiments/ai/v3")
legacy = root / "2026-10-27-katago-distillation/data"
fresh = root / "2026-10-28-fresh-data-study/data/workspace"
continued = root / "2026-11-28-plane-continuation/data/model/manifest.json"
parent = json.loads(gzip.decompress((fresh / "NewData-r0-model/manifest.json.gz").read_bytes()))
child = json.loads(continued.read_bytes())
def training_rows(paths, manifest):
    games = set(manifest["trainGames"])
    rows = {}
    for path in paths:
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            for line in stream:
                r = json.loads(line)
                if r["kind"] != "plane" or r["gameId"] not in games or r["decisionReason"] == "certified-loss":
                    continue
                key = (r["gameId"], r["ply"])
                assert key not in rows
                values = [r[k] for k in ("size", "x", "global", "legal", "policy", "wdl", "score", "ownership")]
                values.append(r.get("policyEligible", True))
                rows[key] = hashlib.sha256(json.dumps(values,separators=(",", ":")).encode()).digest()
    return rows

old = training_rows([legacy / "teacher.jsonl.gz", fresh / "fresh-all.jsonl.gz"], parent)
new = training_rows([legacy / "teacher-plane.jsonl.gz", fresh / "fresh-all.jsonl.gz"], child)
both = old.keys() & new.keys()
result = dict(parentPlanePositions=len(old),childPlanePositions=len(new),newGamePly=len(new.keys()-old.keys()),
              sameGamePlyChangedInputOrTarget=sum(old[k]!=new[k] for k in both),
              sameGamePlySameInputAndTarget=sum(old[k]==new[k] for k in both))
assert len(new) == child["trainPositions"]
Path(sys.argv[1]).write_text(json.dumps(result, indent=2)+"\n", encoding="utf-8")
