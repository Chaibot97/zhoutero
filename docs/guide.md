# Zhoutero 使用与开发指南

[返回首页](../README.md) · [安装与首次生成](../README.md#手动安装) · [开发与测试](#开发与测试)

## 生成与保存

**模型与导读质量**　Zotero 按钮和独立 Skill 的生成命令都指定 `gpt-6.3-astra` 和 `model_reasoning_effort="high"`，不修改全局配置，失败时不切换模型。二者共用[阅读规范](../skills/zhutero-outline/references/reading.md)和[调用参数](../skills/zhutero-outline/references/generation.json)。修改后需重新构建并升级 XPI。已生成的导读保持原样。

概览要讲清核心判断、方法、最有力的依据和结论边界。方法节点跟着输入走一遍，实验节点交代比较对象和条件。每个节点可带一条主引文和至多三条同页补充引文，跨页论据分开写。程序核验原文与位置。判断比较是否公平、论据能否支持结论，还需要读者结合原文复核。

**数据与额度**　点击生成会把当前 PDF 的提取文本交给已登录的 Codex 处理，使用现有额度。请只对适合交给 Codex 处理的论文使用此入口。插件不把个人笔记或标注附加到提示词中。调用使用 [Codex 的非交互模式](https://developers.openai.com/codex/noninteractive/)，在独立工作目录通过标准输入传递文本，使用只读沙箱、临时会话和结构化响应。侧栏可随时取消正在分析的任务，已发生的用量仍可能计入额度。

**中文术语**　新导读优先保留英文学术原词，第一次出现时用中文简要说明。涉及实验趋势时会说明指标如何变化，例如用“得分几乎不再提高（plateau）”解释曲线趋平。已有笔记和原文引文不会自动改写。

**重新生成**　已有导读时，点击 **工具 → Codex 重新生成**，再点 **确认重新生成** 才会发送文本和使用额度。选择取消不会启动 Codex。校验完成后会显示新导读的标题和节点数。选择 **确认替换** 后保存。生成和预览期间可以继续在 PDF 上做批注。保存时按批注键读取最新内容，合并新增和修改，排除已删除的批注和本插件生成的灰色高亮。

**保存冲突**　如果导读正文、手动星标或节点笔记有变动，插件会暂停替换。先用 **导出 JSON** 备份旧导读，核对后点 **再次确认保存**。只有主引文与页码能唯一对应时，手动星标和节点笔记才会迁移。PDF 文件、附件或权限变化时会继续阻止写入。可以用 **导出新导读** 单独保存新结果，或选 **放弃新结果** 清除暂存并保留旧导读。

**本机暂存**　校验通过的生成结果保存在当前 Zotero 配置目录的 `zhoutero-pending-*.json`，含论文引文和生成的解读，不含个人批注或节点笔记。重启后打开相应导读可以继续保存，无需再次调用 Codex。保存成功或放弃新结果后清理暂存。若本机写入失败，请在退出前导出新导读。

**个人批注归属**　打开可编辑 PDF 的导读会核对 Zotero 的实际批注，修复旧版错位或缺失的关联。先匹配物理页和引文，再按页内距离选择节点。没有同页节点时，挂到最近一页的节点，距离相同优先前页。批注旁显示实际页码，点击可回到 PDF。此过程不改写 PDF 原批注。手动改写过 HTML 的导读笔记不会在后台自动重建。

### 如果无法生成

- **找不到 CLI**　macOS 下优先寻找 ChatGPT 或 Codex 应用内的 CLI，再检查常用安装路径和 PATH。可在 **Zotero 设置 → Zhoutero → Codex CLI 路径** 填写可执行文件的绝对路径，留空恢复自动查找。本机验证的程序为 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`。
- **登录或版本错误**　通过 Codex 使用 ChatGPT 账号登录，在终端用对应 CLI 的 `login status` 检查。此入口仅接受 ChatGPT 登录，避免改用 API Key 计费。若版本不支持 `exec --ignore-user-config` 和 `--output-schema`，更新 Codex 或指定支持这些参数的 CLI。
- **网络问题**　请检查启动 Zotero 的环境能否连接 Codex。终端中单独配置的代理可能不会传给从桌面启动的 Zotero。
- **文本不足或过长**　图片扫描件需先补充 OCR 文本层。一键入口使用阅读器的文本层，不解析纯图片。单次索引上限约 32 万字符，包含定位编号开销。单次生成限时 10 分钟，超出时会中止。独立 Skill 的自动生成沿用这两个限制。
- **PDF 关闭、编号无效或引文不唯一**　生成期间保持对应 PDF 打开。插件只保存所有节点都能在阅读器中定位的结果。失败时可在同一附件重试。

**快速试读**　解压 [双页示例](https://github.com/Chaibot97/zhoutero/releases/download/v1.6.2/zhoutero-demo-1.6.2.zip)，将 `sample.pdf` 放在临时文献条目下并点击生成。也可以在 **更多 → 导入 JSON** 直接打开 `sample.zhutero.json` 离线试读 4 个固定节点。模型生成的节点数和措辞会有变化。

## 阅读、笔记与恢复

| 操作 | 预期结果 |
| --- | --- |
| 导读位置 | 在 **工具 → 导读位置**（尚无导读时点 **更多**）或 **Zotero 设置 → Zhoutero → PDF 阅读器** 选择 **仅左栏**、**仅右栏** 或 **双栏**。默认双栏，所有 PDF 共用这一设置，重启后保留。只切换 Zhoutero 入口，文献库和原生侧栏仍可使用 |
| 左栏 | 点击左侧的戴眼镜猪鼻图标，悬停显示「Zhoutero · 论文导读」。双栏模式下也可从右侧点 **左栏**。导读占满侧栏内容区，点击原生缩略图、批注或目录即可切回 |
| 中 / 英 / 中英 | 即时切换标题、概览和节点说明，左右栏同步记住选择。原文、个人笔记与导出文件保持原样。单语内容原样显示 |
| 语义顺序 | 默认按论证关系展示树，正文与附录的相关证据可以相邻 |
| 原文顺序 | 在 PDF 阅读器中显示平铺的节点列表。先按物理页码，再按主引文在 PDF.js 页内文本中的起点升序排列。全部定位成功后自动隐藏核对提示，无法唯一定位时显示数量。切回语义顺序会恢复层级。左右栏同步，当前会话按条目记住选择 |
| ☆ / ★ | 页码前点击星号可以标记或取消核心节点。手动选择写入 Zotero 导读笔记，导出和恢复 JSON 时保留，优先于自动建议 |
| 全部折叠 / 全部展开 | 收拢到一级标题或展开所有层级和摘要，单个三角仍可独立操作 |
| 工具 | 保存导读后自动收起生成、导入导出、批注和阅读选项。无导读时用 **更多** 打开手动工具 |
| 单击标题或页码 | 在指定物理页匹配第一条完整引文，短暂指出原文位置。匹配不到或有歧义时打开正确页并显示提示 |
| 显示引文 | 在摘要下显示各节点的原文片段，初始关闭 |
| 跟随页码 | 翻页时标出当前页或最近前页的首个节点，展开所需父节点。仅在 PDF 阅读器中提供，初始关闭 |
| 编辑节点笔记 | 鼠标移至节点后点击笔记图标。保存到父条目下的导读笔记，重开附件后可继续编辑 |
| 生成批注 | 仅为匹配唯一的引文创建灰色标注。已生成的同页同文高亮会跳过 |
| 清除批注 | 将带有本插件生成标记且附件键、标注键均一致的高亮移入回收站，同步清理打开此 PDF 的阅读器中的残留高亮。保留大纲、个人高亮与旧版 Zhutero 生成的标注 |
| 导出 JSON | 导出含 `framework` 的备份。还原时在对应 PDF 导入这份备份，确认替换 |

- 旧导读可以直接切换顺序。切换视图不会调用 Codex，也不会修改笔记。同一位置的节点保留原先的先后关系。页内顺序依赖 PDF 文本层，复杂双栏、表格和扫描件可能存在提取偏差。无法唯一匹配主引文时，节点单独列在末尾，不混入已定位的段落。
- 新导读由 Codex 优先标出核心判断、方法创新和关键证据。未带核心标记的旧版导读会在本地按概览与各节点的词语重合程度推荐少量节点。悬停在实心星上可查看来源。只有手动修改才会把选择保存到旧笔记。
- 导入默认创建或更新一条导读笔记，不生成永久高亮。每个父条目共用一份导读，导读绑定到导入时的附件。新格式包含 `sourceMD5`，PDF 字节不同会拒绝导入。旧 JSON 可能缺少文件指纹，应自行核对版本。
- 请在侧栏编辑节点笔记。直接修改 Zotero 的托管笔记可能破坏内部 JSON，后续保存还会重写其可见内容。备份 JSON 只用于恢复导读，无法还原已删除的 Zotero 原生标注。
- 手动导入的导读遇到连字或断行差异时，可能回退到页级定位。外部模型配置为独立的可选功能，只有设置密钥并主动选择该入口时使用。外部模型和 EPUB 导航未纳入本次验收。

## 可选的手动流程

没有导读时点 **更多**，已有导读时点 **工具**。其中保留复制 Codex 指令、导入、粘贴、导出和批注操作。需要自行定制分析重点，或希望将 JSON 交给其他阅读器时，可在本项目的 Codex 会话中使用已配置的 `$zhutero-outline` 阅读 Skill。此独立流程需要 Python、PyMuPDF 和已登录的 Codex CLI。也可运行 `python3 skills/zhutero-outline/scripts/outline.py generate paper.pdf --focus '重点检查消融实验的对照条件'`。

```text
$zhutero-outline 为 ./paper.pdf 生成中英双语、段落级原文锚定的论文导读。
按原文顺序说明假设、方法、实验对照、关键证据和局限。校验后输出到当前项目目录。
```

### 在其他 Codex 项目使用

在本仓库内工作时可跳过本节。[Codex 插件包](https://github.com/Chaibot97/zhoutero/releases/download/v1.6.2/zhoutero-codex-1.6.2.zip) 包含一个本地插件市场。若希望跨项目启用，请先把 ZIP 放入仓库的 `build/` 目录，或按下文从源码构建。在仓库根目录执行以下命令，保留解压后的市场目录。命令会修改当前用户的 Codex 插件配置。

```sh
MARKET="$HOME/.local/share/zhoutero/market-1.6.2"
mkdir -p "$MARKET"
unzip -q -o build/zhoutero-codex-1.6.2.zip -d "$MARKET"
CODEX="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
"$CODEX" plugin marketplace add "$MARKET"
"$CODEX" plugin add zhoutero@zhoutero-local
"$CODEX" plugin list --marketplace zhoutero-local
```

这里使用开发机上的 Codex CLI 路径。其他安装方式可将 `CODEX` 设为可用的 `codex` 程序路径。重开会话后使用 `$zhutero-outline`。插件包包含 Skill 和校验脚本，解析 PDF 所用的 Python 环境还需安装 PyMuPDF。

## 开发与测试

本机验证环境为 Node.js 22、Python 3.9 和 PyMuPDF 1.26.5。首次配置可使用独立虚拟环境。只需运行项目已有的 XPI 时可跳过构建。

```sh
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r requirements.txt
npm ci --ignore-scripts
npm test
```

`npm run build` 生成 Zotero XPI、Codex 插件包和试读示例。`npm test` 会先重新构建，再运行 JavaScript 与 Python 测试。单独验证提取、编译和校验可用下列命令。

```sh
SCRIPT=skills/zhutero-outline/scripts/outline.py
PDF=tests/fixtures/sample.pdf
python3 "$SCRIPT" extract "$PDF" -o tmp/index.json
python3 "$SCRIPT" build "$PDF" tests/fixtures/sample.draft.json -o tmp/demo.zhutero.json --report tmp/report.json
python3 "$SCRIPT" validate "$PDF" tmp/demo.zhutero.json
```

[格式说明](../skills/zhutero-outline/references/format.md) 解释索引、草稿和最终 JSON 的区别。构建发现引文不存在、前缀重复、页码越界或 ID 冲突时会退出并报告原因，保留此前的有效文件。

### Codex 插件试装

`python3 tests/codex_install.py` 使用临时 `CODEX_HOME` 解压、添加市场、安装和查询状态，再运行安装后的脚本，并与双页示例逐字节比较。默认选择本机应用内的 Codex CLI 或 PATH 中的 `codex`，也可通过 `CODEX_BIN` 指定。此测试不会启动模型会话。

### Zotero 实机测试

测试脚本会启动独立的 Zotero 进程，使用新建的临时配置和空数据库，关闭自动同步与本地 HTTP 服务，退出后只读检查临时数据库。默认使用 macOS 应用路径，可设置 `ZOTERO_BIN` 指定程序。测试目录会在开始时输出，含日志与临时导入的论文。

```sh
npm run test:zotero
python3 tests/zotero/run.py --test-picker
```

第一条使用原样 XPI 通过粘贴导入。第二条仅在临时副本中预设文件路径，测试导出、取消覆盖、替换、页级回退和从文件恢复。系统文件选择窗口中的人工选取未自动化。

下列两项专门验证一键生成。第一项在独立配置中使用测试程序模拟命令行的响应，覆盖取消、错误登录、校验失败、额度受限、放弃新结果和确认替换。第二项调用已登录的真实 Codex CLI，默认只处理双页示例，会使用 Codex 额度。可在 `--codex-live` 后传入一份需要测试的本地 PDF。

```sh
python3 tests/zotero/run.py --codex-scenarios
python3 tests/zotero/run.py --codex-live
```

真实论文的手动导入回归测试使用 [Adam v9](https://arxiv.org/abs/1412.6980v9)、[ResNet v1](https://arxiv.org/abs/1512.03385v1) 和 [Transformer v7](https://arxiv.org/abs/1706.03762v7)。将对应 PDF 按下列文件名放入 `tmp/papers/`，使用 PyMuPDF 1.26.5 复现段落 ID。[三篇论文的导读样例](../tests/guides)各有 10 个双语节点。样例保存了分析、段落编号、片段范围和校验值。下方脚本会用对应的本地 PDF 重建引文，产出位于 `tmp/papers/` 的 `*.zhutero.json`。论文、临时索引和引文都不进入插件包。

```sh
python3 tests/prepare_papers.py
python3 tests/zotero/run.py tests/fixtures/sample.pdf tmp/papers/1412.6980v9.pdf tmp/papers/1512.03385v1.pdf tmp/papers/1706.03762v7.pdf
```

详见[分阶段开发与验收记录](../DEVELOPMENT_PLAN.md)。

## 来源和版本管理

- 保留上游 [Zhutero](https://github.com/chrisyangqn/zotero-zhutero) 的 Git 历史，基线为 [37a412d](https://github.com/chrisyangqn/zotero-zhutero/commit/37a412d6c3cf25c61aa1242546504e16940102dc)。原项目作者为 qinuoyang。
- 使用独立插件 ID `zhoutero@local.mentat` 和偏好设置前缀 `extensions.zhoutero.`。本地版更新地址使用保留域名 `.invalid`，升级时请手动安装新 XPI。构建不向日常 Zotero 配置目录写文件。
- 猪鼻图标改编自 Twitter 的 [Twemoji](https://github.com/jdecked/twemoji)，在原图基础上增加圆框眼镜，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。
