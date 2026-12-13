import json
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


class PackageTest(unittest.TestCase):
    def test_local_zotero_10_package(self):
        manifest = json.loads((ROOT / "manifest.json").read_text())
        target = manifest["applications"]["zotero"]
        self.assertEqual(target["strict_max_version"], "10.0.*")
        self.assertNotEqual(target["id"], "zhutero@qinuoyang.com")
        self.assertEqual(target["update_url"], "https://zhoutero.invalid/update.json")
        with ZipFile(ROOT / "build" / f"zhoutero-{manifest['version']}.xpi") as xpi:
            self.assertEqual(json.loads(xpi.read("manifest.json")), manifest)
            self.assertIn("bootstrap.js", xpi.namelist())
            refs = ROOT / "skills/zhutero-outline/references"
            spec = json.loads(xpi.read("src/readingSpec.js").decode().split(" = ", 1)[1].strip()[:-1])
            self.assertEqual(spec.pop("instructions"), (refs / "reading.md").read_text().strip())
            self.assertEqual(spec, json.loads((refs / "generation.json").read_text()))
            self.assertFalse(any(n.startswith(("tests/", "skills/")) for n in xpi.namelist()))

    def test_codex_plugin_archive(self):
        manifest = json.loads((ROOT / ".codex-plugin/plugin.json").read_text())
        with ZipFile(ROOT / "build" / f"zhoutero-codex-{manifest['version']}.zip") as archive:
            market = json.loads(archive.read(".agents/plugins/marketplace.json"))
            plugin = market["plugins"][0]
            location = plugin["source"]["path"].lstrip("./")
            self.assertEqual(json.loads(archive.read(location + "/.codex-plugin/plugin.json")), manifest)
            self.assertEqual(plugin["name"], manifest["name"])
            for relative in ("SKILL.md", "scripts/outline.py", "references/format.md", "references/reading.md",
                             "references/generation.json", "agents/openai.yaml"):
                name = "skills/zhutero-outline/" + relative
                self.assertEqual(archive.read(location + "/" + name), (ROOT / name).read_bytes())

    def test_demo_archive_contains_only_the_example(self):
        manifest = json.loads((ROOT / "manifest.json").read_text())
        with ZipFile(ROOT / "build" / f"zhoutero-demo-{manifest['version']}.zip") as archive:
            self.assertEqual(set(archive.namelist()), {"sample.pdf", "sample.draft.json", "sample.zhutero.json"})
            for file in archive.namelist():
                self.assertEqual(archive.read(file), (ROOT / "tests/fixtures" / file).read_bytes())

    def test_reading_examples_are_bilingual_and_in_paper_order(self):
        def flatten(nodes):
            for node in nodes:
                yield node
                yield from flatten(node["children"])

        cases = list((ROOT / "tests/guides").glob("*.json"))
        self.assertEqual(len(cases), 3)
        for file in cases:
            with self.subTest(paper=file.stem):
                guide = json.loads(file.read_text())
                self.assertIn(" | ", guide["title"])
                self.assertIn("\nEN: ", guide["thesis"])
                order = []
                for n in flatten(guide["children"]):
                    self.assertIn(" | ", n["label"])
                    self.assertIn("\nEN: ", n["summary"])
                    ref = n["evidence"]
                    self.assertLess(ref["start"], ref["stop"])
                    self.assertRegex(ref["sha256"], r"^[a-f0-9]{64}$")
                    page, paragraph = map(int, ref["paragraph"][1:].split("."))
                    order.append((page, paragraph, ref["start"]))
                self.assertEqual(len(order), 10)
                self.assertEqual(order, sorted(order))
