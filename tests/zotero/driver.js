// Test-only extension. Never bundled with the reader.
function install() {}
function uninstall() {}
function shutdown() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}
function startup() {
  Zotero.uiReadyPromise.then(run).catch(e => Zotero.logError(e));
}

async function run() {
  const dir = PathUtils.profileDir;
  const config = await IOUtils.readJSON(PathUtils.join(dir, "test.json"));
  if (Zotero.DataDirectory.dir !== config.data ||
      !PathUtils.filename(PathUtils.parent(dir)).startsWith("zhoutero-test-")) return;
  const result = { ok: false, version: Zotero.version };
  try {
    await Zotero.Promise.delay(600);
    const options = Zotero.ItemPaneManager.customSectionData.options;
    result.sections = options.map(p => p.paneID);
    const pane = options.find(p => p.pluginID === "zhoutero@local.mentat");
    if (!pane) throw new Error("Zhoutero did not register its sidebar");
    result.papers = [];
    for (const pdf of config.fixtures) {
      const report = { pdf: PathUtils.filename(pdf), clicks: [] };
      result.papers.push(report);
      await exercise(pdf, pane, report, config.testDialog, config.live, config.scenarios, config.restore);
    }
    // Let Zotero finish saving the closing readers before quitting the application.
    for (const reader of [...Zotero.Reader._readers]) reader.close();
    await waitFor(() => Zotero.Reader._readers.length === 0, "Unclosed reader tabs");
    await Zotero.Promise.delay(900);
    await Zotero.DB.waitForTransaction();
    result.ok = true;
  } catch (e) {
    result.error = String(e);
    result.stack = e.stack;
  } finally {
    await IOUtils.writeJSON(PathUtils.join(dir, "result.json"), result);
    await Zotero.Promise.delay(600);
    Services.startup.quit(Components.interfaces.nsIAppStartup.eAttemptQuit);
  }
}

async function waitFor(get, message, limit = 6000) {
  const end = Date.now() + limit;
  do {
    const value = await get();
    if (value) return value;
    await Zotero.Promise.delay(60);
  } while (Date.now() < end);
  throw new Error(typeof message === "function" ? message() : message);
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function exercise(pdf, pane, report, testDialog, live, scenarios, restore) {
  const win = Zotero.getMainWindow();
  const doc = win.document;
  const raw = live || scenarios ? null : await IOUtils.readUTF8(pdf.replace(/\.pdf$/i, ".zhutero.json"));
  let fw = live || scenarios ? { title: report.pdf } : JSON.parse(raw);
  let att, item;
  if (restore) {
    const id = await IOUtils.readJSON(PathUtils.join(PathUtils.profileDir, "restore-id.json"));
    att = await Zotero.Items.getAsync(id);
    item = await Zotero.Items.getAsync(att.parentItemID);
  } else {
    item = new Zotero.Item("journalArticle");
    item.setField("title", fw.title);
    await item.saveTx();
    att = await Zotero.Attachments.importFromFile({ file: pdf, parentItemID: item.id });
  }
  if (testDialog) Services.prefs.setStringPref("extensions.zhoutero.sidebar", "left");
  const reader = await Zotero.Reader.open(att.id);
  await reader._initPromise;
  win.ZoteroContextPane.collapsed = false;
  win.ZoteroContextPane.mode = "item";
  const view = reader._internalReader._primaryView;
  const app = await waitFor(() => view?._iframeWindow?.PDFViewerApplication?.pdfDocument &&
    view._iframeWindow.PDFViewerApplication, "PDF.js did not load");
  const section = await waitFor(() => Array.from(doc.querySelectorAll("item-pane-custom-section"))
    .find(el => el.paneID === pane.paneID && [item.id, att.id].includes(el.item?.id) && el.tabType === "reader"),
    () => "No sidebar: " + JSON.stringify(Array.from(doc.querySelectorAll("item-pane-custom-section"))
      .map(el => [el.paneID, el.item?.id, el.tabType, el.hidden])));
  if (testDialog) {
    await waitFor(() => section.hidden, "Initial left-only mode unexpectedly enabled the right panel");
    const rdoc = reader._iframeWindow.document;
    if (!rdoc.querySelector("#sidebarContainer")) rdoc.getElementById("sidebarToggle").click();
    const tab = await waitFor(() => rdoc.getElementById("zhoutero-tab"), "Initial left tab missing");
    tab.click();
    const panel = await waitFor(() => rdoc.querySelector("#zhoutero-left .zt-container"), "Initial left-only panel missing");
    panel.querySelector('[data-action="more"]').click();
    const both = panel.querySelector('[data-sidebar-mode="both"]');
    check(both.getClientRects().length, "Mode switch inaccessible without outline");
    both.click();
    await waitFor(() => !section.hidden, "Unable to restore right section after hidden start");
    rdoc.getElementById("viewAnnotations").click();
    report.leftOnlyAtOpen = true;
  }
  section.querySelector("collapsible-section").open = true;
  section.render();
  const find = q => section.querySelector(q);
  const button = name => find('[data-action="' + name + '"]');
  const status = () => find(".zt-status")?.textContent || section.textContent.slice(0, 240);
  await waitFor(() => button("paste"), () => "Sidebar failed: " + [section.hidden, section.skipRender, section.initialized, section.innerHTML.slice(0, 700), status()]);
  check(!button("paste").disabled, "Paste disabled in editable profile");
  const paste = async text => {
    button("paste").click();
    find(".zt-action-bar textarea").value = text;
    button("apply").click();
  };
  if (scenarios) {
    const mode = PathUtils.join(PathUtils.profileDir, "scenario.txt");
    Services.prefs.setStringPref("extensions.zhoutero.codexPath", PathUtils.join(PathUtils.profileDir, "test-codex"));
    async function start(name) {
      await IOUtils.writeUTF8(mode, name);
      check(!button("codex").disabled, "Button not reenabled after " + name);
      if (button("tools")?.getAttribute("aria-expanded") === "false") button("tools").click();
      button("codex").click();
      if (item.getNotes().length) {
        check(button("confirm-generate") && job() !== "running", "Regeneration started without confirmation");
        button("confirm-generate").click();
      }
    }
    const job = () => find(".zt-status")?.dataset.job;
    const done = async state => {
      await waitFor(() => job() === state, () => "Expected " + state + ", actual " + job() + " " + status());
    };
    if (restore) {
      check(Services.prefs.getStringPref("extensions.zhoutero.sidebar") === "right", "Sidebar preference lost");
      check(!section.hidden && button("left")?.hidden, "Right-only controls incorrect after restart");
      const document = reader._iframeWindow.document;
      if (!document.getElementById("sidebarContainer")) document.getElementById("sidebarToggle").click();
      await waitFor(() => document.getElementById("sidebarContainer"), "Sidebar did not mount on restart");
      check(!document.getElementById("zhoutero-tab"), "Left tab returned on restart");
      report.rightOnlyAfterRestart = true;
      await done("conflict");
      check(status().includes("已恢复本机暂存"), "Missing restored preview");
      const original = Zotero.Items.get(item.getNotes()[0]);
      check(original.getNote().includes("示例导读"), "Restart replaced the current note");
      button("replace-codex").click();
      await done("complete");
      check(original.getNote().includes("替换后导读") && original.getNote().includes("正在编辑中的笔记"),
        "Restored draft could not be saved");
      report.recoveredAfterRestart = true;
      return;
    }
    check(button("more")?.getAttribute("aria-expanded") === "false", "Manual controls must be collapsed");
    await start("cancel");
    await waitFor(() => IOUtils.exists(PathUtils.join(PathUtils.profileDir, "started")), "CLI did not start");
    await waitFor(() => status().includes("分析"), () => "Generation did not start: " + status());
    check(button("codex").disabled && !button("cancel-codex").hidden, "No active task controls");
    button("cancel-codex").click();
    await done("stopped");
    check(item.getNotes().length === 0, "Cancelled task wrote a note");
    report.cancelled = true;
    await start("account");
    await done("error");
    check(status().includes("ChatGPT") && item.getNotes().length === 0, "Unexpected account accepted");
    report.accountGuard = true;
    await start("success");
    await done("complete");
    const note = Zotero.Items.get(item.getNotes()[0]);
    const initial = note.getNote();
    check(find(".zt-star")?.textContent === "★", "Codex core flag not shown");
    report.codexCore = true;
    check(!find(".zt-action-bar").getClientRects().length, "Toolbar still visible after generation");
    button("tools").click();
    button("codex").click();
    check(button("cancel-generate") && job() !== "running", "Missing second confirmation");
    button("cancel-generate").click();
    check(!button("confirm-generate") && note.getNote() === initial, "Cancel changed note");
    report.confirmedBeforeRun = true;
    check(initial.includes("示例导读") && item.getNotes().length === 1, "No initial outline");
    await start("badAnchor");
    await done("error");
    check(status().includes("原文编号") && note.getNote() === initial, "Bad evidence replaced note");
    await start("badSupport");
    await done("error");
    check(status().includes("补充证据") && note.getNote() === initial, "Invalid support replaced note");
    report.badEvidenceBlocked = true;
    report.badSupportBlocked = true;
    await start("failed");
    await done("error");
    check(status().includes("受限") && note.getNote() === initial, "CLI failure replaced note");
    report.failureProtected = true;
    await start("replacement");
    await done("preview");
    check(note.getNote() === initial, "Preview overwrote note");
    button("keep-codex").click();
    await waitFor(() => note.getNote() === initial && !button("codex").disabled, "Keep failed");
    report.kept = true;
    const path = PathUtils.join(PathUtils.profileDir, "zhoutero-pending-" + item.libraryID + "-" + item.key + ".json");
    await start("replacement");
    await waitFor(() => status().includes("正在分析"), "CLI did not start");
    const h = new Zotero.Item("annotation");
    h.libraryID = att.libraryID;
    h.parentID = att.id;
    h.annotationType = "highlight";
    h.annotationColor = "#ffd400";
    h.annotationText = "Does a second reading help recall?";
    h.annotationComment = "during generation";
    h.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[44, 501, 413, 535]] });
    h.annotationSortIndex = "00000|000000|00125";
    await h.saveTx();
    await waitFor(() => note.getNote().includes("during generation"), "No linked annotation while generating");
    await done("preview");
    check(await IOUtils.exists(path), "No cached generated outline");
    h.annotationComment = "updated during preview";
    await h.saveTx();
    await waitFor(() => note.getNote().includes("updated during preview"), "Preview annotation not updated");
    button("replace-codex").click();
    await done("complete");
    check(note.getNote().includes("替换后导读") && item.getNotes().length === 1, "Wrong replacement");
    check(note.getNote().includes("updated during preview") && !note.getNote().includes("during generation") &&
      att.getAnnotations().length === 1 && !await IOUtils.exists(path), "Failed merge or cache cleanup");
    report.replaced = report.annotationMerge = true;
    await start("success");
    await done("preview");
    find(".zt-tree-action").click();
    find(".zt-note-editor textarea").value = "正在编辑中的笔记";
    find(".zt-note-actions button").click();
    await waitFor(() => find(".zt-note-indicator")?.title === "正在编辑中的笔记", "Concurrent edit did not save");
    button("replace-codex").click();
    await done("conflict");
    check(status().includes("已保留") && note.getNote().includes("正在编辑中的笔记") &&
      note.getNote().includes("替换后导读") && button("export-codex") && await IOUtils.exists(path),
      "A stale result replaced the latest note or was lost");
    report.newerEditProtected = true;
    const cached = await IOUtils.readJSON(path);
    check(cached.framework.title.includes("示例导读") && !JSON.stringify(cached).includes("updated during preview"), "Invalid cached draft");
    await IOUtils.writeUTF8(mode, "failed");
    await Zotero.Items.trashTx([h.id]);
    await waitFor(() => !note.getNote().includes("updated during preview"), "Deleted highlight retained");
    button("replace-codex").click();
    await done("complete");
    check(note.getNote().includes("示例导读") && note.getNote().includes("正在编辑中的笔记") &&
      !note.getNote().includes("updated during preview") && !await IOUtils.exists(path), "Retry lost edits");
    report.reuseAfterConflict = true;
    await start("replacement");
    await done("preview");
    await IOUtils.writeUTF8(mode, "failed");
    find('[data-sidebar-mode="right"]').click();
    check(button("left").hidden, "Right-only mode left a shortcut behind");
    await IOUtils.writeJSON(PathUtils.join(PathUtils.profileDir, "restore-id.json"), att.id);
    return;
  }
  if (!live && button("more")) button("more").click();
  if (live) {
    check(button("codex") && !button("codex").disabled, "Missing Codex generation action");
    button("codex").click();
    await waitFor(() => find(".zt-tree-label") || find(".zt-status")?.dataset.job === "error",
      () => "Codex timed out: " + status(), 650000);
    check(find(".zt-tree-label"), "One-click generation failed: " + status());
    check(item.getNotes().length === 1, "Expected one note after generation");
    const html = Zotero.Items.get(item.getNotes()[0]).getNote();
    const noteDoc = new win.DOMParser().parseFromString(html, "text/html");
    fw = JSON.parse(noteDoc.querySelector("[data-zhutero-framework]").textContent);
    check(fw.attachmentKey === att.key && fw.sourceMD5 === await att.attachmentHash, "Wrong PDF identity");
    check(fw.title.includes(" | ") && fw.thesis.includes("\nEN: "), "Missing bilingual heading");
    report.generated = true;
  } else if (report.pdf === "sample.pdf") {
    await paste(JSON.stringify({ ...fw, sourceMD5: "0".repeat(32) }));
    await waitFor(() => status().includes("PDF 文件不匹配"), () => "Wrong document accepted: " + status());
    check(item.getNotes().length === 0 && att.getAnnotations().length === 0, "Wrong document had side effects");
    button("cancel").click();
    report.wrongPDFBlocked = true;
  }
  if (!live) await paste(raw);
  await waitFor(() => find(".zt-tree-label"), () => "Import failed: " + status());
  check(att.getAnnotations().length === 0, "Unexpected highlight on import");
  check(item.getNotes().length === 1, "Missing outline note");
  const rows = [];
  function flatten(nodes) {
    for (const n of nodes) { rows.push(n); flatten(n.children); }
  }
  flatten(fw.children);
  if (live) {
    check(rows.length > 0 && rows.every(n => n.label.includes(" | ") && n.summary.includes("\nEN: ")),
      "Missing bilingual node content");
    check(rows.length === section.querySelectorAll(".zt-tree-node").length, "Outline not rendered");
  }
  if (live || report.pdf !== "sample.pdf") {
    const textOnPage = new Map();
    const norm = s => s.normalize("NFKC").replace(/[\s\u00ad\u200b]/g, "").toLowerCase();
    const offsets = new Map();
    for (const n of rows) {
      if (!textOnPage.has(n.page)) {
        const data = await app.pdfDocument.getPageData(Components.utils.cloneInto({pageIndex:n.page - 1}, app.pdfDocument));
        textOnPage.set(n.page, data.chars.map(c => norm(c.u || c.c || "")).join(""));
      }
      const start = textOnPage.get(n.page).indexOf(norm(n.quotes[0].text));
      check(start >= 0, "Test quote not found " + n.id);
      offsets.set(n.id, start);
    }
    const order = () => Array.from(section.querySelectorAll(".zt-tree-node"), row => row.dataset.node).join(",");
    const expected = rows.slice().sort((a,b) => a.page - b.page || offsets.get(a.id) - offsets.get(b.id));
    button("order-source").click();
    await waitFor(() => find(".zt-tree").dataset.order === "source", () => "No source order " + find(".zt-order-status").textContent);
    check(order() === expected.map(n => n.id).join(",") && !find(".zt-unsorted"), "Wrong source sequence");
    report.sourceOrder = expected.map(n => [n.id, n.page, offsets.get(n.id)]);
    report.stars = section.querySelectorAll('.zt-star[aria-pressed="true"]').length;
    if (live) check(rows.every(n => typeof n.core === "boolean") && report.stars, "Missing generated core flag");
    button("order-semantic").click();
    check(order() === rows.map(n => n.id).join(","), "Restored a different tree");
  }
  for (const node of rows) {
    const el = Array.from(section.querySelectorAll(".zt-tree-node")).find(e => e.dataset.node === node.id);
    check(el, "Missing tree node " + node.id);
    const label = el.querySelector(".zt-tree-label");
    label.click();
    await waitFor(() => find(".zt-status")?.dataset.target === node.id, () => "Click failed: " + status());
    const mode = find(".zt-status").dataset.location;
    if (mode === "quote") {
      const pos = await waitFor(() => view._highlightedPosition,
        () => "Missing transient position " + node.id + " (visible page " + app.pdfViewer.currentPageNumber + ")");
      check(pos.pageIndex === node.page - 1 && pos.rects?.length,
        "Wrong PDF position " + node.id + " actual " + pos.pageIndex + " expected " + (node.page - 1));
      const data = await app.pdfDocument.getPageData(Components.utils.cloneInto({ pageIndex: pos.pageIndex }, app.pdfDocument));
      const selected = data.chars.filter(c => {
        const r = c.rect || c.inlineRect;
        if (!r) return false;
        const x = (r[0] + r[2]) / 2, y = (r[1] + r[3]) / 2;
        return pos.rects.some(b => b[0] <= x && x <= b[2] && b[1] <= y && y <= b[3]);
      }).map(c => c.u || c.c).join("");
      const norm = s => s.normalize("NFKC").replace(/[\s\u00ad\u200b]/g, "").toLowerCase();
      check(norm(selected).includes(norm(node.quotes[0].text)), "Wrong paragraph " + node.id);
    } else {
      await waitFor(() => app.pdfViewer.currentPageNumber === node.page, "Fallback opened wrong page");
    }
    report.clicks.push([node.id, node.page, mode]);
    // PDF.js clears transient positions after two seconds. Wait until that
    // has completed before the next click to avoid inspecting a stale overlay.
    await waitFor(() => !view._highlightedPosition, "Reader did not clear transient overlay", 4000);
  }
  report.imported = rows.length;
  report.exact = report.clicks.filter(c => c[2] === "quote").length;
  check(report.exact >= rows.length * .9, "Below paragraph target");
  if (live) {
    check(rows.length === report.exact, "A generated citation failed to locate");
    reader.close();
    await waitFor(() => !section.isConnected, "Old reader still open");
    const again = await Zotero.Reader.open(att.id);
    await again._initPromise;
    win.ZoteroContextPane.collapsed = false;
    const panel = await waitFor(() => Array.from(doc.querySelectorAll("item-pane-custom-section"))
      .find(e => e.paneID === pane.paneID && e.tabID === again.tabID), "Missing reopened sidebar");
    panel.open = true;
    panel.render();
    await waitFor(() => panel.querySelector(".zt-fw-title")?.textContent === fw.title, "Missing saved outline");
    panel.querySelector(".zt-tree-label").click();
    await waitFor(() => again._internalReader._primaryView._highlightedPosition?.pageIndex === rows[0].page - 1,
      "Cannot jump to a saved citation");
    report.reopened = true;
    return;
  }
  if (report.pdf !== "sample.pdf") return;

  const noteBefore = Zotero.Items.get(item.getNotes()[0]).getNote();
  check(button("tools")?.getAttribute("aria-expanded") === "false", "Tools not collapsed");
  button("lang-en").click();
  check(find(".zt-fw-title").textContent === "Rereading and recall" &&
    find(".zt-tree-summary").textContent.startsWith("The authors") &&
    !find(".zt-fw-thesis").textContent.includes("EN:"), "English mode failed");
  button("fold").click();
  check(!find(".zt-tree-summary").getClientRects().length && !find(".zt-tree-children").getClientRects().length, "Collapse failed");
  button("lang-zh").click();
  check(!find(".zt-tree-label").textContent.includes("|") && !find(".zt-tree-summary").textContent.includes("EN:") &&
    !find(".zt-tree-children").getClientRects().length, "Chinese mode reset tree");
  button("fold").click();
  check(find(".zt-tree-children").getClientRects().length && find(".zt-tree-summary").getClientRects().length, "Expand failed");
  button("lang-both").click();
  check(find(".zt-fw-title").textContent === fw.title && noteBefore === Zotero.Items.get(item.getNotes()[0]).getNote(), "Language changed source");
  report.languageAndFold = true;
  button("left").click();
  const rdoc = reader._iframeWindow.document;
  const left = await waitFor(() => rdoc.querySelector("#zhoutero-left .zt-tree-label")?.closest("#zhoutero-left"), () =>
    "No left pane: " + status() + " " + !!rdoc.querySelector("#sidebarContainer"));
  const leftButton = action => left.querySelector('[data-action="' + action + '"]');
  const geometry = () => {
    const dims = el => [el.clientWidth, el.clientHeight, el.scrollWidth, el.scrollHeight,
      rdoc.defaultView.getComputedStyle(el).position];
    return {
      css: !!rdoc.getElementById("zhoutero-style")?.sheet,
      left: dims(left), parent: dims(left.parentElement),
      reading: dims(left.querySelector(".zt-reading-bar")), content: dims(left.querySelector(".zt-content")),
      native: dims(rdoc.querySelector(".sidebar-toolbar")),
    };
  };
  await waitFor(() => {
    const g = geometry();
    return g.css && g.left[1] > 100 && Math.abs(g.left[1] - g.parent[1]) <= 2 &&
      g.content[1] > 60 && g.content[1] < g.left[1] && g.reading[2] <= g.reading[0]+1;
  }, () => "Left sidebar geometry: " + JSON.stringify(geometry()));
  report.leftLayout = geometry();
  leftButton("lang-zh").click();
  check(find(".zt-fw-title").textContent === "重读与记忆", "Sidebars out of sync");
  leftButton("lang-both").click();
  left.querySelector(".zt-tree-label").click();
  await waitFor(() => left.querySelector(".zt-status")?.dataset.location === "quote", "Left navigation failed");
  await waitFor(() => app.pdfViewer.currentPageNumber === 1 && !view._highlightedPosition &&
    Number(att.getAttachmentLastPageIndex()) === 0, "Left jump did not settle");
  rdoc.getElementById("viewAnnotations").click();
  await waitFor(() => !left.getClientRects().length && rdoc.getElementById("annotationsView").getClientRects().length, "Native sidebar did not return");
  rdoc.getElementById("zhoutero-tab").click();
  await waitFor(() => left.getClientRects().length, "Missing left tab");
  rdoc.getElementById("sidebarToggle").click();
  await waitFor(() => !rdoc.getElementById("sidebarContainer"), "Native sidebar did not close");
  rdoc.getElementById("sidebarToggle").click();
  await waitFor(() => rdoc.querySelector("#zhoutero-left:not([hidden]) .zt-tree-label"), "Reopening lost the left panel");
  check(rdoc.querySelectorAll("#zhoutero-tab").length === 1, "Duplicate reader tab");
  report.nativeTabs = true;
  const tabIcon = rdoc.getElementById("zhoutero-tab");
  const icon = tabIcon.querySelector("svg");
  check(tabIcon.getAttribute("aria-label")?.includes("导读") && !tabIcon.textContent.trim() &&
    icon?.querySelectorAll("circle").length === 2 && icon.getBoundingClientRect().width === 20 &&
    tabIcon.getBoundingClientRect().width === 28, "Missing or incorrectly sized glasses logo");
  report.glassesLogo = true;
  const currentLeft = () => rdoc.getElementById("zhoutero-left");
  const setMode = (body, value) => body.querySelector('[data-sidebar-mode="' + value + '"]').click();
  const pref = "extensions.zhoutero.sidebar";
  currentLeft().querySelector('[data-action="tools"]').click();
  setMode(currentLeft(), "left");
  await waitFor(() => section.hidden && currentLeft().getClientRects().length, "Left-only mode left right section visible");
  check(Services.prefs.getStringPref(pref) === "left" && rdoc.getElementById("viewAnnotations"), "Left mode not saved");
  setMode(currentLeft(), "right");
  await waitFor(() => !section.hidden && !rdoc.getElementById("zhoutero-tab") && button("left").hidden &&
    !rdoc.getElementById("sidebarContainer").classList.contains("zt-reading"), "Right-only mode incomplete");
  check(rdoc.getElementById("viewAnnotations").getClientRects().length, "Native toolbar was hidden");
  button("tools").click();
  setMode(section, "left");
  await waitFor(() => section.hidden && currentLeft()?.getClientRects().length && rdoc.getElementById("zhoutero-tab"),
    "Right to left switch failed");
  Services.prefs.setStringPref(pref, "both");
  await waitFor(() => !section.hidden && !button("left").hidden && rdoc.querySelectorAll("#zhoutero-tab").length === 1,
    "Both-mode restoration failed");
  check(noteBefore === Zotero.Items.get(item.getNotes()[0]).getNote(), "Layout switching modified the note");
  if (button("tools").getAttribute("aria-expanded") === "true") button("tools").click();
  report.sidebarModes = true;
  const leftView = () => rdoc.getElementById("zhoutero-left");
  const mode = () => find(".zt-tree").dataset.order;
  const ids = () => Array.from(section.querySelectorAll(".zt-tree-node"), el => el.dataset.node).join(",");
  const star = () => find('[data-node="n1"] .zt-star');
  check(star().nextElementSibling.classList.contains("zt-tree-page"), "Star not before page");
  find(".zt-tree-action").click();
  find(".zt-note-editor textarea").value = "unsaved test";
  button("order-source").click();
  await waitFor(() => mode() === "source" && leftView().querySelector(".zt-tree")?.dataset.order === "source",
    () => "Source view not synced " + find(".zt-order-status")?.textContent);
  for (const panel of [section, leftView()]) {
    const progress = panel.querySelector(".zt-order-status");
    check(progress.textContent === "" && !progress.getClientRects().length,
      "Source check still visible after successful sorting: " + progress.textContent);
  }
  report.orderStatusHidden = true;
  check(ids() === "n1,n2,n3,n4" && section.querySelectorAll(".zt-tree > .zt-tree-node").length === 4,
    "Did not flatten the tree");
  check(!find(".zt-unsorted") && find(".zt-note-editor textarea").value === "unsaved test", "Source switch lost state");
  leftView().querySelector('[data-action="order-semantic"]').click();
  check(mode() === "semantic" && section.querySelectorAll(".zt-tree > .zt-tree-node").length === 2 &&
    find(".zt-note-editor textarea").value === "unsaved test" && Zotero.Items.get(item.getNotes()[0]).getNote() === noteBefore,
    "Semantic tree, editor, or note changed");
  find(".zt-note-actions button:last-child").click();
  report.orderSwitch = true;
  if (star().textContent === "★") {
    star().click();
    await waitFor(() => !star().disabled && star().textContent === "☆", "Could not clear recommendation");
  }
  star().click();
  await waitFor(() => !star().disabled && star().textContent === "★" &&
    leftView().querySelector('[data-node="n1"] .zt-star')?.textContent === "★", "Star did not sync");
  report.starSynced = true;
  button("tools").click();
  await waitFor(() => win.getComputedStyle(find(".zt-citation")).display === "none", "Citations must start hidden");
  button("quotes").click();
  check(find(".zt-citation")?.textContent.includes(fw.children[0].quotes[0].text) &&
    win.getComputedStyle(find(".zt-citation")).display !== "none", "Citation preview missing");
  button("quotes").click();
  for (const row of rows) {
    const node = section.querySelector('[data-node="' + row.id + '"] .zt-citation');
    check(row.quotes.every(q => node?.textContent.includes(q.text)), "Missing evidence for " + row.id);
  }
  report.citations = true;
  const noteText = "笔记 <example> & 中文";
  find(".zt-tree-action").click();
  find(".zt-note-editor textarea").value = noteText;
  find(".zt-note-actions button").click();
  await waitFor(() => find(".zt-note-indicator")?.title === noteText, "Note did not save");
  report.note = true;
  button("follow").click();
  await reader.navigate({ pageIndex: 0 });
  await waitFor(() => find('.zt-current')?.dataset.page === "1", "Outline did not follow page one");
  await reader.navigate({ pageIndex: 1 });
  await waitFor(() => find('.zt-current')?.dataset.page === "2", () => "Outline did not follow page two: " +
    JSON.stringify([app.pdfViewer.currentPageNumber, att.getAttachmentLastPageIndex(), button("follow")?.getAttribute("aria-pressed")]));
  button("follow").click();
  check(!find(".zt-current"), "Page following did not turn off");
  report.follow = true;
  const manual = new Zotero.Item("annotation");
  manual.libraryID = att.libraryID;
  manual.parentID = att.id;
  manual.annotationType = "highlight";
  manual.annotationColor = "#ffd400";
  manual.annotationText = "Does a second reading help recall?";
  manual.annotationComment = "Personal comment with [Zhutero] marker";
  manual.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[44, 501, 413, 535]] });
  manual.annotationSortIndex = "00000|000000|00125";
  await manual.saveTx();
  await waitFor(() => find(".zt-user-ann"), () => "Personal comment not attached: " + status());
  const second = new Zotero.Item("annotation");
  second.libraryID = att.libraryID;
  second.parentID = att.id;
  second.annotationType = "highlight";
  second.annotationColor = "#ffd400";
  second.annotationText = "Only the second group was allowed to revisit the text.";
  second.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[44, 401, 413, 435]] });
  second.annotationSortIndex = "00000|000120|00225";
  await second.saveTx();
  await waitFor(() => find('[data-node="n1"] > .zt-user-anns')?.textContent.includes("Does a second") &&
    find('[data-node="n2"] > .zt-user-anns')?.textContent.includes("Only the second"), "Same-page routing failed");
  report.samePageLinks = true;
  await Zotero.Items.trashTx([second.id]);
  await waitFor(() => !find('[data-node="n2"] > .zt-user-anns'), "Second personal highlight still linked");
  if (button("tools")?.getAttribute("aria-expanded") === "false") button("tools").click();
  button("highlight").click();
  await waitFor(() => button("highlight") && !button("highlight").disabled, "Creation did not finish");
  check(att.getAnnotations().length === rows.length + 1, "Highlight failed: " + status());
  button("highlight").click();
  await waitFor(() => !button("highlight").disabled, "Repeat creation did not finish");
  check(att.getAnnotations().length === rows.length + 1, "Duplicate annotations");
  const generatedKeys = att.getAnnotations().filter(a => a.key !== manual.key).map(a => a.key);
  const visibleGenerated = () => reader._internalReader._state.annotations.filter(a => generatedKeys.includes(a.id));
  await waitFor(() => visibleGenerated().length === rows.length, "Generated annotations did not render");
  button("clean").click();
  await waitFor(() => !button("clean").disabled, "Cleanup did not finish");
  const remaining = att.getAnnotations();
  check(remaining.length === 1 && remaining[0].key === manual.key &&
    remaining[0].annotationComment === "Personal comment with [Zhutero] marker", "Cleanup changed a personal highlight");
  await waitFor(() => !visibleGenerated().length, () => "Reader still shows " + visibleGenerated().length + " annotations");
  check(reader._internalReader._state.annotations.some(a => a.id === manual.key), "Personal overlay disappeared");
  button("clean").click();
  await waitFor(() => !button("clean").disabled, "Repeat cleanup did not finish");
  check(att.getAnnotations().length === 1 && !visibleGenerated().length, "Repeated cleanup changed personal data");
  report.clearedInReader = true;
  report.protected = true;
  const first = find(".zt-tree-label");
  first.click();
  await waitFor(() => view._highlightedPosition?.pageIndex === 0, "No jump after cleanup");
  report.jumpAfterCleaning = true;

  if (testDialog) {
    const backup = PathUtils.join(PathUtils.profileDir, "backup.json");
    button("export").click();
    await waitFor(() => button("export").textContent === "已导出", () => "Export failed: " + status());
    const exported = await IOUtils.readJSON(backup);
    check(exported.framework.children[0].starred === true, "Missing star in backup");
    check(exported.framework.title === fw.title, "Backup lost title");
    check(exported.framework.children[0].userNote === noteText, "Backup lost note");
    const tempOutline = JSON.parse(raw);
    tempOutline.title = "Temporary test outline";
    const [one, three] = tempOutline.children;
    const two = one.children.pop(), four = three.children.pop();
    three.quotes[0].text = "Missing text simulates different PDF extractors.";
    three.core = true;
    three.starred = false;
    four.children = [two, three, one];
    tempOutline.children = [four];
    const changed = JSON.stringify(tempOutline);
    await paste(changed);
    await waitFor(() => button("keep"), () => "Missing replace confirmation: " + status());
    button("keep").click();
    check(find(".zt-fw-title").textContent === fw.title, "Cancellation changed the outline");
    button("apply").click();
    await waitFor(() => button("replace"), "No replacement control");
    button("replace").click();
    await waitFor(() => find(".zt-fw-title")?.textContent === "Temporary test outline", () => "Replacement failed: " + status());
    check(ids() === "n4,n2,n3,n1", "Shuffled semantic order lost");
    button("order-source").click();
    await waitFor(() => mode() === "source", "Cannot switch shuffled outline");
    check(find(".zt-order-status").textContent.includes("1 个节点无法确定段落位置") &&
      find(".zt-order-status").getClientRects().length, "Missing unresolved paragraph warning");
    report.orderWarningVisible = true;
    check(ids() === "n1,n2,n4,n3" && find(".zt-unsorted")?.nextElementSibling.dataset.node === "n3",
      "Incorrect main-quote order or fallback: " + ids());
    check(find('[data-node="n3"] .zt-star').textContent === "☆", "Manual override not applied");
    button("order-semantic").click();
    check(ids() === "n4,n2,n3,n1", "Lost semantic parent/children");
    report.shuffledAndUnresolved = true;
    find('[data-node="n3"] .zt-tree-label').click();
    await waitFor(() => find(".zt-status")?.dataset.location === "page" && app.pdfViewer.currentPageNumber === 2,
      () => "Missing quote failed to fall back to page two: " + status());
    report.pageFallback = true;
    if (button("tools")?.getAttribute("aria-expanded") === "false") button("tools").click();
    button("import").click();
    await waitFor(() => button("replace"), () => "Restore did not ask: " + status());
    button("replace").click();
    await waitFor(() => find(".zt-fw-title")?.textContent === fw.title, () => "Restore failed: " + status());
    check(item.getNotes().length === 1 && att.getAnnotations().length === 1, "Restore had side effects");
    report.restored = true;
  }

  reader.close();
  await waitFor(() => !section.isConnected, "Old reader still open");
  const next = await Zotero.Reader.open(att.id);
  await next._initPromise;
  win.ZoteroContextPane.collapsed = false;
  const reopened = await waitFor(() => Array.from(doc.querySelectorAll("item-pane-custom-section"))
    .find(el => el.paneID === pane.paneID && el.tabType === "reader" && el.tabID === next.tabID), "No reopened panel");
  reopened.open = true;
  reopened.render();
  await waitFor(() => reopened.querySelector(".zt-fw-title")?.textContent === fw.title, "Note did not persist");
  check(reopened.querySelector(".zt-note-indicator")?.title === noteText, "Node note did not persist");
  check(reopened.querySelector('[data-node="n1"] .zt-star')?.textContent === "★", "Star lost after reopening");
  report.starPersisted = true;
  const nextDoc = next._iframeWindow.document;
  const sidebarToggle = await waitFor(() => nextDoc.getElementById("sidebarToggle"), "Missing native reader toolbar");
  if (!nextDoc.querySelector("#sidebarContainer")) sidebarToggle.click();
  const tab = await waitFor(() => nextDoc.getElementById("zhoutero-tab"), "Left tab missing on new reader");
  tab.click();
  await waitFor(() => nextDoc.querySelector("#zhoutero-left .zt-tree-label"), "No outline via native tab");
  reopened.querySelector(".zt-tree-label").click();
  await waitFor(() => next._internalReader._primaryView._highlightedPosition?.pageIndex === 0,
    () => "No jump after reopening: " + reopened.querySelector(".zt-status")?.textContent);
  report.reopened = true;
}
