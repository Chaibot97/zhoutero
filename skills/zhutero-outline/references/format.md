# 段落索引、草稿与导入文件

## 自动生成

`generate` 与 Zotero 按钮共用 [阅读规范](reading.md) 和 [模型参数与输出结构](generation.json)。两端都把原文分成短片段。模型填写主编号 `anchor` 及同页的补充编号 `support`，程序回填原文与物理页码。点击节点跳到主引文，展开引文可以阅读全部依据。单次调用的片段编号只在本次有效，与下方离线段落编号独立。

自动生成时，模型为每个节点填写布尔值 `core`，标明是否属于核心论点、关键方法或重要证据。离线草稿和旧版导读可省略此字段。可选的布尔值 `starred` 记录读者手动选择，显式设为 false 会取消自动星标。模型不能代替读者填写此项。

PDF 阅读器切到原文顺序时，会按物理页和主引文在该页文本中的位置排序。语义树、节点编号和引文顺序均保持原样，导出的文件仍使用语义树。

## 索引

`extract` 输出 `sourceMD5` 和 `pages`。每页有从 1 开始的物理页码 `page` 及 `paragraphs`。段落 ID 如 `p2.3`，表示物理第 2 页的第 3 个文本块。块内换行和空白已折叠成一个空格。一个块可能只有半个段落，双栏与公式附近的阅读顺序需结合原 PDF 判断。不要手工修订索引。

## 草稿

以下内容来自随项目附带的双页示例。真实任务只用待分析论文中的原文。可在根对象附上索引中的 `sourceMD5` 以便检查来源。

```json
{
  "title": "重读与记忆 | Rereading and recall",
  "thesis": "同样的阅读时间里，能回头看原文的人会记住更多细节吗？在这个小样本示例中，允许重读的一组平均多回忆出两个细节。研究没有测量这种差异能维持多久。\nEN: With the same reading time, do people remember more if they can look back? In this small illustrative study, the group allowed to reread recalled two more details on average. The study did not measure how long the difference lasted.",
  "children": [
    {
      "label": "回头看能帮助回忆吗？ | Does rereading help recall?",
      "type": "chapter",
      "summary": "作者想知道，允许读者再读一遍，能否让他们记住更多内容。\nEN: The authors ask whether readers remember more when they can read a passage again.",
      "anchors": [
        {
          "paragraph": "p1.2",
          "text": "Does a second reading help recall?",
          "type": "heading"
        }
      ],
      "children": [
        {
          "label": "时间相同，只有一组能回头看 | Equal time, different access to the text",
          "type": "argument",
          "summary": "两组读同一段文字，时间也一样。只有第二组可以回头看原文。\nEN: Both groups had the same passage and time budget. Only the second group could look back.",
          "anchors": [
            {
              "paragraph": "p1.4",
              "text": "Only the second group was allowed to revisit the text."
            },
            {
              "paragraph": "p1.3",
              "text": "Two groups read the same passage under a fixed time budget."
            }
          ]
        }
      ]
    },
    {
      "label": "第二组平均多记住两个细节 | Two more details on average",
      "type": "chapter",
      "summary": "按回忆出的细节数量比较，第二组平均比第一组多说出两个。\nEN: The second group recalled an average of two more details than the first.",
      "anchors": [
        {
          "paragraph": "p2.3",
          "text": "The second group recalled two more details on average."
        }
      ],
      "children": [
        {
          "label": "这种差异能保持多久？ | How long does the difference last?",
          "type": "argument",
          "summary": "这次测试的样本很小，也没有测长期记忆，因而无法判断差异能持续多久。\nEN: The sample was small and long-term retention was not measured, so the duration of the difference is unknown.",
          "anchors": [
            {
              "paragraph": "p2.4",
              "text": "The sample was small and long-term retention was not measured."
            }
          ]
        }
      ]
    }
  ]
}
```

- `chapter` 表示论证阶段，`argument` 表示论点，`subpoint` 表示定义、证据或限定条件。各节点都需要至少一个锚点，优先用能直接支持解读的正文。标题锚点用 `heading`。
- 首锚点用于跳转。保持原始大小写、标点、连字和断词，选择一个块内连续片段。完整引文及首引文开头的 100 个 UTF-16 单元均须在页内唯一。重复时更换起点，避免通用小标题。跨页证据拆成子节点。
- 脚本依据 ID 在原 PDF 中查找引文，自动分配节点 ID 并回填物理页码。无需提供坐标。节点 ID 如手工指定必须全树唯一。
- 产物根对象包含 `title`、`thesis`、`children` 及可选兼容字段 `sourceMD5`。后者用于和 Zotero 的文件指纹比对。节点包含 `id`、`type`、`label`、`summary`、`page`、`quotes` 和 `children`。每条 `quotes` 记录页码、原文和类型。
- `validate` 也能检查导出外壳中的 `framework`。遇到旧版缺失引用的导读，先按本格式补齐证据。无法还原原文时保留旧文件并报告原因。
