"""Continue the published checkpoint for one route. Hold out whole games."""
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

def read(path):
    return json.loads(path.read_bytes())

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def write(path, obj):
    path.write_bytes((json.dumps(obj, indent=2) + "\n").encode())

out, group = Path(sys.argv[1]), sys.argv[2]
plan = read(Path(__file__).resolve().parents[1] / "plan.json")
cfg = plan["groups"][group]
parent = Path(cfg["parent"])
meta = parent / "manifest.json"
base = read(meta) if meta.exists() else json.loads(gzip.decompress((parent / "manifest.json.gz").read_bytes()))
assert cfg["model"] == base["sha256"] == sha(parent / "model.onnx")
folder = out / "models" / group
folder.mkdir(parents=True, exist_ok=True)
target = folder / "candidate"
split = {"trainGames": [], "validationGames": []}
old_files, new_files = [], []
for board in cfg["boards"]:
    game_dir = out / board
    audit = read(game_dir / "data-audit.json")
    assert audit["games"] == plan["games"] and min(audit["trainPositions"], audit["validationPositions"]) > 0
    board_split = read(game_dir / "split.json")
    for k in split:
        split[k].extend(board_split[k])
    new_files.extend(game_dir / "games" / f"{i}.jsonl.gz" for i in range(plan["games"]))

if group == "sphere4":
    replay = Path(plan["priorReplay"])
    prior_split = read(replay / "r2" / "split.json")
    for k in split:
        assert set(prior_split[k]) == set(base[k])
        split[k].extend(prior_split[k])
    for r in (1, 2):
        old_files.extend(replay / f"r{r}" / "games" / f"{i}.jsonl.gz" for i in range(40))

all_games = split["trainGames"] + split["validationGames"]
assert len(set(all_games)) == len(all_games) == len(old_files) + len(new_files)
assert not set(split["trainGames"]).intersection(base["validationGames"])
assert not set(split["validationGames"]).intersection(base["trainGames"])
source_hashes = {f.as_posix(): sha(f) for f in old_files + new_files}
write(folder / "split.json", split)

def verify(path):
    m = read(path / "manifest.json")
    assert m["baseModel"] == cfg["model"] and m["sourceHashes"] == source_hashes
    assert m["sha256"] == sha(path / "model.onnx") != cfg["model"]
    assert m["weightsSha256"] == sha(path / "weights.pt") and m["resumeSha256"] == sha(parent / "weights.pt")
    assert m["parameters"] == base["parameters"] == m["trainableParameters"]
    assert m["selectedEpoch"] == plan["epochs"] and m["teacherValuePositions"] == m["trainPositions"]
    for k in split:
        assert set(m[k]) == set(split[k])

if target.exists():
    verify(target)
    sys.exit(0)

def pack_cohort(files, output, generation):
    # The trainer's fresh-replay sampler uses 0 for history and 1 for new games.
    with output.open("wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as dest:
        for f in files:
            with gzip.open(f, "rt", encoding="utf-8") as source:
                for line in source:
                    row = json.loads(line)
                    row["replayGeneration"] = generation
                    dest.write((json.dumps(row, separators=(",", ":")) + "\n").encode())

with ExitStack() as cleanup:
    stage = folder / (".train-" + uuid.uuid4().hex)
    stage.mkdir()
    assert stage.resolve().parent == folder.resolve()
    cleanup.callback(shutil.rmtree, stage)
    build = stage / "model"
    files = new_files
    options = {"--topologies": plan["topologies"], "--output": build, "--resume": parent / "weights.pt",
               "--split-manifest": folder / "split.json", "--seed": plan["trainingSeed"],
               "--epochs": plan["epochs"], "--samples-per-epoch": plan["samplesPerEpoch"],
               "--batch-size": plan["batch"], "--learning-rate": plan["lr"], "--minimum-learning-rate": plan["lr"]/10,
               "--ema-decay": plan["ema"], "--teacher-value-mix": plan["teacherMix"], "--device": "cuda"}
    if old_files:
        files = [stage / "history.jsonl.gz", stage / "fresh.jsonl.gz"]
        pack_cohort(old_files, files[0], 0)
        pack_cohort(new_files, files[1], 1)
        options["--fresh-generation-fraction"] = .5
    anchor = "--policy-anchor" if group == "plane" else "--curve-anchor"
    options[anchor] = parent / "weights.pt"
    options[anchor + "-weight"] = plan["anchor"]
    command = [sys.executable, "-B", "tools/ai-gnn/train.py", "--data", *map(str, files),
               "--cosine", "--balanced", "--normal-training", "--normal-selection", "--require-validation-policy"]
    for k, v in options.items():
        command.extend([k, str(v)])
    subprocess.run(command, check=True)
    old = torch.load(parent / "weights.pt", weights_only=True, map_location="cpu")
    new = torch.load(build / "weights.pt", weights_only=True, map_location="cpu")
    assert old.keys() == new.keys() and any(not torch.equal(old[k], new[k]) for k in old)
    m = read(build / "manifest.json")
    m.update(baseModel=cfg["model"], resumeSha256=sha(parent / "weights.pt"), weightsSha256=sha(build / "weights.pt"),
             teacherProvenance=base["teacherProvenance"], sourceHashes=source_hashes, boards=cfg["boards"], search={"fpu": 1})
    write(build / "manifest.json", m)
    shutil.copyfile(parent / "KataGo-NN-LICENSE.txt", build / "KataGo-NN-LICENSE.txt")
    verify(build)
    build.rename(target)
