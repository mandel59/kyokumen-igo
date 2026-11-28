"""Build benchmark graphs from the deployed, variable-point ONNX. Run at repo root."""
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto as T, helper as H, numpy_helper as N

ROOT = Path("dist/models/v3")
OUT = Path("tools/ai-gnn/target/wasm-neighbours")


def tensor(name, array):
    return N.from_array(np.asarray(array), name)


def input_(name, dtype, shape):
    return H.make_tensor_value_info(name, dtype, shape)


def save(model, path):
    onnx.checker.check_model(model)
    path.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, path)


def make_candidate(model, variant):
    g = model.graph
    weights = {t.name: N.to_array(t) for t in g.initializer}
    result = []
    changed = 0
    if variant == "sparse":
        g.input.remove(next(i for i in g.input if i.name == "adjacency"))
        g.input.extend([input_("edges", T.INT32, ["points", 4]),
                        input_("edge_weights", T.FLOAT, ["points", 4, 1])])
        g.initializer.append(tensor("edge_axis", np.array([2], dtype=np.int64)))
    for node in g.node:
        if variant == "sparse" and node.op_type == "MatMul" and node.input[0] == "adjacency":
            name = node.output[0]
            result.extend([H.make_node("Gather", [node.input[1], "edges"], [name+"_edges"], axis=1),
                           H.make_node("Mul", [name+"_edges", "edge_weights"], [name+"_weighted"]),
                           H.make_node("ReduceSum", [name+"_weighted", "edge_axis"], [name], keepdims=0)])
            changed += 1
        elif variant == "packed" and node.name.endswith("/Add") and node.name.count("/") == 2 and node.name.startswith("/blocks."):
            # local(h) + near(Ah) = concat(h, Ah) @ concat(W_local, W_near) + bias.
            prefix = node.name.rsplit("/", 1)[0]
            producers = {n.output[0]: n for n in result}
            local_add, near = [producers[k] for k in node.input]
            local = producers[local_add.input[1]]
            assert local.op_type == near.op_type == "MatMul" and local_add.op_type == "Add"
            skip = {local.name, local_add.name, near.name}
            result = [n for n in result if n.name not in skip]
            name = prefix+"/packed"
            g.initializer.append(tensor(name+"_weight", np.concatenate(
                [weights[local.input[1]], weights[near.input[1]]], axis=0)))
            result.extend([H.make_node("Concat", [local.input[0], near.input[0]], [name+"_x"], axis=-1),
                           H.make_node("MatMul", [name+"_x", name+"_weight"], [name+"_y"]),
                           H.make_node("Add", [name+"_y",local_add.input[0]], list(node.output))])
            changed += 1
        else:
            result.append(node)
    assert changed == 6
    del g.node[:]
    g.node.extend(result)
    used = {s for node in g.node for s in node.input}
    for init in list(g.initializer):
        if init.name not in used:
            g.initializer.remove(init)


def micro(model, kind):
    # Six repeated operators per call amortize JS/ORT entry cost. These are not full-model traces.
    x = input_("h",T.FLOAT,["batch","points",64])
    inputs, weights, nodes = [x], [], []
    if kind == "adj":
        inputs.append(input_("adjacency",T.FLOAT,[1,"points","points"]))
    elif kind == "linear":
        weight = next(t for t in model.graph.initializer if t.name == "onnx::MatMul_251")
        weights.append(tensor("w",N.to_array(weight)))
    prev = "h"
    for i in range(1 if kind == "identity" else 6):
        name = "y"+str(i)
        operands = [prev] if kind == "identity" else (["adjacency",prev] if kind == "adj" else [prev,"w"])
        nodes.append(H.make_node("Identity" if kind == "identity" else "MatMul",operands,[name]))
        prev = name
    graph = H.make_graph(nodes,kind,inputs,[input_(prev,T.FLOAT,["batch","points",64])],weights)
    return H.make_model(graph,opset_imports=list(model.opset_import),ir_version=model.ir_version)


for route in ["curve","plane"]:
    path = ROOT / ("plane" if route == "plane" else "") / "compact.onnx"
    for variant in ["sparse","packed"]:
        model = onnx.load(path)
        make_candidate(model,variant)
        save(model,OUT / route / (variant+".onnx"))
    if route == "curve":
        for kind in ["identity","adj","linear"]:
            save(micro(onnx.load(path),kind),OUT / (kind+".onnx"))
