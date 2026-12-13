/* globals Zotero, quotePosition */
function currentReader() {
  const tabID = Zotero.getMainWindow()?.Zotero_Tabs?.selectedID;
  return tabID ? Zotero.Reader.getByTabID(tabID) : null;
}

function outlineAttachment(item, framework = null) {
  const items = item.isAttachment() ? [item] : item.getAttachments().map(id => Zotero.Items.get(id));
  const files = items.filter(a => a?.isPDFAttachment() || a?.isEPUBAttachment());
  if (framework?.attachmentKey) {
    const saved = files.find(a => a.key === framework.attachmentKey);
    if (saved) return saved;
    throw new Error("导读对应的附件已变更，请在正确的 PDF 中重新导入。");
  }
  const active = files.find(a => a.id === currentReader()?.itemID);
  if (active) return active;
  const pdfs = files.filter(a => a.isPDFAttachment());
  if (pdfs.length === 1) return pdfs[0];
  if (files.length === 1) return files[0];
  throw new Error(files.length ? "有多个附件，请先打开目标 PDF。" : "条目没有可阅读的附件。");
}

async function readerFor(attachment) {
  let reader = currentReader();
  if (reader?.itemID !== attachment.id) reader = await Zotero.Reader.open(attachment.id);
  // Zotero can restore a suspended tab asynchronously and return undefined.
  for (let n = 0; !reader && n < 40; n++) {
    await Zotero.Promise.delay(100);
    const active = currentReader();
    if (active?.itemID === attachment.id) reader = active;
  }
  if (!reader || reader.itemID !== attachment.id) throw new Error("无法打开目标附件。");
  await reader._initPromise;
  return reader;
}

async function readerPDF(reader) {
  // Zotero 10 exposes its PDF.js document through the inner viewer.
  for (let i = 0; i < 40; i++) {
    const internal = reader._internalReader || reader._iframeWindow?.wrappedJSObject?._reader;
    const view = internal?._primaryView || internal?._lastView;
    const frame = view?._iframeWindow;
    const app = frame?.wrappedJSObject?.PDFViewerApplication || frame?.PDFViewerApplication;
    if (app?.pdfDocument) return app.pdfDocument;
    await Zotero.Promise.delay(75);
  }
  return null;
}

async function locateQuote(pdf, node) {
  if (!pdf || !node.quotes?.[0]?.text) return null;
  const pageIndex = node.page - 1;
  // PDF.js posts this request to a worker. Build it in the viewer compartment.
  const data = await pdf.getPageData(Components.utils.cloneInto({ pageIndex }, pdf));
  return quotePosition(data?.chars, pageIndex, node.quotes[0].text);
}

function ownedHighlight(ann, attachment) {
  return ann.annotationType === "highlight" && ann.parentItemID === attachment.id &&
    ann.annotationComment?.startsWith("[Zhoutero:" + attachment.key + ":" + ann.key + "] ");
}

async function removeZhuteroAnnotations(attachment) {
  const ours = attachment.getAnnotations().filter(a => ownedHighlight(a, attachment));
  if (ours.length) await Zotero.Items.trashTx(ours.map(a => a.id));
  // Zotero 10 removes overlays on delete, but not on trash. Also reconcile
  // annotations trashed by previous versions while the same PDF is still open.
  const keys = attachment.getAnnotations(true)
    .filter(a => a.deleted && ownedHighlight(a, attachment)).map(a => a.key);
  if (keys.length) {
    for (const reader of Zotero.Reader._readers.slice()) {
      if (reader.itemID !== attachment.id || !reader._internalReader) continue;
      await reader.unsetAnnotations(keys);
    }
  }
  return ours.length;
}

// Explicit opt-in only. Never draw a synthetic rectangle on a failed match.
async function createAnnotationsForFramework(framework, attachment) {
  const reader = await readerFor(attachment);
  const pdf = await readerPDF(reader);
  if (!pdf) throw new Error("阅读器未就绪，请稍后重试。");
  const existing = new Set(attachment.getAnnotations().filter(a => ownedHighlight(a, attachment))
    .map(a => JSON.parse(a.annotationPosition).pageIndex + ":" + a.annotationText));
  const tasks = [];
  let skipped = 0;
  async function collect(nodes) {
    for (const node of nodes) {
      const position = await locateQuote(pdf, node);
      if (!position) skipped++;
      else {
        const text = node.quotes[0].text;
        const key = position.pageIndex + ":" + text;
        if (!existing.has(key)) {
          existing.add(key);
          tasks.push({ node, position, text });
        }
      }
      await collect(node.children || []);
    }
  }
  await collect(framework.children);
  await Zotero.DB.executeTransaction(async () => {
    for (const { node, position, text } of tasks) {
      const ann = new Zotero.Item("annotation");
      ann.libraryID = attachment.libraryID;
      ann.key = Zotero.Utilities.generateObjectKey();
      await ann.loadPrimaryData();
      ann.parentID = attachment.id;
      ann.annotationType = "highlight";
      ann.annotationColor = "#aaaaaa";
      ann.annotationText = text;
      ann.annotationComment = "[Zhoutero:" + attachment.key + ":" + ann.key + "] " + node.label;
      ann.annotationPosition = JSON.stringify(position);
      ann.annotationSortIndex = String(position.pageIndex).padStart(5, "0") + "|000000|00000";
      await ann.save();
    }
  });
  return { created: tasks.length, skipped };
}

if (typeof module !== "undefined") module.exports = { ownedHighlight, outlineAttachment };
