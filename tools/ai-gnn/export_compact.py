"""Export the variable-point ONNX graph with exactly the original initializers."""
import hashlib

import onnx


def export_compact(model_path, output):
    graph = onnx.load(model_path)
    axes = {"x": (1,), "adjacency": (1, 2), "mask": (1,), "policy": (1,), "ownership": (1,)}
    for value in [*graph.graph.input, *graph.graph.output]:
        for axis in axes.get(value.name, ()):
            dim = value.type.tensor_type.shape.dim[axis]
            expected = 161 if value.name == "policy" else 160
            if dim.dim_value != expected:
                raise ValueError(f"Unexpected {value.name} dimension {dim}")
            dim.dim_param = "actions" if value.name == "policy" else "points"
    onnx.checker.check_model(graph)
    data = graph.SerializeToString()
    output.write_bytes(data)
    return dict(model=output.name, sourceSha256=hashlib.sha256(model_path.read_bytes()).hexdigest(),
                sha256=hashlib.sha256(data).hexdigest())
