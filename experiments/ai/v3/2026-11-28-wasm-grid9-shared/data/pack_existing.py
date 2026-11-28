"""Repackage the three previously measured fixed graphs from their pinned source commit."""
from pathlib import Path
import subprocess

import onnx
from shared_weights import write_shared_graph

BASE = "35a88d32ed3981fff34e279aeef8b87a1f0f4717"
TARGET = Path("tools/ai-gnn/target/grid9")
TARGET.mkdir(parents=True, exist_ok=True)
for name in ["sphere5", "torus11", "plane11"]:
    folder = Path("dist/models/v3") / ("plane" if name == "plane11" else "")
    path = folder / (name + ".onnx")
    original = subprocess.check_output(["git", "show", f"{BASE}:{path.as_posix()}"])
    (TARGET / (name + "-original.onnx")).write_bytes(original)
    write_shared_graph(onnx.load_model_from_string(original), folder / "compact.onnx", TARGET / path.name)
