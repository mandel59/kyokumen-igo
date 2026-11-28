"""Run from the repository root with the ai-gnn Python environment."""
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

study = Path(__file__).resolve().parent
plan = json.loads((study.parent / "plan.json").read_text())
config = plan["training"]
root = Path("experiments/ai/v3")
archive = root / "2026-10-28-fresh-data-study/data/workspace"
parent = archive / "NewData-r0-model"
datasets = [root / "2026-10-27-katago-distillation/data/teacher-plane.jsonl.gz", archive / "fresh-all.jsonl.gz"]
output = Path(sys.argv[1])
if output.exists():
    raise ValueError("Choose a fresh training directory")
parent_manifest = json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))
for model in [parent / "model.onnx", Path("dist/models/v3/plane/model.onnx")]:
    assert hashlib.sha256(model.read_bytes()).hexdigest() == plan["baseModel"]
assert parent_manifest["sha256"] == plan["baseModel"]
with TemporaryDirectory() as tmp:
    split = Path(tmp) / "split.json"
    split.write_text(json.dumps({key: parent_manifest[key] for key in ["trainGames", "validationGames"]}), encoding="utf-8")
    subprocess.run([
        sys.executable, "-B", "tools/ai-gnn/train.py", "--device", "cuda",
        "--data", *map(str, datasets), "--topologies", str(archive / "topologies.json"),
        "--resume", str(parent / "weights.pt"), "--split-manifest", str(split), "--output", str(output),
        "--trainable", "all", "--normal-training", "--normal-selection", "--normalize-policy",
        "--require-validation-policy", "--balanced", "--cosine",
        "--epochs", str(config["epochs"]), "--batch-size", str(config["batch"]),
        "--samples-per-epoch", str(config["samplesPerEpoch"]), "--seed", str(config["seed"]),
        "--learning-rate", str(config["learningRate"]), "--minimum-learning-rate", str(config["minimumLearningRate"]),
        "--ema-decay", str(config["emaDecay"]), "--fresh-generation-fraction", str(config["freshGenerationFraction"])
    ], check=True)
manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
for key in ["trainGames", "validationGames"]:
    assert set(manifest[key]).issubset(parent_manifest[key])
assert not set(manifest["trainGames"]).intersection(manifest["validationGames"])
assert manifest["selectedEpoch"] == config["epochs"]
assert manifest["sha256"] != plan["baseModel"]
manifest.update(search={"fpu": plan["match"]["fpu"]}, baseModel=plan["baseModel"],
                teacherProvenance=parent_manifest["teacherProvenance"])
(output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
shutil.copyfile(parent / "KataGo-NN-LICENSE.txt", output / "KataGo-NN-LICENSE.txt")
