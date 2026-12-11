# Changelog

## 0.2.0 (unreleased)

The Drex command gate, off unless `{ "gate": true }` is set in the plugin's options: a `tool.execute.before` hook that runs the gate from nace-ai/drex-agent-skills (vendored at a pinned commit) on each `bash`, `write`, `edit`, `read` and `apply_patch` call and stops the call by throwing. It kills the gate at its own 15 s deadline, stays off without Python 3.9, and turns off with `DREX_GATE=off`. `drex_decide` now sends `X-Nace-Client: drex-opencode/0.2.0`.

## 0.1.0 (2026-12-09)

First public release: the `drex_decide` tool, which sends a `state` and typed questions (`noul`, `choice`, `score`) to Drex and returns a probability for every option. Defaults to `https://console.nace.ai` and `drex-latest`. Validates input before sending, never throws, and retries 429, 5xx and network errors twice.
