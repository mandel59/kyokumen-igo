"""Store each specialist as exact XOR against one common FP32 source; share ONNX graph templates."""
import gzip
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnx
import torch

def sha(data):
    return hashlib.sha256(data).hexdigest()

def zipped(data):
    return gzip.compress(data, compresslevel=9, mtime=0)

def planes(data):
    return np.frombuffer(data, dtype=np.uint8).reshape(-1, 4).T.copy().tobytes()

def varint(data, pos):
    value = shift = 0
    while True:
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
        shift += 7
        assert shift <= 63

def messages(data, start, end, field):
    """Absolute payload spans for a length-delimited protobuf field."""
    pos = start
    while pos < end:
        key, pos = varint(data, pos)
        wire = key & 7
        if wire == 2:
            length, pos = varint(data, pos)
            if key >> 3 == field:
                yield pos, pos + length
            pos += length
        elif wire == 0:
            _, pos = varint(data, pos)
        elif wire in (1, 5):
            pos += 8 if wire == 1 else 4
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire}")
    assert pos == end

def graph_template(data, state, sidecar):
    offsets = {}
    source_pos = 0
    for tensor in state.values():
        array = tensor.numpy()
        gpu = array.T.copy().tobytes()
        assert sidecar[source_pos:source_pos+len(gpu)] == gpu
        offsets.setdefault(sha(gpu), (source_pos, len(gpu), 0, 0))
        if array.ndim == 2 and array.tobytes() != gpu:
            offsets.setdefault(sha(array.tobytes()), (source_pos, len(gpu), *array.T.shape))
        source_pos += len(gpu)
    assert source_pos == len(sidecar)
    root, = messages(data, 0, len(data), 7)
    spans = list(messages(data, *root, 5))
    graph = onnx.load_from_string(data)
    skeleton = bytearray(data)
    layout = []
    for (beg, end), initializer in zip(spans, graph.graph.initializer, strict=True):
        (first, last), = messages(data, beg, end, 9)
        tensor = data[first:last]
        assert tensor == initializer.raw_data
        source, length, rows, cols = offsets[sha(tensor)]
        assert length == last-first
        layout.append([first,source,length,rows,cols])
        skeleton[first:last] = bytes(length)
    assert len(layout) == len(state) and sum(x[2] for x in layout) == len(sidecar)
    return bytes(skeleton), layout

out = Path(sys.argv[1])
out.mkdir(parents=True,exist_ok=True)
study = Path(__file__).resolve().parents[1]
plan = json.loads((study / "plan.json").read_bytes())
prior = Path(plan["previous"]) / "data/results/qualified.json"
routes = json.loads(prior.read_bytes())["boards"]
base_hash = routes["torus7"]["hash"]
base = (Path(routes["torus7"]["weights"]).parent / "weights.f32").read_bytes()
catalog = {"schema":1, "baseModel":base_hash, "boards":{}, "models":{}, "templates":{}}
source_bytes = gzip_assets = gzip_weights = independent_planes = 0
notices = set()
for board, route in routes.items():
    model = route["hash"]
    catalog["boards"][board] = model
    if model in catalog["models"]:
        continue
    checkpoint = Path(route["weights"])
    original = checkpoint.parent
    directory = original
    if not (directory / "compact.onnx").exists():
        directory = Path("dist/models/v3/plane" if board.startswith("plane") else "dist/models/v3")
    manifest = json.loads((directory / "manifest.json").read_bytes())
    assert manifest["sha256"] == model
    notices.add((directory / "KataGo-NN-LICENSE.txt").read_bytes())
    state = torch.load(checkpoint,weights_only=True,map_location="cpu")
    data = (directory / "weights.f32").read_bytes()
    assert sha(data) == manifest["webgpu"]["sha256"]
    source_bytes += len(data)
    gzip_weights += len(zipped(data))
    gzip_assets += len(zipped(data))
    independent_planes += len(zipped(planes(data)))
    delta = data if model == base_hash else np.bitwise_xor(np.frombuffer(data,"u1"),np.frombuffer(base,"u1")).tobytes()
    name = model[:16]+".gz"
    (out/name).write_bytes(zipped(planes(delta)))
    entry = {"packed":name, "weightsHash":sha(data), "graphs":{}}
    catalog["models"][model] = entry
    for key in ("model.onnx","compact.onnx"):
        graph = (directory/key).read_bytes()
        assert sha(graph) == (model if key == "model.onnx" else manifest["compact"]["sha256"])
        source_bytes += len(graph)
        gzip_assets += len(zipped(graph))
        skeleton, layout = graph_template(graph,state,data)
        template = sha(skeleton)
        description = {"file":template[:16]+".graph.gz","layout":layout}
        if template in catalog["templates"]:
            assert catalog["templates"][template] == description
        else:
            catalog["templates"][template] = description
            (out/description["file"]).write_bytes(zipped(skeleton))
        entry["graphs"][key] = {"template":template,"hash":sha(graph)}
assert len(notices) == 1
(out/"KataGo-NN-LICENSE.txt").write_bytes(notices.pop())
(out/"index.json").write_bytes(json.dumps(catalog,separators=(",",":")).encode())
record = {"sourceModelAssetsBytes":source_bytes, "sourceModelAssetsGzip":gzip_assets,"sourceFp32Gzip":gzip_weights,
          "independentBytePlaneFp32Gzip":independent_planes,"sharedBaseAndDeltasGzip":sum((out/e["packed"]).stat().st_size for e in catalog["models"].values()),
          "packedBytes":sum(f.stat().st_size for f in out.iterdir() if f.name!="KataGo-NN-LICENSE.txt"),
          "templates":len(catalog["templates"]),"effectiveWeights":len(catalog["models"])}
(out.parent/"pack-stats.json").write_bytes((json.dumps(record,indent=2)+"\n").encode())
print(record)
