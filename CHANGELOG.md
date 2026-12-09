# Changelog

## 0.1.0 (2026-12-09)

First public release: the `drex_decide` tool, which sends a `state` and typed questions (`noul`, `choice`, `score`) to Drex and returns a probability for every option. Defaults to `https://console.nace.ai` and `drex-latest`. Validates input before sending, never throws, and retries 429, 5xx and network errors twice.
