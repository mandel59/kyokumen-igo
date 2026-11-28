"""Train one curve candidate using the registered plan. Paths are relative to the repository."""
import gzip
import json
import shutil
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
plan = json.loads((here.parent / "plan.json").read_bytes())
cfg = plan["training"]
parent = Path(cfg["parent"])
targets, model = map(Path, sys.argv[1:3])
if model.exists():
    raise FileExistsError(model)
subprocess.run([sys.executable, "-B", str(here / "prepare.py"), str(targets)], check=True)
options = {
    "--resume": parent / "weights.pt", "--topologies": parent.parent / "topologies.json",
    "--data": targets, "--output": model, "--epochs": cfg["epochs"], "--batch-size": cfg["batchSize"],
    "--samples-per-epoch": cfg["samplesPerEpoch"], "--seed": cfg["seed"], "--device": "cuda",
    "--learning-rate": cfg["learningRate"], "--minimum-learning-rate": cfg["minimumLearningRate"],
    "--ema-decay": cfg["emaDecay"], "--teacher-value-mix": cfg["teacherMix"], "--trainable": "value",
}
command = [sys.executable, "-B", "tools/ai-gnn/train.py", "--balanced", "--cosine"]
for option, value in options.items():
    command.extend([option, str(value)])
subprocess.run(command, check=True)
shutil.copyfile(parent / "KataGo-NN-LICENSE.txt", model / "KataGo-NN-LICENSE.txt")
manifest = model / "manifest.json"
metadata = json.loads(manifest.read_bytes())
metadata["baseModel"] = plan["baseModel"]
metadata["teacherProvenance"] = json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))["teacherProvenance"]
metadata["curveSearchTeacher"] = {"model": cfg["teacherSha"], "wasm": cfg["teacherWasm"], "visits": cfg["visits"]}
manifest.write_bytes((json.dumps(metadata, indent=2, ensure_ascii=False) + "\n").encode())
