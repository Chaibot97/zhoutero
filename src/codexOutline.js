// Reader text and the schema sent to Codex. Only the reader assigns pages and quotations.
const CodexOutline = (() => {
  const normalize = typeof module === "undefined" ? quoteSearchKey : require("./outline").quoteSearchKey;
  const { args, schema, instructions } = typeof module === "undefined" ? ZhouteroReadingSpec : {
    ...require("../skills/zhutero-outline/references/generation.json"),
    instructions: require("node:fs").readFileSync(
      require.resolve("../skills/zhutero-outline/references/reading.md"), "utf8").trim(),
  };

  function splitBlock(block) {
    const parts = [];
    let rest = block.trim().replace(/\s+/gu, " ");
    while (rest.length > 0) {
      let n = rest.search(/[。！？]|[.!?](?=\s+[A-Z0-9“"（(]|$)/u) + 1;
      if (n < 1) n = rest.length;
      if (n > 380) {
        const space = rest.lastIndexOf(" ", 350);
        n = space > 160 ? space : 350;
        if (/[\uD800-\uDBFF]/u.test(rest[n - 1])) n--;
      }
      const fragment = rest.slice(0, n).trim();
      if (fragment) parts.push(fragment);
      rest = rest.slice(n).trimStart();
    }
    return parts;
  }

  function indexPage(chars, page) {
    let block = "";
    const parts = [];
    for (const c of chars) {
      block += c.u || c.c || "";
      if (c.paragraphBreakAfter) {
        parts.push(...splitBlock(block));
        block = "";
      } else if (c.spaceAfter || c.lineBreakAfter) {
        block += " ";
      }
    }
    parts.push(...splitBlock(block));
    const normalized = parts.map(s => normalize(s)).join("");
    return parts.map((part, i) => {
      const key = normalize(part);
      const unique = key.length >= 6 && normalized.indexOf(key) === normalized.lastIndexOf(key);
      return { id: unique ? "p" + page + "." + (i + 1) : null, page, text: part };
    });
  }

  function prompt(passages) {
    const doc = passages.map(p => [p.id, p.text]);
    return instructions + "\n" + JSON.stringify(doc);
  }

  function compile(draft, passages, md5) {
    const byID = new Map(passages.filter(p => p.id).map(p => [p.id, p]));
    const clean = s => {
      if (typeof s !== "string" || !s.trim() || s.length > 4000) throw new Error("Codex 返回的标题或摘要无效。");
      return s.trim();
    };
    const title = n => clean(n.zhTitle) + " | " + clean(n.enTitle);
    const summary = n => clean(n.zhSummary) + "\nEN: " + clean(n.enSummary);
    if (!Array.isArray(draft?.nodes) || !draft.nodes.length || draft.nodes.length > 500) {
      throw new Error("Codex 未返回有效的导读节点。");
    }
    const root = { title: title(draft), thesis: summary(draft), sourceMD5: md5, children: [] };
    const stack = [root];
    for (const [i, n] of draft.nodes.entries()) {
      const src = byID.get(n?.anchor);
      if (!src) throw new Error("第 " + (i + 1) + " 个节点的原文编号无效，已停止保存。");
      if (![1, 2, 3].includes(n.level) || n.level > stack.length) {
        throw new Error("第 " + (i + 1) + " 个节点层级错误，已停止保存。");
      }
      const { support = [] } = n;
      if (!Array.isArray(support) || support.length > 3 ||
          new Set([n.anchor, ...support]).size !== support.length + 1 ||
          support.some(id => byID.get(id)?.page !== src.page)) {
        throw new Error("第 " + (i + 1) + " 个节点的补充证据重复、跨页或无效，已停止保存。");
      }
      const node = {
        core: n.core === true,
        id: "n" + (i + 1), label: title(n), summary: summary(n), page: src.page,
        type: ["chapter", "argument", "subpoint"][n.level - 1],
        quotes: [n.anchor, ...support].map(id => ({
          page: src.page, text: byID.get(id).text, type: "content",
        })),
        children: [],
      };
      stack.length = n.level;
      stack[n.level - 1].children.push(node);
      stack.push(node);
    }
    return root;
  }

  return { args, schema, indexPage, prompt, compile };
})();

if (typeof module !== "undefined") module.exports = CodexOutline;
