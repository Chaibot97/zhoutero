"""A local interface double, copied only into the temporary test profile."""
import json
import os
from pathlib import Path
import sys
import time

assert "OPENAI_API_KEY" not in os.environ
profile = Path(__file__).parent
mode = (profile / "scenario.txt").read_text()
if sys.argv[1:] == ["login", "status"]:
    print("Logged in using " + ("an API key" if mode == "account" else "ChatGPT"), file=sys.stderr)
    sys.exit(0)

assert sys.argv[1] == "exec" and sys.argv[-1] == "-"
assert "--ephemeral" in sys.argv and "--ignore-user-config" in sys.argv
assert sys.argv[sys.argv.index("--sandbox") + 1] == "read-only"
assert sys.argv[sys.argv.index("--model") + 1] == "gpt-6.3-astra"
assert 'model_reasoning_effort="high"' in sys.argv
schema = json.loads(Path(sys.argv[sys.argv.index("--output-schema") + 1]).read_text())
assert "nodes" in schema["required"]
assert "core" in schema["properties"]["nodes"]["items"]["required"]
prompt = sys.stdin.read()
assert "逐项核对" in prompt and "support" in prompt
assert "保留原词" in prompt and "plateau" in prompt and "platform" in prompt
assert "sample.pdf" not in prompt and str(profile) not in prompt
rows = json.loads(prompt.splitlines()[-1])
anchor = next(i for i, text in rows if i and "second reading help" in text)
if mode == "cancel":
    (profile / "started").touch()
    time.sleep(30)
if mode == "replacement":
    time.sleep(1)
if mode == "failed":
    print("rate limit", file=sys.stderr)
    sys.exit(1)
title = "替换后导读" if mode == "replacement" else "示例导读"
fields = dict(zhTitle=title, enTitle="Reading test", zhSummary="示例分析", enSummary="Example analysis")
reply = dict(**fields, nodes=[dict(**fields, level=1, core=True, support=[anchor] if mode == "badSupport" else [], anchor="p42.1" if mode == "badAnchor" else anchor)])
print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": json.dumps(reply)}}))
print(json.dumps({"type": "turn.completed"}))
