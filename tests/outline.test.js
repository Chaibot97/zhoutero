const test = require("node:test");
const assert = require("node:assert/strict");
const { readOutline, quotePosition } = require("../src/outline");
const sample = require("./fixtures/sample.zhutero.json");

test("import accepts plain or exported JSON and refuses mismatched documents", () => {
  const expected = { pages: 2, md5: sample.sourceMD5 };
  assert.equal(readOutline(sample, expected).children.length, 2);
  assert.equal(readOutline({ framework: sample }, expected).children[1].page, 2);
  assert.throws(() => readOutline(sample, { ...expected, md5: "0".repeat(32) }), /PDF/);
  assert.throws(() => readOutline(sample, { ...expected, pages: 1 }), /页码/);
  const bad = structuredClone(sample);
  bad.children[0].id = bad.children[1].id;
  assert.throws(() => readOutline(bad, expected), /ID/);
  bad.children[0].id = "foo";
  bad.children[0].quotes[0].page = 2;
  assert.throws(() => readOutline(bad, expected), /页码/);
});

test("navigation maps a ligature to its original glyph and skips ambiguous text", () => {
  const chars = Array.from("A ﬁne paper. A second paper.", (u, i) =>
    ({ u, rect: [i, 4, i + 1, 10] }));
  assert.deepEqual(quotePosition(chars, 2, "fine paper."), { pageIndex: 2, rects: [[2, 4, 12, 10]] });
  assert.equal(quotePosition(chars, 2, "paper."), null);
  assert.equal(quotePosition(chars, 2, "unknown"), null);
});

const { ownedHighlight } = require("../src/pdf");
const { findFrameworkNote } = require("../src/noteStorage");

test("cleanup requires the correct attachment and its exact annotation key", () => {
  const att = { id: 51, key: "TOKEN123" };
  const ann = { annotationType: "highlight", parentItemID: 51, key: "12345678",
    annotationComment: "[Zhoutero:TOKEN123:12345678] created" };
  assert.equal(ownedHighlight(ann, att), true);
  assert.equal(ownedHighlight({ ...ann, parentItemID: 52 }, att), false);
  assert.equal(ownedHighlight({ ...ann, key: "87654321" }, att), false);
  assert.equal(ownedHighlight({ ...ann, annotationComment: "[Zhutero] personal" }, att), false);
});

test("mentioning the storage marker in ordinary notes does not identify a managed note", () => {
  const personal = { getNote: () => "<p>How to use data-zhutero-framework</p>" };
  const managed = { getNote: () => '<div data-zhutero-framework="1">{"children":[]}</div>' };
  global.Zotero = { Items: { get: id => [personal, managed][id] } };
  const parent = { isAttachment: () => false, isNote: () => false, getNotes: () => [0, 1] };
  try { assert.strictEqual(findFrameworkNote(parent), managed); }
  finally { delete global.Zotero; }
});

test("display language keeps single-language fields and English punctuation intact", () => {
  const { displayText } = require("../src/outline");
  assert.equal(displayText("研究 | Study | A", "en", true), "Study | A");
  assert.equal(displayText("中文\nEN: Summary\nDetails", "en"), "Summary\nDetails");
  assert.equal(displayText("中文\nEN: Summary", "zh"), "中文");
  assert.equal(displayText("Title | Subtitle", "zh", true), "Title | Subtitle");
  assert.equal(displayText("原文", "en"), "原文");
  assert.equal(displayText("中文\nEN: Summary", "both"), "中文\nEN: Summary");
});

const { orderBySource, coreSuggestions } = require("../src/outline");

test("source order uses physical page and unique main-quote offsets, with stable ties and separate unresolved nodes", async () => {
  const point = (id, page, text) => ({ id, page, quotes: [{ text }] });
  const rows = [point("a", 10, "appendix"), point("b", 2, "second"), point("c", 2, "ﬁrst"),
    point("d", 2, "second"), point("e", 2, "duplicate"), point("f", 2, "missing")];
  rows[1].quotes.push({text:"first"});
  const seen = [];
  const result = await orderBySource(rows, async page => {
    seen.push(page);
    return Array.from(page === 2 ? "First text. Second text. Duplicate. Duplicate." : "Appendix", u => ({u}));
  });
  assert.deepEqual(result.ordered.map(n => n.id), ["c", "b", "d", "a"]);
  assert.deepEqual(result.unresolved.map(n => n.id), ["e", "f"]);
  assert.equal(rows[0].id, "a");
  assert.deepEqual(seen, [2, 10]);
});

test("manual overrides including false survive import and legacy suggestions use the thesis", () => {
  const fw = structuredClone(sample);
  const important = fw.children[1];
  important.core = true;
  important.starred = false;
  const saved = readOutline(fw, { pages: 2, md5: fw.sourceMD5 });
  assert.equal(saved.children[1].core, true);
  assert.equal(saved.children[1].starred, false);
  const old = { thesis: "注意力减少顺序计算", children: [
    {id:"one", label:"背景工作"}, {id:"two", label:"注意力减少顺序计算"}] };
  assert.deepEqual([...coreSuggestions(old)], ["two"]);
  old.children[0].core = false;
  assert.deepEqual([...coreSuggestions(old)], []);
});
