# @nace-ai/drex-opencode

`drex_decide` is an OpenCode tool that lets the coding model ask [Drex](https://www.nace.ai/) for a decision in the middle of a task: is this urgent, which team owns it, how severe is it, what should I do next. Describe the situation as `state`, ask one or more named questions, and Drex returns a probability for every option. The model uses the answer in its next step.

## Install

Add the plugin to `opencode.json` in your project, or to `~/.config/opencode/opencode.json` for every project:

```json
{
  "plugin": ["@nace-ai/drex-opencode"]
}
```

OpenCode installs the package the next time it starts, so the first start needs network access.

To copy the tool into one project instead, run this from your project root. `REPO` is where you cloned this repository.

```sh
mkdir -p .opencode
cp -R "$REPO/tools" .opencode/
```

Copy into `~/.config/opencode/` instead of `.opencode/` for every project.

## Configure

Set the key in the shell that starts OpenCode. The model never sees it.

```sh
export DREX_API_KEY=...            # required
export DREX_MODEL=drex-latest      # optional, this is the default
export DREX_BASE_URL=https://console.nace.ai   # optional, this is the default
```

## Example

```sh
opencode run 'A ticket says: "My payouts have been failing for 3 days." Ask drex_decide whether it is urgent and which team (billing, tech, sales) should take it, then write triage.txt with the answer.'
```

The tool returns one summary line, then the full Drex response unchanged:

```
is_urgent: noul 0.985 | team: choice billing (0.994) | severity: score 2.32 (High severity)
{"model":"drex-max-v1.2","answers":{...},"usage":{...},"evaluation_time_ms":...,"request_id":"req_..."}
```

## Permissions

`drex_decide` is allowed by default and OpenCode does not prompt for it. Tested on 1.18.34:

- `"permission": {"drex_decide": "deny"}` in `opencode.json` removes the tool from the model's tool list. `"tools": {"drex_decide": false}` does the same.
- `"ask"` does nothing for it. Custom tools never raise a permission request, so the call runs without a prompt. Built-in tools such as `bash` do prompt under `"ask"`.

## Failure behaviour

The tool never throws. Every failure comes back as text starting `drex_decide error:`, and the agent keeps going. OpenCode has no error flag for tool results, so the call shows as completed. The result metadata carries `error: true`.

| Case | Result |
|---|---|
| Bad input (empty `state`, no questions, `choice` without options, `score` without levels) | Error naming the field, no network call |
| `DREX_API_KEY` not set | Error naming the variable |
| HTTP 401 | "Drex rejected the API key" |
| HTTP 422 | Drex's own error message |
| HTTP 429 | Waits for `Retry-After`, retries up to 2 times |
| 5xx, timeout, network error | Retries up to 2 times after 1 s then 2 s |
| Stop in OpenCode | The in-flight request is cancelled |

Each attempt times out after 60 s. Requests carry `X-Nace-Client: drex-opencode/0.1.0`.

## Tests

No OpenCode needed. Node 22.18 or newer:

```sh
npm install
npm test
```

## Tested with

OpenCode 1.18.34 on macOS, with a real model (DeepSeek V4 Flash via DeepInfra) calling the tool against the live Drex API, once with the plugin installed from a package registry and once with the copied tool.

## License

Apache-2.0.
