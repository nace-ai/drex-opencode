# Drex API error shapes (verified 15 Nov 2026; rechecked 8 Dec 2026, POST /v1/systemone)

| Case | HTTP | `error.type` |
|---|---|---|
| No questions | 422 | `invalid_request_error` (`questions: must contain at least one question`) |
| `choice` with no `criteria` object | 422 | `invalid_request_error` (`questions.a.criteria: must be an object with options`) |
| Unknown model | 422 | `invalid_request_error` (lists the ids to use; since 11 Dec 2026, for a key without preview models: `drex-max-v1.2`, `drex-max-v2`, `drex-latest`) |
| Missing or bad key | 401 | `authentication_error` |

Body shape: `{"error": {"type", "message", "issues": [{"path","message"}]}, "request_id"}`.
