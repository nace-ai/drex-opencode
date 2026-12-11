# @nace-ai/drex-opencode

Two things for OpenCode: `drex_decide`, a tool the model calls for a decision, and an optional [command gate](#command-gate) that checks risky tool calls before they run.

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

Each attempt times out after 60 s. Requests carry `X-Nace-Client: drex-opencode/0.2.1`.

<a id="command-gate"></a>
## Command gate

The plugin can check each `bash`, `write`, `edit`, `read` and `apply_patch` call before it runs. It is the Drex command gate from [drex-agent-skills](https://github.com/nace-ai/drex-agent-skills#command-gate), the same one Claude Code and Codex run, so its rules, questions, thresholds, `GUARDRAILS.md` and sign-in are the same:

1. **Fixed rules stop** the clearly dangerous, whatever was asked: deleting your home directory or a `.git`, a force push, piping a download into a shell, reading or sending credentials, `sudo`, and writing into credential, startup or system locations.
2. **Calls that only read pass** without asking Drex, unless the project has a `GUARDRAILS.md`.
3. **Drex judges the rest** in one request. A risky call you did not ask for is stopped, and a call that breaks a rule of your `GUARDRAILS.md` is stopped, naming the rule. Everything else runs.

It is off until you turn it on in `opencode.json`:

```json
{
  "plugin": [["@nace-ai/drex-opencode", { "gate": true }]]
}
```

`"gate"` also takes `"on"`, `"1"` or `"yes"`. **List it after your other plugins.** OpenCode runs each plugin's `tool.execute.before` in the order it loads them, all on the same arguments, so a plugin that runs after the gate can change a call after the gate has checked it.

**What it checks.** OpenCode's `bash`, `write`, `edit`, `read`, `grep`, `glob` and `apply_patch`. A search is checked as a read of the directory or file it searches: `grep` prints the lines it matches and `glob` lists paths, so either is stopped on a credential location, or on a directory that holds one such as `~` or `~/.config`, the same as `read` and as the same search in Claude Code. It does not check `webfetch`, `websearch`, `task` (a subagent's own calls are checked), MCP tools, other plugins' tools, commands you run yourself with `!`, or the `` !`command` `` lines of a slash command's template, which OpenCode runs when you use the command.

**It needs Python 3.9 or later** as `python3` (or set `DREX_GATE_PYTHON`). Once the gate is on, it never lets a call through unchecked: without Python, or with an incomplete install, it stops each `bash`, `write`, `edit`, `read`, `grep`, `glob` and `apply_patch` call with the reason, says so once in OpenCode's log and as a toast, and checks again 30 seconds later. Start OpenCode with `DREX_GATE=off` to work without it.

**Credentials.** The gate uses `DREX_API_KEY` when it is set. Without one, sign it in once from a terminal; the reason of the first stopped call names the exact command, which is `python3 <this package>/guardrails/login.py wait` (use the interpreter in `DREX_GATE_PYTHON` instead when you set one). It prints a link and a code; approve in the browser. The sign-in is kept in `~/.config/drex/guard-sign-in.json` and is shared with the gate in Claude Code and Codex.

**No prompt.** OpenCode cannot ask you about a call from a plugin: `opencode run` rejects every permission request. So where Claude Code would ask, this gate stops the call by throwing, and the model sees why. The reason tells the model to say what it wanted and why. To let the call run, say in a message that you want it (the gate reads your messages), or start OpenCode with `DREX_GATE=off`. When Drex does not answer (no credential, no credit, a rate limit, an outage) the fixed rules still apply and every call Drex would have judged is stopped with the reason.

**Its own deadline.** OpenCode puts no timeout on a plugin hook, so the plugin kills the gate after 15 seconds and stops the call, saying so. The gate itself gives Drex at most 6 seconds. Reading your messages from OpenCode has 2 seconds; when that fails, the call is judged as one you did not ask for, and the log and a toast say so once.

**What Drex is sent:** the call (the command or path, and for writes and edits the new content, cut at 6,000 characters), your own messages in the session, read once and again when you add, change or remove one (in a subagent's session, the messages of the session you typed into: a subagent's prompt is written by the model, so it never counts as your request), the working and home directories, your `GUARDRAILS.md` rules, and the content of up to three scripts the call runs. Requests carry `X-Nace-Client: opencode-guardrails-nace/<version>`.

The gate's Python files are a copy of one commit of drex-agent-skills, named in `package.json` under `drexGate` and fetched by `npm run vendor`. They are never edited here. `npm publish` refuses a commit that is not on drex-agent-skills' `main` (`npm run check-pin`).

Tested with OpenCode 1.19.5 on macOS.

> [!WARNING]
> The gate is a policy layer, not a sandbox. Keep OpenCode's own permissions and a sandbox for anything that must not happen.

## Tests

No OpenCode needed. Node 22.18 or newer, and Python 3.9 or newer for the gate's tests:

```sh
npm install
npm run vendor   # the gate's Python files, at the pinned commit
npm test
```

`DREX_AGENT_SKILLS=../drex-agent-skills npm run vendor` copies them from a local checkout instead. drex-agent-skills' `evals/guardrails/adapters.py --opencode <this checkout>` runs its test set through this plugin's hook (`scripts/replay-gate.mjs`).

## Tested with

OpenCode 1.18.34 on macOS, with a real model (DeepSeek V4 Flash via DeepInfra) calling the tool against the live Drex API, once with the plugin installed from a package registry and once with the copied tool.

## License

Apache-2.0.
