// One physical page can contain several unrelated branches of the semantic tree.
const AnnotationLinks = (() => {
  const { outlineNodes: nodes, quoteSearchKey: norm } = typeof module !== "undefined"
    ? require("./outline") : { outlineNodes, quoteSearchKey };
  const isOwned = typeof module !== "undefined" ? require("./pdf").ownedHighlight : ownedHighlight;

  // Convert Zotero's PDF.js character offsets to the normalized text used by quotes.
  function pageIndex(chars) {
    let text = "";
    const offsets = [];
    for (const c of chars) {
      offsets.push(text.length);
      text += norm(c.u || c.c || "");
    }
    return { text, offsets };
  }

  function position(page, key, offset) {
    if (!page) return -1;
    const found = key ? page.text.indexOf(key) : -1;
    if (found >= 0 && found === page.text.lastIndexOf(key)) return found;
    return page.offsets[offset] ?? -1;
  }

  function owner(rows, h, pages) {
    const page = h.pageIndex + 1;
    const same = rows.filter(n => n.page === page);
    if (!same.length) {
      // No quote on this page. Prefer the nearest page, breaking ties backwards.
      const nearest = rows.reduce((p, n) => Math.abs(n.page - page) < Math.abs(p - page)
        || (Math.abs(n.page - page) === Math.abs(p - page) && n.page < p) ? n.page : p, Infinity);
      const candidates = rows.filter(n => n.page === nearest);
      const index = pages?.get(nearest);
      const byPosition = candidates.map(n => ({ n, start: position(index, norm(n.quotes?.[0]?.text || "")) }))
        .filter(x => x.start >= 0).sort((a, b) => a.start - b.start);
      return (nearest < page ? byPosition.at(-1) : byPosition[0])?.n || candidates[0];
    }
    if (same.length === 1) return same[0];
    const index = pages?.get(page);
    const text = norm(h.text || "");
    const start = position(index, text, h.offset);
    const matches = [];
    for (const n of same) {
      for (const q of n.quotes || []) {
        const key = norm(q.text || "");
        if (!key) continue;
        const at = position(index, key);
        const located = start >= 0 && at >= 0;
        const overlap = located ? Math.max(0, Math.min(start + Math.max(1, text.length), at + key.length)
          - Math.max(start, at)) : 0;
        const contains = text && (key.includes(text) || text.includes(key));
        const score = overlap || (contains && !located ? Math.min(key.length, text.length) : 0);
        const gap = located ? Math.max(start - at - key.length, at - start - text.length, 0) : Infinity;
        matches.push({ n, score, gap, length: key.length });
      }
    }
    matches.sort((a, b) => b.score - a.score || a.gap - b.gap || a.length - b.length);
    return matches[0]?.n || same[0];
  }

  function native(ann) {
    let pos;
    try { pos = JSON.parse(ann.annotationPosition || "{}"); } catch { return null; }
    if (!Number.isInteger(pos?.pageIndex) || pos.pageIndex < 0) return null;
    const offset = Number(ann.annotationSortIndex?.split("|")[1]);
    return { key: ann.key, pageIndex: pos.pageIndex,
      ...(Number.isSafeInteger(offset) && offset >= 0 ? { offset } : {}),
      type: ann.annotationType, color: ann.annotationColor || "#ffd400",
      text: ann.annotationText || "", comment: ann.annotationComment || "" };
  }

  // Rebuild from current Zotero objects. Preserve portable imports without a local
  // counterpart, but never resurrect a removed native annotation or a plugin mark.
  function reconcile(fw, att, pages, previous = fw) {
    const rows = nodes(fw);
    const highlights = new Map();
    if (previous?.attachmentKey === att.key) {
      for (const n of nodes(previous)) {
        for (const h of n.userHighlights || []) {
          if (h.key && !h.itemId && !h.native) highlights.set(h.key, h);
        }
      }
    }
    for (const ann of att.getAnnotations(true)) {
      highlights.delete(ann.key);
      if (ann.deleted || isOwned(ann, att)) continue;
      const h = native(ann);
      if (h) highlights.set(h.key, { ...h, native: true });
    }
    const grouped = new Map(rows.map(n => [n, []]));
    for (const h of highlights.values()) {
      const node = owner(rows, h, pages);
      if (node) grouped.get(node).push(h);
    }
    let changed = false;
    for (const [n, list] of grouped) {
      list.sort((a,b) => a.pageIndex - b.pageIndex || (a.offset || 0) - (b.offset || 0) ||
        a.key.localeCompare(b.key));
      if (JSON.stringify(n.userHighlights || []) === JSON.stringify(list)) continue;
      changed = true;
      if (list.length) n.userHighlights = list;
      else delete n.userHighlights;
    }
    return changed;
  }

  // Only exact, unambiguous anchor matches may inherit an explicit reader decision.
  function carryEdits(previous, fw) {
    if (!previous || previous.attachmentKey !== fw.attachmentKey) return;
    const anchor = n => n.page + "/" + norm(n.quotes?.[0]?.text || "");
    const old = nodes(previous), fresh = nodes(fw);
    for (const n of old) {
      if (!n.userNote && typeof n.starred !== "boolean") continue;
      const key = anchor(n);
      const targets = fresh.filter(t => anchor(t) === key);
      if (!n.quotes?.[0]?.text || targets.length !== 1 || old.filter(t => anchor(t) === key).length !== 1) continue;
      if (n.userNote) targets[0].userNote = n.userNote;
      if (typeof n.starred === "boolean") targets[0].starred = n.starred;
    }
  }
  return { owner, pageIndex, reconcile, carryEdits };
})();
if (typeof module !== "undefined") module.exports = AnnotationLinks;
