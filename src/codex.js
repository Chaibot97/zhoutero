/* globals Zotero, Components, Services, ChromeUtils, IOUtils, PathUtils,
   CodexOutline, readerFor, readerPDF, locateQuote, readOutline */
const ZhouteroCodex = (() => {
  const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

  async function executable() {
    const path = Services.prefs.getStringPref("extensions.zhoutero.codexPath", "").trim();
    if (path) {
      if (!PathUtils.isAbsolute(path) || !await IOUtils.exists(path)) {
        throw new Error("请在 Zhoutero 设置中检查 Codex CLI 的绝对路径。");
      }
      return path;
    }
    const candidates = Zotero.isMac ? [
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
      "/Applications/Codex.app/Contents/Resources/codex",
      "/opt/homebrew/bin/codex", "/usr/local/bin/codex",
    ] : [];
    for (const name of candidates) {
      if (await IOUtils.exists(name)) return name;
    }
    try { return await Subprocess.pathSearch("codex"); }
    catch { throw new Error("未找到 Codex CLI。请在 Zhoutero 设置中指定可执行文件路径。"); }
  }

  function environment() {
    // Keep the desktop login and network configuration. Never pass API keys or
    // the parent process's agent/session variables through to the child.
    const vars = Subprocess.getEnvironment();
    return Object.fromEntries(Object.entries(vars).filter(([k]) =>
      /^(HOME|USER|LOGNAME|SHELL|TMPDIR|TEMP|TMP|PATH|LANG|LC_.+|CODEX_HOME|XDG_.+|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|SYSTEMROOT|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(k)));
  }

  function check(job) {
    if (job.stopped) throw new Error(job.stopped);
  }

  function stop(job, reason = "已取消生成。") {
    job.stopped = reason;
    job.proc?.kill().catch(() => {});
  }

  async function drain(pipe, limit) {
    let tail = "", chunk;
    while ((chunk = await pipe.readString())) tail = (tail + chunk).slice(-limit);
    return tail;
  }

  async function invoke(job, command, dir, args, input = "") {
    check(job);
    let proc;
    try {
      proc = await Subprocess.call({
        command, arguments: args, workdir: dir, environment: environment(), stderr: "pipe",
      });
    } catch {
      throw new Error("无法启动 Codex CLI。请检查程序路径和可执行权限。");
    }
    job.proc = proc;
    try {
      check(job);
      const send = async () => {
        if (input) await proc.stdin.write(input);
        await proc.stdin.close();
      };
      const [out, err, result, sent] = await Promise.all([
        drain(proc.stdout, 2000000), drain(proc.stderr, 16000), proc.wait(),
        send().then(() => true, () => false),
      ]);
      check(job);
      if (result.exitCode !== 0 || !sent) {
        const why = out + "\n" + err;
        if (/unauthorized|not logged in|sign in|invalid_grant|401\b|authentication failed/i.test(why)) {
          throw new Error("Codex 登录已失效，请使用 ChatGPT 账号重新登录 Codex CLI。");
        }
        if (/usage limit|quota|rate limit|429\b/i.test(why)) throw new Error("Codex 额度或频率受限，请稍后重试。");
        if (/unexpected argument|unknown feature|unrecognized option/i.test(why)) {
          throw new Error("Codex CLI 版本不支持所需的调用参数，请更新或切换到桌面版 CLI。");
        }
        if (/stream disconnected|timed out|connection|failed to send|network|request failed/i.test(why)) {
          throw new Error("Codex 网络连接失败，请检查 Zotero 进程使用的网络或代理。");
        }
        throw new Error("Codex 调用失败（退出码 " + result.exitCode + "）。请检查 CLI 的登录状态与版本。");
      }
      return { out, err };
    } finally {
      if (proc.exitCode == null) await proc.kill().catch(() => {});
      job.proc = null;
    }
  }

  function parseReply(output) {
    let final, complete = false;
    for (const line of output.trim().split("\n")) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "item.completed" && event.item?.type === "agent_message") final = event.item.text;
      if (event.type === "turn.completed") complete = true;
      if (event.type === "turn.failed") complete = false;
    }
    if (!complete || !final) throw new Error("Codex 未完成导读生成，请重新尝试。");
    try { return JSON.parse(final); }
    catch { throw new Error("Codex 返回的导读格式无效，请重新尝试。"); }
  }

  async function run(att, job, update) {
    const command = await executable();
    const dir = Services.dirsvc.get("TmpD", Components.interfaces.nsIFile).clone();
    dir.append("zhoutero-codex");
    dir.createUnique(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o700);
    const timer = setTimeout(() => stop(job, "生成超过 10 分钟，已停止。"), 600000);
    try {
      update("正在检查 Codex 登录状态…");
      const login = await invoke(job, command, dir.path, ["login", "status"]);
      if (!/logged in using chatgpt/i.test(login.out + login.err)) {
        throw new Error("请先用 ChatGPT 账号登录 Codex CLI。本入口不使用 API Key。");
      }
      const md5 = await att.attachmentHash;
      if (!md5) throw new Error("请先下载 PDF 附件。");
      const reader = await readerFor(att);
      const pdf = await readerPDF(reader);
      if (!pdf) throw new Error("阅读器未就绪，请打开 PDF 后重试。");
      const passages = [];
      let count = 0;
      for (let i = 0; i < pdf.numPages; i++) {
        check(job);
        update("正在提取原文 · 第 " + (i + 1) + " / " + pdf.numPages + " 页");
        const data = await pdf.getPageData(Components.utils.cloneInto({ pageIndex: i }, pdf));
        const page = CodexOutline.indexPage(data.chars || [], i + 1);
        count += page.reduce((sum, p) => sum + p.text.length + 20, 0);
        if (count > 320000) throw new Error("论文过长，超出单次分析上限。请用项目里的分段导读 Skill。");
        passages.push(...page);
      }
      if (!passages.some(p => p.id)) throw new Error("没有可定位的 PDF 原文，请先完成 OCR。");
      check(job);
      const schema = PathUtils.join(dir.path, "outline-schema.json");
      await IOUtils.writeUTF8(schema, JSON.stringify(CodexOutline.schema));
      update("GPT-6.3 Astra · high 正在分析 " + pdf.numPages + " 页原文并撰写双语导读…");
      const { out } = await invoke(job, command, dir.path, [
        ...CodexOutline.args, schema, "-",
      ], CodexOutline.prompt(passages));
      check(job);
      update("正在校验页码和原文…");
      const draft = parseReply(out);
      const fw = readOutline(CodexOutline.compile(draft, passages, md5), { pages: pdf.numPages, md5 });
      const current = await readerPDF(reader);
      if (!current || current !== pdf) throw new Error("PDF 已关闭或更换，请重新打开后生成。");
      async function verify(nodes) {
        for (const node of nodes) {
          check(job);
          for (const quote of node.quotes) {
            if (!await locateQuote(pdf, { page: node.page, quotes: [quote] })) {
              throw new Error(node.id + " 的原文未唯一定位，已停止保存。");
            }
          }
          await verify(node.children);
        }
      }
      await verify(fw.children);
      check(job);
      fw.attachmentKey = att.key;
      return { framework: fw, count: draft.nodes.length };
    } finally {
      clearTimeout(timer);
      await IOUtils.remove(dir.path, { recursive: true, ignoreAbsent: true }).catch(() => {});
    }
  }

  // Only validated, unmerged results are cached. No personal notes or annotations.
  function pendingPath(parent) {
    return PathUtils.join(PathUtils.profileDir, "zhoutero-pending-" + parent.libraryID + "-" + parent.key + ".json");
  }

  async function stash(parent, result) {
    const path = pendingPath(parent);
    await IOUtils.writeJSON(path, result, { tmpPath: path + ".tmp", permissions: 0o600 });
  }

  async function restore(parent) {
    const path = pendingPath(parent);
    if (!await IOUtils.exists(path)) return null;
    const { framework: fw } = await IOUtils.readJSON(path);
    if (!/^[0-9a-f]{32}$/i.test(fw?.sourceMD5) || !/^[A-Z0-9]{8}$/.test(fw.attachmentKey)) {
      throw new Error("暂存导读的 PDF 标识无效。");
    }
    const framework = readOutline(fw, { md5: fw.sourceMD5, pages: Number.MAX_SAFE_INTEGER });
    framework.attachmentKey = fw.attachmentKey;
    return { framework, count: outlineNodes(framework).length };
  }

  async function drop(parent) {
    await IOUtils.remove(pendingPath(parent), { ignoreAbsent: true });
  }

  return { run, stop, stash, restore, drop };
})();
