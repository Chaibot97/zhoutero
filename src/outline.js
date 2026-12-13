// Pure code shared by the Zotero sandbox and Node regression tests.
function readOutline(payload, { pages, md5 } = {}) {
  const fw = payload?.framework ?? payload;
  const nonempty = s => typeof s === "string" && s.trim().length > 0;
  if (!nonempty(fw?.title) || !Array.isArray(fw.children) || !fw.children.length) {
    throw new Error("缺少论文标题或导读节点。请导入 .zhutero.json 文件。");
  }
  if (fw.sourceMD5 && fw.sourceMD5 !== md5) throw new Error("PDF 文件不匹配，请检查论文版本。");
  const ids = new Set();
  function visit(n, level) {
    if (!nonempty(n?.id) || ids.has(n.id)) throw new Error("节点 ID 缺失或重复。");
    ids.add(n.id);
    if (level > 16 || ids.size > 10000) throw new Error("大纲过深或节点过多。");
    if (!nonempty(n.label) || !Array.isArray(n.children ?? [])) throw new Error(n.id + " 的标题或子节点无效。");
    if (!Number.isSafeInteger(n.page) || n.page < 1 || n.page > pages) {
      throw new Error(n.id + " 的页码超出 PDF 范围。");
    }
    if (!Array.isArray(n.quotes) || !n.quotes.length) throw new Error(n.id + " 缺少原文引文。");
    const quotes = n.quotes.map(q => {
      if (!nonempty(q?.text) || q.page !== n.page) throw new Error(n.id + " 的引文或页码无效。");
      return { text: q.text, page: q.page, type: q.type === "heading" ? "heading" : "content" };
    });
    const node = {
      id: n.id, label: n.label, page: n.page, quotes,
      type: ["chapter", "argument", "subpoint"].includes(n.type) ? n.type : "argument",
      summary: typeof n.summary === "string" ? n.summary : "",
      children: (n.children ?? []).map(child => visit(child, level + 1)),
    };
    for (const key of ["core", "starred"]) {
      if (typeof n[key] === "boolean") node[key] = n[key];
    }
    if (nonempty(n.userNote)) node.userNote = n.userNote;
    // Local numeric annotation IDs are neither portable nor trusted on import.
    if (Array.isArray(n.userHighlights)) {
      node.userHighlights = n.userHighlights.filter(a => nonempty(a?.key)).map(a => ({
        key: a.key, text: typeof a.text === "string" ? a.text : "",
        comment: typeof a.comment === "string" ? a.comment : "",
        color: /^#[a-f0-9]{6}$/i.test(a.color) ? a.color : "#ffd400",
        pageIndex: Number.isSafeInteger(a.pageIndex) ? a.pageIndex : n.page - 1,
      }));
    }
    return node;
  }
  return { title: fw.title, thesis: typeof fw.thesis === "string" ? fw.thesis : "",
    ...(md5 ? { sourceMD5: md5 } : {}), children: fw.children.map(n => visit(n, 1)) };
}

function quoteSearchKey(value) {
  return value.normalize("NFKC").toLowerCase().replace(/[\s\u00ad\u200b]/gu, "");
}

function quotePosition(chars, pageIndex, quote) {
  if (!chars?.length || !quote) return null;
  // Map UTF-16 offsets back to the original character rectangles, including ligatures.
  const normalize = quoteSearchKey;
  let text = "";
  const map = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const s = normalize(c.u || c.c || "");
    text += s;
    for (let k = 0; k < s.length; k++) map.push(i);
  }
  const needle = normalize(quote);
  if (!needle) return null;
  const start = text.indexOf(needle);
  if (start < 0 || start !== text.lastIndexOf(needle)) return null;
  const rects = [];
  let line;
  for (let i = map[start]; i <= map[start + needle.length - 1]; i++) {
    const r = chars[i].rect || chars[i].inlineRect;
    if (!r || r.length !== 4 || !Array.from(r).every(Number.isFinite)) continue;
    if (!line || Math.abs(line[1] - r[1]) > 3 || chars[i - 1]?.lineBreakAfter) {
      line = Array.from(r);
      rects.push(line);
    } else {
      line[0] = Math.min(line[0], r[0]);
      line[1] = Math.min(line[1], r[1]);
      line[2] = Math.max(line[2], r[2]);
      line[3] = Math.max(line[3], r[3]);
    }
  }
  return rects.length ? { pageIndex, rects } : null;
}

// A language switch changes the display only. Legacy monolingual nodes
// and the literal source quotations are never rewritten.
function displayText(text, language, title = false) {
  if (!text || language === "both") return text;
  const delimiter = title ? /\s+[|｜]\s+/u : /\r?\n\s*EN\s*[:：]\s*/i;
  const match = delimiter.exec(text);
  if (!match) return text;
  const zh = text.slice(0, match.index).trim();
  const en = text.slice(match.index + match[0].length).trim();
  if (!zh || !en || (title && !/\p{Script=Han}/u.test(zh))) return text;
  return language === "zh" ? zh : en;
}

// Return original node references, never reorder the stored semantic tree.
function outlineNodes(fw) {
  const nodes = [];
  function visit(n) {
    nodes.push(n);
    for (const child of n.children || []) visit(child);
  }
  for (const n of fw.children || []) visit(n);
  return nodes;
}

async function orderBySource(nodes, getChars) {
  const pages = new Map();
  for (const node of nodes) {
    if (!pages.has(node.page)) pages.set(node.page, []);
    pages.get(node.page).push(node);
  }
  const ordered = [], unresolved = [];
  for (const page of [...pages.keys()].sort((a, b) => a - b)) {
    // Use the same PDF.js character stream and normalization as click-to-locate.
    const chars = await getChars(page);
    const text = Array.from(chars || [], c => quoteSearchKey(c.u || c.c || "")).join("");
    const hits = [];
    for (const node of pages.get(page)) {
      const key = quoteSearchKey(node.quotes?.[0]?.text || "");
      const offset = key ? text.indexOf(key) : -1;
      if (offset < 0 || offset !== text.lastIndexOf(key)) unresolved.push(node);
      else hits.push({ node, offset });
    }
    hits.sort((a, b) => a.offset - b.offset);
    for (const hit of hits) ordered.push(hit.node);
  }
  return { ordered, unresolved };
}

// Old notes lack Codex's core flag. Suggest a few nodes sharing specific
// phrases with the overview, without sending text or modifying the note.
function coreSuggestions(fw) {
  const rows = outlineNodes(fw);
  if (!fw.thesis || rows.some(n => typeof n.core === "boolean")) return new Set();
  function terms(s) {
    const keys = new Set();
    for (const token of (s || "").toLowerCase().match(/\p{Script=Han}+|[a-z0-9.-]{4,}/gu) || []) {
      if (/\p{Script=Han}/u.test(token)) {
        for (let i = 0; i + 1 < token.length; i++) keys.add(token.slice(i, i + 2));
      } else keys.add(token);
    }
    return keys;
  }
  const thesis = terms(displayText(fw.thesis, "zh"));
  const counts = new Map();
  const candidates = rows.map(n => {
    const title = terms(displayText(n.label, "zh", true));
    const words = new Set([...title, ...terms(displayText(n.summary, "zh"))]);
    const hits = [...words].filter(key => thesis.has(key));
    for (const key of hits) counts.set(key, (counts.get(key) || 0) + 1);
    return { id: n.id, hits, title, size: words.size };
  });
  for (const c of candidates) {
    c.score = c.hits.reduce((sum, key) => sum + (c.title.has(key) ? 2 : 1) / counts.get(key), 0)
      / Math.sqrt(c.size || 1);
  }
  return new Set(candidates.filter(c => c.hits.length >= 2).sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.round(rows.length / 5))).map(c => c.id));
}

if (typeof module !== "undefined") module.exports = { orderBySource, outlineNodes, coreSuggestions, displayText, readOutline, quotePosition, quoteSearchKey };
