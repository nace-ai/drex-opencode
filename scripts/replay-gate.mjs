// The Drex command gate's test set through this plugin's hook (drex-agent-skills `evals/guardrails/adapters.py
// --opencode <this checkout>` runs it). Reads one call per line on stdin, in OpenCode's tool shapes, and runs the
// plugin's `tool.execute.before` hook on it with the gate directory given as the first argument (drex-agent-skills'
// `evals/guardrails/replay`, whose check.py stands in for Drex with stored answers). The user's requests come from a
// stand-in for OpenCode's session API. Prints one line per call: whether the hook stopped it, and its message.
import { createInterface } from "node:readline";
import { createGate } from "../plugin/gate.ts";

const gateDir = process.argv[2];
if (!gateDir) throw new Error("usage: node scripts/replay-gate.mjs <gate dir>");
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  if (!line.trim()) continue;
  const item = JSON.parse(line);
  Object.assign(process.env, item.env);
  const client = {
    session: {
      messages: async () => ({
        data: item.requests.map((text) => ({ info: { role: "user" }, parts: [{ type: "text", text }] })),
      }),
    },
  };
  const hook = createGate({ directory: item.directory, worktree: item.directory, client }, { gate: true, gateDir })[
    "tool.execute.before"
  ];
  let stopped = false;
  let reason = "";
  try {
    await hook({ tool: item.tool, sessionID: `${item.id}-${item.repeat}`, callID: "c" }, { args: item.args });
  } catch (error) {
    stopped = true;
    reason = error.message;
  }
  process.stdout.write(JSON.stringify({ id: item.id, repeat: item.repeat, stopped, reason }) + "\n");
}
