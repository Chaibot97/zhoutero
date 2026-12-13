const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const outline = require("../src/outline");

function view(text) {
  const node = { id: "n1", page: 1, quotes: [{ text: "passage" }] };
  const status = { textContent: "" };
  const tree = {
    isConnected: true, dataset: {}, querySelector: () => null, appendChild() {},
    ownerDocument: { createElement: () => ({}) },
  };
  const host = {
    querySelector: key => ({ ".zt-tree": tree, ".zt-order-status": status, ".zt-content": {} })[key],
    querySelectorAll: () => [],
  };
  const Plugin = vm.runInNewContext(fs.readFileSync("content/zhutero.js", "utf8") + "\nZhuteroPlugin", {
    ...outline, getParentItem: () => ({ id: 1 }), outlineAttachment: () => ({}),
    Components: { utils: { cloneInto: obj => obj } },
    readerPDF: async () => ({
      numPages: 1, getPageData: async () => ({ chars: Array.from(text, u => ({ u })) }),
    }),
  });
  const plugin = new Plugin();
  plugin._panelBody = host;
  plugin._panels.set(host, plugin);
  plugin._leftReader = {};
  plugin._framework = { children: [node] };
  plugin._rows = new Map([[node.id, { el: {}, parent: tree }]]);
  return { plugin, status, tree };
}

test("source order clears progress after first successful check and cached switches", async () => {
  const { plugin, status, tree } = view("A unique passage.");
  const pending = plugin._setOrder("source");
  assert.match(status.textContent, /正在核对/);
  await pending;
  assert.equal(tree.dataset.order, "source");
  assert.equal(status.textContent, "");
  await plugin._setOrder("semantic");
  await plugin._setOrder("source");
  assert.equal(status.textContent, "");
});

test("unresolved or mismatched evidence replaces progress with a useful warning", async () => {
  const { plugin, status } = view("passage and passage");
  await plugin._setOrder("source");
  assert.match(status.textContent, /1 个节点无法确定/);
  await plugin._setOrder("semantic");
  assert.equal(status.textContent, "");
  plugin._sourceOrder = null;
  plugin._framework.sourceMD5 = "other";
  await plugin._setOrder("source");
  assert.match(status.textContent, /PDF 已变更/);
});
