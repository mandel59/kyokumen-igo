"""Train a matched pair of value heads on cached frozen-trunk features."""
import copy
import gzip
import hashlib
import json
import math
import random
import shutil
import sys
from pathlib import Path

import torch
from torch.nn import functional as F
sys.path.insert(0, str(Path("tools/ai-gnn").resolve()))
from model import GraphNet, POINTS
from train import configure_trainable, export, load_data, mixed_generation_weights, split_games, teacher_winrate_loss

here = Path(__file__).resolve().parent
plan = json.loads((here.parent / "plan.json").read_bytes())
cfg = plan["training"]
out = Path(sys.argv[1])
if out.exists():
    raise ValueError("Choose a fresh output directory")
archive = Path("experiments/ai/v3")
legacy = archive / "2026-10-27-katago-distillation/data"
fresh = archive / "2026-10-28-fresh-data-study/data/workspace"
parent_dir = fresh / "NewData-r0-model"
parent = json.loads(gzip.decompress((parent_dir / "manifest.json.gz").read_bytes()))
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
assert sha(parent_dir / "model.onnx") == sha(Path(plan["baseline"]) / "model.onnx") == parent["sha256"] == plan["baseModel"]
teacher_hash = parent["teacherProvenance"]["sha256"]

def read_rates():
    found = {}
    for folder, config, key in [(legacy, "analysis-generation.cfg", "analyses"), (fresh, "analysis.cfg", "queries")]:
        settings = dict(line.split("=", 1) for raw in (folder / config).read_text().splitlines()
                        if "=" in (line := raw.split("#")[0].replace(" ", "")))
        assert settings["reportAnalysisWinratesAs"] == "SIDETOMOVE"
        for path in sorted((folder / "generate").glob("plane*.json.gz")):
            saved = json.loads(gzip.decompress(path.read_bytes()))
            assert saved["ended"]
            for q in saved[key]:
                ply, info = q["ply"], q["rootInfo"]
                key_id = (saved["spec"]["gameId"], ply)
                assert key_id not in found and info["visits"] == 512
                assert info["currentPlayer"] == ("B" if ply % 2 == 0 else "W")
                assert math.isfinite(info["winrate"]) and 0 <= info["winrate"] <= 1
                found[key_id] = (info["winrate"], saved["moves"][ply], saved["spec"]["size"])
    return found

rates = read_rates()
files = [legacy / "teacher-plane.jsonl.gz", fresh / "fresh-all.jsonl.gz"]
items = [x for x in load_data(files) if x["record"]["decisionReason"] != "certified-loss"]
for x in items:
    r = x["record"]
    rate, move, size = rates[(r["gameId"], r["ply"])]
    assert size == r["size"] and r["toPlay"] == 1 + r["ply"] % 2 and r["teacherModel"] == teacher_hash
    assert (160 if move is None or move == -1 else move) == r["playedAction"]
    x["teacher"] = rate
training, validation = split_games(items, cfg["seed"], parent)
for rows, key in [(training,"trainGames"), (validation,"validationGames")]:
    assert {x["record"]["gameId"] for x in rows} <= set(parent[key])
assert not ({x["record"].get("originGameId", x["record"]["gameId"]) for x in training} &
            {x["record"].get("originGameId", x["record"]["gameId"]) for x in validation})
torch.set_num_threads(4)
torch.manual_seed(cfg["seed"])
device = torch.device("cuda")
model = GraphNet()
model.load_state_dict(torch.load(parent_dir / "weights.pt", map_location="cpu", weights_only=True))
model.eval().to(device)
trainable = configure_trainable(model, "value")
original = copy.deepcopy(model.state_dict())
adjacency = {}
for topo in json.loads((fresh / "topologies.json").read_bytes()):
    a = torch.zeros(POINTS,POINTS)
    for p, ns in enumerate(topo["neighbors"]):
        a[p,ns] = 1/len(ns)
    adjacency[topo["kind"],topo["size"]] = a

@torch.no_grad()
def cache(rows):
    pooled = []
    for i in range(0,len(rows),cfg["batch"]):
        block = rows[i:i+cfg["batch"]]
        x,mask,globals_ = [torch.stack([r[key] for r in block]).to(device) for key in ("x","mask","global_features")]
        adj = torch.stack([adjacency[r["record"]["kind"],r["record"]["size"]] for r in block]).to(device)
        pooled.append(model.features(x,adj,mask,globals_)[1])
    return (torch.cat(pooled), torch.tensor([r["teacher"] for r in rows],device=device),
            torch.tensor([r["record"]["wdl"] for r in rows],device=device))

def losses(logits, teacher, outcome):
    return teacher_winrate_loss(logits, teacher), F.cross_entropy(logits, outcome, reduction="none")

features, teacher, outcome = cache(training)
val_features, val_teacher, val_outcome = cache(validation)
weights = mixed_generation_weights(training,cfg["freshFraction"])
val_weights = torch.tensor(mixed_generation_weights(validation,cfg["freshFraction"]),device=device)
sizes = torch.tensor([r["record"]["size"] for r in validation],device=device)
@torch.no_grad()
def assess(head):
    logits=head(val_features)
    prob=logits.softmax(-1)
    expected=prob[:,0]+0.5*prob[:,1]
    soft,hard=losses(logits,val_teacher,val_outcome)
    result={}
    for size in [0,7,9,11]:
        w=val_weights if size==0 else val_weights*(sizes==size)
        w=w/w.sum()
        result[str(size) if size else "overall"]={
            "teacherRMSE":(w*(expected-val_teacher).square()).sum().sqrt().item(),
            "teacherCrossEntropy":(w*soft).sum().item(),
            "outcomeCrossEntropy":(w*hard).sum().item(),
            "outcomeBrier":(w*(prob-F.one_hot(val_outcome,3)).square().sum(-1)).sum().item()}
    return result

initial=assess(model.value)
out.mkdir(parents=True)
history={}
for arm, mix in [("terminal-only",0.0),("teacher-value",cfg["teacherFraction"])]:
    head=copy.deepcopy(model.value); ema=copy.deepcopy(head).requires_grad_(False)
    optim=torch.optim.AdamW(head.parameters(),lr=cfg["learningRate"],weight_decay=1e-4)
    schedule=torch.optim.lr_scheduler.CosineAnnealingLR(optim,cfg["epochs"],eta_min=cfg["minimumLearningRate"])
    rng=random.Random(cfg["seed"])
    history[arm]=[]
    for epoch in range(cfg["epochs"]):
        order=rng.choices(range(len(training)),weights=weights,k=cfg["samplesPerEpoch"])
        for pos in range(0,len(order),cfg["batch"]):
            idx=order[pos:pos+cfg["batch"]]
            soft,hard=losses(head(features[idx]),teacher[idx],outcome[idx])
            loss=((1-mix)*hard+mix*soft).mean()
            assert torch.isfinite(loss)
            optim.zero_grad();loss.backward()
            torch.nn.utils.clip_grad_norm_(head.parameters(),5)
            optim.step()
            with torch.no_grad():
                for v,p in zip(ema.parameters(),head.parameters()):
                    v.lerp_(p,1-cfg["emaDecay"])
        schedule.step()
        history[arm].append(assess(ema))
    if arm=="terminal-only":
        torch.save(ema.cpu().state_dict(),out/"control-value.pt")
    else:
        model.value.load_state_dict(ema.state_dict())
changed=[k for k,v in model.state_dict().items() if not torch.equal(v,original[k])]
assert changed and all(k.startswith("value.") for k in changed)
report=dict(initial=initial,history=history,trainable=trainable,changedTensors=changed,
            labelsRead=len(rates),trainPositions=len(training),validationPositions=len(validation),
            originOverlap=0,seed=cfg["seed"],parameters=sum(p.numel() for p in model.parameters()))
(out/"learning.json").write_text(json.dumps(report,indent=2)+"\n")
metadata=dict(seed=cfg["seed"],trainPositions=len(training),validationPositions=len(validation),
              trainGames=sorted({r["record"]["gameId"] for r in training}),
              validationGames=sorted({r["record"]["gameId"] for r in validation}),
              baseModel=plan["baseModel"],search={"fpu":1},teacherProvenance=parent["teacherProvenance"],
              lossTeacherFraction=cfg["teacherFraction"],epochs=cfg["epochs"],trainableParameters=trainable)
examples=[r for r in validation if r["record"]["size"]==validation[0]["record"]["size"]]
export(model.cpu().eval(),out/"model",examples,adjacency,metadata)
shutil.copyfile(parent_dir/"KataGo-NN-LICENSE.txt",out/"model/KataGo-NN-LICENSE.txt")
print(json.dumps({arm:v[-1]["overall"] for arm,v in history.items()}))
