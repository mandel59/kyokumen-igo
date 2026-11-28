"""Make a standard ONNX graph whose shared tensors point into the pinned compact graph."""
from pathlib import Path
import onnx
from onnx.external_data_helper import load_external_data_for_model, set_external_data


def write_shared_graph(model, compact_path, output):
    compact_path = Path(compact_path)
    base = compact_path.read_bytes()
    originals = {t.name: t for t in onnx.load_model_from_string(base).graph.initializer}
    expected = model.SerializeToString()
    reused = 0
    for tensor in model.graph.initializer:
        original = originals.get(tensor.name)
        if original is None or not tensor.raw_data:
            continue
        assert tensor == original, f"Changed source tensor: {tensor.name}"
        # Only the byte sequence matters. Equal byte ranges give identical FP32 values.
        raw = tensor.raw_data
        offset = base.find(raw)
        assert offset >= 0, f"Missing bytes for {tensor.name}"
        set_external_data(tensor, location="compact.onnx", offset=offset, length=len(raw))
        tensor.ClearField("raw_data")
        reused += len(raw)
    assert reused > 450000
    payload = model.SerializeToString()
    decoded = onnx.load_model_from_string(payload)
    load_external_data_for_model(decoded, str(compact_path.parent))
    for tensor in decoded.graph.initializer:
        if tensor.name in originals:
            # ONNX's loader writes DEFAULT even if the original field was absent.
            if not originals[tensor.name].HasField("data_location"):
                tensor.ClearField("data_location")
    assert decoded.SerializeToString() == expected, "External-data round trip changed the graph"
    onnx.checker.check_model(decoded)
    output.write_bytes(payload)
    print(f"{output.name}: {len(expected)} -> {len(payload)} bytes")
