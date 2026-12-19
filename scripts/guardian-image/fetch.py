"""Fetch official pinned Linux artifacts inside the isolated build stage."""

import base64
import hashlib
import pathlib
import shutil
import tarfile
import tempfile
import urllib.request

directory = pathlib.Path("/opt/cli")
directory.mkdir(parents=True)
for name, path, integrity in [
    (
        "claude",
        "@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.353.tgz",
        "LLVrbo5J4D4//6I7dIgjByiWa11cKTS4Urj61LyE454PR8oa4jnp9xmDXqTihZ9qd6tvGhVaxwHvUBsM2htqcg==",
    ),
    (
        "codex",
        "@openai/codex/-/codex-0.179.0-linux-x64.tgz",
        "4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA==",
    ),
]:
    with tempfile.TemporaryFile() as data:
        with urllib.request.urlopen(
            "https://registry.npmjs.org/" + path, timeout=90
        ) as response:
            shutil.copyfileobj(response, data)
        data.seek(0)
        if hashlib.file_digest(data, "sha512").digest() != base64.b64decode(integrity):
            raise RuntimeError("Package integrity mismatch")
        data.seek(0)
        with tarfile.open(fileobj=data, mode="r:gz") as archive:
            members = [
                m for m in archive if m.isfile() and m.name.split("/")[-1] == name
            ]
            if len(members) != 1:
                raise RuntimeError("Unexpected package layout")
            target = directory / name
            with archive.extractfile(members[0]) as src, target.open("xb") as dest:
                shutil.copyfileobj(src, dest)
            target.chmod(0o755)
