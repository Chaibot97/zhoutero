const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const storage = require("../src/noteStorage");
const outline = require("../src/outline");
const sample = require("./fixtures/sample.zhutero.json");

test("two personal highlights on page one belong to distinct passages", () => {
  const fw = structuredClone(sample);
  const nodes = outline.outlineNodes(fw);
  for (const n of nodes.slice(0, 2)) {
    storage.attachHighlightToFramework(fw, { key: n.id, text: n.quotes[0].text, pageIndex: 0 });
  }
  assert.deepEqual(nodes.map(n => n.userHighlights?.map(h => h.key) || []), [["n1"], ["n2"], [], []]);
});

function setup() {
  const parent = { id: 3, isEditable: () => true };
  const att = { id: 4, key: "ABC", parentItemID: 3, isPDFAttachment: () => true,
    attachmentHash: sample.sourceMD5, getAnnotations: () => [] };
  const original = { ...structuredClone(sample), attachmentKey: att.key };
  const state = { fw: original, runs: 0, att };
  const note = { id: 5, getNote: () => storage.frameworkHTML(state.fw) };
  const scope = { AnnotationLinks: require("../src/annotationLinks"), ...storage, ...outline, console, Zotero: { Reader: { _readers: [] } },
    getParentItem: () => parent, outlineAttachment: () => att,
    findFrameworkNote: () => note, loadFrameworkFromNote: () => structuredClone(state.fw),
    saveFrameworkToNote: async (_, fw) => { state.fw = fw; },
    ZhouteroCodex: { async stash() {}, async drop() {}, async run() {
      state.runs++;
      return { framework: { ...structuredClone(original), title: "new" }, count: 4 };
    } },
  };
  const Plugin = vm.runInNewContext(fs.readFileSync("content/zhutero.js","utf8") + "\nZhuteroPlugin", scope);
  const p = new Plugin();
  p._editable = true;
  state.start = () => p._generateCodex(att);
  state.job = () => p._codexJobs.get(parent.id);
  return state;
}

test("a changed note keeps a reusable result, a second confirmation does not run Codex", async () => {
  const s = setup();
  await s.start();
  s.fw.children[0].userNote = "written during generation";
  await s.job().save();
  assert.equal(s.fw.title, sample.title);
  assert.equal(s.job()?.ready, true);
  await s.job().save();
  assert.equal(s.fw.title, "new");
  assert.equal(s.runs, 1);
});

test("PDF edits merge without confirmation even when the old note was rewritten", async () => {
  const s = setup();
  await s.start();
  s.fw.children[1].userHighlights = [{key:"A",text:"outdated",pageIndex:0}];
  s.att.getAnnotations = () => [{key:"A",annotationText:sample.children[0].quotes[0].text,
    annotationComment:"latest",annotationPosition:'{"pageIndex":0}',annotationType:"highlight"}];
  await s.job().save();
  assert.equal(s.fw.title, "new");
  assert.equal(s.fw.children[0].userHighlights[0].comment,"latest");
  assert.equal(s.runs, 1);
});

const links = require("../src/annotationLinks");

test("physical location wins over branch order, even without a node on the page", () => {
  const row = (page, text) => ({ page, quotes: [{text}] });
  const early = row(2,"early"), late = row(2,"late");
  const pages = new Map([[2, links.pageIndex(Array.from("early ... nearest late", u => ({u})))]]);
  for (const rows of [[early,late,row(1,"other")],[late,early,row(1,"other")]]) {
    assert.equal(links.owner(rows,{pageIndex:1,text:"nearest"},pages),late);
    assert.equal(links.owner(rows,{pageIndex:1,offset:1},pages),early);
    assert.equal(links.owner(rows,{pageIndex:2,text:"unrelated"},pages),late);
    assert.equal(links.owner(rows,{pageIndex:1,text:"late"}),late);
  }
});

test("repair reassigns stale links, picks up older marks and skips deleted and plugin-owned ones", () => {
  const s = setup();
  const nodes = outline.outlineNodes(s.fw);
  const make = (key,n) => ({key,parentItemID:s.att.id,annotationType:"highlight",
    annotationText:n.quotes[0].text,annotationPosition:JSON.stringify({pageIndex:n.page-1})});
  nodes[0].userHighlights = ["A","B","C","D"].map(key=>({key,itemId:42,pageIndex:0}));
  s.att.getAnnotations = () => [make("A",nodes[2]),make("B",nodes[3]),
    {...make("C",nodes[0]),deleted:true}, {...make("D",nodes[1]),annotationComment:"[Zhoutero:ABC:D] plugin"},
    make("E",nodes[1])];
  assert.equal(links.reconcile(s.fw,s.att),true);
  assert.deepEqual(nodes.map(n=>n.userHighlights?.map(h=>h.key) || []), [[],["E"],["A"],["B"]]);
  assert.equal(links.reconcile(s.fw,s.att),false);
});

test("a changed PDF is never overwritten and an additional edit requires another confirmation", async () => {
  const s = setup();
  await s.start();
  s.att.attachmentHash = "different";
  await s.job().save();
  assert.equal(s.job().state, "conflict");
  assert.equal(s.fw.title, sample.title);
  s.att.attachmentHash = sample.sourceMD5;
  s.fw.children[0].starred = false;
  await s.job().save();
  s.fw.children[0].userNote = "later edit";
  await s.job().save();
  assert.equal(s.fw.title,sample.title);
  await s.job().save();
  assert.equal(s.fw.children[0].starred,false);
  assert.equal(s.fw.children[0].userNote,"later edit");
  assert.equal(s.fw.title,"new");
  assert.equal(s.runs,1);
});
