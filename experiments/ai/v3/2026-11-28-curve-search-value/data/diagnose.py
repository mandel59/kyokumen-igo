"""Compare held-out predictions with archived searches and final results, by board and phase."""
import gzip
import json
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path("tools/ai-gnn").resolve()))
from model import GraphNet
from train import batch, load_data

plan = json.loads((Path(__file__).resolve().parents[1] / "plan.json").read_bytes())
parent = Path(plan["training"]["parent"])
candidate = Path(sys.argv[2])
training = json.loads((candidate / "manifest.json").read_bytes())
split = json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))
valid_ids = set(training["validationGames"])
assert valid_ids <= set(split["validationGames"])
rows = [r for r in load_data([sys.argv[1]]) if r["record"]["gameId"] in valid_ids]
assert len(rows) == training["validationPositions"]
adj = {}
for topo in json.loads((parent.parent / "topologies.json").read_bytes()):
    a = torch.zeros(160, 160)
    for i, neighbors in enumerate(topo["neighbors"]):
        a[i, neighbors] = 1 / len(neighbors)
    adj[topo["kind"], topo["size"]] = a

torch.set_num_threads(4)
models = {}
for name, directory in [("baseline", parent), ("candidate", candidate)]:
    net = GraphNet().eval()
    net.load_state_dict(torch.load(directory / "weights.pt", weights_only=True, map_location="cpu"))
    models[name] = net
old, new = (net.state_dict() for net in models.values())
changed = [k for k in old if not torch.equal(old[k], new[k])]
assert len(changed) == 4 and all(k.startswith("value.") for k in changed)

groups = {}
with torch.no_grad():
    for start in range(0, len(rows), 64):
        block = rows[start:start + 64]
        inputs = batch(block, adj)
        probabilities = {k: net(*inputs)[1].softmax(-1) for k, net in models.items()}
        for i, row in enumerate(block):
            r = row["record"]
            game_score = (2 - r["wdl"]) / 2
            search_score = r["teacherValue"]["winrate"]
            phase = "first" if r["ply"] < row["n"] / 3 else "middle" if r["ply"] < 2 * row["n"] / 3 else "late"
            for key in ["all", r["kind"] + str(r["size"]), phase]:
                group = groups.setdefault(key, {"positions": 0, "sums": {}})
                group["positions"] += 1
                for model, prob in probabilities.items():
                    expected = float(prob[i, 0] + .5 * prob[i, 1])
                    errors = {"searchRMSE": (expected - search_score)**2, "outcomeRMSE": (expected - game_score)**2}
                    sums = group["sums"].setdefault(model, dict.fromkeys(errors, 0.))
                    for metric, error in errors.items():
                        sums[metric] += error
for group in groups.values():
    for model, sums in group.pop("sums").items():
        group[model] = {key: (s / group["positions"])**.5 for key, s in sums.items()}
with open(sys.argv[3], "x", encoding="utf-8") as f:
    json.dump({"changed": changed, "phase": "Ply divided by board vertices, split at 1/3 and 2/3", "groups": groups}, f, indent=2)
    f.write("\n")
