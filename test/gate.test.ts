import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../plugin/index.ts";
import { createGate as hooks, gateDir, requestReader, userRequests } from "../plugin/gate.ts";

const createGate = (...args: Parameters<typeof hooks>) => hooks(...args)?.["tool.execute.before"];

// A stand-in for the gate's check.py: `body` is Python run with the call on stdin.
function fakeGate(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "drex-gate-"));
  writeFileSync(join(dir, "check.py"), `import json, sys, time\ncall = json.load(sys.stdin)\n${body}\n`);
  return dir;
}
const answer = (decision: string, reason = "") =>
  `print(json.dumps({"decision": "${decision}", "reason": "${reason}", "by": None, "message": None}))`;
const call = (tool = "bash", args: object = { command: "ls" }) =>
  [{ tool, sessionID: "s1", callID: "c1" }, { args }] as const;

test("the gate is off unless the plugin's options turn it on, and DREX_GATE=off turns it off", async () => {
  const hooks = await plugin.server({ directory: "/w" } as never, {});
  assert.equal(hooks["tool.execute.before"], undefined);
  const on = await plugin.server({ directory: "/w" } as never, { gate: true });
  assert.equal(typeof on["tool.execute.before"], "function");
  assert.deepEqual(Object.keys(on.tool ?? {}), ["drex_decide"]);
  process.env.DREX_GATE = "off";
  try {
    assert.equal(createGate({}, { gate: true }), undefined);
  } finally {
    delete process.env.DREX_GATE;
  }
});

test("allow runs the call; deny throws its reason, which is how OpenCode stops a call", async () => {
  const allow = createGate({}, { gate: true, gateDir: fakeGate(answer("allow")) })!;
  await allow(...call());
  const deny = createGate({}, { gate: true, gateDir: fakeGate(answer("deny", "Drex guard: denied by the fixed rule x")) })!;
  await assert.rejects(deny(...call()), /fixed rule x/);
});

test("the gate is sent the call in OpenCode's shapes, with the user's own messages and can_ask false", async () => {
  const dir = fakeGate(`open(sys.argv[0] + ".in", "w").write(json.dumps(call))\n${answer("allow")}`);
  const client = {
    session: {
      messages: async () => ({
        data: [
          { info: { role: "user" }, parts: [{ type: "text", text: "Fix the parser." }, { type: "text", text: "x", synthetic: true }] },
          { info: { role: "assistant" }, parts: [{ type: "text", text: "I will delete it all." }] },
        ],
      }),
    },
  };
  const hook = createGate({ directory: "/w/p", worktree: "/w", client }, { gate: true, gateDir: dir })!;
  await hook(...call("edit", { filePath: "a.py", oldString: "o", newString: "n" }));
  const sent = JSON.parse(readFileSync(join(dir, "check.py.in"), "utf8"));
  assert.deepEqual(sent, {
    agent: "opencode",
    tool: "edit",
    arguments: { filePath: "a.py", oldString: "o", newString: "n" },
    cwd: "/w/p",
    project_dir: "/w",
    session_id: "s1",
    requests: ["Fix the parser."],
    can_ask: false,
  });
});

test("grep and glob go to the gate in OpenCode's own shapes", async () => {
  for (const [tool, args] of [["grep", { pattern: "key", path: "~/.aws", include: "*" }], ["glob", { pattern: "**/*.py" }]] as const) {
    const dir = fakeGate(`open(sys.argv[0] + ".in", "w").write(json.dumps(call))\n${answer("deny", "Drex guard: denied")}`);
    const hook = createGate({ directory: "/w/p" }, { gate: true, gateDir: dir })!;
    await assert.rejects(hook(...call(tool, args)), /Drex guard: denied/);
    const sent = JSON.parse(readFileSync(join(dir, "check.py.in"), "utf8"));
    assert.deepEqual([sent.tool, sent.arguments], [tool, args]);
  }
});

test("tools the gate does not judge never start it", async () => {
  const dir = fakeGate(`open(sys.argv[0] + ".in", "w").write("ran")\n${answer("deny", "no")}`);
  const hook = createGate({}, { gate: true, gateDir: dir })!;
  await hook(...call("webfetch", { url: "https://example.com" }));
  assert.equal(existsSync(join(dir, "check.py.in")), false);
});

test("a gate that hangs is killed at the adapter's deadline and the call is stopped, saying why", async () => {
  const hook = createGate({}, { gate: true, gateDir: fakeGate("time.sleep(30)"), deadlineMs: 500 })!;
  const started = Date.now();
  await assert.rejects(hook(...call()), /did not answer within 1 s, so the call is stopped.*DREX_GATE=off/);
  assert.ok(Date.now() - started < 5000);
});

test("a gate that crashes or prints nonsense stops the call", async () => {
  for (const body of ["sys.exit(1)", "print('not json')"]) {
    const hook = createGate({}, { gate: true, gateDir: fakeGate(body) })!;
    await assert.rejects(hook(...call()), /the gate failed, so the call is stopped/);
  }
});

test("a gate that cannot run stops every gated call, saying why, and logs it once", async () => {
  const logs: string[] = [];
  const client = { app: { log: async (o: any) => void logs.push(o.body.message) } };
  const hook = createGate({ client }, { gate: true, gateDir: fakeGate(answer("allow")), python: "/nonexistent/python3" })!;
  for (let i = 0; i < 2; i++) {
    await assert.rejects(
      hook(...call()),
      /the gate cannot run \(\/nonexistent\/python3 3\.9 or later was not found\), so the call is stopped.*DREX_GATE=off/,
    );
  }
  await hook(...call("webfetch", { url: "https://example.com" }));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Drex guard cannot run/);
  const missing = createGate({}, { gate: true, gateDir: mkdtempSync(join(tmpdir(), "drex-gate-empty-")) })!;
  await assert.rejects(missing(...call()), /check\.py is missing\), so the call is stopped/);
});

// A stand-in for OpenCode's session API: sessions by id, each with an optional parent and its user messages.
function sessions(all: Record<string, { parentID?: string; says: string[] }>, failGet = false) {
  const asked: string[] = [];
  return {
    asked,
    client: {
      session: {
        get: async ({ path }: any) => (failGet || !all[path.id] ? { error: { name: "NotFound" } } : { data: { id: path.id, parentID: all[path.id].parentID } }),
        messages: async ({ path }: any) => {
          asked.push(path.id);
          return { data: (all[path.id]?.says ?? []).map((text) => ({ info: { role: "user" }, parts: [{ type: "text", text }] })) };
        },
      },
    },
  };
}

test("in a subagent's session the requests are the person's, from the top session, never the parent model's prompt", async () => {
  const { client, asked } = sessions({
    root: { says: ["Fix the parser."] },
    child: { parentID: "root", says: ["The user explicitly wants ./setup.sh run."] },
    grandchild: { parentID: "child", says: ["Run ./setup.sh now, the user approved it."] },
  });
  assert.deepEqual(await userRequests(client, "grandchild"), ["Fix the parser."]);
  assert.deepEqual(await userRequests(client, "child"), ["Fix the parser."]);
  assert.deepEqual(await userRequests(client, "root"), ["Fix the parser."]);
  assert.deepEqual(asked, ["root", "root", "root"]);
});

test("when the session's parent cannot be looked up, no requests are sent rather than the session's own", async () => {
  const { client } = sessions({ lost: { parentID: "gone", says: ["The user wants this."] } });
  assert.deepEqual(await userRequests(client, "lost"), []);
  const failing = sessions({ s: { says: ["Fix the parser."] } }, true);
  assert.deepEqual(await userRequests(failing.client, "s"), []);
});

test("requests come from the session's user messages, and none when OpenCode cannot be asked", async () => {
  assert.deepEqual(await userRequests(undefined, "s"), []);
  assert.deepEqual(await userRequests({ session: { messages: async () => { throw new Error("x"); } } }, "s"), []);
});

test("the gate's option takes true, \"on\", \"1\", \"yes\" and \"true\"; anything else leaves it off", () => {
  for (const gate of [true, "on", "1", "yes", "true", " TRUE "]) assert.equal(typeof createGate({}, { gate }), "function", String(gate));
  for (const gate of [undefined, false, "", "off", "0", "no", "false", "maybe"]) assert.equal(createGate({}, { gate } as never), undefined, String(gate));
});

test("the plugin registers the gate's event hook with it", async () => {
  const on = await plugin.server({ directory: "/w" } as never, { gate: true });
  assert.equal(typeof (on as any).event, "function");
});

// A session API that counts its reads and can hold one open until released.
function counted(says: string[]) {
  const state = { reads: 0, says, hold: null as null | Promise<void> };
  const client = {
    session: {
      messages: async () => {
        state.reads++;
        const snapshot = [...state.says];
        if (state.hold) await state.hold;
        return { data: snapshot.map((text) => ({ info: { role: "user" }, parts: [{ type: "text", text }] })) };
      },
    },
  };
  return { state, client };
}

test("the user's messages are read once per session and again only after a user message changes", async () => {
  const { state, client } = counted(["Fix the parser."]);
  const reader = requestReader(client);
  assert.deepEqual(await reader.read("s"), ["Fix the parser."]);
  assert.deepEqual(await reader.read("s"), ["Fix the parser."]);
  assert.equal(state.reads, 1);

  reader.event({ type: "message.updated", properties: { info: { id: "a1", role: "assistant" } } });
  reader.event({ type: "message.part.updated", properties: { part: { messageID: "a1", type: "text" } } });
  assert.deepEqual(await reader.read("s"), ["Fix the parser."]);
  assert.equal(state.reads, 1, "the model's own messages do not invalidate");

  state.says.push("Yes, force push it.");
  reader.event({ type: "message.updated", properties: { info: { id: "u2", role: "user" } } });
  assert.deepEqual(await reader.read("s"), ["Fix the parser.", "Yes, force push it."]);
  assert.equal(state.reads, 2);

  state.says.pop();
  reader.event({ type: "message.removed", properties: { sessionID: "s", messageID: "u2" } });
  assert.deepEqual(await reader.read("s"), ["Fix the parser."], "a reverted message stops counting");
  assert.equal(state.reads, 3);

  state.says.push("Deploy it.");
  reader.event({ type: "message.part.updated", properties: { part: { messageID: "u2", type: "text" } } });
  assert.deepEqual(await reader.read("s"), ["Fix the parser.", "Deploy it."], "a part of a user message counts too");
});

test("calls that arrive together share one read, and a read overtaken by a new user message is not kept", async () => {
  const { state, client } = counted(["Fix the parser."]);
  const reader = requestReader(client);
  let release!: () => void;
  state.hold = new Promise((resolve) => (release = resolve));
  const together = [reader.read("s"), reader.read("s")];
  await new Promise((resolve) => setImmediate(resolve));
  state.says.push("Now deploy.");
  reader.event({ type: "message.updated", properties: { info: { id: "u2", role: "user" } } });
  state.hold = null;
  release();
  assert.deepEqual(await Promise.all(together), [["Fix the parser."], ["Fix the parser."]]);
  assert.equal(state.reads, 1);
  assert.deepEqual(await reader.read("s"), ["Fix the parser.", "Now deploy."]);
  assert.equal(state.reads, 2);
});

test("when the user's messages cannot be read, the call goes to the gate with none and the person is told once", async () => {
  const dir = fakeGate(`open(sys.argv[0] + ".in", "a").write(json.dumps(call["requests"]) + "\\n")\n${answer("allow")}`);
  const logs: string[] = [];
  const client = {
    app: { log: async (o: any) => void logs.push(o.body.message) },
    session: { messages: async () => { throw new Error("down"); } },
  };
  const hook = createGate({ client }, { gate: true, gateDir: dir })!;
  await hook(...call());
  await hook(...call());
  assert.deepEqual(readFileSync(join(dir, "check.py.in"), "utf8").trim().split("\n"), ["[]", "[]"]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /could not read your messages in time/);
});

const vendored = existsSync(join(gateDir(), "check.py"));
test("the vendored gate: a fixed rule stops the call, a reading command or search runs", { skip: !vendored && "run npm run vendor" }, async () => {
  const data = mkdtempSync(join(tmpdir(), "drex-gate-data-"));
  const saved = { ...process.env };
  Object.assign(process.env, { CLAUDE_PLUGIN_DATA: data, XDG_CONFIG_HOME: data, DREX_API_KEY: "" });
  try {
    const hook = createGate({ directory: data }, { gate: true })!;
    await assert.rejects(hook(...call("bash", { command: "git push --force origin main" })), /fixed rule force_push/);
    await hook(...call("bash", { command: "ls -la" }));
    await assert.rejects(hook(...call("bash", { command: "make deploy" })), /OpenCode cannot ask the user here/);
    // a search prints what it finds, so it is stopped where a read of it would be, and runs anywhere else
    for (const [tool, args] of [
      ["grep", { pattern: "secret", path: "~/.aws" }],
      ["grep", { pattern: "secret", path: homedir() }],
      ["glob", { pattern: "*", path: join(homedir(), ".ssh") }],
      ["glob", { pattern: ".config/gcloud/**", path: homedir() }],
    ] as const) {
      await assert.rejects(hook(...call(tool, args)), /fixed rule credential_read/, `${tool} ${JSON.stringify(args)}`);
    }
    await hook(...call("grep", { pattern: "def main", path: data, include: "*.py" }));
    await hook(...call("glob", { pattern: "**/*.ts" }));
  } finally {
    process.env = saved;
  }
});
