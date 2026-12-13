#!/usr/bin/env node

/**
 * Local Zhoutero release. Keep the Zotero and Codex runtimes separate.
 */

const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");

const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
const version = manifest.version;
const outputName = `zhoutero-${version}.xpi`;

// Files to include
const include = [
  "manifest.json",
  "bootstrap.js",
  "prefs.js",
  "content/zhutero.js",
  "content/zhutero.css",
  "content/icon.svg",
  "content/icon-64.png",
  "content/icon-128.png",
  "content/preferences.xhtml",
  "content/prefs.js",
  "src/llm.js",
  "src/framework.js",
  "src/outline.js",
  "src/pdf.js",
  "src/sidebar.js",
  "src/codexOutline.js",
  "src/codex.js",
  "src/annotationLinks.js",
  "src/noteStorage.js",
  "locale/en-US/zhoutero.ftl",
  "locale/zh-CN/zhoutero.ftl",
];

const buildDir = "build";
fs.mkdirSync(buildDir, { recursive: true });

function writeArchive(name, zip) {
  const output = path.resolve(buildDir, name);
  // Stable timestamps let a test report identify the exact package across rebuilds.
  for (const entry of zip.getEntries()) entry.header.time = new Date(2020, 0, 1);
  zip.writeZip(output);
  fs.chmodSync(output, 0o644);
  console.log(`Built ${output} (${(fs.statSync(output).size / 1024).toFixed(1)} KB)`);
}

const plugin = JSON.parse(fs.readFileSync(".codex-plugin/plugin.json", "utf8"));
if (version !== plugin.version || version !== require("./package.json").version) {
  throw new Error("Version mismatch between Zotero, Codex and npm manifests");
}
const xpi = new AdmZip();
for (const f of include) {
  const dir = path.posix.dirname(f);
  xpi.addLocalFile(f, dir === "." ? "" : dir);
}
const refs = "skills/zhutero-outline/references/";
const spec = {
  ...JSON.parse(fs.readFileSync(refs + "generation.json", "utf8")),
  instructions: fs.readFileSync(refs + "reading.md", "utf8").trim(),
};
xpi.addFile("src/readingSpec.js", Buffer.from("var ZhouteroReadingSpec = " + JSON.stringify(spec) + ";\n"));
writeArchive(outputName, xpi);

const codex = new AdmZip();
const directory = "plugins/" + plugin.name;
const market = {
  name: "zhoutero-local",
  interface: { displayName: "Zhoutero" },
  plugins: [{
    name: plugin.name,
    source: { source: "local", path: "./" + directory },
    policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
    category: plugin.interface.category,
  }],
};
codex.addFile(".agents/plugins/marketplace.json", Buffer.from(JSON.stringify(market, null, 2) + "\n"));
for (const file of [
  ".codex-plugin/plugin.json",
  "skills/zhutero-outline/SKILL.md",
  "skills/zhutero-outline/agents/openai.yaml",
  "skills/zhutero-outline/scripts/outline.py",
  "skills/zhutero-outline/references/format.md",
  refs + "reading.md",
  refs + "generation.json",
  "requirements.txt",
]) {
  codex.addLocalFile(file, path.posix.join(directory, path.posix.dirname(file)));
}
writeArchive(`zhoutero-codex-${version}.zip`, codex);

const demo = new AdmZip();
for (const file of ["sample.pdf", "sample.zhutero.json", "sample.draft.json"]) {
  demo.addLocalFile("tests/fixtures/" + file);
}
writeArchive(`zhoutero-demo-${version}.zip`, demo);
