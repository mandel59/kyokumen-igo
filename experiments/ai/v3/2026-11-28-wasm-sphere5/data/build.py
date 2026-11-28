"""From the repository root, build the two fixed sphere5 candidates in the ignored target directory."""
import json
from pathlib import Path
import subprocess

import numpy as np
import onnx
from onnx import helper, numpy_helper, shape_inference
from onnx.utils import Extractor

HERE = Path(__file__).resolve().parent
TARGET = Path("tools/ai-gnn/target/sphere5")
MODEL = Path("dist/models/v3/compact.onnx")


def split_model(model, products):
    extractor = Extractor(shape_inference.infer_shapes(model))
    hidden = [n.input[1] for n in products]
    heads = [out.name for out in model.graph.output]
    stages = [(["x", "mask"], [hidden[0]])]
    for layer, product in enumerate(products):
        inputs = [hidden[layer], product.output[0], "mask", "global_features"]
        outputs = [hidden[layer + 1]] if layer + 1 < len(hidden) else heads
        stages.append((inputs, outputs))
    for index, (inputs, outputs) in enumerate(stages):
        stage = extractor.extract_model(inputs, outputs)
        onnx.checker.check_model(stage)
        onnx.save(stage, TARGET / f"stage{index}.onnx")
    (TARGET / "stages.json").write_text(json.dumps(stages), encoding="utf-8")


def active_points(graph):
    # The game mask is one on the 152 real points. Restore a zero hidden
    # row only at the two point heads, where learned biases affect padding.
    parameters = {
        "first_point": np.array([0], dtype=np.int64),
        "last_point": np.array([152], dtype=np.int64),
        "point_axis": np.array([1], dtype=np.int64),
        "hidden_pad": np.array([0, 0, 0, 0, 1, 0], dtype=np.int64),
        "board_area": np.array(152, dtype=np.float32),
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


def tile_model(model, active=False):
    topology = "import {createTopology} from './dist/engine.js';console.log(JSON.stringify(createTopology('sphere',5).neighbors));"
    neighbours = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", topology]))
    points = len(neighbours) + (0 if active else 1)
    adjacency = np.zeros((points, points), dtype=np.float32)
    for row, cols in enumerate(neighbours):
        adjacency[row, cols] = 1 / len(cols)
    height = 8 if active else 9
    assert len(neighbours) == 152 and points % height == 0
    groups = list(np.split(adjacency, points // height))
    columns = [np.flatnonzero(group.any(axis=0)) for group in groups]
    width = max(map(len, columns))
    gather = np.zeros((len(groups), width), dtype=np.int32)
    weights = np.zeros((len(groups), height, width), dtype=np.float32)
    for i, cols in enumerate(columns):
        gather[i, :len(cols)] = cols
        weights[i, :, :len(cols)] = groups[i][:, cols]
    graph = model.graph
    if active:
        active_points(graph)
    graph.input.remove(next(i for i in graph.input if i.name == "adjacency"))
    for name, value in [("columns", gather), ("tiles", weights), ("flat", np.array([0,points,64], dtype=np.int64))]:
        graph.initializer.append(numpy_helper.from_array(value, name))
    nodes = []
    for node in graph.node:
        if node.op_type == "MatMul" and node.input[0] == "adjacency":
            name = node.output[0]
            nodes.extend([
                helper.make_node("Gather", [node.input[1], "columns"], [name+"_columns"], axis=1),
                helper.make_node("MatMul", ["tiles", name+"_columns"], [name+"_groups"]),
                helper.make_node("Reshape", [name+"_groups", "flat"], [name]),
            ])
        else:
            nodes.append(node)
    del graph.node[:]
    graph.node.extend(nodes)
    onnx.checker.check_model(model)
    onnx.save(model, TARGET / ("active.onnx" if active else "tiles.onnx"))
    print(f"{len(groups)} tiles, {height} rows, {width} input points per tile")


if __name__ == "__main__":
    TARGET.mkdir(parents=True, exist_ok=True)
    original = onnx.load(MODEL)
    products = [n for n in original.graph.node if n.op_type == "MatMul" and n.input[0] == "adjacency"]
    assert len(products) == 6
    split_model(original, products)
    tile_model(original)
    tile_model(onnx.load(MODEL), active=True)
    subprocess.run(["rustc", "--edition=2021", "--crate-type=cdylib", "--target=wasm32-unknown-unknown",
                    "-Copt-level=3", "-Ctarget-feature=+simd128", "-Cpanic=abort", "-Cstrip=symbols",
                    str(HERE / "aggregate.rs"), "-o", str(TARGET / "aggregate.wasm")], check=True)
