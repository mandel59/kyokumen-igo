"""Distill board-specific specialists into one standard, independently loadable v3 network."""
import copy
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sys
from uuid import uuid4

import torch
from torch.nn import functional as F

sys.path.insert(0, str(Path("tools/ai-gnn").resolve()))
from model import GraphNet, POINTS
from train import Prepared, curve_retention_loss, export, load_data, sampling_weights

def read(p):
    return json.loads(p.read_bytes())

def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

out = Path(sys.argv[1])
plan = read(Path(__file__).resolve().parents[1] / "plan.json")
archive = Path(plan["previous"])
prior = archive / "data/results"
qualified = read(prior / "qualified.json")["boards"]
torch.manual_seed(plan["seed"])
torch.set_num_threads(4)
device = "cuda"
states, teachers, notices, provenance = {}, {}, set(), []
train, validation, files, hashes = [], [], [], {}
by_board = {}
for board in plan["boards"]:
    spec = qualified[board]
    weights = Path(spec["weights"])
    folder = weights.parent
    assert spec["hash"] == sha(folder / "model.onnx")
    meta = (read(folder / "manifest.json") if (folder / "manifest.json").exists()
            else json.loads(gzip.decompress((folder / "manifest.json.gz").read_bytes())))
    assert meta["sha256"] == spec["hash"]
    if spec["hash"] not in states:
        state = torch.load(weights, map_location="cpu", weights_only=True)
        teacher = GraphNet()
        teacher.load_state_dict(state)
        states[spec["hash"]] = state
        teachers[spec["hash"]] = teacher.to(device).eval().requires_grad_(False)
        notices.add((folder / "KataGo-NN-LICENSE.txt").read_bytes())
        provenance.append(meta["teacherProvenance"])
    split = read(prior / board / "split.json")
    before, held = set(split["trainGames"]), set(split["validationGames"])
    assert before.isdisjoint(held) and len(before) == 32 and len(held) == 8
    old = [prior / board / "games" / f"{i}.jsonl.gz" for i in range(40)]
    new = [out / "replay" / board / f"{i}.jsonl.gz" for i in range(6)]
    files.extend(old + new)
    rows = load_data(old)
    assert {r["record"]["gameId"] for r in rows} == before | held
    old_train = [r for r in rows if r["record"]["gameId"] in before]
    old_val = [r for r in rows if r["record"]["gameId"] in held]
    new_rows = load_data(new)
    assert all(r["record"]["moveModel"] == spec["hash"] for r in new_rows)
    assert all(r["record"]["kind"] + str(r["record"]["size"]) == board for r in rows + new_rows)
    train.extend(old_train + new_rows)
    validation.extend(old_val)
    by_board[board] = {"expert": spec["hash"], "weightsSha256": sha(weights), "replayPositions": len(old_train),
                       "reanalysisPositions": len(new_rows), "validationPositions": len(old_val)}
hashes = {f.as_posix(): sha(f) for f in files}
assert {r["record"]["gameId"] for r in train}.isdisjoint(r["record"]["gameId"] for r in validation)
assert len(notices) == 1 and all(p == provenance[0] for p in provenance)
target = out / "student"
if target.exists():
    existing = read(target / "manifest.json")
    assert existing["sourceHashes"] == hashes and existing["specialists"] == by_board
    assert existing["sha256"] == sha(target / "model.onnx") and existing["weightsSha256"] == sha(target / "weights.pt")
    sys.exit(0)

adj = {}
for t in read(Path(read(archive / "plan.json")["topologies"])):
    a = torch.zeros(POINTS, POINTS)
    for i, ns in enumerate(t["neighbors"]):
        a[i, ns] = 1 / len(ns)
    adj[t["kind"], t["size"]] = a
data, val = Prepared(train, adj, device), Prepared(validation, adj, device)
assert data.configure_teacher_value(.5) == len(train)
val_weights = sampling_weights(validation)
train_weights = torch.tensor(sampling_weights(train), dtype=torch.double)
board_ids = {k + str(n): i for i, (k, n) in enumerate(sorted(adj))}

student = GraphNet()
averaged = {k: torch.stack([states[qualified[b]["hash"]][k] for b in plan["boards"]]).mean(0)
            for k in student.state_dict()}
student.load_state_dict(averaged)
student.to(device)

def metrics(net, board):
    ix = val.indices[val.boards == board_ids[board]]
    return val.evaluate(net, plan["batch"], val_weights, subset=ix, common=True)

metrics_before = {b: {"specialist": metrics(teachers[qualified[b]["hash"]], b), "average": metrics(student, b)}
                  for b in plan["boards"]}
with torch.no_grad():
    targets = {}
    for board in plan["boards"]:
        teacher = teachers[qualified[board]["hash"]]
        indices = data.indices[data.boards == board_ids[board]]
        for ix in indices.split(plan["batch"]):
            d = data.data
            policy, value, score, own = teacher(d["x"][ix], data.adjacency[data.boards[ix]], d["mask"][ix], d["global_features"][ix])
            outputs = {"policy": F.softmax(policy.masked_fill(~d["legal"][ix], -1e9), -1),
                       "wdl": F.softmax(value, -1), "score": score, "ownership": F.softmax(own, -1)}
            for name, tensor in outputs.items():
                if name not in targets:
                    targets[name] = tensor.new_empty((data.count, *tensor.shape[1:]))
                targets[name][ix] = tensor

ema = copy.deepcopy(student).eval().requires_grad_(False)
opt = torch.optim.AdamW(student.parameters(), lr=plan["lr"], weight_decay=1e-4)
schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, plan["epochs"], eta_min=plan["lr"]/10)
generator = torch.Generator().manual_seed(plan["seed"])
history = []
for epoch in range(plan["epochs"]):
    student.train()
    sampled = torch.multinomial(train_weights, plan["batch"] * plan["steps"], replacement=True, generator=generator)
    total = torch.zeros((), device=device)
    for ids in sampled.split(plan["batch"]):
        ix = ids.to(device)
        loss, output, d = data.forward(student, ix)
        retain = curve_retention_loss(output, {k: v[ix] for k, v in targets.items()}, d["legal"], d["mask"].squeeze(-1))
        batch_loss = (loss + plan["retention"] * retain).mean()
        opt.zero_grad(set_to_none=True)
        batch_loss.backward()
        torch.nn.utils.clip_grad_norm_(student.parameters(), 5, error_if_nonfinite=True)
        opt.step()
        with torch.no_grad():
            for dest, src in zip(ema.parameters(), student.parameters(), strict=True):
                dest.lerp_(src, 1-plan["ema"])
            total += batch_loss.detach()
    history.append(float(total) / plan["steps"])
    schedule.step()
    print("epoch",epoch+1,"loss",round(history[-1],4),flush=True)

for board in plan["boards"]:
    metrics_before[board]["student"] = metrics(ema, board)
examples = [r for r in validation if r["record"]["kind"] == "sphere" and r["record"]["size"] == 4][:2]
stage = out / (".student-" + uuid4().hex)
stage.mkdir()
assert stage.resolve().parent == out.resolve()
try:
    meta = export(ema.cpu(), stage, examples, adj,
                  {"search": {"fpu": 1}, "trainPositions": len(train), "validationPositions": len(validation),
                   "trainGames": sorted({r["record"]["gameId"] for r in train}),
                   "validationGames": sorted({r["record"]["gameId"] for r in validation}),
                   "specialists": by_board, "teacherProvenance": provenance[0],
                   "sourceHashes": hashes, "history": history, "validationByBoard": metrics_before})
    assert meta["parameters"] == 120905 and not ({"modelRoutes","boardModelRoutes"} & meta.keys())
    meta["weightsSha256"] = sha(stage / "weights.pt")
    (stage / "manifest.json").write_bytes((json.dumps(meta,indent=2)+"\n").encode())
    (stage / "KataGo-NN-LICENSE.txt").write_bytes(notices.pop())
    stage.rename(target)
finally:
    if stage.exists():
        shutil.rmtree(stage)
