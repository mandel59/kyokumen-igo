"""Fine-tune the policy and pass heads only, using paired sphere4 search targets."""
import gzip
import json
from pathlib import Path
import shutil
import subprocess
import sys

import torch

here = Path(__file__).resolve().parent
plan = json.loads((here.parent / "plan.json").read_bytes())
cfg = plan["train"]
data, out = map(Path, sys.argv[1:3])
if out.exists():
    raise FileExistsError(out)
parent = Path(plan["parent"])
parent_manifest = json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))
assert parent_manifest["sha256"] == plan["model"]
files = [data / f"targets-{i}.jsonl.gz" for i in range(4)]
options = {"--topologies": parent.parent / "topologies.json", "--output": out, "--resume": parent / "weights.pt",
           "--split-manifest": data / "split.json", "--seed": cfg["seed"], "--epochs": cfg["epochs"],
           "--batch-size": cfg["batch"], "--samples-per-epoch": cfg["samples"], "--learning-rate": cfg["lr"],
           "--minimum-learning-rate": cfg["minLR"], "--ema-decay": cfg["ema"], "--trainable": "policy", "--device": "cuda"}
command = [sys.executable, "-B", "tools/ai-gnn/train.py", "--data", *map(str, files), "--cosine", "--balanced",
           "--normal-training", "--normal-selection", "--require-validation-policy"]
for k, v in options.items():
    command.extend([k, str(v)])
subprocess.run(command, check=True)
def weights(folder):
    return torch.load(folder / "weights.pt", map_location="cpu", weights_only=True)
old, candidate = weights(parent), weights(out)
changed = [k for k in old if not torch.equal(old[k], candidate[k])]
assert changed and all(k.startswith(("policy.", "passing.")) for k in changed)
manifest = out / "manifest.json"
m = json.loads(manifest.read_bytes())
split = json.loads((data / "split.json").read_bytes())
for key in ("trainGames", "validationGames"):
    assert set(m[key]) == set(split[key])
assert set(split["trainGames"]).isdisjoint(split["validationGames"])
m.update(baseModel=plan["model"], teacherProvenance=parent_manifest["teacherProvenance"],
         search={"fpu": 1}, changedTensors=changed, searchTeacherVisits=plan["teacherVisits"])
manifest.write_bytes((json.dumps(m, indent=2) + "\n").encode())
shutil.copyfile(parent / "KataGo-NN-LICENSE.txt", out / "KataGo-NN-LICENSE.txt")
print("policy head parameters", m["trainableParameters"], "positions", m["trainPositions"], m["validationPositions"])
