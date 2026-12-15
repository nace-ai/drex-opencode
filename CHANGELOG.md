# Changelog

## 0.2.2 (2026-12-14)

The README's sample `drex_decide` reply names `drex-max-v2`, the model `drex-latest` serves since 14 December 2026, instead of `drex-max-v1.2`. No change to the tool or the gate; the default model is still `drex-latest`.

`drex_decide` now sends `X-Nace-Client: drex-opencode/0.2.2`.

## 0.2.1 (2026-12-11)

The gate also checks `grep` and `glob`, vendored from nace-ai/drex-agent-skills at `f55d66e`.

- A search is checked as a read of what it searches.
- A search of a credential location (`~/.aws`, `~/.ssh`), or of a directory that holds one (`~`, `~/.config`, `~/.local/share/opencode`), is stopped like a `read` of it. Before this, `grep` could print lines of a credential file whose `read` was stopped.

`drex_decide` now sends `X-Nace-Client: drex-opencode/0.2.1`.

## 0.2.0 (2026-12-10)

The Drex command gate, off unless `{ "gate": true }` (or `"on"`, `"1"`, `"yes"`) is set in the plugin's options. It is a `tool.execute.before` hook that runs the gate from nace-ai/drex-agent-skills (vendored at `455935f`) on each `bash`, `write`, `edit`, `read` and `apply_patch` call, and stops a call by throwing.

- Stops the call when the gate does not answer within 15 s, crashes, or prints something it cannot read.
- Fails closed: without Python 3.9 or the vendored files, each gated call is stopped with the reason. `DREX_GATE=off` turns the gate off.
- Sends Drex the user's own messages from the session the person typed into, never a subagent's prompt. They are read once, and again when a user message is added, changed or removed.
- `npm publish` refuses a `drexGate.ref` that is not on drex-agent-skills' `main`.

`drex_decide` now sends `X-Nace-Client: drex-opencode/0.2.0`.

## 0.1.0 (2026-12-09)

First public release: the `drex_decide` tool, which sends a `state` and typed questions (`noul`, `choice`, `score`) to Drex and returns a probability for every option. Defaults to `https://console.nace.ai` and `drex-latest`. Validates input before sending, never throws, and retries 429, 5xx and network errors twice.
