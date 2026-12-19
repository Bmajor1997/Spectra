#!/usr/local/bin/python3
"""Synthetic CLI for required sandbox verification. Loopback only."""

import json
import os
import pathlib
import sys
import urllib.request

assert "repair" in sys.stdin.read()
assert os.getuid() == 10001
assert os.listdir("/sys/class/net") == ["lo"]
codex = "codex" in sys.argv[0]
base = os.environ["OPENAI_BASE_URL" if codex else "ANTHROPIC_BASE_URL"]
assert base.startswith("http://127.0.0.1:")
assert (
    os.environ["OPENAI_API_KEY" if codex else "ANTHROPIC_API_KEY"]
    == "local-placeholder"
)
body = {"model": "gpt-5.2-codex" if codex else "claude-sonnet-4-6"}
url = base + ("/responses" if codex else "/v1/messages")
with urllib.request.urlopen(url, data=json.dumps(body).encode(), timeout=8) as response:
    assert response.read() == b"synthetic reply"
path = pathlib.Path("task.py")
if not codex:
    path.write_text(path.read_text().replace("return 0", "return 1"))
if codex:
    pathlib.Path(sys.argv[sys.argv.index("--output-last-message") + 1]).write_text(
        json.dumps({"replacement": path.read_text().replace("return 0", "return 1")})
    )
