"""Moved to packages/bim-formal/shacl/check-graph.py. This shim keeps the old command working."""
import runpy
import sys
from pathlib import Path

target = Path(__file__).resolve().parents[3] / "packages" / "bim-formal" / "shacl" / "check-graph.py"
sys.path.insert(0, str(target.parent))
sys.argv[0] = str(target)
runpy.run_path(str(target), run_name=__name__)
