"""The versioned sample dataset must not change silently: edit it by adding v2."""

import hashlib
import json
from pathlib import Path

SAMPLES = Path(__file__).parents[1] / "data" / "samples" / "v1"


def test_manifest_matches_files() -> None:
    manifest = json.loads((SAMPLES / "manifest.json").read_text())
    assert manifest["version"] == 1
    listed = {f["path"] for f in manifest["files"]}
    assert listed == {p.name for p in SAMPLES.iterdir() if p.name != "manifest.json"}
    for f in manifest["files"]:
        assert hashlib.sha256((SAMPLES / f["path"]).read_bytes()).hexdigest() == f["sha256"], f["path"]
