/**
 * Zhoutero - Main plugin class for Zotero 10
 * Registers the outline, citations, notes and reading controls.
 */

/* globals Zotero, Components, Services, IOUtils, PathUtils, ChromeUtils */
/* globals chatCompletion, generateFramework, getItemFullText, parseLLMJson */
/* globals regenerateFailedChapters, countFailedChapters, snapshotUserData, applyUserData */
/* globals createAnnotationsForFramework, removeZhuteroAnnotations */
/* globals outlineNodes, orderBySource, coreSuggestions, OutlineSidebar, displayText, readOutline, outlineAttachment, readerFor, readerPDF, locateQuote, ownedHighlight */
/* globals findFrameworkNote, loadFrameworkFromNote, saveFrameworkToNote, attachHighlightToFramework, removeHighlightFromFramework */

class ZhuteroPlugin {
  constructor() {
    this.id = null;
    this.version = null;
    this.rootURI = null;
    this._panels = new Map();
    this._readerSections = new Map();
    this._sectionRefresh = new WeakMap();
    this._codexJobs = new Map();
    this._annotationJobs = new Set();
    this._orders = new Map();
    this._noteWrites = new Map();
    this._checkedReaders = new WeakSet();
    this._restoring = new Map();
    this._tabId = "zhoutero-outline";
    this._currentItemKey = null;
    this._framework = null;
    this._notes = [];
    this._showQuotes = false;
    this._followPage = false;
    this._userAnnotations = [];   // raw user annotations from PDF
    this._annotationsByNode = new Map(); // node.id -> annotations[]
    this._showAnnotations = true;
  }

  async init({ id, version, rootURI }) {
    this.id = id;
    this.version = version;
    this.rootURI = rootURI;

    await Zotero.initializationPromise;

    Zotero.PreferencePanes.register({
      pluginID: this.id,
      src: rootURI + "content/preferences.xhtml",
      scripts: [rootURI + "content/prefs.js"],
      label: "Zhoutero",
      defaultXUL: true,
    });

    this._styles = await Zotero.File.getContentsFromURLAsync("chrome://zhoutero/content/zhutero.css");
    this._logo = await Zotero.File.getContentsFromURLAsync("chrome://zhoutero/content/icon.svg");
    this._sidebar = new OutlineSidebar(this);
    await this._registerPane();
    this._registerAnnotationObserver();
    Zotero.log("[Zhutero] Plugin initialized v" + version);
  }

  _registerAnnotationObserver() {
    const self = this;
    const observer = {
      notify: async (event, type, ids) => {
        if (type === "file" && event === "pageChange") {
          for (const panel of self._panels.values()) {
            if (panel._followPage) panel._syncPage(ids);
          }
          return;
        }
        if (type !== "item") return;
        if (event !== "add" && event !== "modify" && event !== "trash" && event !== "delete") return;
        for (const rawId of ids) {
          const id = typeof rawId === "string" && rawId.includes("-") ? parseInt(rawId.split("-")[0], 10) : rawId;
          try {
            await self._handleAnnotationEvent(event, id);
          } catch (e) {
            Zotero.log(`[Zhutero/Obs] handler error: ${e.message}\n${e.stack || ""}`, "warning");
          }
        }
      },
    };
    this._observerID = Zotero.Notifier.registerObserver(observer, ["item", "file"], "zhoutero");
    Zotero.debug(`[Zhutero/Obs] Registered annotation observer ${this._observerID}`);
  }

  async _refreshPanelIfShowing(parentItem) {
    for (const [body, panel] of this._panels) {
      if (getParentItem(panel._panelItem)?.id === parentItem.id) {
        panel._renderPanel(body, panel._panelItem);
      }
    }
  }

  // Serialize read/modify/write across both sidebars, the notifier and Codex.
  async _writeNote(parent, update) {
    const pending = (this._noteWrites.get(parent.id) || Promise.resolve()).then(update, update);
    this._noteWrites.set(parent.id, pending);
    try { return await pending; }
    finally {
      if (this._noteWrites.get(parent.id) === pending) this._noteWrites.delete(parent.id);
    }
  }

  async _linkPages(att, fw) {
    const pages = new Map();
    const reader = Zotero.Reader._readers.find(r => r.itemID === att.id);
    if (!reader) return pages;
    const all = outlineNodes(fw);
    const counts = new Map();
    for (const n of all) counts.set(n.page, (counts.get(n.page) || 0) + 1);
    const needed = new Set();
    for (const a of att.getAnnotations()) {
      if (ownedHighlight(a, att)) continue;
      try {
        const page = JSON.parse(a.annotationPosition).pageIndex + 1;
        if (counts.get(page) > 1) needed.add(page);
        if (!counts.has(page)) {
          const nearest = [...counts.keys()].sort((a,b) => Math.abs(a-page) - Math.abs(b-page) || a-b)[0];
          if (counts.get(nearest) > 1) needed.add(nearest);
        }
      } catch {}
    }
    if (!needed.size) return pages;
    try {
      const pdf = await readerPDF(reader);
      if (!pdf) return pages;
      for (const page of needed) {
        const data = await pdf.getPageData(Components.utils.cloneInto({ pageIndex: page - 1 }, pdf));
        pages.set(page, AnnotationLinks.pageIndex(data.chars || []));
      }
    } catch (e) { Zotero.debug("[Zhoutero] Annotation page unavailable: " + e); }
    return pages;
  }

  async _syncPDF(parent, att) {
    const initial = loadFrameworkFromNote(parent);
    if (!initial || initial.attachmentKey !== att.key || !parent.isEditable()) return;
    const pages = await this._linkPages(att, initial);
    await this._writeNote(parent, async () => {
      const current = findFrameworkNote(parent);
      const fw = loadFrameworkFromNote(parent);
      if (!current || !fw || fw.attachmentKey !== att.key || !parent.isEditable() ||
          att.deleted || att.parentItemID !== parent.id || parent.deleted ||
          !managedHTML(current.getNote(), fw)) return;
      if (!AnnotationLinks.reconcile(fw, att, pages)) return;
      await saveFrameworkToNote(parent, fw);
      await this._refreshPanelIfShowing(parent);
    });
  }

  _repairLinks(item) {
    if (!this._editable || !this._readerPane || !this._framework?.attachmentKey || this._isEpub) return;
    const parent = getParentItem(item);
    const att = outlineAttachment(item, this._framework);
    const reader = Zotero.Reader._readers.find(r => r.itemID === att.id);
    if (!reader || this._checkedReaders.has(reader)) return;
    this._checkedReaders.add(reader);
    this._syncPDF(parent, att).catch(e => {
      this._checkedReaders.delete(reader);
      Zotero.logError(e);
    });
  }

  async _handleAnnotationEvent(event, itemID) {
    let item = Zotero.Items.get(itemID);

    // Trash events carry the owning attachment. Ignore unresolvable numeric IDs.
    if (!item) return;
    if (!item.isAnnotation?.()) return;

    // Resolve attachment + parent regular item
    const attachment = Zotero.Items.get(item.parentItemID);
    if (!attachment || ownedHighlight(item, attachment)) return;
    const parentItem = attachment.parentItemID ? Zotero.Items.get(attachment.parentItemID) : attachment;
    if (!parentItem) return;

    if (attachment.isPDFAttachment()) {
      // Do not block Zotero's notifier on a nested note save.
      this._syncPDF(parentItem, attachment).catch(e => Zotero.logError(e));
      return;
    }
    // Load existing framework from note (if any)
    const framework = loadFrameworkFromNote(parentItem);
    // Keep legacy Zhutero notes read-only during unrelated library activity.
    if (framework?.attachmentKey !== attachment.key) return;

    if (event === "trash" || event === "delete") {
      const removed = removeHighlightFromFramework(framework, item.key);
      if (removed) {
        await saveFrameworkToNote(parentItem, framework);
        Zotero.debug(`[Zhutero/Obs] Removed highlight ${item.key} (event=${event})`);
        await this._refreshPanelIfShowing(parentItem);
      } else {
        Zotero.debug(`[Zhutero/Obs] No highlight with key ${item.key} found in framework`);
      }
      return;
    }

    // For add/modify: parse position, attach to framework
    let pageIndex = 0, y = 0;
    let cfi = null;
    try {
      const pos = JSON.parse(item.annotationPosition || "{}");
      pageIndex = pos.pageIndex ?? 0;
      if (pos.rects?.length) y = pos.rects[0][1] ?? 0;
      // EPUB annotations: position is { type: "FragmentSelector", value: "epubcfi(...)" }
      if (typeof pos.value === "string" && pos.value.includes("epubcfi")) {
        cfi = pos.value;
      }
    } catch (e) { /* leave defaults */ }

    const highlight = {
      key: item.key,
      itemId: item.id,
      color: item.annotationColor || "#ffd400",
      text: item.annotationText || "",
      comment: item.annotationComment || "",
      type: item.annotationType || "highlight",
      pageIndex,
      y,
      cfi: cfi || undefined,
      createdAt: new Date().toISOString(),
    };

    // For EPUBs, derive a hint (chapter + subsection) from the CFI so the
    // highlight lands in the right node instead of always chapter[0].
    let hint = null;
    const isEpub = attachment.attachmentContentType === "application/epub+zip";
    if (isEpub && cfi) {
      hint = await this._cfiToFrameworkHint(attachment, cfi);
      Zotero.debug(`[Zhutero/Obs] EPUB CFI ${cfi} → hint=${JSON.stringify(hint)}`);
    }

    // Modify: replace existing entry
    if (event === "modify") removeHighlightFromFramework(framework, item.key);
    attachHighlightToFramework(framework, highlight, hint);

    await saveFrameworkToNote(parentItem, framework);
    Zotero.debug(`[Zhutero/Obs] ${event} highlight ${item.key} on item ${parentItem.key}`);
    await this._refreshPanelIfShowing(parentItem);
  }

  _syncSidebarMode() {
    const mode = this._sidebar.mode;
    for (const [body, section] of this._readerSections) {
      section.setEnabled(mode !== "left");
      if (mode !== "left" && !this._panels.has(body)) section.refresh?.();
    }
    for (const body of this._panels.keys()) {
      const shortcut = body.querySelector('[data-action="left"]');
      if (shortcut) shortcut.hidden = mode !== "both";
      for (const button of body.querySelectorAll("[data-sidebar-mode]")) {
        button.setAttribute("aria-pressed", String(button.dataset.sidebarMode === mode));
      }
    }
  }

  async _registerPane() {
    const registered = Zotero.ItemPaneManager.registerSection({
      paneID: this._tabId,
      pluginID: this.id,
      header: {
        l10nID: "zhoutero-tab-label",
        icon: "chrome://zhoutero/content/icon.svg",
      },
      sidenav: {
        l10nID: "zhoutero-tab-label",
        icon: "chrome://zhoutero/content/icon.svg",
      },
      onInit: ({ doc, body, refresh }) => {
        this._sectionRefresh.set(body, refresh);
        if (!doc.querySelector('link[href="zhoutero.ftl"]')) {
          const link = doc.createElement("link");
          link.rel = "localization";
          link.href = "zhoutero.ftl";
          (doc.head || doc.documentElement).appendChild(link);
        }
      },
      onItemChange: ({ body, item, tabType, setEnabled }) => {
        if (this._panels.get(body)?._panelItem?.id !== item?.id) this._panels.delete(body);
        this._readerSections.delete(body);
        if (tabType === "reader" && item && (item.isRegularItem() || item.isPDFAttachment())) {
          this._readerSections.set(body, { setEnabled, refresh: this._sectionRefresh.get(body) });
          setEnabled(this._sidebar.mode !== "left");
        } else {
          setEnabled(!!item && (item.isRegularItem() || item.isPDFAttachment() || item.isEPUBAttachment()));
        }
      },
      onRender: ({ body, item, editable, tabType }) => {
        if (!item || item.isNote()) return;
        // A library and a reader pane may be alive at the same time.
        let panel = this._panels.get(body);
        if (panel?._panelItem?.id !== item.id) {
          panel = Object.create(this);
          this._panels.set(body, panel);
        }
        panel._editable = editable !== false;
        panel._readerPane = tabType === "reader";
        panel._renderPanel(body, item);
      },
      onDestroy: ({ body }) => {
        this._readerSections.delete(body);
        this._panels.delete(body);
      },
    });
    if (!registered) throw new Error("Zhoutero sidebar registration failed");
    this._tabId = registered;
  }

  _renderPanel(body, item) {
    try {
      this._currentItemKey = item.key;
      this._panelBody = body;
      this._panelItem = item;

      this._bilingual = [];
      this._orderToken = null;
      this._rows = new Map();
      this._sourceOrder = null;
      this._framework = loadFrameworkFromNote(item);
      this._notes = [];
      // User PDF/EPUB highlights are now stored INSIDE the framework JSON
      // under each node's userHighlights[]. The legacy real-time loader
      // is no longer the source of truth — counts come from the framework.
      this._userAnnotations = this._collectFrameworkHighlights(this._framework);
      this._annotationsByNode = this._buildHighlightMap(this._framework);

      // Track whether the source is an EPUB so the tree can use chapter
      // labels instead of page numbers (EPUBs have no real pagination).
      try { this._isEpub = outlineAttachment(item, this._framework).isEPUBAttachment(); }
      catch { this._isEpub = false; }

      this._injectCSS(body);
      body.innerHTML = "";

      const container = body.ownerDocument.createElement("div");
      container.className = "zt-container";

      // ── Action bar (top) ──
      const actionBar = this._createActionBar(body.ownerDocument, item);
      if (this._framework) container.appendChild(this._createReadingBar(body.ownerDocument));
      if (this._framework && this._readerPane && !this._isEpub) {
        container.appendChild(this._createOrderBar(body.ownerDocument));
      }
      container.appendChild(actionBar);

      // ── View toggle ──
      if (this._framework) {
        const viewBar = this._createViewToggle(body.ownerDocument);
        actionBar.appendChild(viewBar);
      }

      // ── Content ──
      const content = body.ownerDocument.createElement("div");
      content.className = "zt-content";
      content.classList.add("zt-outline-content");

      if (this._framework) {
        this._renderView(content, body.ownerDocument);
      } else {
        const empty = body.ownerDocument.createElement("div");
        empty.className = "zt-empty";
        empty.textContent = getParentItem(item)
          ? "点击「Codex 生成导读」即可阅读双语大纲。当前 PDF 的文本会发送给 Codex，使用已登录账号的额度。"
          : "请先为独立附件创建父条目，以便存放导读笔记。";
        content.appendChild(empty);
      }
      container.appendChild(content);
      body.appendChild(container);
      if (this._framework) {
        this._displayLanguage(Services.prefs.getStringPref("extensions.zhoutero.language", "both"));
        this._syncFold();
        this._setTools(!!this._extraOpen);
        if (this._orders.get(getParentItem(item)?.id) === "source") this._setOrder("source");
      }
      this._showCodexStatus();
      this._restorePending(item).catch(e => Zotero.logError(e));
      try { this._repairLinks(item); } catch (e) { Zotero.debug("[Zhoutero] " + e); }
      if (this._followPage) this._syncPage();
    } catch (e) {
      Zotero.debug("[Zhoutero] Render error: " + e.message + e.stack);
      body.textContent = "Zhoutero · " + e.message;
    }
  }

  _injectCSS(body) {
    const doc = body.ownerDocument;
    if (doc.getElementById("zhoutero-style")) return;
    const style = doc.createElement("style");
    style.id = "zhoutero-style";
    style.textContent = this._styles;
    (doc.head || doc.documentElement).appendChild(style);
  }

  // ── Action Bar ──

  _createActionBar(doc, item) {
    const bar = doc.createElement("div");
    bar.className = "zt-action-bar";

    const message = doc.createElement("div");
    message.className = "zt-status";
    message.setAttribute("role", "status");
    const writable = !!getParentItem(item) && this._editable;
    const button = (name, label, action, disabled = false) => {
      const b = doc.createElement("button");
      b.className = "zt-btn";
      b.dataset.action = name;
      b.textContent = label;
      b.disabled = disabled;
      b.addEventListener("click", async () => {
        b.disabled = true;
        if (name !== "more") message.textContent = "";
        try {
          const status = await action(b);
          if (status) message.textContent = status;
        } catch (e) {
          message.textContent = e.message || String(e);
          Zotero.debug("[Zhoutero] " + e + "\n" + e.stack);
        } finally {
          b.disabled = disabled || (name === "codex" && this._codexJobs.has(getParentItem(item)?.id));
        }
      });
      bar.appendChild(b);
      return b;
    };
    if (!this._isEpub) {
      const start = button("codex", "Codex 生成导读", () => this._confirmGenerate(bar, item), !writable);
      start.classList.add("zt-btn-primary");
      start.title = "将当前 PDF 的文本发送给已登录的 Codex，使用现有额度，校验后保存到条目笔记。";
      const cancel = button("cancel-codex", "取消生成", () => {
        const job = this._codexJobs.get(getParentItem(item)?.id);
        if (job && !job.ready && !job.saving) {
          ZhouteroCodex.stop(job);
          job.message = "正在停止…";
          this._updateCodex(getParentItem(item));
        }
      });
      cancel.hidden = true;
    }
    if (!this._framework) {
      const more = button("more", "更多", () => {
        this._extraOpen = !this._extraOpen;
        syncMore();
      });
      const syncMore = () => {
        more.setAttribute("aria-expanded", String(!!this._extraOpen));
        more.textContent = this._extraOpen ? "收起" : "更多";
        bar.classList.toggle("zt-expanded", !!this._extraOpen);
      };
      syncMore();
      more.title = "导入和其他工具";
    }
    button("copy", "复制 Codex 指令", async () => {
      const att = outlineAttachment(item);
      if (!att.isPDFAttachment()) throw new Error("Codex 导读当前仅支持 PDF。");
      const path = await att.getFilePathAsync();
      if (!path) throw new Error("请先下载这个 PDF。");
      Zotero.Utilities.Internal.copyTextToClipboard(
        "$zhutero-outline 为本地 PDF " + JSON.stringify(path) +
        " 生成中英双语、段落级原文锚定的导读。按论文顺序分析研究假设、方法、对照、证据和局限。校验后将 .zhutero.json 输出到当前工作目录。"
      );
      return "已复制。请粘贴到 Codex 中运行。";
    });
    button("import", "导入 JSON", async () => {
      const path = await this._showFilePicker({ title: "导入 Zhoutero 导读", mode: "open" });
      if (path) await this._importOutline(await IOUtils.readUTF8(path), item);
    }, !writable);
    button("paste", "粘贴 JSON", () => {
      if (bar.querySelector("textarea")) return;
      const input = doc.createElement("textarea");
      input.placeholder = "粘贴导读 JSON";
      input.className = "zt-note-textarea";
      input.rows = 5;
      bar.appendChild(input);
      const apply = button("apply", "读取导读", () => this._importOutline(input.value, item));
      const cancel = button("cancel", "取消", () => {
        input.remove();
        apply.remove();
        cancel.remove();
      });
      input.focus();
    }, !writable);
    if (this._framework) {
      button("export", "导出 JSON", b => this._handleExportJson(doc, item, b));
      if (!this._isEpub) {
        const annotations = async create => {
          const att = outlineAttachment(item, this._framework);
          if (this._annotationJobs.has(att.id)) return "正在处理这份 PDF 的批注，请稍候。";
          this._annotationJobs.add(att.id);
          try {
            if (create) {
              const result = await createAnnotationsForFramework(this._framework, att);
              return "新增 " + result.created + " 条导读批注，未定位 " + result.skipped + " 条。";
            }
            const count = await removeZhuteroAnnotations(att);
            return "已清除 " + count + " 条导读批注，保留个人批注。";
          } finally {
            this._annotationJobs.delete(att.id);
          }
        };
        button("highlight", "生成批注", () => annotations(true), !writable);
        button("clean", "清除批注", () => annotations(false), !writable).title =
          "仅将当前 PDF 中由 Zhoutero 生成的批注移入回收站，保留个人批注。";
      }
    }
    if (getPrefs().apiKey) {
      button("external", "外部 API 生成", b => {
        if (Services.prompt.confirm(doc.defaultView, "使用外部 API",
          "将论文文本发送到已配置的模型服务并覆盖导读笔记。已有导读请先导出备份。是否继续？")) {
          return this._handleGenerate(doc, item, b);
        }
      }, !writable);
    }
    for (const b of bar.querySelectorAll("[data-action]")) {
      if (!["codex", "cancel-codex", "more"].includes(b.dataset.action)) b.classList.add("zt-extra");
    }
    if (this._readerPane && !this._isEpub) {
      const modes = doc.createElement("div");
      modes.className = "zt-sidebar-modes zt-extra";
      modes.setAttribute("role", "group");
      modes.setAttribute("aria-label", "PDF 导读位置");
      const caption = doc.createElement("span");
      caption.textContent = "导读位置";
      modes.appendChild(caption);
      for (const [mode, label] of [["left", "仅左栏"], ["right", "仅右栏"], ["both", "双栏"]]) {
        const choice = doc.createElement("button");
        choice.className = "zt-view-btn";
        choice.dataset.sidebarMode = mode;
        choice.textContent = label;
        choice.setAttribute("aria-pressed", String(this._sidebar.mode === mode));
        choice.addEventListener("click", async () => {
          if (!this._leftReader && mode === "left") {
            try { await this._sidebar.showLeft(this._panelItem, this._framework); }
            catch (e) { message.textContent = e.message; return; }
          } else {
            Services.prefs.setStringPref(this._sidebar.pref, mode);
          }
        });
        modes.appendChild(choice);
      }
      bar.appendChild(modes);
    }
    bar.appendChild(message);
    return bar;
  }

  _confirmGenerate(bar, item) {
    if (!findFrameworkNote(item)) return this._generateCodex(item);
    if (bar.querySelector(".zt-confirm-run")) return;
    const doc = bar.ownerDocument;
    const box = doc.createElement("div");
    box.className = "zt-replace zt-confirm-run";
    box.setAttribute("role", "group");
    box.textContent = "重新生成会将当前 PDF 文本发送给 Codex 并使用额度。生成后仍需确认才会替换已有导读。";
    const start = bar.querySelector('[data-action="codex"]');
    const dismiss = () => {
      box.remove();
      start.focus();
    };
    for (const [name, text] of [["cancel-generate", "取消"], ["confirm-generate", "确认重新生成"]]) {
      const b = doc.createElement("button");
      b.className = "zt-btn";
      b.dataset.action = name;
      b.textContent = text;
      b.addEventListener("click", async () => {
        dismiss();
        if (name === "cancel-generate") return;
        if (this._panels.get(this._panelBody) !== this) return;
        try { await this._generateCodex(item); }
        catch (e) { bar.querySelector(".zt-status").textContent = e.message; }
      });
      box.appendChild(b);
    }
    box.addEventListener("keydown", e => { if (e.key === "Escape") dismiss(); });
    bar.appendChild(box);
    box.querySelector("button").focus();
  }

  _setTools(open) {
    this._extraOpen = open;
    const bar = this._panelBody.querySelector(".zt-action-bar");
    const tools = this._panelBody.querySelector('[data-action="tools"]');
    if (!bar || !tools) return;
    bar.hidden = !open;
    bar.classList.toggle("zt-expanded", open);
    tools.setAttribute("aria-expanded", String(open));
    tools.textContent = open ? "收起" : "工具";
    if (!open) bar.querySelector(".zt-confirm-run")?.remove();
  }

  _displayLanguage(language) {
    const body = this._panelBody;
    for (const b of body.querySelectorAll("[data-lang]")) {
      b.setAttribute("aria-pressed", String(b.dataset.lang === language));
    }
    for (const [el, value, title] of this._bilingual || []) {
      el.textContent = displayText(value, language, title);
      if (el.classList.contains("zt-tree-label")) {
        el.previousElementSibling.setAttribute("aria-label", "展开或折叠 " + el.textContent);
      }
    }
  }

  _createReadingBar(doc) {
    const bar = doc.createElement("div");
    bar.className = "zt-reading-bar";
    const add = (name, label, help, fn) => {
      const b = doc.createElement("button");
      b.className = "zt-view-btn";
      b.dataset.action = name;
      b.textContent = label;
      b.title = help;
      b.addEventListener("click", fn);
      bar.appendChild(b);
      return b;
    };
    for (const [lang, label, help] of [["zh", "中", "仅中文"], ["en", "英", "仅英文"], ["both", "中英", "中英双语"]]) {
      const b = add("lang-" + lang, label, help, () => {
        Services.prefs.setStringPref("extensions.zhoutero.language", lang);
        for (const panel of this._panels.values()) panel._displayLanguage(lang);
      });
      b.dataset.lang = lang;
      b.setAttribute("aria-label", help);
    }
    add("fold", "全部折叠", "展开或折叠所有节点", () => {
      const toggles = this._panelBody.querySelectorAll("button.zt-tree-toggle");
      const collapse = [...toggles].some(b => b.getAttribute("aria-expanded") === "true");
      this._folding = true;
      for (const b of toggles) {
        if ((b.getAttribute("aria-expanded") === "true") === collapse) b.click();
      }
      this._folding = false;
      this._syncFold();
      this._panelBody.querySelector(".zt-content").scrollTop = 0;
    });
    if (this._readerPane && !this._leftReader && !this._isEpub) {
      const shortcut = add("left", "左栏", "在左侧栏全高阅读", async () => {
        try { await this._sidebar.open(this._panelItem, this._framework); }
        catch (e) {
          this._setTools(true);
          this._panelBody.querySelector(".zt-status").textContent = e.message;
        }
      });
      shortcut.hidden = this._sidebar.mode !== "both";
    }
    add("tools", "工具", "生成、导入、导出、批注与阅读选项", () => this._setTools(!this._extraOpen));
    return bar;
  }

  _createOrderBar(doc) {
    const bar = doc.createElement("div");
    bar.className = "zt-order-bar";
    for (const [mode, text, help] of [
      ["semantic", "语义顺序", "按论文的论证关系显示层级"],
      ["source", "原文顺序", "按 PDF 页码和主引文在页内的起点逐段阅读"],
    ]) {
      const b = doc.createElement("button");
      b.className = "zt-view-btn";
      b.textContent = text;
      b.title = help;
      b.dataset.action = "order-" + mode;
      b.setAttribute("aria-pressed", String(mode === "semantic"));
      b.addEventListener("click", () => {
        for (const panel of this._panels.values()) {
          if (panel._framework?.attachmentKey === this._framework.attachmentKey &&
              getParentItem(panel._panelItem)?.id === getParentItem(this._panelItem)?.id &&
              panel._panelBody.querySelector(".zt-order-bar")) panel._setOrder(mode);
        }
      });
      bar.appendChild(b);
    }
    const status = doc.createElement("div");
    status.className = "zt-order-status";
    status.setAttribute("role", "status");
    bar.appendChild(status);
    return bar;
  }

  async _setOrder(mode) {
    const host = this._panelBody;
    const tree = host.querySelector(".zt-tree");
    const status = host.querySelector(".zt-order-status");
    if (!tree || !status) return;
    const active = () => this._orderToken === token && this._panels.get(host) === this && tree.isConnected;
    const token = this._orderToken = {};
    const fw = this._framework;
    const source = mode === "source";
    const rows = this._rows;
    status.textContent = "";
    try {
      if (source && !this._sourceOrder) {
        status.textContent = "正在核对原文段落…";
        const att = outlineAttachment(this._panelItem, fw);
        const reader = this._leftReader || Zotero.Reader._readers.find(r => r.itemID === att.id);
        if (!reader) throw new Error("请打开对应 PDF 后切换。");
        if (fw.sourceMD5 && fw.sourceMD5 !== await att.attachmentHash) throw new Error("PDF 已变更，无法核对原文顺序。");
        const pdf = await readerPDF(reader);
        if (!pdf) throw new Error("阅读器尚未就绪，请稍后重试。");
        const result = await orderBySource(outlineNodes(fw), async page => {
          if (!active()) throw new Error("已取消");
          if (!Number.isInteger(page) || page < 1 || page > pdf.numPages) return [];
          const data = await pdf.getPageData(Components.utils.cloneInto({ pageIndex: page - 1 }, pdf));
          return data.chars;
        });
        if (!active()) return;
        this._sourceOrder = result;
        status.textContent = "";
      }
      if (!active()) return;
      tree.querySelector(".zt-unsorted")?.remove();
      if (source) {
        const { ordered, unresolved } = this._sourceOrder;
        for (const n of ordered) tree.appendChild(rows.get(n.id).el);
        if (unresolved.length) {
          const heading = tree.ownerDocument.createElement("div");
          heading.className = "zt-unsorted";
          heading.textContent = "未能唯一定位的段落（" + unresolved.length + "）";
          tree.appendChild(heading);
          for (const n of unresolved) tree.appendChild(rows.get(n.id).el);
          status.textContent = unresolved.length + " 个节点无法确定段落位置，已单列在末尾。";
        }
      } else {
        for (const row of rows.values()) row.parent.appendChild(row.el);
      }
      tree.dataset.order = mode;
      for (const b of host.querySelectorAll(".zt-order-bar button")) {
        b.setAttribute("aria-pressed", String(b.dataset.action === "order-" + mode));
      }
      this._orders.set(getParentItem(this._panelItem).id, mode);
      host.querySelector(".zt-content").scrollTop = 0;
      if (this._followPage) this._syncPage();
    } catch (e) {
      if (active()) status.textContent = e.message || "无法读取 PDF 的段落位置。";
    }
  }

  _paintStar(node, button) {
    const suggested = typeof node.core !== "boolean" && this._suggested.has(node.id);
    const active = node.starred ?? node.core ?? suggested;
    const origin = typeof node.starred === "boolean" ? "手动标记" : suggested ? "根据概览推荐" : "Codex 标记";
    button.textContent = active ? "★" : "☆";
    button.setAttribute("aria-pressed", String(active));
    button.title = active ? "核心节点（" + origin + "）" + (this._editable ? "，点击取消" : "")
      : (this._editable ? "标为核心节点" : "未标星");
    button.setAttribute("aria-label", button.title);
  }

  async _toggleStar(node, button) {
    const parent = getParentItem(this._panelItem);
    if (!this._editable || !parent || this._panels.get(this._panelBody) !== this) return;
    const starred = button.getAttribute("aria-pressed") !== "true";
    button.disabled = true;
    const update = async () => {
      const fw = loadFrameworkFromNote(parent);
      const target = fw && outlineNodes(fw).find(n => n.id === node.id);
      if (!target || fw.attachmentKey !== this._framework.attachmentKey || target.page !== node.page ||
          target.label !== node.label || target.quotes?.[0]?.text !== node.quotes?.[0]?.text) {
        throw new Error("导读已更新，请重新打开后标星。");
      }
      target.starred = starred;
      await saveFrameworkToNote(parent, fw);
      for (const panel of this._panels.values()) {
        if (getParentItem(panel._panelItem)?.id !== parent.id) continue;
        const row = panel._rows?.get(node.id);
        if (row && row.node.label === node.label && row.node.page === node.page) {
          row.node.starred = starred;
          panel._paintStar(row.node, row.el.querySelector(".zt-star"));
        }
      }
    };
    try { await this._writeNote(parent, update); }
    catch (e) {
      this._setTools(true);
      this._panelBody.querySelector(".zt-status").textContent = e.message;
    } finally {
      button.disabled = !this._editable;
    }
  }

  _syncFold() {
    if (this._folding) return;
    const body = this._panelBody;
    const b = body.querySelector('[data-action="fold"]');
    if (!b) return;
    const expanded = !!body.querySelector('.zt-tree-toggle[aria-expanded="true"]');
    b.textContent = expanded ? "全部折叠" : "全部展开";
    const thesis = body.querySelector(".zt-fw-thesis");
    if (thesis && body.querySelector("button.zt-tree-toggle")) thesis.hidden = !expanded;
  }

  _createViewToggle(doc) {
    const bar = doc.createElement("div");
    bar.className = "zt-view-bar";
    const toggle = (action, label, key, apply) => {
      const btn = doc.createElement("button");
      btn.className = "zt-view-btn";
      btn.dataset.action = action;
      btn.textContent = label;
      btn.setAttribute("aria-pressed", String(this[key]));
      btn.addEventListener("click", () => {
        this[key] = !this[key];
        btn.setAttribute("aria-pressed", String(this[key]));
        apply(this[key]);
      });
      bar.appendChild(btn);
    };
    toggle("quotes", "显示引文", "_showQuotes", on => {
      this._panelBody.querySelector(".zt-content").classList.toggle("zt-show-quotes", on);
    });
    if (this._readerPane && !this._isEpub) {
      toggle("follow", "跟随页码", "_followPage", () => this._syncPage());
    }
    if (this._userAnnotations.length) {
      toggle("manual", "个人标注 (" + this._userAnnotations.length + ")", "_showAnnotations",
        on => this._panelBody.querySelector(".zt-content").classList.toggle("zt-hide-manual", !on));
    }
    return bar;
  }

  _syncPage(changedIDs) {
    const body = this._panelBody;
    const content = body?.querySelector(".zt-content");
    if (!content || !this._framework || !this._readerPane) return;
    if (!this._followPage) {
      content.querySelector(".zt-current")?.classList.remove("zt-current");
      return;
    }
    const reader = this._leftReader || currentReader();
    const att = reader && Zotero.Items.get(reader.itemID);
    if (!att?.isPDFAttachment() || getParentItem(att)?.id !== getParentItem(this._panelItem)?.id ||
        (this._framework.attachmentKey && this._framework.attachmentKey !== att.key) ||
        (changedIDs && !changedIDs.includes(att.id))) return;
    this._sidebar.attach(reader)?.watchPages();
    const viewer = reader._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer;
    const page = viewer?.currentPageNumber || (att.getAttachmentLastPageIndex() ?? 0) + 1;
    let current;
    for (const row of content.querySelectorAll(".zt-tree-node")) {
      if (row.matches('.zt-tree[data-order="source"] > .zt-unsorted ~ .zt-tree-node')) continue;
      const p = Number(row.dataset.page);
      if (p <= page && (!current || p > Number(current.dataset.page))) current = row;
    }
    content.querySelector(".zt-current")?.classList.remove("zt-current");
    if (!current) return;
    for (let group = current.parentElement.closest(".zt-tree-children"); group;
         group = group.parentElement.closest(".zt-tree-children")) {
      if (group.style.display === "none") {
        group.parentElement.querySelector(".zt-tree-toggle").click();
      }
    }
    current.classList.add("zt-current");
    const rect = current.querySelector(".zt-tree-header").getBoundingClientRect();
    const bounds = content.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      content.scrollTop += rect.top - bounds.top - 12;
    }
  }

  _renderView(container, doc) {
    container.replaceChildren();
    container.classList.toggle("zt-show-quotes", this._showQuotes);
    container.classList.toggle("zt-hide-manual", !this._showAnnotations);
    this._renderTree(container, doc);
  }

  stopCodex() {
    for (const job of this._codexJobs.values()) ZhouteroCodex.stop(job);
    this._codexJobs.clear();
  }

  _updateCodex(parent) {
    for (const panel of this._panels.values()) {
      if (getParentItem(panel._panelItem)?.id === parent.id) panel._showCodexStatus();
    }
  }

  _showCodexStatus() {
    const parent = getParentItem(this._panelItem);
    const bar = this._panelBody.querySelector(".zt-action-bar");
    if (!bar || !parent) return;
    const job = this._codexJobs.get(parent.id);
    const button = bar.querySelector('[data-action="codex"]');
    if (!button) return;
    const cancel = bar.querySelector('[data-action="cancel-codex"]');
    if (job) {
      bar.querySelector(".zt-confirm-run")?.remove();
      this._setTools(true);
    }
    button.disabled = !!job || !this._editable;
    button.textContent = job ? (job.ready ? "等待确认" : "生成中…")
      : (this._framework ? "Codex 重新生成" : "Codex 生成导读");
    cancel.hidden = !job || job.ready || job.saving;
    cancel.disabled = !!job?.stopped;
    const status = bar.querySelector(".zt-status");
    status.dataset.job = job?.state || "idle";
    status.textContent = job?.message || "";
    bar.querySelector(".zt-codex-preview")?.remove();
    if (!job?.ready || !this._editable) return;
    const doc = bar.ownerDocument;
    const box = doc.createElement("div");
    box.className = "zt-replace zt-codex-preview";
    const summary = doc.createElement("div");
    summary.textContent = job.result.framework.title + " · " + job.result.count +
      " 个节点。保存会合并个人批注。星标和节点笔记仅在原文唯一对应时保留，替换前可导出旧导读备份。";
    box.appendChild(summary);
    for (const [name, label] of [["replace-codex", job.state === "conflict" ? "再次确认保存" : "确认替换"],
      ["export-codex", "导出新导读"], ["keep-codex", "放弃新结果"]]) {
      const b = doc.createElement("button");
      b.className = "zt-btn";
      b.dataset.action = name;
      b.textContent = label;
      b.addEventListener("click", () => {
        if (this._codexJobs.get(parent.id) !== job || job.saving) return;
        if (name === "replace-codex") job.save();
        else if (name === "keep-codex") job.discard();
        else this._handleExportJson(doc, this._panelItem, b, job.result.framework);
      });
      box.appendChild(b);
    }
    bar.appendChild(box);
  }

  async _restorePending(item) {
    const parent = getParentItem(item);
    if (!parent || !this._editable || this._isEpub || this._codexJobs.has(parent.id)) return;
    if (this._restoring.has(parent.id)) return this._restoring.get(parent.id);
    const restore = async () => {
      const result = await ZhouteroCodex.restore(parent);
      if (!result || this._codexJobs.has(parent.id)) return;
      const att = Zotero.Items.getByLibraryAndKey(parent.libraryID, result.framework.attachmentKey);
      if (!att || att.parentItemID !== parent.id || !att.isPDFAttachment()) return;
      await this._generateCodex(att, result);
    };
    const pending = restore();
    this._restoring.set(parent.id, pending);
    try { await pending; }
    finally { this._restoring.delete(parent.id); }
  }

  _noteSnapshot(parent) {
    const note = findFrameworkNote(parent);
    const html = note?.getNote();
    const fw = note && loadFrameworkFromNote(parent);
    // Preserve real content changes, including manual edits outside the JSON.
    if (!fw || !managedHTML(html, fw)) return { id: note?.id, content: html };
    delete fw.updatedAt;
    for (const node of outlineNodes(fw)) delete node.userHighlights;
    return { id: note.id, content: JSON.stringify(fw) };
  }

  async _generateCodex(item, restored = null) {
    const parent = getParentItem(item);
    if (!parent || !this._editable) throw new Error("请使用可编辑文献下的 PDF。");
    if (!restored) await this._restoring.get(parent.id);
    if (this._codexJobs.has(parent.id)) return;
    const att = outlineAttachment(item);
    if (!att.isPDFAttachment()) throw new Error("Codex 导读当前仅支持 PDF。");
    let baseline = this._noteSnapshot(parent);
    const job = { state: "running" };
    this._codexJobs.set(parent.id, job);
    const active = () => this._codexJobs.get(parent.id) === job;
    const update = message => {
      job.message = message;
      this._updateCodex(parent);
    };
    const finish = (state, message) => {
      if (!active()) return;
      this._codexJobs.delete(parent.id);
      this._updateCodex(parent);
      for (const panel of this._panels.values()) {
        if (getParentItem(panel._panelItem)?.id !== parent.id) continue;
        const status = panel._panelBody.querySelector(".zt-status");
        if (!status) continue;
        if (state === "complete") panel._setTools(false);
        status.dataset.job = state;
        status.textContent = message;
      }
    };
    const preview = (message, conflict = false) => {
      job.ready = true;
      job.saving = false;
      job.state = conflict ? "conflict" : "preview";
      update(message + (job.cacheFailed ? " 本地暂存失败，退出前请导出新导读。" : ""));
    };
    job.discard = async () => {
      if (!active() || job.saving) return;
      job.saving = true;
      try {
        await ZhouteroCodex.drop(parent);
        finish("idle", "已保留原导读。");
      } catch (e) { preview("未能清除暂存文件，请重试。", true); }
    };
    job.save = async () => {
      if (job.saving || job.stopped || !active()) return;
      job.ready = false;
      job.saving = true;
      update("正在合并个人批注并保存导读…");
      const { framework, count } = job.result;
      try {
        const pages = await this._linkPages(att, framework);
        await this._writeNote(parent, async () => {
          const digest = await att.attachmentHash;
          if (job.stopped || !active()) return;
          if (att.deleted || parent.deleted || att.parentItemID !== parent.id ||
              digest !== framework.sourceMD5 || framework.attachmentKey !== att.key ||
              !parent.isEditable()) throw new Error("附件或编辑权限已更改，已暂停保存。");
          const now = this._noteSnapshot(parent);
          if (now.id !== baseline.id || now.content !== baseline.content) {
            baseline = now;
            preview("旧导读有新修改，尚未覆盖。新结果已保留，请核对后再次确认，无需重新生成。", true);
            return;
          }
          const latest = loadFrameworkFromNote(parent);
          const merged = JSON.parse(JSON.stringify(framework));
          AnnotationLinks.carryEdits(latest, merged);
          AnnotationLinks.reconcile(merged, att, pages, latest);
          await saveFrameworkToNote(parent, merged);
        });
      } catch (err) {
        if (active()) preview((err.message || "保存失败。") + " 新导读已保留，可重试保存或导出，无需重新生成。", true);
        return;
      }
      if (!active() || job.ready || job.stopped) return;
      let warning = "";
      try { await ZhouteroCodex.drop(parent); }
      catch { warning = " 暂存文件清理失败。"; }
      await this._refreshPanelIfShowing(parent);
      finish("complete", "已保存双语导读 · " + count + " 个节点均已定位原文" + warning);
    };
    if (restored) {
      job.result = restored;
      preview("已恢复本机暂存的新导读，请核对后确认保存，无需再次调用 Codex。", true);
      return;
    }
    try {
      update("准备生成双语导读…");
      job.result = await ZhouteroCodex.run(att, job, update);
      if (job.stopped || !active()) return finish("stopped", job.stopped);
      job.saving = true;
      update("正在本机暂存已校验的导读…");
      try { await ZhouteroCodex.stash(parent, job.result); }
      catch { job.cacheFailed = true; }
      job.saving = false;
      if (!active() || job.stopped) return;
      if (!baseline.id) return await job.save();
      preview("新导读已校验，原导读仍保留。");
    } catch (err) {
      finish(job.stopped ? "stopped" : "error", job.stopped || err.message || "导读生成失败。");
    }
  }

  // ── Generate ──

  // Flatten all userHighlights[] from the framework into a single array
  // (mirrors the old _userAnnotations shape so existing UI keeps working).
  _collectFrameworkHighlights(framework) {
    const out = [];
    if (!framework?.children) return out;
    function walk(node) {
      if (node.userHighlights?.length) {
        for (const h of node.userHighlights) out.push(h);
      }
      if (node.children) for (const c of node.children) walk(c);
    }
    for (const c of framework.children) walk(c);
    return out;
  }

  // Build node.id → highlights[] map directly from the framework JSON.
  _buildHighlightMap(framework) {
    const map = new Map();
    if (!framework?.children) return map;
    function walk(node) {
      if (node.userHighlights?.length) map.set(node.id, node.userHighlights);
      if (node.children) for (const c of node.children) walk(c);
    }
    for (const c of framework.children) walk(c);
    return map;
  }

  // Returns true if API key is configured. If not, shows a friendly
  // dialog telling the user where to set it and returns false.
  _ensureApiConfigured() {
    let apiKey = "";
    try {
      const prefs = Components.classes["@mozilla.org/preferences-service;1"]
        .getService(Components.interfaces.nsIPrefBranch);
      apiKey = (prefs.getStringPref("extensions.zhoutero.apiKey", "") || "").trim();
    } catch (e) { /* fall through */ }
    if (apiKey) return true;

    const win = Zotero.getMainWindow();
    Services.prompt.alert(
      win,
      "Zhutero — API key required",
      "No API key configured.\n\n" +
      "Open Edit → Preferences → Zhutero, choose your provider " +
      "(Anthropic / OpenAI / custom), and paste your API key. " +
      "Then click Generate again."
    );
    return false;
  }

  async _handleGenerate(doc, item, btn, mode = "full") {
    if (!this._ensureApiConfigured()) return;

    const originalText = btn.textContent;
    btn.textContent = "Generating...";
    btn.disabled = true;
    const tStart = Date.now();
    Zotero.debug(`[Zhutero] === Generate START mode=${mode} item=${item.key} title="${item.getDisplayTitle?.()?.slice(0, 60) || ""}" ===`);

    try {
      btn.textContent = "Extracting text...";
      const t1 = Date.now();
      const target = outlineAttachment(item);
      const fullText = await getItemFullText(target.id);
      Zotero.debug(`[Zhutero] Phase 1/4 text extracted in ${Date.now() - t1}ms (${fullText?.length || 0}c)`);
      if (!fullText || fullText.length < 100) {
        throw new Error("No text content found. Please index the document first.");
      }

      // Snapshot existing user data so we can re-apply after regen.
      const userSnapshot = this._framework ? snapshotUserData(this._framework) : null;
      if (userSnapshot?.size) {
        Zotero.debug(`[Zhutero] Snapshotted user data from ${userSnapshot.size} nodes`);
      }

      // Incremental save: persist the framework after every chapter so a
      // crash near the end never wipes out hours of LLM work. Throttle to
      // avoid hammering the DB when chapters complete back-to-back.
      let lastSave = 0;
      const SAVE_THROTTLE_MS = 4000;
      const onPartial = async (partialFw) => {
        const now = Date.now();
        if (now - lastSave < SAVE_THROTTLE_MS) return;
        lastSave = now;
        const fwToSave = userSnapshot?.size
          ? applyUserData(JSON.parse(JSON.stringify(partialFw)), userSnapshot)
          : partialFw;
        try {
          await saveFrameworkToNote(item, { ...fwToSave, attachmentKey: target.key });
          Zotero.debug(`[Zhutero] Incremental save: ${fwToSave.children?.length || 0} chapters`);
        } catch (e) {
          Zotero.log(`[Zhutero] Incremental save failed (will retry at end): ${e.message}`, "warning");
        }
      };

      const t2 = Date.now();
      let framework;
      let usage;
      if (mode === "failed" && this._framework) {
        // Retry only failed chapters; keep succeeded ones intact
        const result = await regenerateFailedChapters(
          this._framework, fullText, chatCompletion,
          (msg) => { btn.textContent = msg; },
          onPartial
        );
        framework = result.framework;
        usage = result.usage;
      } else {
        const result = await generateFramework(
          fullText, chatCompletion,
          (msg) => { btn.textContent = msg; },
          onPartial
        );
        framework = result.framework;
        usage = result.usage;
      }
      Zotero.debug(`[Zhutero] Phase 2/4 framework generated in ${Date.now() - t2}ms (mode=${mode}, tokens in/out=${usage?.input_tokens}/${usage?.output_tokens})`);

      // Re-apply user notes & highlights
      if (userSnapshot?.size) applyUserData(framework, userSnapshot);

      this._framework = framework;

      // Importing and generating outlines never change PDF annotations.
      framework.attachmentKey = target.key;

      const t4 = Date.now();
      btn.textContent = "Saving to note...";
      await saveFrameworkToNote(item, framework);
      Zotero.debug(`[Zhutero] Phase 4/4 saved to note in ${Date.now() - t4}ms`);

      Zotero.debug(`[Zhutero] === Generate DONE total ${Date.now() - tStart}ms ===`);

      // Full re-render to add view toggle
      if (this._panelBody) {
        await this._renderPanel(this._panelBody, item);
      }
    } catch (e) {
      Zotero.debug(`[Zhutero] === Generate FAILED after ${Date.now() - tStart}ms: ${e.message} ===`);
      Zotero.log(`[Zhutero] Error: ${e.message}\n${e.stack || ""}`, "error");
      const content = this._panelBody.querySelector(".zt-content");
      if (content) content.textContent = e.message;
      btn.textContent = originalText;
    } finally {
      btn.disabled = false;
    }
  }

  // ── Tree View ──

  _renderTree(container, doc) {
    const fw = this._framework;
    if (!fw) return;

    const header = doc.createElement("div");
    header.className = "zt-fw-header";
    header.innerHTML = `
      <h3 class="zt-fw-title">${this._esc(fw.title || "未命名")}</h3>
      ${fw.thesis ? `<p class="zt-fw-thesis">${this._esc(fw.thesis)}</p>` : ""}
    `;
    this._bilingual.push([header.querySelector(".zt-fw-title"), fw.title || "未命名", true]);
    if (fw.thesis) this._bilingual.push([header.querySelector(".zt-fw-thesis"), fw.thesis, false]);
    container.appendChild(header);

    const tree = doc.createElement("div");
    tree.className = "zt-tree";
    tree.dataset.order = "semantic";
    this._suggested = coreSuggestions(fw);
    if (fw.children) {
      fw.children.forEach((child) => {
        tree.appendChild(this._createTreeNode(child, doc, 0));
      });
    }
    for (const row of this._rows.values()) row.parent = row.el.parentElement;
    container.appendChild(tree);
  }

  _createTreeNode(node, doc, depth) {
    const el = doc.createElement("div");
    el.className = "zt-tree-node";
    el.style.marginLeft = depth ? "10px" : "0";
    el.dataset.node = node.id;
    this._rows.set(node.id, { el, node });
    el.dataset.page = String(node.page);

    const expandable = !!(node.children?.length || node.summary || node.quotes?.length || node.userHighlights?.length);
    let collapsed = !!node.children?.length && depth > 1;

    const header = doc.createElement("div");
    header.className = "zt-tree-header";

    const toggle = doc.createElement(expandable ? "button" : "span");
    toggle.className = "zt-tree-toggle";
    toggle.textContent = expandable ? (collapsed ? "▶" : "▼") : " ";
    if (expandable) {
      toggle.setAttribute("aria-expanded", String(!collapsed));
      toggle.setAttribute("aria-label", "展开或折叠 " + node.label);
    }
    toggle.style.cursor = expandable ? "pointer" : "default";
    toggle.style.width = "16px";
    toggle.style.display = "inline-block";

    const label = doc.createElement("span");
    label.className = "zt-tree-label";
    label.textContent = node.label || "";
    this._bilingual.push([label, node.label || "", true]);
    label.title = node.quotes?.[0]?.text || "";
    if (node.annotationKey || node.page) {
      label.style.cursor = "pointer";
      label.setAttribute("role", "button");
      label.tabIndex = 0;
      label.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); label.click(); }
      });
      label.addEventListener("click", () => this._navigateToNode(node));
    }

    const pageRef = doc.createElement("span");
    pageRef.className = "zt-tree-page";
    if (node.page) {
      // For EPUB the `page` field is the chapter index (no real pages),
      // so show "ch.N" only on chapter rows and hide it on subsections
      // (where it would just repeat the parent chapter's number).
      if (this._isEpub) {
        if (node.type === "chapter") {
          pageRef.textContent = `ch.${node.page}`;
          pageRef.addEventListener("click", () => this._navigateToNode(node));
        }
      } else {
        pageRef.textContent = `p.${node.page}`;
        pageRef.addEventListener("click", () => this._navigateToNode(node));
      }
    }

    const noteBtn = doc.createElement("button");
    noteBtn.className = "zt-tree-action";
    noteBtn.textContent = "📝";
    noteBtn.title = "编辑节点笔记";
    noteBtn.setAttribute("aria-label", "编辑节点笔记");
    noteBtn.addEventListener("click", () => this._toggleNoteEditor(el, node, doc));

    header.appendChild(toggle);
    header.appendChild(label);
    const star = doc.createElement("button");
    star.className = "zt-star";
    star.disabled = !this._editable;
    this._paintStar(node, star);
    star.addEventListener("click", () => this._toggleStar(node, star));
    header.appendChild(star);
    header.appendChild(pageRef);
    if (this._editable) header.appendChild(noteBtn);

    if (node.userNote) {
      const ind = doc.createElement("span");
      ind.className = "zt-note-indicator";
      ind.title = node.userNote.slice(0, 100);
      ind.textContent = "💬";
      header.appendChild(ind);
    }

    el.appendChild(header);

    if (node.summary) {
      const summary = doc.createElement("p");
      summary.className = "zt-tree-summary";
      summary.textContent = node.summary;
      this._bilingual.push([summary, node.summary, false]);
      summary.style.marginLeft = "20px";
      if (collapsed) summary.style.display = "none";
      el.appendChild(summary);
    }

    if (node.quotes?.length) {
      const quote = doc.createElement("blockquote");
      quote.className = "zt-citation";
      quote.textContent = node.quotes.map(q => q.text).join("\n");
      if (collapsed) quote.hidden = true;
      el.appendChild(quote);
    }
    const userAnns = this._annotationsByNode.get(node.id);
    if (userAnns?.length) {
      const annsEl = doc.createElement("div");
      annsEl.className = "zt-user-anns";
      annsEl.style.marginLeft = "20px";
      if (collapsed) annsEl.style.display = "none";
      userAnns.forEach((ann) => {
        annsEl.appendChild(this._createAnnotationEl(ann, doc));
      });
      el.appendChild(annsEl);
    }

    if (expandable) {
      const childrenEl = doc.createElement("div");
      childrenEl.className = "zt-tree-children";
      if (collapsed) childrenEl.style.display = "none";
      (node.children || []).forEach((child) => {
        childrenEl.appendChild(this._createTreeNode(child, doc, depth + 1));
      });
      if (node.children?.length) el.appendChild(childrenEl);

      toggle.addEventListener("click", () => {
        collapsed = !collapsed;
        toggle.textContent = collapsed ? "▶" : "▼";
        toggle.setAttribute("aria-expanded", String(!collapsed));
        childrenEl.style.display = collapsed ? "none" : "";
        const quote = el.querySelector(":scope > .zt-citation");
        if (quote) quote.hidden = collapsed;
        const sum = el.querySelector(":scope > .zt-tree-summary");
        if (sum) sum.style.display = collapsed ? "none" : "";
        const anns = el.querySelector(":scope > .zt-user-anns");
        if (anns) anns.style.display = collapsed ? "none" : "";
        this._syncFold();
      });
    }

    return el;
  }

  _toggleNoteEditor(parentEl, node, doc) {
    const existing = parentEl.querySelector(":scope > .zt-note-editor");
    if (existing) { existing.remove(); return; }

    const editor = doc.createElement("div");
    editor.className = "zt-note-editor";

    const textarea = doc.createElement("textarea");
    textarea.className = "zt-note-textarea";
    textarea.value = node.userNote || "";
    textarea.placeholder = "记录你对这一段的理解…";
    textarea.rows = 4;

    const actions = doc.createElement("div");
    actions.className = "zt-note-actions";

    const saveBtn = doc.createElement("button");
    saveBtn.className = "zt-btn zt-btn-sm zt-btn-primary";
    saveBtn.textContent = "保存";
    saveBtn.addEventListener("click", async () => {
      const text = textarea.value.trim();
      if (this._panels.get(this._panelBody) !== this) return;
      const parent = getParentItem(this._panelItem);
      saveBtn.disabled = true;
      try {
        await this._writeNote(parent, async () => {
          const fw = loadFrameworkFromNote(parent);
          const target = fw && outlineNodes(fw).find(n => n.id === node.id);
          if (!target || fw.attachmentKey !== this._framework.attachmentKey || target.page !== node.page ||
              target.quotes?.[0]?.text !== node.quotes?.[0]?.text || target.userNote !== node.userNote) {
            throw new Error("节点内容已改变，请复制当前输入后重新打开。");
          }
          if (text) target.userNote = text;
          else delete target.userNote;
          await saveFrameworkToNote(parent, fw);
          editor.remove();
          await this._refreshPanelIfShowing(parent);
        });
      } catch (e) {
        saveBtn.disabled = false;
        this._setTools(true);
        this._panelBody.querySelector(".zt-status").textContent = e.message;
      }
    });

    const cancelBtn = doc.createElement("button");
    cancelBtn.className = "zt-btn zt-btn-sm";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("click", () => editor.remove());

    actions.appendChild(saveBtn);
    actions.appendChild(cancelBtn);
    editor.appendChild(textarea);
    editor.appendChild(actions);
    parentEl.appendChild(editor);
    textarea.focus();
  }

  // ── Import / Export Framework JSON ──

  async _handleExportJson(doc, item, btn, framework = this._framework) {
    if (!framework) return;
    const originalText = btn.textContent;
    btn.disabled = true;

    try {
      Zotero.debug("[Zhutero/Export] Opening file picker...");
      const titleSafe = (framework.title || item.getDisplayTitle?.() || "framework")
        .replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "_").slice(0, 60);
      const filePath = await this._showFilePicker({
        title: "导出 Zhoutero 导读",
        mode: "save",
        defaultName: `zhutero_${framework === this._framework ? "" : "new_"}${titleSafe}.json`,
      });
      if (!filePath) {
        btn.disabled = false;
        return;
      }

      Zotero.debug(`[Zhutero/Export] Writing to ${filePath}`);
      const payload = {
        zhuteroVersion: this.version,
        exportedAt: new Date().toISOString(),
        sourceItemKey: this._currentItemKey,
        sourceItemTitle: item.getDisplayTitle?.() || null,
        framework,
        notes: this._notes || [],
      };
      await IOUtils.writeUTF8(filePath, JSON.stringify(payload, null, 2));

      btn.textContent = "已导出";
      setTimeout(() => { btn.textContent = originalText; btn.disabled = false; }, 1500);
    } catch (e) {
      Zotero.log(`[Zhutero] Export JSON error: ${e.message}\n${e.stack || ""}`, "error");
      btn.textContent = "导出失败";
      setTimeout(() => { btn.textContent = originalText; btn.disabled = false; }, 2000);
    }
  }

  async _showFilePicker({ title, mode, defaultName }) {
    const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
    const picker = new FilePicker();
    picker.init(this._leftReader ? Zotero.getMainWindow() : this._panelBody.ownerDocument.defaultView, title,
      mode === "save" ? picker.modeSave : picker.modeOpen);
    picker.appendFilter("JSON", "*.json");
    if (defaultName) picker.defaultString = defaultName;
    const rv = await picker.show();
    return rv === picker.returnOK || rv === picker.returnReplace ? picker.file : null;
  }

  async _importOutline(raw, item) {
    const payload = JSON.parse(raw.replace(/^\uFEFF/, ""));
    const attachment = outlineAttachment(item);
    const meta = {};
    if (attachment.isPDFAttachment()) {
      meta.md5 = await attachment.attachmentHash;
      if (!meta.md5) throw new Error("无法读取附件，请先下载 PDF。");
      const stats = await Zotero.PDFWorker.getFullText(attachment.id, 1);
      if (!stats?.totalPages) throw new Error("无法确定 PDF 页数。");
      meta.pages = stats.totalPages;
    }
    const framework = readOutline(payload, meta);
    framework.attachmentKey = attachment.key;
    if (this._panels.get(this._panelBody) !== this) throw new Error("已切换文献，请重新导入。");
    const old = findFrameworkNote(item);
    const previous = old?.getNote();
    const save = async () => {
      if (this._panels.get(this._panelBody) !== this) return;
      if (findFrameworkNote(item)?.getNote() !== previous) {
        throw new Error("导读已变更，请重新导入。");
      }
      await saveFrameworkToNote(item, framework);
      this._extraOpen = false;
      await this._refreshPanelIfShowing(getParentItem(item));
    };
    if (!old) return save();
    const bar = this._panelBody.querySelector(".zt-action-bar");
    bar.querySelector(".zt-replace")?.remove();
    const doc = bar.ownerDocument;
    const box = doc.createElement("div");
    box.className = "zt-replace";
    box.textContent = "此条目已有导读。替换会覆盖导读笔记和星标，请先导出备份。";
    for (const [action, label] of [["replace", "确认替换"], ["keep", "保留原导读"]]) {
      const b = doc.createElement("button");
      b.className = "zt-btn";
      b.dataset.action = action;
      b.textContent = label;
      b.addEventListener("click", async () => {
        if (action === "keep") { box.remove(); return; }
        b.disabled = true;
        try { await save(); }
        catch (e) { box.textContent = e.message; }
      });
      box.appendChild(b);
    }
    bar.appendChild(box);
  }

  // ── Navigation ──

  _createAnnotationEl(ann, doc) {
    const wrap = doc.createElement("div");
    wrap.className = "zt-user-ann";
    wrap.style.borderLeftColor = ann.color;
    wrap.title = this._editable ? "点击定位，右键删除" : "点击定位";

    if (!this._isEpub && Number.isInteger(ann.pageIndex)) {
      const page = doc.createElement("small");
      page.textContent = "第 " + (ann.pageIndex + 1) + " 页";
      wrap.appendChild(page);
    }
    if (ann.text) {
      const text = doc.createElement("div");
      text.className = "zt-user-ann-text";
      text.textContent = ann.text;
      wrap.appendChild(text);
    }
    if (ann.comment) {
      const comm = doc.createElement("div");
      comm.className = "zt-user-ann-comment";
      comm.textContent = ann.comment;
      wrap.appendChild(comm);
    }

    wrap.addEventListener("click", () => this._navigateToAnnotation(ann));
    if (this._editable) wrap.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._deleteUserAnnotation(ann);
    });
    return wrap;
  }

  async _deleteUserAnnotation(ann) {
    try {
      const win = Zotero.getMainWindow();
      const preview = (ann.text || ann.comment || "(no text)").slice(0, 80);
      const ok = Services.prompt.confirm(
        win, "删除这条个人标注？",
        `此操作会将以下标注移至 Zotero 回收站。\n\n"${preview}"`
      );
      if (!ok) return;

      const att = outlineAttachment(this._panelItem, this._framework);
      const item = att.getAnnotations().find(a => a.key === ann.key);
      if (item) {
        await Zotero.Items.trashTx([item.id]);
        Zotero.debug(`[Zhutero] Trashed annotation ${ann.key}`);
        // The trash observer will remove it from the framework + re-render.
      } else {
        // No backing Zotero annotation — just strip it from the framework
        // (stale leftover from earlier versions).
        if (this._framework && removeHighlightFromFramework(this._framework, ann.key)) {
          await saveFrameworkToNote(this._panelItem, this._framework);
          await this._refreshPanelIfShowing(getParentItem(this._panelItem));
        }
      }
    } catch (e) {
      Zotero.log(`[Zhutero] Delete annotation error: ${e.message}\n${e.stack || ""}`, "error");
    }
  }

  async _navigateToAnnotation(ann) {
    try {
      const att = outlineAttachment(this._panelItem, this._framework);
      const reader = await readerFor(att);
      const annItem = att.getAnnotations().find(a => a.key === ann.key);
      if (annItem) {
        const pos = JSON.parse(annItem.annotationPosition || "{}");
        // PDF: pageIndex + rects
        if (pos.pageIndex != null && pos.rects?.length) {
          reader.navigate({ position: pos });
          return;
        }
        // EPUB: CFI string under pos.value
        if (typeof pos.value === "string" && pos.value.includes("epubcfi")) {
          reader.navigate({ pageNumber: pos.value });
          return;
        }
      }
      // Fallback: CFI we stored in the framework
      if (ann.cfi) {
        reader.navigate({ pageNumber: ann.cfi });
        return;
      }
      // Last resort (PDF only — for EPUB pageIndex=0 just jumps to page 1)
      if (ann.pageIndex != null) {
        reader.navigate({ pageIndex: ann.pageIndex });
      }
    } catch (e) {
      Zotero.log(`[Zhutero] Navigate annotation error: ${e.message}`, "warning");
    }
  }

  async _navigateToNode(node) {
    if (!node.page) return;

    try {
      const att = outlineAttachment(this._panelItem, this._framework);
      const reader = this._leftReader || await readerFor(att);
      const isEpub = att?.attachmentContentType === "application/epub+zip";

      if (isEpub) {
        // For subsections (type=argument/subpoint), find their position
        // within the parent chapter so we can build a deeper CFI.
        const sub = this._findSubsectionPosition(node);
        await this._navigateEpubToChapter(reader, att, node.page, sub);
        return;
      }

      const pageIndex = node.page - 1;
      let position = null;
      const pdf = await readerPDF(reader);
      if (pdf && pageIndex >= pdf.numPages) throw new Error("页码已超出附件范围。");
      try {
        position = await locateQuote(pdf, node);
      } catch (e) {
        Zotero.debug("[Zhoutero] Citation lookup failed: " + e);
      }
      await reader.navigate(position ? { position } : { pageIndex });
      const status = this._panelBody.querySelector(".zt-status");
      if (!position) this._setTools(true);
      status.dataset.target = node.id;
      status.dataset.location = position ? "quote" : "page";
      status.textContent = "第 " + node.page + " 页 · " + (position ? "已定位原文" : "引文未唯一匹配，已定位到页");
    } catch (e) {
      this._setTools(true);
      this._panelBody.querySelector(".zt-status").textContent = e.message;
      Zotero.log(`[Zhutero] Navigate error: ${e.message}`, "warning");
    }
  }

  /**
   * Locate a node's position in the framework: if it's a subsection
   * (direct child of a chapter), return {subIndex} where subIndex is
   * 1-indexed within the chapter. Returns {} for top-level chapter
   * nodes or nodes not found.
   */
  _findSubsectionPosition(targetNode) {
    if (!this._framework?.children) return {};
    for (const chapter of this._framework.children) {
      if (!chapter.children?.length) continue;
      for (let i = 0; i < chapter.children.length; i++) {
        if (chapter.children[i] === targetNode) {
          return { subIndex: i + 1 };
        }
        // One more nesting level (sub-sub-points) — fall back to
        // their parent subsection's position.
        const grand = chapter.children[i].children;
        if (grand?.length) {
          for (let j = 0; j < grand.length; j++) {
            if (grand[j] === targetNode) {
              return { subIndex: i + 1 };
            }
          }
        }
      }
    }
    return {};
  }

  /**
   * Navigate an EPUB reader to the Nth non-empty chapter (1-indexed).
   * Builds a chapter→{href, spineIndex} map matching getEpubFullText's
   * counting, then issues a CFI navigation:
   *   epubcfi(/6/<2*(spine+1)>!/4/2)              for chapter
   *   epubcfi(/6/<2*(spine+1)>!/4/2/<2*(N+1)>)    for subsection N
   *
   * The /4/2/2*(N+1) path matches the common EPUB structure:
   *   <body>                ← /4
   *     <section>           ← /4/2  (chapter wrapper)
   *       <h1>title</h1>    ← /4/2/2
   *       <section>...</section>  ← /4/2/4  (subsection 1)
   *       <section>...</section>  ← /4/2/6  (subsection 2)
   *       ...
   */
  /**
   * Build (and cache) the chapter→{href, spineIndex} map for an EPUB
   * attachment. Iterates spine in order, skipping empty bodies — same
   * counting as getEpubFullText. Index N (0-based) in the returned
   * array is chapter N+1 (1-based) in the framework.
   */
  async _getEpubChapterCache(attachment) {
    this._epubSpineCache = this._epubSpineCache || new Map();
    let chapters = this._epubSpineCache.get(attachment.key);
    if (chapters) return chapters;

    chapters = [];
    try {
      const path = await attachment.getFilePathAsync();
      if (!path) throw new Error("EPUB file not available");
      const { EPUB } = ChromeUtils.importESModule("chrome://zotero/content/EPUB.mjs");
      const epub = new EPUB(path);
      try {
        let spineIndex = -1;
        for await (const { href, doc } of epub.getSectionDocuments()) {
          spineIndex++;
          if (!doc?.body) continue;
          const text = (doc.body.innerText || doc.body.textContent || "").trim();
          if (!text) continue;
          chapters.push({ href, spineIndex });
        }
      } finally {
        try { epub.close(); } catch (e) {}
      }
      this._epubSpineCache.set(attachment.key, chapters);
      Zotero.debug(`[Zhutero/Nav] Built EPUB chapter map: ${chapters.length} chapters for ${attachment.key}`);
      return chapters;
    } catch (e) {
      Zotero.log(`[Zhutero] Could not build EPUB chapter map: ${e.message}`, "warning");
      return null;
    }
  }

  /**
   * Map an EPUB CFI to a framework chapter (and possibly subsection).
   * Parses /6/N to get spine index, then optionally /4/2/M to get
   * subsection index. Returns { chapterPage, subIndex } or null.
   *
   * Examples:
   *   epubcfi(/6/8!/4/2/4/2/1:0)          → spine 8 → ch X, sub 1 (M=4)
   *   epubcfi(/6/12!/4/2[id]/6[id]/2/...) → spine 12 → ch Y, sub 2 (M=6)
   *   epubcfi(/6/8!/4/2,/2/1:0,/2/5:10)   → spine 8 → ch X, no sub
   */
  async _cfiToFrameworkHint(attachment, cfi) {
    if (!cfi) return null;
    const spineMatch = cfi.match(/\/6\/(\d+)/);
    if (!spineMatch) return null;
    const cfiSpineRef = parseInt(spineMatch[1], 10);
    if (!Number.isFinite(cfiSpineRef) || cfiSpineRef < 2 || cfiSpineRef % 2 !== 0) return null;
    const targetSpineIndex = cfiSpineRef / 2 - 1;

    const chapters = await this._getEpubChapterCache(attachment);
    if (!chapters) return null;

    let chapterPage = null;
    for (let i = 0; i < chapters.length; i++) {
      if (chapters[i].spineIndex === targetSpineIndex) {
        chapterPage = i + 1; // 1-indexed page in framework
        break;
      }
    }
    if (chapterPage == null) return null;

    // Try to extract subsection: /4/2[..]/M[..]/...  after `!`
    // M = 2 → h1 (chapter title, no subsection); M = 4 → sub 1; M = 6 → sub 2; ...
    const after = cfi.split("!")[1] || "";
    const subMatch = after.match(/^\/4(?:\[[^\]]*\])?\/2(?:\[[^\]]*\])?\/(\d+)/);
    let subIndex = null;
    if (subMatch) {
      const M = parseInt(subMatch[1], 10);
      if (M >= 4 && M % 2 === 0) {
        subIndex = M / 2 - 1; // M=4 → 1, M=6 → 2, ...
      }
    }

    return { chapterPage, subIndex };
  }

  async _navigateEpubToChapter(reader, attachment, chapterNum, sub = {}) {
    const chapters = await this._getEpubChapterCache(attachment);
    if (!chapters) return;

    const target = chapters[chapterNum - 1];
    if (!target) {
      Zotero.log(`[Zhutero] No chapter ${chapterNum} (have ${chapters.length})`, "warning");
      return;
    }

    // Build CFI element path:
    //   chapter only:  /4/2/2/1:0          (body → chapter wrapper → h1 → text)
    //   subsection N:  /4/2/<2*(N+1)>/2/1:0   (... → subsection wrapper → h2 → text)
    //
    // Zotero's EPUB reader needs the CFI to terminate at a text-node
    // offset (`/N:0`); CFIs that end at an element wrapper (e.g. /4/2/4)
    // are accepted but don't actually scroll there.
    let elementPath;
    if (sub.subIndex && sub.subIndex >= 1) {
      elementPath = `/4/2/${2 * (sub.subIndex + 1)}/2/1:0`;
    } else {
      elementPath = `/4/2/2/1:0`;
    }
    const cfi = `epubcfi(/6/${2 * (target.spineIndex + 1)}!${elementPath})`;
    Zotero.debug(
      `[Zhutero/Nav] EPUB navigate: chapter ${chapterNum}` +
      (sub.subIndex ? ` sub ${sub.subIndex}` : "") +
      ` → spine[${target.spineIndex}] (${target.href}) → ${cfi}`
    );

    try {
      reader.navigate({ pageNumber: cfi });
    } catch (e) {
      // Fallbacks: chapter-only CFI, then href forms
      const chapterCfi = `epubcfi(/6/${2 * (target.spineIndex + 1)}!/4/2)`;
      try { reader.navigate({ pageNumber: chapterCfi }); }
      catch (e2) {
        try { reader.navigate({ location: { href: target.href } }); }
        catch (e3) {
          Zotero.log(`[Zhutero] EPUB navigate failed: ${e.message} / ${e2.message} / ${e3.message}`, "warning");
        }
      }
    }
  }

  // ── Utilities ──

  _esc(str) {
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  destroy() {
    this._sidebar?.destroy();
    for (const body of this._panels.keys()) {
      body.ownerDocument.getElementById("zhoutero-style")?.remove();
      body.ownerDocument.querySelector('link[href="zhoutero.ftl"]')?.remove();
    }
    this._panels.clear();
    this._readerSections.clear();
    try { Zotero.ItemPaneManager.unregisterSection(this._tabId); } catch (e) {}
    if (this._observerID) {
      try { Zotero.Notifier.unregisterObserver(this._observerID); } catch (e) {}
      this._observerID = null;
    }
    Zotero.log("[Zhutero] Plugin destroyed");
  }
}
