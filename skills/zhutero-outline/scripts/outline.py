#!/usr/bin/env python3
"""Create a page index and compile grounded bilingual outlines for Zhoutero."""
import argparse
from hashlib import md5
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata

try:
    import pymupdf
except ImportError:
    sys.exit("Install PyMuPDF in this Python environment: python3 -m pip install pymupdf")


def write_json(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8",
                                         delete=False) as f:
            temp = Path(f.name)
            json.dump(data, f, indent=2, ensure_ascii=False, allow_nan=False)
            f.write("\n")
        os.replace(temp, path)
    finally:
        if temp:
            temp.unlink(missing_ok=True)


def paragraphs(page):
    # Keep the PDF's block order unless two populated columns have a clear gutter.
    blocks = [b for b in page.get_text("blocks") if b[6] == 0 and b[4].strip()]
    mid = page.rect.width / 2
    left = [b for b in blocks if b[2] < mid and len(b[4]) > 60]
    right = [b for b in blocks if b[0] > mid and len(b[4]) > 60]
    if len(left) >= 2 and len(right) >= 2:
        # Treat wide headers, equations and figures as boundaries between column bands.
        ordered, band = [], []
        for b in sorted(blocks, key=lambda x: (x[1], x[0])):
            if b[0] < mid - 10 and b[2] > mid + 10:
                ordered.extend(sorted(band, key=lambda x: x[0] >= mid))
                ordered.append(b)
                band = []
            else:
                band.append(b)
        blocks = ordered + sorted(band, key=lambda x: x[0] >= mid)
    return [{"id": f"p{page.number + 1}.{n}", "text": " ".join(b[4].split())}
            for n, b in enumerate(blocks, 1)]


def extract(pdf):
    raw = pdf.read_bytes()
    with pymupdf.open(stream=raw, filetype="pdf") as doc:
        if doc.needs_pass:
            raise ValueError("PDF requires a password. Provide an unlocked copy.")
        pages = [{"page": page.number + 1, "paragraphs": paragraphs(page)} for page in doc]
    if not any(p["paragraphs"] for p in pages):
        raise ValueError("No text layer. Run OCR first, then use the same OCR PDF in Zotero.")
    # A file identity check compatible with Zotero.Item.attachmentHash, not a signature.
    return {"sourceMD5": md5(raw).hexdigest(), "pages": pages}


def required(obj, field, where):
    val = obj.get(field)
    if not isinstance(val, str) or not val.strip():
        raise ValueError(f"{where}: missing {field}")
    return val.strip()


def search_key(text):
    return "".join(unicodedata.normalize("NFKC", text).lower().split()).replace("\u00ad", "")


def compile_outline(index, data, *, native=False):
    if not isinstance(data, dict):
        raise ValueError("Expected an outline object")
    if native:
        data = data.get("framework", data)
    if not isinstance(data, dict) or data.get("sourceMD5", index["sourceMD5"]) != index["sourceMD5"]:
        raise ValueError("Wrong PDF version or invalid framework")
    ids = set()
    by_id = {p["id"]: (page["page"], p["text"]) for page in index["pages"]
             for p in page["paragraphs"]}
    report = {"nodes": 0, "quotes": 0}
    page_keys = [search_key(" ".join(p["text"] for p in pg["paragraphs"]))
                 for pg in index["pages"]]

    def convert(node, loc, depth):
        if not isinstance(node, dict) or depth > 16:
            raise ValueError(f"{loc}: invalid node or excessive nesting")
        report["nodes"] += 1
        node_id = node.get("id", None if native else f"n{report['nodes']}")
        if not isinstance(node_id, str) or not node_id.strip() or node_id in ids:
            raise ValueError(f"{loc}: missing or duplicate id {node_id!r}")
        ids.add(node_id)
        refs = node.get("quotes" if native else "anchors")
        if not isinstance(refs, list) or not refs:
            raise ValueError(f"{loc}: missing evidence")
        quotes = []
        for i, ref in enumerate(refs):
            if not isinstance(ref, dict):
                raise ValueError(f"{loc}: invalid evidence")
            context = f"{loc} [{node_id}] anchor {i + 1}"
            text = required(ref, "text", context)
            if native:
                page = ref.get("page")
                if type(page) is not int or not 1 <= page <= len(index["pages"]):
                    raise ValueError(f"{context}: page out of range")
                candidates = [p["text"] for p in index["pages"][page - 1]["paragraphs"]]
            else:
                pid = required(ref, "paragraph", context)
                context += f" {pid}"
                if pid not in by_id:
                    raise ValueError(f"{context}: unknown paragraph")
                page, original = by_id[pid]
                candidates = [original]
            match = next((p for p in candidates if text in p), None)
            if not match:
                raise ValueError(f"{context}: not a verbatim passage on page {page}")
            if quotes and page != quotes[0]["page"]:
                raise ValueError(f"{context}: use separate nodes for different pages")
            # Upstream slices the first quote at 100 JS UTF-16 code units.
            prefix = text.encode("utf-16-le")[:200].decode("utf-16-le", "ignore")
            haystack = page_keys[page - 1]
            for part in ([text, prefix] if not i else [text]):
                key = search_key(part)
                if not key or haystack.find(key) < 0 or haystack.find(key) != haystack.rfind(key):
                    raise ValueError(f"{context}: ambiguous quote or prefix on page {page}")
            start = match.index(text)
            kind = ref.get("type", "content")
            if kind not in ("heading", "content"):
                raise ValueError(f"{context}: unknown quote type")
            quotes.append({"page": page, "text": match[start:start + len(text)], "type": kind})
            report["quotes"] += 1
        first = quotes[0]["page"]
        if (native or "page" in node) and (type(node.get("page")) is not int or node["page"] != first):
            raise ValueError(f"{loc}: page disagrees with the first quote")
        children = node.get("children", [] if not native else None)
        if not isinstance(children, list):
            raise ValueError(f"{loc}: children must be an array")
        if node.get("type") not in ("chapter", "argument", "subpoint"):
            raise ValueError(f"{loc}: unsupported node type")
        flags = {k: node[k] for k in ("core", "starred") if isinstance(node.get(k), bool)}
        return {**flags, "id": node_id, "label": required(node, "label", loc),
                "type": node["type"], "page": first,
                "summary": required(node, "summary", loc), "quotes": quotes,
                "children": [convert(c, f"{loc}.{j}", depth + 1)
                             for j, c in enumerate(children, 1)]}

    if not isinstance(data.get("children"), list) or not data["children"]:
        raise ValueError("No outline nodes")
    result = {"title": required(data, "title", "root"), "thesis": required(data, "thesis", "root"),
              "sourceMD5": index["sourceMD5"],
              "children": [convert(c, str(n), 1) for n, c in enumerate(data["children"], 1)]}
    return result, report


def passages(index):
    rows, anchors = [], {}
    for page in index["pages"]:
        blocks = page["paragraphs"]
        full = search_key(" ".join(p["text"] for p in blocks))
        i = 0
        for block in blocks:
            for sentence in re.split(r'(?<=[。！？])|(?<=[.!?])\s+(?=[A-Z0-9“"（(])', block["text"]):
                rest = sentence.strip()
                while rest:
                    end = len(rest)
                    if end > 380:
                        space = rest.rfind(" ", 160, 351)
                        end = space if space > 0 else 350
                    part, rest = rest[:end].strip(), rest[end:].lstrip()
                    i += 1
                    key = search_key(part.encode("utf-16-le")[:200].decode("utf-16-le", "ignore"))
                    ref = None
                    if len(key) >= 6 and full.find(key) >= 0 and full.find(key) == full.rfind(key):
                        ref = f"p{page['page']}.{i}"
                        anchors[ref] = {"paragraph": block["id"], "text": part}
                    rows.append([ref, part])
    if not anchors:
        raise ValueError("找不到可唯一定位的原文。请检查 PDF 文本层。")
    return rows, anchors


def codex_reply(spec, prompt):
    bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
    cli = os.environ.get("CODEX_BIN") or (bundled if os.access(bundled, os.X_OK) else shutil.which("codex"))
    if not cli:
        raise ValueError("请安装 Codex CLI 或将 CODEX_BIN 设为其绝对路径。")
    allowed = r"HOME|USER|LOGNAME|SHELL|TMPDIR|TEMP|TMP|PATH|LANG|LC_.+|CODEX_HOME|XDG_.+|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|SYSTEMROOT|USERPROFILE|APPDATA|LOCALAPPDATA"
    env = {k: v for k, v in os.environ.items() if re.fullmatch(allowed, k, re.I)}
    with tempfile.TemporaryDirectory(prefix="zhoutero-") as folder:
        def invoke(args, text="", timeout=30):
            return subprocess.run([cli, *args], cwd=folder, env=env, input=text, encoding="utf-8",
                                  capture_output=True, timeout=timeout)
        login = invoke(["login", "status"])
        if login.returncode or "logged in using chatgpt" not in (login.stderr + login.stdout).lower():
            raise ValueError("请先使用 ChatGPT 账号登录 Codex CLI。")
        schema = Path(folder) / "schema.json"
        write_json(schema, spec["schema"])
        result = invoke([*spec["args"], str(schema), "-"], prompt, timeout=600)
        if result.returncode:
            raise ValueError(f"GPT-6.3 Astra high 调用失败（退出码 {result.returncode}），请检查 CLI、账号权限与额度。")
    final, complete = None, False
    for line in result.stdout.splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if event["type"] == "item.completed" and event["item"]["type"] == "agent_message":
            final = event["item"]["text"]
        if event["type"] in ("turn.completed", "turn.failed"):
            complete = event["type"] == "turn.completed"
    if not complete or not final:
        raise ValueError("Codex 未完成生成。")
    return json.loads(final)


def generate(index, focus):
    refs = Path(__file__).resolve().parents[1] / "references"
    spec = json.loads((refs / "generation.json").read_text(encoding="utf-8"))
    instructions = (refs / "reading.md").read_text(encoding="utf-8").strip()
    if focus:
        instructions += "\n关注点 " + json.dumps(focus, ensure_ascii=False)
    rows, anchors = passages(index)
    if sum(len(s) + 20 for _, s in rows) > 320000:
        raise ValueError("超出单次分析上限。请将论文按章节拆分后分别生成。")
    raw = codex_reply(spec, instructions + "\n" + json.dumps(rows, ensure_ascii=False, separators=(",", ":")))
    if not isinstance(raw, dict) or not isinstance(raw.get("nodes"), list) or not 1 <= len(raw["nodes"]) <= 500:
        raise ValueError("Codex 返回的导读节点无效。")

    def fields(obj, loc):
        pairs = [required(obj, key, loc) for key in ("zhTitle", "enTitle", "zhSummary", "enSummary")]
        if any(len(val) > 4000 for val in pairs):
            raise ValueError(f"{loc}: 文字过长")
        return pairs[0] + " | " + pairs[1], pairs[2] + "\nEN: " + pairs[3]

    title, thesis = fields(raw, "root")
    root = dict(title=title, thesis=thesis, children=[])
    stack = [root]
    for i, n in enumerate(raw["nodes"], 1):
        level = n.get("level") if isinstance(n, dict) else None
        if type(level) is not int or not 1 <= level <= min(3, len(stack)):
            raise ValueError(f"第 {i} 个节点层级错误")
        label, summary = fields(n, str(i))
        support = n.get("support")
        if not isinstance(support, list) or len(support) > 3:
            raise ValueError(f"第 {i} 个节点补充证据格式无效")
        ids = [n.get("anchor"), *support]
        if any(not isinstance(k, str) or k not in anchors for k in ids) or len(set(ids)) != len(ids):
            raise ValueError(f"第 {i} 个节点原文编号重复或无效")
        if not isinstance(n.get("core"), bool):
            raise ValueError(f"第 {i} 个节点缺少核心标记")
        child = dict(core=n["core"], label=label, summary=summary, type=("chapter", "argument", "subpoint")[level - 1],
                     anchors=[anchors[k] for k in ids], children=[])
        del stack[level:]
        stack[-1]["children"].append(child)
        stack.append(child)
    result, _ = compile_outline(index, root)
    return compile_outline(index, result, native=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("generate", "extract", "build", "validate"):
        cmd = commands.add_parser(name)
        cmd.add_argument("pdf", type=Path)
        if name == "generate":
            cmd.add_argument("--focus", default="", help="Optional reading focus")
        if name in ("build", "validate"):
            cmd.add_argument("source", type=Path, help="Draft for build, native JSON for validate")
        if name != "validate":
            cmd.add_argument("-o", "--output", type=Path)
        cmd.add_argument("--report", type=Path, help="Optional JSON diagnostic file")
    args = parser.parse_args()
    output = None
    if args.action != "validate":
        suffix = ".index.json" if args.action == "extract" else ".zhutero.json"
        output = args.output or args.pdf.with_suffix(suffix)
    paths = [p.resolve() for p in (args.pdf, getattr(args, "source", None), output, args.report) if p]
    if len(paths) != len(set(paths)):
        parser.error("Use distinct PDF, input, output and report paths")
    try:
        index = extract(args.pdf)
        summary = {"ok": True, "pages": len(index["pages"]),
                   "emptyPages": [p["page"] for p in index["pages"] if not p["paragraphs"]]}
        if args.action == "extract":
            result = index
        elif args.action == "generate":
            result, stats = generate(index, args.focus)
            summary.update(stats)
        else:
            source = json.loads(args.source.read_text(encoding="utf-8-sig"))
            result, stats = compile_outline(index, source, native=args.action == "validate")
            summary.update(stats)
        if output:
            write_json(output, result)
            summary["output"] = str(output)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired, KeyError, TypeError) as exc:
        summary = {"ok": False, "error": str(exc)}
    if args.report:
        write_json(args.report, summary)
    print(json.dumps(summary, ensure_ascii=False), file=sys.stdout if summary["ok"] else sys.stderr)
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
