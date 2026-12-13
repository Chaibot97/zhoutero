const test = require("node:test");
const assert = require("node:assert/strict");
const { indexPage, compile, prompt } = require("../src/codexOutline");
const { readOutline, quotePosition } = require("../src/outline");

const glyphs = text => Array.from(text, (u, i) => ({ u, rect: [i, 1, i + 1, 9] }));
const bilingual = { zhTitle: "重读", enTitle: "Rereading", zhSummary: "两组对比。", enSummary: "Two groups." };
const draft = nodes => ({ ...bilingual, nodes: nodes.map(n => ({ ...bilingual, ...n })) });

test("Codex chooses an ID, while the reader supplies the full quotation and physical page", () => {
  const page = glyphs("A second reading helps recall. Two groups read the same text.");
  const src = indexPage(page, 8);
  const raw = draft([{ level: 1, anchor: "p8.1", page: 123, userNote: "injected" },
    { level: 2, anchor: "p8.2", text: "invented" }]);
  const native = readOutline(compile(raw, src, "hash"), { md5: "hash", pages: 8 });
  const chapter = native.children[0], point = chapter.children[0];
  assert.equal(native.title, "重读 | Rereading");
  assert.equal(chapter.page, 8);
  assert.equal(chapter.userNote, undefined);
  assert.equal(point.summary, "两组对比。\nEN: Two groups.");
  assert.equal(point.quotes[0].text, "Two groups read the same text.");
  assert.equal(quotePosition(page, 7, point.quotes[0].text).pageIndex, 7);
});

test("repeated phrases provide context but cannot be selected as a unique target", () => {
  const page = indexPage(glyphs("Repeated fragment. Repeated fragment. A unique conclusion."), 2);
  assert.deepEqual(page.map(p => p.id), [null, null, "p2.3"]);
  assert.throws(() => compile(draft([{ level: 1, anchor: "p2.1" }]), page), /原文编号/);
  assert.throws(() => compile(draft([{ level: 1, anchor: null }]), page), /原文编号/);
  const serialized = JSON.parse(prompt(page).split("\n").at(-1));
  assert.deepEqual(serialized[2], ["p2.3", "A unique conclusion."]);
});

test("unknown references, skipped hierarchy levels and missing translations fail closed", () => {
  const src = indexPage(glyphs("The experiment ended."), 2);
  for (const node of [{ level: 1, anchor: "p4.99" }, { level: 3, anchor: "p2.1" },
    { level: 1, anchor: "p2.1", enSummary: "" }]) {
    assert.throws(() => compile(draft([node]), src));
  }
  assert.throws(() => compile(draft([]), src));
  assert.deepEqual(indexPage([], 2), []);
});

test("the reader's word, line and paragraph hints are retained for bilingual PDFs", () => {
  const chars = glyphs("Firstlineends.这是第二段。还有一条证据。");
  chars[4].spaceAfter = true;
  chars[8].lineBreakAfter = true;
  chars[13].paragraphBreakAfter = true;
  const src = indexPage(chars, 1);
  assert.deepEqual(src.map(p => p.text), ["First line ends.", "这是第二段。", "还有一条证据。"]);
  assert.ok(src.every(p => quotePosition(chars, 0, p.text)));
});

test("a comparison keeps its primary result and other distinct evidence on the same page", () => {
  const src = [...indexPage(glyphs("A result changed. The baseline was fixed."), 1),
    ...indexPage(glyphs("Another experiment."), 2)];
  const make = support => compile(draft([{ level: 1, anchor: "p1.2", support }]), src);
  assert.deepEqual(make(["p1.1"]).children[0].quotes.map(q => q.text),
    ["The baseline was fixed.", "A result changed."]);
  for (const bad of [["p1.2"], ["p1.1", "p1.1"], ["p2.1"], ["p1.9"], "p1.1", null]) {
    assert.throws(() => make(bad), /证据/);
  }
});

test("both entry points use the skill reading instructions and explicit model settings", () => {
  const { args, schema } = require("../src/codexOutline");
  assert.equal(args[args.indexOf("--model") + 1], "gpt-6.3-astra");
  assert.ok(args.includes('model_reasoning_effort="high"'));
  assert.ok(schema.properties.nodes.items.required.includes("support"));
  const instruction = require("node:fs").readFileSync("skills/zhutero-outline/references/reading.md", "utf8").trim();
  assert.ok(prompt([]).startsWith(instruction));
});

test("Codex marks decisive nodes, independently of depth or any user override", () => {
  const { schema } = require("../src/codexOutline");
  assert.ok(schema.properties.nodes.items.required.includes("core"));
  const src = indexPage(glyphs("A result changed. The baseline was fixed."), 1);
  const tree = compile(draft([{ level: 1, anchor: "p1.1", core: false },
    { level: 2, anchor: "p1.2", core: true, starred: false }]), src);
  assert.equal(tree.children[0].core, false);
  assert.equal(tree.children[0].children[0].core, true);
  assert.equal(tree.children[0].children[0].starred, undefined);
});
