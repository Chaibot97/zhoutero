"""Exercise the actual release XPI in a fresh, offline Zotero profile."""
from hashlib import md5, sha256
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ZOTERO = os.environ.get("ZOTERO_BIN", "/Applications/Zotero.app/Contents/MacOS/zotero")
driver_id = "zhoutero-test@local.mentat"


def main():
    plugin = json.loads((ROOT / "manifest.json").read_text())
    xpi = ROOT / "build" / f"zhoutero-{plugin['version']}.xpi"
    run = Path(tempfile.mkdtemp(prefix="zhoutero-test-", dir=Path(tempfile.gettempdir()).resolve()))
    print("Isolated profile and log:", run, flush=True)
    profile, data = run / "profile", run / "data"
    extensions = profile / "extensions"
    extensions.mkdir(parents=True)
    data.mkdir()
    prefs = {
        "extensions.startupScanScopes": 1, "extensions.autoDisableScopes": 0,
        "extensions.zotero.dataDir": str(data), "extensions.zotero.useDataDir": True,
        "extensions.zotero.firstRun2": False, "extensions.zotero.firstRunGuidance": False,
        "extensions.zotero.httpServer.enabled": False, "extensions.zotero.automaticScraperUpdates": False,
        "extensions.zoteroMacWordIntegration.skipInstallation": True,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.update.enabled": False, "app.update.enabled": False,
        "extensions.zotero.sync.autoSync": False,
    }
    (profile / "user.js").write_text("".join(
        f'user_pref({json.dumps(k)}, {json.dumps(v)});\n' for k, v in prefs.items()))
    target = extensions / (plugin["applications"]["zotero"]["id"] + ".xpi")
    scenarios = "--codex-scenarios" in sys.argv
    if scenarios:
        sys.argv.remove("--codex-scenarios")
        fake = profile / "test-codex"
        fake.write_text("#!" + sys.executable + "\n" + (HERE / "fixture_cli.py").read_text())
        fake.chmod(0o700)
    live = "--codex-live" in sys.argv
    if live:
        sys.argv.remove("--codex-live")
        if scenarios:
            raise ValueError("Choose either live or fixture CLI tests")
    test_dialog = "--test-picker" in sys.argv
    if test_dialog:
        sys.argv.remove("--test-picker")
        # Only the disposable copy uses a predetermined path instead of the OS file picker.
        with zipfile.ZipFile(xpi) as src, zipfile.ZipFile(target, "w") as dst:
            for entry in src.namelist():
                body = src.read(entry)
                if entry == "bootstrap.js":
                    body = body.replace(b"Zhutero = new ZhuteroPlugin();", b"""
  Zhutero = new ZhuteroPlugin();
  Zhutero._showFilePicker = async () => PathUtils.join(PathUtils.profileDir, "backup.json");
""")
                dst.writestr(entry, body)
    else:
        shutil.copyfile(xpi, target)
    driver = {"manifest_version": 2, "name": "Zhoutero isolated test driver", "version": "1.0",
              "applications": {"zotero": {"id": driver_id, "update_url": "https://zhoutero.invalid/test.json", "strict_min_version": "10.0", "strict_max_version": "10.0.*"}}}
    with zipfile.ZipFile(extensions / (driver_id + ".xpi"), "w") as z:
        z.writestr("manifest.json", json.dumps(driver))
        z.write(HERE / "driver.js", "bootstrap.js")
    (profile / "test.json").write_text(json.dumps({"data": str(data), "testDialog": test_dialog, "live": live, "scenarios": scenarios, "fixtures": [str(Path(f).resolve()) for f in (sys.argv[1:] or [ROOT / "tests/fixtures/sample.pdf"])]}))
    def exercise(log_name):
        with (run / log_name).open("w") as log:
            proc = subprocess.Popen([ZOTERO, "-no-remote", "-profile", str(profile),
                                     "-datadir", str(data), "-ZoteroDebugText"],
                                    stdout=log, stderr=subprocess.STDOUT)
            try:
                proc.wait(timeout=45 + (690 if live else 45) * max(1, len(sys.argv) - 1))
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=10)
                raise SystemExit("Zotero timeout. See " + str(run / log_name))
        report = profile / "result.json"
        if not report.exists():
            raise SystemExit("Missing result. See " + str(run / log_name))
        result = json.loads(report.read_text())
        if not result["ok"]:
            raise SystemExit(result)
        return result

    report = profile / "result.json"
    result = exercise("zotero.log")
    if scenarios and len(result["papers"]) == 1:
        config = json.loads((profile / "test.json").read_text())
        (profile / "test.json").write_text(json.dumps({**config, "restore": True}))
        report.rename(profile / "first-pass.json")
        restored = exercise("restart.log")
        assert restored["papers"][0]["recoveredAfterRestart"]
        assert restored["papers"][0]["rightOnlyAfterRestart"]
        result["papers"][0]["rightOnlyAfterRestart"] = True
        assert not list(profile.glob("zhoutero-pending-*.json"))
        result["papers"][0]["recoveredAfterRestart"] = True
    # Reopen only the temporary database, read-only, after the process exits.
    with sqlite3.connect((data / "zotero.sqlite").as_uri() + "?mode=ro", uri=True) as db:
        notes = db.execute("SELECT note FROM itemNotes WHERE note LIKE '%data-zhutero-framework%'").fetchall()
        annotations = db.execute("SELECT COUNT(*) FROM itemAnnotations WHERE itemID NOT IN "
                                 "(SELECT itemID FROM deletedItems)").fetchone()[0]
        if db.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise SystemExit("Zotero database integrity check failed")
    fixtures = json.loads((profile / "test.json").read_text())["fixtures"]
    if len(notes) != len(fixtures) or annotations != (0 if live or scenarios else sum(Path(f).name == "sample.pdf" for f in fixtures)):
        raise SystemExit("Unexpected persisted outline or annotation count")
    for file in fixtures:
        digest = md5(Path(file).read_bytes()).hexdigest()
        if not any(digest in note for (note,) in notes):
            raise SystemExit("Missing saved PDF identity for " + file)
    result["afterQuit"] = {"integrity": "ok", "outlines": len(notes), "activeAnnotations": annotations}
    result["picker"] = "preset path in temporary copy" if test_dialog else "unmodified XPI, paste import"
    if live:
        result["picker"] = "unmodified XPI, direct Codex CLI, no manual import"
    if scenarios:
        result["picker"] = "unmodified XPI, simulated CLI, no manual import"
    result["releaseXpiSHA256"] = sha256(xpi.read_bytes()).hexdigest()
    report.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
