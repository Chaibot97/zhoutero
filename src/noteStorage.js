/**
 * Note-based storage for Zhutero frameworks.
 *
 * Each parent item gets a single child note that holds its framework.
 * The note contains both:
 *   - human-readable HTML rendering of the tree
 *   - a hidden <div data-zhutero-framework> element holding the JSON
 *     source of truth
 *
 * The note is "zhutero-managed": users should not edit it directly. Any
 * manual edits are overwritten on the next save.
 */

/* globals Zotero */

const FRAMEWORK_MARKER_ATTR = "data-zhutero-framework";

/**
 * Resolve to the parent regular item for any given input item.
 * - Regular item → itself
 * - PDF/EPUB attachment → its parent
 * - Note → its parent
 */
function getParentItem(item) {
  if (!item) return null;
  if (item.isAttachment() || item.isNote()) {
    if (item.parentItemID) return Zotero.Items.get(item.parentItemID);
    return null;
  }
  return item;
}

/**
 * Find the existing Zhutero-managed note for an item, if any.
 * Returns the Zotero.Item (note) or null.
 */
function findFrameworkNote(item) {
  const parent = getParentItem(item);
  if (!parent) return null;
  const noteIDs = parent.getNotes();
  for (const nid of noteIDs) {
    const note = Zotero.Items.get(nid);
    const html = note.getNote() || "";
    if (/<div\b[^>]*\sdata-zhutero-framework\s*=\s*['"]1['"][^>]*>/i.test(html)) return note;
  }
  return null;
}

/**
 * Extract the framework JSON object from a note's HTML.
 * Returns null if not a Zhutero note or JSON malformed.
 */
function parseFrameworkFromNoteHTML(html) {
  if (!html || !html.includes(FRAMEWORK_MARKER_ATTR)) return null;

  // Match: <div data-zhutero-framework="1" ...>JSON</div>
  // Permissive about attribute order/whitespace. The note may have been
  // round-tripped through Zotero's note editor or Better Notes, which can
  // tweak quotes, attribute order, and whitespace.
  const re = /<div\b[^>]*data-zhutero-framework[^>]*>([\s\S]*?)<\/div>/i;
  const m = html.match(re);
  if (!m) {
    Zotero.debug(`[Zhutero/Note] Marker present but regex didn't match (len=${html.length})`);
    return null;
  }

  let inner = (m[1] || "").trim();
  // Decode common HTML entities back to their chars. Use a single sweep
  // (numeric entity support too: &#34; &#x22; etc.) — order matters: &amp;
  // last so we don't double-decode entities that contained literal &.
  inner = inner
    .replace(/&quot;/g, '"')
    .replace(/&#0*34;/g, '"')
    .replace(/&#x0*22;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&#0*60;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#0*62;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");

  // Sanity: a real framework JSON starts with { and ends with }. If not,
  // the note has probably been mangled by some external editor — bail
  // quietly with a diagnostic instead of feeding garbage to JSON.parse
  // (which would throw a raw SyntaxError visible in Browser Console).
  if (inner[0] !== "{" || inner[inner.length - 1] !== "}") {
    Zotero.debug(
      `[Zhutero/Note] Hidden block doesn't look like JSON ` +
      `(starts="${inner.slice(0, 20)}" ends="${inner.slice(-20)}" len=${inner.length})`
    );
    return null;
  }

  try {
    return JSON.parse(inner);
  } catch (e) {
    // Last-resort log — include a snippet so we can diagnose. Use debug
    // (not log warning) so the surrounding SyntaxError doesn't leak.
    Zotero.debug(
      `[Zhutero/Note] JSON.parse failed: ${e.message}\n` +
      `  prefix: ${inner.slice(0, 80)}\n` +
      `  near col 10: ${inner.slice(0, 30)}\n` +
      `  suffix: ${inner.slice(-80)}`
    );
    return null;
  }
}

/**
 * Load framework JSON for a given item by reading its child note.
 * Returns null if no framework note exists.
 */
function loadFrameworkFromNote(item) {
  const note = findFrameworkNote(item);
  if (!note) return null;
  return parseFrameworkFromNoteHTML(note.getNote());
}

function escHTML(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Keep human-readable notes and the hidden payload inside the same schema wrapper.
 */
function renderFrameworkHTML(framework, hidden) {
  const parts = [];
  parts.push(`<div data-schema-version="9">`);
  // The first heading gives each managed note a distinct title in Zotero.
  const titleText = framework.title || "论文导读";
  parts.push(`<h1>[Zhoutero] ${escHTML(titleText)}</h1>`);
  parts.push(
    `<p style="background:#fef3c7;padding:8px 12px;border-left:3px solid #f59e0b;color:#78350f;font-size:12px;border-radius:3px;">` +
    `<strong>Zhoutero · 论文导读</strong>　请在导读侧栏编辑笔记。直接编辑这里的内容会在下次保存时被覆盖。` +
    `</p>`
  );
  if (framework.thesis) parts.push(`<p><em>${escHTML(framework.thesis)}</em></p>`);

  function nodeHTML(node, depth) {
    const tag = depth === 0 ? "h2" : depth === 1 ? "h3" : depth === 2 ? "h4" : "h5";
    const lines = [];
    const star = (node.starred ?? node.core) ? "★ " : "";
    const pageStr = node.page != null ? ` <span style="color:#6b7280;font-weight:normal;">${star}(p.${escHTML(node.page)})</span>` : "";
    lines.push(`<${tag}>${escHTML(node.label || "")}${pageStr}</${tag}>`);
    if (node.summary) lines.push(`<p>${escHTML(node.summary)}</p>`);
    if (node.quotes?.length) {
      for (const q of node.quotes) {
        if (q?.text) lines.push(`<blockquote>${escHTML(q.text)}</blockquote>`);
      }
    }
    if (node.userHighlights?.length) {
      lines.push(`<ul style="list-style:none;padding-left:0;">`);
      for (const h of node.userHighlights) {
        const color = h.color || "#ffd400";
        const txt = h.text ? escHTML(h.text) : "";
        const com = h.comment ? `<br><strong>${escHTML(h.comment)}</strong>` : "";
        lines.push(
          `<li style="border-left:3px solid ${escHTML(color)};padding:4px 8px;margin:4px 0;background:#f9fafb;">` +
          `<em>${txt}</em>${com}` +
          `</li>`
        );
      }
      lines.push(`</ul>`);
    }
    if (node.userNote) {
      lines.push(`<p style="background:#eff6ff;padding:6px 10px;border-left:3px solid #3b82f6;">📝 ${escHTML(node.userNote)}</p>`);
    }
    if (node.children?.length) {
      for (const child of node.children) lines.push(nodeHTML(child, depth + 1));
    }
    return lines.join("\n");
  }

  if (framework.children?.length) {
    for (const child of framework.children) parts.push(nodeHTML(child, 0));
  }

  parts.push(hidden, "</div>");
  return parts.join("\n");
}

/**
 * Save framework to the parent item's Zhutero note. Creates the note if
 * it doesn't exist; otherwise overwrites its content.
 */
function frameworkHTML(framework) {

  // Hidden JSON block — escape to avoid breaking the HTML
  const jsonStr = JSON.stringify(framework);
  const hidden =
    `<div ${FRAMEWORK_MARKER_ATTR}="1" style="display:none;font-family:monospace;font-size:9px;color:#9ca3af;">` +
    escHTML(jsonStr) +
    `</div>`;

  // Keep the machine-readable data within Zotero's single schema wrapper.
  return renderFrameworkHTML(framework, hidden);
}

// Never rebuild an edited free-form note in the background.
function managedHTML(html, fw) {
  const content = frameworkHTML(fw);
  return html === content || html === '<div class="zotero-note znv1">' + content + '</div>';
}

async function saveFrameworkToNote(item, framework) {
  const parent = getParentItem(item);
  if (!parent) throw new Error("Cannot save framework: no parent item");
  const fullHTML = frameworkHTML({ ...framework, updatedAt: new Date().toISOString() });

  let note = findFrameworkNote(item);
  if (note) {
    note.setNote(fullHTML);
    await note.saveTx();
    Zotero.debug(`[Zhutero/Note] Updated existing note ${note.key}`);
  } else {
    note = new Zotero.Item("note");
    note.parentID = parent.id;
    note.libraryID = parent.libraryID;
    note.setNote(fullHTML);
    await note.saveTx();
    Zotero.debug(`[Zhutero/Note] Created new note ${note.key}`);
  }
  return note;
}

/**
 * Add a user highlight to a framework.
 *
 * If `hint` is provided (typical for EPUB), it's the result of mapping
 * the highlight's CFI to a chapter (and possibly subsection) in the
 * framework: { chapterPage, subIndex }. Use that directly.
 *
 * For PDFs use the same physical-page and quotation matching as bulk reconciliation.
 * Mutates and returns the framework.
 */
function attachHighlightToFramework(framework, highlight, hint) {
  if (!framework?.children?.length) return framework;

  let owner = null;

  if (hint?.chapterPage != null) {
    const chapter = framework.children.find(c => c.page === hint.chapterPage);
    if (chapter) {
      owner = chapter;
      if (hint.subIndex && chapter.children?.[hint.subIndex - 1]) {
        owner = chapter.children[hint.subIndex - 1];
      }
    }
  }

  if (!owner) {
    const links = typeof module !== "undefined" ? require("./annotationLinks") : AnnotationLinks;
    const flatten = typeof module !== "undefined" ? require("./outline").outlineNodes : outlineNodes;
    owner = links.owner(flatten(framework), highlight);
  }
  if (!owner) return framework;
  removeHighlightFromFramework(framework, highlight.key);
  if (!owner.userHighlights) owner.userHighlights = [];
  owner.userHighlights.push(highlight);
  return framework;
}

/**
 * Remove a user highlight by key from anywhere in the framework.
 * Returns true if removed.
 */
function removeHighlightFromFramework(framework, key) {
  if (!framework?.children?.length || !key) return false;
  let removed = false;
  function walk(node) {
    if (node.userHighlights?.length) {
      const before = node.userHighlights.length;
      node.userHighlights = node.userHighlights.filter(h => h.key !== key);
      if (node.userHighlights.length < before) removed = true;
    }
    if (node.children) for (const c of node.children) walk(c);
  }
  for (const c of framework.children) walk(c);
  return removed;
}

if (typeof module !== "undefined") {
  module.exports = {
    findFrameworkNote, loadFrameworkFromNote, saveFrameworkToNote,
    attachHighlightToFramework, managedHTML, frameworkHTML,
    removeHighlightFromFramework, parseFrameworkFromNoteHTML,
  };
}
