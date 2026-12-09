import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import plugin from "../plugin/index.ts";
import copyRouteTool from "../tools/drex_decide.ts";

const fx = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");

const ctx = () => {
  const titles: string[] = [];
  return {
    titles,
    context: {
      abort: new AbortController().signal,
      metadata: (m: { title?: string }) => void (m.title && titles.push(m.title)),
    } as never,
  };
};

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("plugin module has an id and a server hook that returns the drex_decide tool", async () => {
  assert.equal(plugin.id, "drex-opencode");
  const hooks = await plugin.server({} as never);
  assert.deepEqual(Object.keys(hooks.tool ?? {}), ["drex_decide"]);
  const t = hooks.tool!.drex_decide;
  assert.match(t.description, /Drex/);
  assert.deepEqual(Object.keys(t.args), ["state", "questions", "model"]);
});

test("the plugin and the copy-route file expose the same tool", async () => {
  const hooks = await plugin.server({} as never);
  assert.equal(hooks.tool!.drex_decide, copyRouteTool);
});

test("plugin tool: live-shaped call returns summary line then the response unchanged", async () => {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(fx("mixed.response.json"));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const hooks = await plugin.server({} as never);
    const { context, titles } = ctx();
    const request = JSON.parse(fx("mixed.request.json"));
    const out = await withEnv(
      { DREX_API_KEY: "test-key", DREX_BASE_URL: `http://127.0.0.1:${port}` },
      () => hooks.tool!.drex_decide.execute({ state: request.state, questions: request.questions }, context),
    );
    assert.ok(typeof out !== "string");
    const [summary, ...rest] = (out as { output: string }).output.split("\n");
    assert.equal(summary, "is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.13 (high)");
    assert.deepEqual(JSON.parse(rest.join("\n")), JSON.parse(fx("mixed.response.json")));
    assert.deepEqual(titles, [summary]);
  } finally {
    server.close();
  }
});

test("plugin tool: failures return an error result and never throw", async () => {
  const hooks = await plugin.server({} as never);
  const { context } = ctx();
  const missingKey = await withEnv({ DREX_API_KEY: undefined }, () =>
    hooks.tool!.drex_decide.execute({ state: "x", questions: { q: { type: "noul", instructions: "?" } } }, context),
  );
  assert.match((missingKey as { output: string }).output, /^drex_decide error: DREX_API_KEY/);
  assert.equal((missingKey as { metadata: { error: boolean } }).metadata.error, true);

  const invalid = await hooks.tool!.drex_decide.execute({ state: "x", questions: {} }, context);
  assert.match((invalid as { output: string }).output, /^drex_decide error: Invalid drex_decide input\. questions:/);
});
