import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decide, validate, summarize, CLIENT_ID } from "../tools/lib/drex.ts";

const fx = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
const noSleep = async () => {};

type Seen = { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string };
type Handler = (req: Seen, n: number, res: http.ServerResponse) => void;

async function stub(handler: Handler) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const s = { method: req.method, url: req.url, headers: req.headers, body };
      seen.push(s);
      handler(s, seen.length, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const env = { DREX_API_KEY: "test-key", DREX_BASE_URL: `http://127.0.0.1:${port}` };
  return { seen, env, close: () => server.close() };
}
const json = (res: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body);
};

// 1. fixtures pass through a stub server unchanged
for (const name of ["noul", "choice", "score", "mixed"]) {
  test(`fixture ${name}: request mapped and response returned unchanged`, async () => {
    const s = await stub((_r, _n, res) => json(res, 200, fx(`${name}.response.json`)));
    try {
      const request = JSON.parse(fx(`${name}.request.json`));
      const r = await decide(
        { state: request.state, questions: request.questions },
        { env: s.env, sleep: noSleep },
      );
      assert.ok(r.ok);
      assert.deepEqual(JSON.parse(r.text), JSON.parse(fx(`${name}.response.json`)));
      assert.equal(s.seen.length, 1);
      assert.equal(s.seen[0].method, "POST");
      assert.equal(s.seen[0].url, "/v1/systemone");
      assert.deepEqual(JSON.parse(s.seen[0].body), request);
      assert.equal(s.seen[0].headers.authorization, "Bearer test-key");
      assert.equal(s.seen[0].headers["x-nace-client"], CLIENT_ID);
      assert.equal(s.seen[0].headers["user-agent"], CLIENT_ID);
    } finally {
      s.close();
    }
  });
}

test("summary line matches the spec example format", () => {
  assert.equal(
    summarize(JSON.parse(fx("mixed.response.json"))),
    "is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.13 (high)",
  );
});

test("model defaults: argument, then DREX_MODEL, then drex-latest", async () => {
  const s = await stub((_r, _n, res) => json(res, 200, fx("noul.response.json")));
  try {
    const base = { state: "x", questions: { q: { type: "noul", instructions: "?" } } };
    await decide(base, { env: s.env });
    await decide(base, { env: { ...s.env, DREX_MODEL: "drex-max-v1.2" } });
    await decide({ ...base, model: "drex-latest" }, { env: { ...s.env, DREX_MODEL: "drex-max-v1.2" } });
    assert.deepEqual(s.seen.map((x) => JSON.parse(x.body).model), ["drex-latest", "drex-max-v1.2", "drex-latest"]);
  } finally {
    s.close();
  }
});

// errors fixture: API error shapes
test("errors fixture: 422 passes error.message through, no retry", async () => {
  const body = JSON.stringify({
    error: { type: "invalid_request_error", message: "Unknown model 'x'", issues: [{ path: "model", message: "bad" }] },
    request_id: "r1",
  });
  const s = await stub((_r, _n, res) => json(res, 422, body));
  try {
    const r = await decide({ state: "x", questions: { q: { type: "noul", instructions: "?" } }, model: "x" }, { env: s.env, sleep: noSleep });
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /Unknown model 'x'/);
    assert.equal(s.seen.length, 1);
  } finally {
    s.close();
  }
});

// 2. local validation, no network call
const okQ = { type: "noul", instructions: "?" };
const bad: [string, unknown, RegExp][] = [
  ["empty state", { state: "", questions: { q: okQ } }, /^state:/],
  ["blank state", { state: "  ", questions: { q: okQ } }, /^state:/],
  ["missing state", { questions: { q: okQ } }, /^state:/],
  ["no questions", { state: "x", questions: {} }, /^questions:/],
  ["questions missing", { state: "x" }, /^questions:/],
  ["choice without criteria", { state: "x", questions: { a: { type: "choice", instructions: "?" } } }, /^questions\.a\.criteria:/],
  ["choice with empty criteria", { state: "x", questions: { a: { type: "choice", instructions: "?", criteria: {} } } }, /^questions\.a\.criteria:/],
  ["choice with array criteria", { state: "x", questions: { a: { type: "choice", instructions: "?", criteria: ["x"] } } }, /^questions\.a\.criteria:/],
  ["score without criteria", { state: "x", questions: { s: { type: "score", instructions: "?" } } }, /^questions\.s\.criteria:/],
  ["score with empty array", { state: "x", questions: { s: { type: "score", instructions: "?", criteria: [] } } }, /^questions\.s\.criteria:/],
  ["score with object criteria", { state: "x", questions: { s: { type: "score", instructions: "?", criteria: { a: "b" } } } }, /^questions\.s\.criteria:/],
  ["unknown type", { state: "x", questions: { z: { type: "rank", instructions: "?" } } }, /^questions\.z\.type:/],
];
for (const [name, input, re] of bad) {
  test(`validation rejects ${name} without a network call`, async () => {
    assert.match(validate(input) ?? "", re);
    let calls = 0;
    const r = await decide(input, {
      env: { DREX_API_KEY: "k" },
      fetch: (async () => {
        calls++;
        throw new Error("network must not be used");
      }) as typeof fetch,
    });
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^Invalid drex_decide input\./);
    assert.equal(calls, 0);
  });
}

// 3. missing key
test("missing DREX_API_KEY returns an error result that names the variable only", async () => {
  let calls = 0;
  const r = await decide(
    { state: "x", questions: { q: okQ } },
    { env: {}, fetch: (async () => (calls++, new Response("{}"))) as typeof fetch },
  );
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /DREX_API_KEY/);
  assert.doesNotMatch((r as { error: string }).error, /Bearer|sk_/);
  assert.equal(calls, 0);
});

// 4. retries
test("503 then success: retries with 1 s backoff and returns the answer", async () => {
  const s = await stub((_r, n, res) => (n === 1 ? json(res, 503, "{}") : json(res, 200, fx("noul.response.json"))));
  const waits: number[] = [];
  try {
    const r = await decide({ state: "x", questions: { q: okQ } }, { env: s.env, sleep: async (ms) => void waits.push(ms) });
    assert.ok(r.ok);
    assert.equal(s.seen.length, 2);
    assert.deepEqual(waits, [1000]);
  } finally {
    s.close();
  }
});

test("persistent 5xx: 3 attempts total, backoff 1 s then 2 s, then reports", async () => {
  const s = await stub((_r, _n, res) => json(res, 500, "{}"));
  const waits: number[] = [];
  try {
    const r = await decide({ state: "x", questions: { q: okQ } }, { env: s.env, sleep: async (ms) => void waits.push(ms) });
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /HTTP 500.*after 2 retries/);
    assert.equal(s.seen.length, 3);
    assert.deepEqual(waits, [1000, 2000]);
  } finally {
    s.close();
  }
});

test("network error retries at most 2 times", async () => {
  let calls = 0;
  const r = await decide(
    { state: "x", questions: { q: okQ } },
    { env: { DREX_API_KEY: "k" }, sleep: noSleep, fetch: (async () => (calls++, Promise.reject(new TypeError("fetch failed")))) as typeof fetch },
  );
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /fetch failed.*after 2 retries/);
  assert.equal(calls, 3);
});

test("429 honours Retry-After then succeeds", async () => {
  const s = await stub((_r, n, res) => (n === 1 ? json(res, 429, "{}", { "retry-after": "3" }) : json(res, 200, fx("noul.response.json"))));
  const waits: number[] = [];
  try {
    const r = await decide({ state: "x", questions: { q: okQ } }, { env: s.env, sleep: async (ms) => void waits.push(ms) });
    assert.ok(r.ok);
    assert.deepEqual(waits, [3000]);
  } finally {
    s.close();
  }
});

test("401 does not retry and says Drex rejected the API key", async () => {
  const s = await stub((_r, _n, res) =>
    json(res, 401, JSON.stringify({ error: { type: "authentication_error", message: "bad key echoed" } })),
  );
  try {
    const r = await decide({ state: "x", questions: { q: okQ } }, { env: s.env, sleep: noSleep });
    assert.equal(r.ok, false);
    assert.equal((r as { error: string }).error, "Drex rejected the API key");
    assert.equal(s.seen.length, 1);
  } finally {
    s.close();
  }
});

// 5. cancellation
test("cancellation aborts the in-flight request and does not retry", async () => {
  let started: () => void;
  const hasStarted = new Promise<void>((r) => (started = r));
  const s = await stub(() => started()); // never answers
  const ac = new AbortController();
  try {
    const p = decide({ state: "x", questions: { q: okQ } }, { env: s.env, signal: ac.signal, sleep: noSleep });
    await hasStarted;
    ac.abort();
    const r = await p;
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /cancelled/);
    assert.equal(s.seen.length, 1);
  } finally {
    s.close();
  }
});

test("per-attempt timeout is retried as a network error", async () => {
  const s = await stub(() => {}); // never answers
  try {
    const r = await decide({ state: "x", questions: { q: okQ } }, { env: s.env, sleep: noSleep, timeoutMs: 50 });
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /timed out.*after 2 retries/);
    assert.equal(s.seen.length, 3);
  } finally {
    s.close();
  }
});

test("X-Nace-Client names this package, without its scope, and its version", () => {
  // Drex reads X-Nace-Client as name/version and cuts at the first slash, so the scope stays out.
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  assert.equal(CLIENT_ID, `${pkg.name.replace(/^@nace-ai\//, "")}/${pkg.version}`);
});
