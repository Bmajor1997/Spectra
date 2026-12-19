# Linux/amd64. No npm lifecycle scripts, host settings or provider credentials.
FROM python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3 AS fetch
COPY fetch.py /fetch.py
RUN python3 -I /fetch.py
FROM python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3
COPY --from=fetch /opt/cli/ /usr/local/bin/
USER 10001:10001
ENV HOME=/tmp
RUN --network=none claude --version && codex --version
