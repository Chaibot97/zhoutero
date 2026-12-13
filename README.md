# <img src="content/icon-64.png" alt="" width="40" align="absmiddle"> Zhoutero

**在 Zotero 里读论文，点一下导读就能回到原文。** Zhoutero 调用本机的 Codex CLI，把研究问题、方法、关键证据和局限整理成中英双语大纲。导读保存在文献条目下，重开 PDF 就能接着读。

[下载 v1.6.2 安装包](https://github.com/Chaibot97/zhoutero/releases/download/v1.6.2/zhoutero-1.6.2.xpi) · [手动安装](#手动安装) · [Agent 安装提示词](#agent-安装提示词) · [使用与开发指南](docs/guide.md)

## 演示 · Attention Is All You Need

读到 Transformer 的注意力公式时，想弄清楚每个位置究竟从哪里取信息？点击左栏的 **「注意力怎样决定从每个位置读取多少信息？」**，右侧 PDF 就会跳到第 4 页的 §3.2.1，短暂标出作者解释计算过程的那句话。对照上方的图 2 和下方的公式 (1)，就能把文字、图和公式连起来读。

![Zotero 10 实机截图。左侧是中英双语原文顺序导读，右侧是 Attention Is All You Need 第 4 页，蓝色标出缩放点积注意力的计算步骤。](docs/images/attention-is-all-you-need.png)

<details>
<summary>再看一个例子 · 为什么要除以键维度的平方根？</summary>

切到中文，点击下一个节点。导读解释了缩放对点积方差的影响，右侧蓝色标记定位到论文中给出的解释。作者推测，点积过大可能让 softmax 进入梯度很小的区域。点击定位不会留下永久高亮。

![中文导读与原文对照，定位到作者对 softmax 梯度的解释。](docs/images/attention-scaling.png)

</details>

截图来自 macOS 上的 Zotero 10.0.10 和 Zhoutero 1.6.2，载入此前用 Codex 生成的 32 节点导读。论文及图 2 出自 Vaswani 等人的 [Attention Is All You Need，arXiv v7](https://arxiv.org/abs/1706.03762v7)。

## 手动安装

适用于 **Zotero 10.0.x**，已在 macOS 版 10.0.10 测试。安装 XPI 不需要 Node.js、Python 或单独安装 Skill。

1. 用有仓库访问权限的 GitHub 账号打开 [v1.6.2 发布页](https://github.com/Chaibot97/zhoutero/releases/tag/v1.6.2)，在 **Assets** 下载 `zhoutero-1.6.2.xpi`，保留原文件，无需解压。
2. 在 Zotero 选择 **工具 → 插件 → 齿轮 → 从文件安装插件**（Tools → Plugins → Install Plugin From File…）。选中 XPI，确认 **Zhoutero 1.6.2** 的启用开关已打开。旧版 Zhoutero 可直接升级。
3. 在 Zotero 打开一篇带文本层、挂在可编辑文献条目下的 PDF。展开左栏，点戴眼镜的猪鼻图标。也可以从右侧 **Zhoutero · 论文导读** 进入。
4. 要生成新导读，请先确保本机 Codex CLI 已用 ChatGPT 账号登录。点击 **Codex 生成导读**，保持 PDF 打开。校验通过后，点击任一节点检查原文跳转。

**数据和额度**　生成时，插件把 PDF 提取文本交给 Codex，使用已有额度，无需额外 API Key。个人笔记和批注不会附加到提示词。当前使用 `gpt-6.3-astra`，推理强度为 `high`。如果找不到 CLI，可在 **Zotero 设置 → Zhoutero → Codex CLI 路径** 指定可执行文件的绝对路径。

**先试读，不调用模型**　下载并解压[双页练习样例](https://github.com/Chaibot97/zhoutero/releases/download/v1.6.2/zhoutero-demo-1.6.2.zip)，把 `sample.pdf` 添加为测试条目的附件。打开 PDF，选择 **更多 → 导入 JSON**，载入同包的 `sample.zhutero.json`。练习包使用一篇虚构的短文，共 4 个节点。要复现上方的阅读场景，请下载 [Transformer 论文 v7](https://arxiv.org/pdf/1706.03762v7)，再用第 4 步生成导读。

## Agent 安装提示词

将下面整段复制给能操作本机的 Codex 或其他 Agent。这段提示词只要求安装和验证，不要求发起论文分析。

```text
请在我的日常 Zotero 中安装或升级并启用 Zhoutero 1.6.2。

1. 检查本机 Zotero 版本和日常使用的配置。要求 Zotero 10.0.x。
   如果已启用相同版本，核验后跳过重复安装。发现更新版本时不要降级。
2. 用已登录且有权限的 GitHub 账号，从私人仓库 Chaibot97/zhoutero 下载指定版本。
   可以在新建的临时目录中执行
   gh release download v1.6.2 -R Chaibot97/zhoutero -p zhoutero-1.6.2.xpi
   核对 XPI 中 manifest.json 的插件 ID 为 zhoutero@local.mentat，版本为 1.6.2。
   文件 SHA-256 应为 1132e4568d46974ebab6a2cef789af3792721d934324510244d8897f87553bd7。
   如无仓库权限、版本不兼容或校验失败，请停止并说明原因。
3. 通过 Zotero 的插件管理器从文件安装 XPI，按要求完成安装确认并启用。
   保留已有的导读位置、笔记、星标和 PDF 批注。不要重新生成或替换导读。
4. 在插件管理器核实版本与启用状态。检查阅读器里能否看到 Zhoutero 入口。
   检查 Codex CLI 是否可用，能否通过 codex login status 确认已用 ChatGPT 登录。
   不要读取或输出密钥，不修改全局模型配置，不调用模型。
5. 请分别报告安装版本、启用状态、阅读器入口和 CLI 登录状态。
   若需我亲自登录，请说明具体步骤，未验证的项目不要标为通过。
```

## 阅读时怎么用

| 想做什么 | 在导读中操作 |
| --- | --- |
| 快速看懂主张和证据 | 选 **语义顺序**，按论证关系展开。点击页码旁的 ☆ / ★ 可以调整重点 |
| 跟着 PDF 逐段读 | 选 **原文顺序**，按物理页和页内引文位置排序。无法唯一定位的节点单列在末尾 |
| 只用左栏 | 在 **工具 → 导读位置** 选 **仅左栏**。没有导读时点 **更多**。也可在 Zotero 设置里切回右栏或双栏 |
| 对照术语和原文 | 切换 **中 / 英 / 中英**，在 **工具** 里打开 **显示引文** 或 **跟随页码** |
| 边生成边批注 | 继续在 PDF 中批注，保存导读时自动合并。若导读本身也有修改，可核对后再次确认，或导出暂存结果 |

重新生成前建议先在 **工具 → 导出 JSON** 备份。只有页码和主引文能唯一对应时，手动星标和节点笔记才会迁移。引文能定位只说明找到了原文，重要判断仍需结合上下文核对。

## 从源码构建

在仓库根目录使用 Node.js 22 和 npm 执行以下命令，生成的安装包位于 `build/zhoutero-1.6.2.xpi`。

```sh
npm ci --ignore-scripts
npm run build
```

[使用与开发指南](docs/guide.md) 包含故障排查、独立 Codex Skill 安装和测试命令。[开发与验收记录](DEVELOPMENT_PLAN.md) 汇总了 Zotero 实机测试。

Zhoutero 基于 [Zhutero v1.0.6.17](https://github.com/chrisyangqn/zotero-zhutero/tree/v1.0.6.17) 开发，使用独立插件 ID。图标改编自 [Twemoji](https://github.com/jdecked/twemoji) 的猪鼻图标，增加了圆框眼镜，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。
