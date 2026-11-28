"""Train one sphere4 challenger on cumulative game-disjoint expert replay."""
from contextlib import ExitStack
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import uuid

import torch

plan = json.loads((Path(__file__).resolve().parents[1] / "plan.json").read_bytes())
out, round_number, arm = Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
assert arm in ("policy", "joint") and 1 <= round_number <= plan["rounds"]
folder = out / f"r{round_number}"
original = Path(plan["parent"])
previous = (json.loads((out / f"r{round_number-1}" / "decision.json").read_bytes())["champion"]
            if round_number > 1 else {"weights": original / "weights.pt", "hash": plan["baseModel"]})
parent = Path(previous["weights"])
original_manifest = json.loads(gzip.decompress((original / "manifest.json.gz").read_bytes()))
assert original_manifest["sha256"] == plan["baseModel"]
base_manifest = original_manifest if parent.parent == original else json.loads((parent.parent / "manifest.json").read_bytes())
assert base_manifest["sha256"] == previous["hash"]

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

files = [out / f"r{r}" / "games" / f"{i}.jsonl.gz"
         for r in range(1, round_number + 1) for i in range(plan["games"])]
sources = {str(p): sha(p) for p in files}
split = json.loads((folder / "split.json").read_bytes())
cfg = plan["train"]
lr = cfg["policyLR" if arm == "policy" else "jointLR"]
target = folder / arm

def verify(path):
    m = json.loads((path / "manifest.json").read_bytes())
    for key in ("trainGames", "validationGames"):
        assert set(m[key]) == set(split[key])
    assert set(split["trainGames"]).isdisjoint(split["validationGames"])
    assert m["baseModel"] == previous["hash"] and m["dataSha256"] == sources
    assert m["sha256"] == sha(path / "model.onnx") and m["weightsSha256"] == sha(path / "weights.pt")
    assert m["resumeSha256"] == sha(parent) and m["arm"] == arm and m["iteration"] == round_number
    assert m["selectedEpoch"] == cfg["epochs"] and m["learningRate"] == lr
    return m

if target.exists():
    verify(target)
    sys.exit(0)
with ExitStack() as cleanup:
    # On Windows, inherit the workspace ACL so published checkpoints remain readable.
    staging = folder / (".train-" + uuid.uuid4().hex)
    staging.mkdir()
    assert staging.resolve().parent == folder.resolve()
    cleanup.callback(shutil.rmtree, staging)
    build = staging / "model"
    options = {"--topologies": original.parent / "topologies.json", "--output": build, "--resume": parent,
               "--split-manifest": folder / "split.json", "--seed": plan["trainingSeed"] + round_number - 1,
               "--epochs": cfg["epochs"], "--samples-per-epoch": cfg["samples"], "--batch-size": cfg["batch"],
               "--learning-rate": lr, "--minimum-learning-rate": lr / 10, "--ema-decay": cfg["ema"],
               "--trainable": "policy" if arm == "policy" else "all", "--device": "cuda"}
    if arm == "joint":
        options.update({"--curve-anchor": parent, "--curve-anchor-weight": cfg["anchor"],
                        "--teacher-value-mix": cfg["teacherMix"]})
    command = [sys.executable, "-B", "tools/ai-gnn/train.py", "--data", *map(str, files),
               "--cosine", "--balanced", "--normal-training", "--normal-selection", "--require-validation-policy"]
    for key, value in options.items():
        command.extend([key, str(value)])
    subprocess.run(command, check=True)
    old = torch.load(parent, map_location="cpu", weights_only=True)
    new = torch.load(build / "weights.pt", map_location="cpu", weights_only=True)
    assert old.keys() == new.keys()
    changed = [k for k in old if not torch.equal(old[k], new[k])]
    assert changed and (arm == "joint" or all(k.startswith(("policy.", "passing.")) for k in changed))
    manifest = build / "manifest.json"
    m = json.loads(manifest.read_bytes())
    m.update(baseModel=previous["hash"], resumeSha256=sha(parent), weightsSha256=sha(build / "weights.pt"),
             iteration=round_number, arm=arm, search={"fpu": 1}, teacherModel=plan["baseModel"],
             teacherVisits=plan["expert"], teacherProvenance=original_manifest["teacherProvenance"], changedTensors=changed)
    manifest.write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8")
    shutil.copyfile(original / "KataGo-NN-LICENSE.txt", build / "KataGo-NN-LICENSE.txt")
    verify(build)
    build.rename(target)
