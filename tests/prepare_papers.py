"""Rebuild three bilingual reading samples using local copies of the specified papers."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
GUIDES = ROOT / "tests/guides"
SCRIPT = ROOT / "skills/zhutero-outline/scripts/outline.py"


def materialize(nodes, blocks):
    # Store only our commentary, paragraph IDs, offsets and expected digests.
    # Re-extract passages from the user's local PDF before invoking the normal CLI.
    for node in nodes:
        ref = node.pop("evidence")
        pid = ref["paragraph"]
        text = blocks[pid][ref["start"]:ref["stop"]]
        if sha256(text.encode()).hexdigest() != ref["sha256"]:
            raise ValueError(f"Paragraph {pid} changed. Check PDF version and PyMuPDF 1.26.5.")
        node["anchors"] = [{"paragraph": pid, "text": text}]
        materialize(node["children"], blocks)


def prepare(folder):
    for guide in sorted(GUIDES.glob("*.json")):
        paper = folder / (guide.stem + ".pdf")
        subprocess.run([sys.executable, SCRIPT, "extract", paper], check=True)
        index = json.loads(paper.with_suffix(".index.json").read_text())
        data = json.loads(guide.read_text())
        if data["sourceMD5"] != index["sourceMD5"]:
            raise ValueError("Wrong PDF version for " + guide.stem)
        blocks = {p["id"]: p["text"] for page in index["pages"] for p in page["paragraphs"]}
        materialize(data["children"], blocks)
        draft = paper.with_suffix(".draft.json")
        draft.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
        subprocess.run([sys.executable, SCRIPT, "build", paper, draft], check=True)
        subprocess.run([sys.executable, SCRIPT, "validate", paper,
                        paper.with_suffix(".zhutero.json")], check=True)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "tmp/papers")
