"""Install and exercise the local Codex package without modifying the user's config."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
MAC_BINARY = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex")
CODEX = os.environ.get("CODEX_BIN", MAC_BINARY if MAC_BINARY.exists() else "codex")


def test_install(work):
    home, market = work / "home", work / "market"
    home.mkdir()
    env = {**os.environ, "CODEX_HOME": str(home)}

    def cli(*args):
        result = subprocess.run([CODEX, "plugin", *args, "--json"], env=env, check=True,
                                stdout=subprocess.PIPE, text=True, cwd=work, timeout=45)
        return json.loads(result.stdout)

    plugin = json.loads((ROOT / ".codex-plugin/plugin.json").read_text())
    bundle = ROOT / "build" / f"zhoutero-codex-{plugin['version']}.zip"
    with ZipFile(bundle) as zipfile:
        zipfile.extractall(market)
    name = cli("marketplace", "add", market)["marketplaceName"]
    installed = cli("add", plugin["name"] + "@" + name)
    listing = cli("list", "--marketplace", name)["installed"]
    if len(listing) != 1 or not listing[0]["enabled"] or listing[0]["version"] != plugin["version"]:
        raise RuntimeError("Unexpected isolated Codex plugin state")
    root = Path(installed["installedPath"]).resolve()
    if home.resolve() not in root.parents:
        raise RuntimeError("Unexpected installation path")
    script = root / "skills/zhutero-outline/scripts/outline.py"
    fixtures = ROOT / "tests/fixtures"
    pdf, output = fixtures / "sample.pdf", work / "demo.json"
    for args in (["extract", pdf, "-o", work / "index.json"],
                 ["build", pdf, fixtures / "sample.draft.json", "-o", output],
                 ["validate", pdf, output]):
        subprocess.run([sys.executable, script, *args], check=True, cwd=work, env=env)
    if output.read_bytes() != (fixtures / "sample.zhutero.json").read_bytes():
        raise RuntimeError("Fixture differs after installation")
    print(installed["pluginId"], installed["version"], "enabled, fixture verified")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="zhoutero-codex-") as tmp:
        test_install(Path(tmp).resolve())
