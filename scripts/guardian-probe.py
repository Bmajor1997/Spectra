"""Offline synthetic model replies. Run only inside the supplied fresh namespace."""

import os
import sys
import json
import subprocess
import http.server
import threading

import socket


def reply(claude, count):
    if claude:
        if count == 1:
            name, args = "Read", {"file_path": "/work/task.py"}
        elif count == 2:
            name, args = (
                "Edit",
                {
                    "file_path": "/work/task.py",
                    "old_string": "return 0",
                    "new_string": "return 1",
                },
            )
        else:
            name, args = None, None
        usage = {"input_tokens": 10, "output_tokens": 10}
        start = {
            "type": "message_start",
            "message": {
                "id": "msg_local" + str(count),
                "type": "message",
                "role": "assistant",
                "model": "claude-sonnet-4-6",
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": usage,
            },
        }
        block = (
            {
                "type": "tool_use",
                "id": "toolu_local" + str(count),
                "name": name,
                "input": {},
            }
            if name
            else {"type": "text", "text": ""}
        )
        delta = (
            {"type": "input_json_delta", "partial_json": json.dumps(args)}
            if name
            else {"type": "text_delta", "text": "done"}
        )
        events = [
            start,
            {"type": "content_block_start", "index": 0, "content_block": block},
            {"type": "content_block_delta", "index": 0, "delta": delta},
            {"type": "content_block_stop", "index": 0},
            {
                "type": "message_delta",
                "delta": {
                    "stop_reason": "tool_use" if name else "end_turn",
                    "stop_sequence": None,
                },
                "usage": usage,
            },
            {"type": "message_stop"},
        ]
    else:
        item = (
            {
                "id": "fc_local",
                "call_id": "call_local",
                "type": "function_call",
                "name": "exec_command",
                "arguments": json.dumps(
                    {"cmd": "sed -i 's/return 0/return 1/' task.py"}
                ),
            }
            if count == 1
            else {
                "type": "message",
                "id": "msg_local",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "done"}],
            }
        )
        events = [
            {
                "type": "response.created",
                "response": {"id": "resp_local" + str(count)},
            },
            {"type": "response.output_item.added", "item": item, "output_index": 0},
            {"type": "response.output_item.done", "item": item, "output_index": 0},
            {
                "type": "response.completed",
                "response": {
                    "id": "resp_local" + str(count),
                    "status": "completed",
                    "output": [item],
                },
            },
        ]
    encoded = "".join(
        "event: " + e["type"] + "\ndata: " + json.dumps(e) + "\n\n" for e in events
    ).encode()
    return encoded


if sys.argv[1:] == ["--fixtures"]:
    print(
        json.dumps(
            {
                "codex": [reply(False, 2).decode().replace('"done"', json.dumps(json.dumps({"replacement":"def one(): return 1"})))],
                "claude": [reply(True, n).decode() for n in (1, 2, 3)],
            }
        )
    )
    sys.exit(0)

if [n for _, n in socket.if_nameindex()] != ["lo"] or os.listdir("/work"):
    raise SystemExit("Requires a fresh disposable, offline namespace")


class Test(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        print("GET", self.path.split("?")[0], flush=True)
        self.send_error(404)

    def do_POST(self):
        global count
        count += 1
        size = int(self.headers.get("Content-Length", "0"))
        print(
            "POST",
            self.path.split("?")[0],
            size,
            self.headers.get("Content-Encoding"),
            flush=True,
        )
        try:
            data = json.loads(self.rfile.read(size))
            print("model", data.get("model"), flush=True)
        except ValueError:
            self.send_error(400)
            return
        encoded = reply(self.path.startswith("/v1/messages"), count)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


with http.server.HTTPServer(("127.0.0.1", 0), Test) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = "http://127.0.0.1:" + str(server.server_port)
    os.chdir("/work")
    os.mkdir("/work/.codex")
    open("task.py", "w").write("def one(): return 0")
    for name in ["claude", "codex"]:
        count = 0
        open("task.py", "w").write("def one(): return 0")
        env = {"HOME": "/work", "PATH": "/usr/bin", "LANG": "C.UTF-8", "TMPDIR": "/tmp"}
        if name == "codex":
            env.update(
                OPENAI_BASE_URL=url + "/v1",
                OPENAI_API_KEY="local-placeholder",
                CODEX_HOME="/work/.codex",
            )
            args = [
                "/codex",
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "--model",
                "gpt-5.2-codex",
                "--json",
                "-c",
                "web_search=disabled",
                "-c",
                "features.multi_agent=false",
                "-c",
                "features.apps=false",
                "-c",
                "features.goals=false",
                "-c",
                "features.plugins=false",
                "-c",
                "model_provider=local_bridge",
                "-c",
                f'model_providers.local_bridge={{name="Spectra",base_url="{url}/v1",env_key="OPENAI_API_KEY",wire_api="responses",supports_websockets=false}}',
                "-",
            ]
        else:
            env.update(
                ANTHROPIC_BASE_URL=url,
                ANTHROPIC_API_KEY="local-placeholder",
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
            )
            args = [
                "/claude",
                "-p",
                "--model",
                "claude-sonnet-4-6",
                "--tools",
                "Read,Edit",
                "--allowedTools",
                "Read,Edit",
                "--max-turns",
                "5",
            ]
        try:
            r = subprocess.run(
                args,
                input=b"Edit task.py so one returns 1",
                env=env,
                timeout=40,
                capture_output=True,
            )
            if r.returncode or open("task.py").read() != "def one(): return 1":
                raise SystemExit(name + " did not edit the synthetic file")
            print(name, "edited the disposable file", flush=True)
        except subprocess.TimeoutExpired:
            raise SystemExit(name + " timed out")
