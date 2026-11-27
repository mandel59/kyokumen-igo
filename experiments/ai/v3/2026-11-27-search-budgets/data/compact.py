"""Generate shape-polymorphic copies of the two deployed ONNX graphs for the pilot."""
import argparse
from pathlib import Path

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[5] / 'tools/ai-gnn'))
from export_compact import export_compact

parser = argparse.ArgumentParser()
parser.add_argument("output", type=Path)
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
for name, source in [("curve", "dist/models/v3"), ("plane", "dist/models/v3/plane")]:
    export_compact(Path(source) / "model.onnx", args.output / (name + ".onnx"))
