import json
import os
from unittest.mock import patch
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "skills/zhutero-outline/scripts/outline.py"
FIXTURES = ROOT / "tests/fixtures"
PDF = FIXTURES / "sample.pdf"


class OutlineTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.output = self.work / "result.json"

    def cli(self, *args, success=True):
        result = subprocess.run([sys.executable, str(SCRIPT), *map(str, args)],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr or result.stdout)
        return result

    def test_pinned_generation_keeps_previous_file_on_failure(self):
        cli = self.work / "codex"
        cli.write_text("#!" + sys.executable + "\n" + (ROOT / "tests/zotero/fixture_cli.py").read_text())
        cli.chmod(0o700)
        scenario = self.work / "scenario.txt"
        with patch.dict(os.environ, CODEX_BIN=str(cli), OPENAI_API_KEY="invalid"):
            scenario.write_text("success")
            self.cli("generate", PDF, "--focus", "比较两组", "-o", self.output)
            self.cli("validate", PDF, self.output)
            self.assertIs(json.loads(self.output.read_text())["children"][0]["core"], True)
            original = self.output.read_bytes()
            for mode in ("badAnchor", "failed", "account", "badSupport"):
                scenario.write_text(mode)
                self.cli("generate", PDF, "-o", self.output, success=False)
                self.assertEqual(original, self.output.read_bytes())

    def test_physical_pages_and_paragraph_ids(self):
        self.cli("extract", PDF, "-o", self.output)
        index = json.loads(self.output.read_text())
        self.assertEqual(len(index["pages"]), 2)
        second = index["pages"][1]
        self.assertEqual(second["page"], 2)
        self.assertEqual(second["paragraphs"][2]["id"], "p2.3")
        self.assertIn("Printed page 8", " ".join(p["text"] for p in second["paragraphs"]))

    def test_compile_and_validate_against_pdf(self):
        self.cli("build", PDF, FIXTURES / "sample.draft.json", "-o", self.output)
        fw = json.loads(self.output.read_text())
        node = fw["children"][1]["children"][0]
        self.assertEqual(node["page"], 2)
        self.assertEqual(node["quotes"][0]["page"], 2)
        self.assertIn("long-term retention", node["quotes"][0]["text"])
        self.assertNotIn("anchors", node)
        self.assertEqual(json.loads(self.cli("validate", PDF, self.output).stdout)["nodes"], 4)

    def test_bad_anchor_keeps_previous_file_and_explains_failure(self):
        self.output.write_text("keep")
        draft = json.loads((FIXTURES / "sample.draft.json").read_text())
        draft["children"][0]["anchors"][0]["text"] = "This was never reported."
        bad = self.work / "bad.json"
        bad.write_text(json.dumps(draft))
        report = self.work / "report.json"
        self.cli("build", PDF, bad, "-o", self.output, "--report", report, success=False)
        self.assertIn("p1.2", json.loads(report.read_text())["error"])
        self.assertEqual(self.output.read_text(), "keep")

    def test_duplicate_prefix_is_ambiguous_even_when_full_passage_is_unique(self):
        import pymupdf
        pdf = self.work / "duplicates.pdf"
        prefix = "A long passage " * 8
        with pymupdf.open() as doc:
            page = doc.new_page(width=1200, height=300)
            for i, last in enumerate(["one", "two"]):
                page.insert_text((12, 30 + 40 * i), prefix + last)
            doc.save(pdf)
        fw = json.loads((FIXTURES / "sample.zhutero.json").read_text())
        del fw["sourceMD5"]
        node = fw["children"][0]
        fw["children"] = [node]
        node["children"] = []
        node["quotes"][0]["text"] = prefix + "one"
        self.output.write_text(json.dumps(fw))
        result = self.cli("validate", pdf, self.output, success=False)
        self.assertIn("ambiguous", result.stderr)

    def test_rejects_out_of_range_wrong_version_and_duplicate_ids(self):
        for issue in ("range", "wrong-pdf", "duplicate-id", "empty-evidence", "cross-page"):
            with self.subTest(issue=issue):
                fw = json.loads((FIXTURES / "sample.zhutero.json").read_text())
                first, second = fw["children"]
                if issue == "range":
                    first["page"] = first["quotes"][0]["page"] = 3
                elif issue == "wrong-pdf":
                    fw["sourceMD5"] = "0" * 32
                elif issue == "duplicate-id":
                    first["id"] = second["id"]
                elif issue == "empty-evidence":
                    first["quotes"] = []
                else:
                    first["quotes"].extend(second["quotes"])
                self.output.write_text(json.dumps({"framework": fw}))
                self.cli("validate", PDF, self.output, success=False)

    def test_blank_pdf_and_input_overwrite_rejected(self):
        import pymupdf
        pdf = self.work / "blank.pdf"
        with pymupdf.open() as doc:
            doc.new_page()
            doc.save(pdf)
        before = pdf.read_bytes()
        self.assertIn("OCR", self.cli("extract", pdf, success=False).stderr)
        self.cli("extract", pdf, "-o", pdf, success=False)
        self.assertEqual(pdf.read_bytes(), before)

    def test_rejects_malformed_draft_and_unknown_paragraph(self):
        for error in ("unknown", "foreign-type", "page", "fake-quote"):
            with self.subTest(error=error):
                draft = json.loads((FIXTURES / "sample.draft.json").read_text())
                n = draft["children"][0]
                if error == "unknown":
                    n["anchors"][0]["paragraph"] = "p123.4"
                elif error == "foreign-type":
                    n["type"] = "unsupported"
                elif error == "page":
                    n["page"] = 2
                else:
                    n["anchors"][0]["text"] = "second reading helped recall"
                self.output.write_text(json.dumps(draft))
                self.cli("build", PDF, self.output, "-o", self.work / "out.json", success=False)
