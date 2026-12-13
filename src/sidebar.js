// Zotero 10 mounts the PDF sidebar on demand. Keep the native views mounted
// and switch back to them without replacing their React components.
class OutlineSidebar {
  constructor(plugin) {
    this.plugin = plugin;
    this.entries = new Map();
    this.pref = "extensions.zhoutero.sidebar";
    this.observer = Zotero.Prefs.registerObserver(this.pref, () => {
      for (const entry of this.entries.values()) entry.sync();
      plugin._syncSidebarMode();
    }, true);
    this.onToolbar = ({ reader }) => this.attach(reader);
    Zotero.Reader.registerEventListener("renderToolbar", this.onToolbar, plugin.id);
    for (const reader of Zotero.Reader._readers) this.attach(reader);
  }

  get mode() {
    const mode = Services.prefs.getStringPref(this.pref, "both");
    return ["left", "right"].includes(mode) ? mode : "both";
  }

  attach(reader) {
    const doc = reader._iframeWindow?.document;
    const item = Zotero.Items.get(reader.itemID);
    if (!doc?.body || !item?.isPDFAttachment()) return;
    const old = this.entries.get(reader);
    if (old?.doc === doc) return old;
    old?.destroy();
    const plugin = this.plugin;
    const entry = { doc, active: false };
    let host, tab, bar, body;
    const detach = () => {
      if (body) plugin._panels.delete(body);
      bar?.removeEventListener("click", onNative);
      host?.classList.remove("zt-reading");
      tab?.remove();
      body?.remove();
      host = tab = bar = body = null;
    };
    const select = active => {
      entry.active = active;
      if (!host) return;
      host.classList.toggle("zt-reading", active);
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      body.hidden = !active;
      if (active && !plugin._panels.has(body)) {
        const panel = Object.create(plugin);
        panel._readerPane = true;
        panel._leftReader = reader;
        panel._editable = item.isEditable() && !!getParentItem(item)?.isEditable();
        plugin._panels.set(body, panel);
        panel._renderPanel(body, item);
      }
    };
    const onNative = event => {
      const target = event.target.closest('[role="tab"]');
      if (target && target !== tab) select(false);
    };
    entry.sync = () => {
      if (!host) return;
      if (this.mode === "right") {
        select(false);
        tab.remove();
      } else if (!tab.isConnected) {
        bar.appendChild(tab);
      }
    };
    const mount = () => {
      const next = doc.getElementById("sidebarContainer");
      if (host && host !== next) detach();
      if (!next || host) return;
      const group = next.querySelector('.sidebar-toolbar [role="tablist"]');
      const content = next.querySelector("#sidebarContent");
      if (!group || !content) return;
      host = next;
      bar = group;
      tab = doc.createElement("button");
      tab.id = "zhoutero-tab";
      tab.className = "toolbar-button";
      tab.title = "Zhoutero · 论文导读";
      tab.setAttribute("aria-label", tab.title);
      // Static SVG bundled in this XPI, shared with the right-hand section.
      tab.innerHTML = plugin._logo;
      tab.firstElementChild.setAttribute("aria-hidden", "true");
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", "zhoutero-left");
      tab.addEventListener("click", () => select(true));
      bar.addEventListener("click", onNative);
      body = doc.createElement("div");
      body.id = "zhoutero-left";
      body.setAttribute("role", "tabpanel");
      body.setAttribute("aria-labelledby", tab.id);
      content.appendChild(body);
      plugin._injectCSS(body);
      entry.sync();
      select(entry.active);
    };
    // Watch only the native sidebar's lifecycle, never PDF text or annotations.
    const observer = new doc.defaultView.MutationObserver(mount);
    observer.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    const wrapper = doc.querySelector("#sidebarContainer")?.parentElement ||
      doc.getElementById("sidebarToggle")?.closest(".toolbar")?.parentElement?.nextElementSibling;
    if (wrapper) observer.observe(wrapper, { childList: true });
    entry.show = () => {
      if (!doc.getElementById("sidebarContainer")) doc.getElementById("sidebarToggle")?.click();
      mount();
      select(true);
    };
    // The saved last-page index may lag the visible PDF after a sidebar resize.
    // Keep Zotero's file notifier as a fallback when PDF.js isn't ready yet.
    let bus;
    const onPage = () => {
      for (const panel of plugin._panels.values()) {
        if (panel._followPage) panel._syncPage([reader.itemID]);
      }
    };
    entry.watchPages = () => {
      const next = reader._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication?.eventBus;
      if (!next?.on || bus === next) return;
      bus?.off("pagechanging", onPage);
      bus = next;
      bus.on("pagechanging", onPage);
    };
    entry.destroy = () => {
      try { bus?.off("pagechanging", onPage); } catch { /* PDF frame already closed */ }
      observer.disconnect();
      doc.defaultView?.removeEventListener("unload", entry.destroy);
      detach();
      doc.getElementById("zhoutero-style")?.remove();
      this.entries.delete(reader);
    };
    this.entries.set(reader, entry);
    doc.defaultView.addEventListener("unload", entry.destroy, { once: true });
    mount();
    return entry;
  }

  async showLeft(item, framework) {
    // Keep the right section accessible if the reader cannot mount its tab.
    const previous = this.mode;
    if (previous === "right") Services.prefs.setStringPref(this.pref, "both");
    try {
      await this.open(item, framework);
      if (this.mode === "both") Services.prefs.setStringPref(this.pref, "left");
    } catch (e) {
      if (previous === "right") Services.prefs.setStringPref(this.pref, previous);
      throw e;
    }
  }

  async open(item, framework) {
    const reader = await readerFor(outlineAttachment(item, framework));
    if (this.mode === "right") return;
    const entry = this.attach(reader);
    if (!entry) throw new Error("请先打开 PDF 阅读器。");
    entry.show();
    for (let i = 0; i < 25; i++) {
      if (entry.doc.querySelector("#zhoutero-left:not([hidden]) .zt-container")) return;
      await Zotero.Promise.delay(60);
    }
    throw new Error("左侧栏不可用，请使用右侧导读。");
  }

  destroy() {
    Zotero.Prefs.unregisterObserver(this.observer);
    Zotero.Reader.unregisterEventListener("renderToolbar", this.onToolbar);
    for (const entry of this.entries.values()) entry.destroy();
  }
}
