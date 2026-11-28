"""Generate equivalent active-point graphs using the deployed weights for each topology."""
import json
from pathlib import Path
import subprocess

import numpy as np
import onnx
from onnx import helper, numpy_helper

TARGET = Path("tools/ai-gnn/target/grid11")
MODELS = Path("dist/models/v3")


def active_points(graph, points):
    # The game mask is one on the real points. Restore a zero hidden
    # row only at the two point heads, where learned biases affect padding.
    parameters = {
        "first_point": np.array([0], dtype=np.int64),
        "last_point": np.array([points], dtype=np.int64),
        "point_axis": np.array([1], dtype=np.int64),
        "hidden_pad": np.array([0, 0, 0, 0, 1, 0], dtype=np.int64),
        "board_area": np.array(points, dtype=np.float32),
    }
    for name, values in parameters.items():
        graph.initializer.append(numpy_helper.from_array(values, name))
    graph.input.remove(next(i for i in graph.input if i.name == "mask"))
    nodes = [helper.make_node("Slice", ["x", "first_point", "last_point", "point_axis"], ["real_features"])]
    aliases = {"x": "real_features"}
    for node in graph.node:
        if node.op_type == "Mul" and "mask" in node.input:
            aliases[node.output[0]] = aliases.get(node.input[0], node.input[0])
            continue
        if node.name in {"/blocks.0/ReduceSum_1", "/blocks.0/Clip"}:
            aliases[node.output[0]] = "board_area"
            continue
        for i, name in enumerate(node.input):
            node.input[i] = aliases.get(name, name)
        if node.name == "/policy/policy.0/MatMul":
            nodes.append(helper.make_node("Pad", [node.input[0], "hidden_pad"], ["padded_hidden"]))
        if node.name in {"/policy/policy.0/MatMul", "/ownership/ownership.0/MatMul"}:
            node.input[0] = "padded_hidden"
        nodes.append(node)
    del graph.node[:]
    graph.node.extend(nodes)


def make_model(kind, variant):
    topology = "import {createTopology} from './dist/engine.js';console.log(JSON.stringify(createTopology(process.argv[1],11).neighbors));"
    rows = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", topology, kind]))
    points = len(rows)
    assert points == 121 and all(2 <= len(row) <= 4 for row in rows)
    source = MODELS / ("plane" if kind == "plane" else "") / "compact.onnx"
    model = onnx.load(source)
    graph = model.graph
    active_points(graph, points)
    graph.input.remove(next(i for i in graph.input if i.name == "adjacency"))
    def constant(name, data):
        graph.initializer.append(numpy_helper.from_array(np.asarray(data), name))

    if variant == "tiles":
        matrix = np.zeros((points, points), dtype=np.float32)
        for i, row in enumerate(rows):
            matrix[i,row] = 1 / len(row)
        strips = np.split(matrix, 11)
        columns = [np.flatnonzero(strip.any(axis=0)) for strip in strips]
        width = max(map(len, columns))
        indices = np.zeros((11,width), dtype=np.int32)
        weights = np.zeros((11,11,width), dtype=np.float32)
        for i, cols in enumerate(columns):
            indices[i,:len(cols)] = cols
            weights[i,:,:len(cols)] = strips[i][:,cols]
        constant("columns", indices)
        constant("weights", weights)
        constant("flat", np.array([0,points,64], dtype=np.int64))
    else:
        indices = np.zeros((points,4), dtype=np.int32)
        weights = np.zeros((points,4,1), dtype=np.float32)
        for i, row in enumerate(rows):
            indices[i,:len(row)] = sorted(row)
            weights[i,:len(row),0] = 1 / len(row)
        constant("columns", indices)
        constant("weights", np.array(.25, dtype=np.float32) if kind=="torus" else weights)
        constant("reduce_axis", np.array([2], dtype=np.int64))

    nodes = []
    changed = 0
    for node in graph.node:
        if node.op_type != "MatMul" or node.input[0] != "adjacency":
            nodes.append(node)
            continue
        changed += 1
        name = node.output[0]
        gathered, partial = name+"_columns", name+"_partial"
        nodes.append(helper.make_node("Gather", [node.input[1],"columns"], [gathered], axis=1))
        if variant == "tiles":
            nodes.append(helper.make_node("MatMul", ["weights",gathered], [partial]))
            nodes.append(helper.make_node("Reshape", [partial,"flat"], [name]))
        elif kind == "torus":
            nodes.append(helper.make_node("ReduceSum", [gathered,"reduce_axis"], [partial], keepdims=0))
            nodes.append(helper.make_node("Mul", [partial,"weights"], [name]))
        else:
            nodes.append(helper.make_node("Mul", [gathered,"weights"], [partial]))
            nodes.append(helper.make_node("ReduceSum", [partial,"reduce_axis"], [name], keepdims=0))
    assert changed == 6
    del graph.node[:]
    graph.node.extend(nodes)
    onnx.checker.check_model(model)
    onnx.save(model, TARGET / f"{kind}-{variant}.onnx")


if __name__ == "__main__":
    TARGET.mkdir(parents=True, exist_ok=True)
    for kind in ["torus","plane"]:
        for variant in ["tiles","gather"]:
            make_model(kind, variant)
