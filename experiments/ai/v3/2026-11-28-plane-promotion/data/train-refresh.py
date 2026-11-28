"""Train on the archived replay and the new labeled data; run from the repo root."""
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

here = Path(__file__).resolve().parent
out = Path(sys.argv[1])
if out.exists():
    raise ValueError("Use a fresh model output directory")
spec = json.loads((here / "refresh-plan.json").read_bytes())
study = json.loads(Path(spec["trainingReference"]).read_bytes())
cfg = study["training"]
archives = Path("experiments/ai/v3")
original = archives / "2026-10-28-fresh-data-study/data/workspace"
parent = original / "NewData-r0-model"
manifest = json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))
assert hashlib.sha256((parent / "model.onnx").read_bytes()).hexdigest() == study["baseModel"]
split = {k: list(manifest[k]) for k in ["trainGames", "validationGames"]}
old_files = [archives / "2026-10-27-katago-distillation/data/teacher-plane.jsonl.gz", original / "fresh-all.jsonl.gz"]
fresh = Path(sys.argv[2]) if len(sys.argv) > 2 else here / "fresh"
def signature(row):
    values = [row[k] for k in ("size", "x", "global", "legal")]
    return hashlib.sha256(json.dumps(values, separators=(",", ":")).encode()).digest()

known = set()
for path in old_files:
    with gzip.open(path, "rt", encoding="utf-8") as f:
        known.update(signature(json.loads(line)) for line in f)

games = json.loads((fresh / "games.json").read_bytes())["games"]
partitions = {g["id"]: g["partition"] for g in games}
assert len(partitions) == len(games)
train_ids = set(split["trainGames"])
validation_ids = set(split["validationGames"])
assert not (set(partitions) & (train_ids | validation_ids))
for gid, part in partitions.items():
    assert part in ("train", "validation")
    split["trainGames" if part == "train" else "validationGames"].append(gid)
with TemporaryDirectory() as tmp:
    split_file = Path(tmp) / "split.json"
    split_file.write_text(json.dumps(split), encoding="utf-8")
    new_file = Path(tmp) / "new.jsonl"
    counts = {"train": 0, "validation": 0}
    # Reserve validation roots first if different new games reach identical features.
    with gzip.open(fresh / "targets.jsonl.gz", "rt", encoding="utf-8") as f:
        rows = sorted(map(json.loads, f), key=lambda r: partitions[r["gameId"]] != "validation")
    with new_file.open("w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            key = signature(r)
            if key in known:
                continue
            known.add(key)
            counts[partitions[r["gameId"]]] += 1
            f.write(json.dumps(r, separators=(",", ":"))+"\n")
    assert min(counts.values()) > 0
    subprocess.run([sys.executable, "-B", "tools/ai-gnn/train.py", "--data", *map(str,old_files), str(new_file),
        "--topologies", str(original / "topologies.json"), "--split-manifest", str(split_file),
        "--resume", str(parent / "weights.pt"), "--device", "cuda", "--trainable", "all",
        "--normal-training", "--normal-selection", "--normalize-policy", "--require-validation-policy",
        "--balanced", "--cosine", "--epochs", str(cfg["epochs"]), "--samples-per-epoch", str(cfg["samplesPerEpoch"]),
        "--batch-size", str(cfg["batch"]), "--seed", str(cfg["seed"]), "--learning-rate", str(cfg["learningRate"]),
        "--minimum-learning-rate", str(cfg["minimumLearningRate"]), "--ema-decay", str(cfg["emaDecay"]),
        "--fresh-generation-fraction", str(cfg["freshGenerationFraction"]), "--output", str(out)], check=True)
m = json.loads((out / "manifest.json").read_bytes())
assert set(m["trainGames"]) <= set(split["trainGames"]) and set(m["validationGames"]) <= set(split["validationGames"])
m.update(search={"fpu":1}, baseModel=manifest["sha256"], teacherProvenance=manifest["teacherProvenance"],
         refresh={"newPositions":counts, "duplicatePositionsSkipped":len(rows)-sum(counts.values())})
(out / "manifest.json").write_text(json.dumps(m,indent=2)+"\n",encoding="utf-8",newline="\n")
shutil.copyfile(parent / "KataGo-NN-LICENSE.txt", out / "KataGo-NN-LICENSE.txt")
