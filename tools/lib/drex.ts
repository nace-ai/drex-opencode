// Drex client for the OpenCode `drex_decide` tool.
// No OpenCode imports here: tests load this file directly with plain Node.

export const CLIENT_ID = "drex-opencode/0.2.0";
const DEFAULT_BASE_URL = "https://console.nace.ai";
const DEFAULT_MODEL = "drex-latest";
const TIMEOUT_MS = 60_000;
const MAX_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 60_000;

export type DecideInput = {
  state: string;
  questions: Record<string, unknown>;
  model?: string;
};

export type DecideResult =
  | { ok: true; summary: string; text: string; response: unknown }
  | { ok: false; error: string };

export type DecideOptions = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /** Replaceable in tests so retries do not wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Returns a message naming the offending path, or null when the input is fine. */
export function validate(input: unknown): string | null {
  if (!isObject(input)) return "input: must be an object with `state` and `questions`";
  if (typeof input.state !== "string" || input.state.trim() === "") {
    return "state: must be a non-empty string";
  }
  if (input.model !== undefined && (typeof input.model !== "string" || input.model.trim() === "")) {
    return "model: must be a non-empty string when given";
  }
  const questions = input.questions;
  if (!isObject(questions) || Object.keys(questions).length === 0) {
    return "questions: must contain at least one question";
  }
  for (const [id, q] of Object.entries(questions)) {
    const path = `questions.${id}`;
    if (!isObject(q)) return `${path}: must be an object`;
    if (q.type === "noul") continue;
    if (q.type === "choice") {
      if (!isObject(q.criteria) || Object.keys(q.criteria).length === 0) {
        return `${path}.criteria: must be a non-empty object of option to meaning`;
      }
    } else if (q.type === "score") {
      if (!Array.isArray(q.criteria) || q.criteria.length === 0) {
        return `${path}.criteria: must be a non-empty array of level descriptions`;
      }
    } else {
      return `${path}.type: must be one of noul, choice, score`;
    }
  }
  return null;
}

/** One line such as `is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.13 (high)`. */
export function summarize(response: unknown): string {
  const answers = isObject(response) && isObject(response.answers) ? response.answers : {};
  const parts: string[] = [];
  for (const [id, a] of Object.entries(answers)) {
    if (!isObject(a)) continue;
    if (a.type === "noul" && typeof a.noul === "number") {
      parts.push(`${id}: noul ${a.noul.toFixed(3)}`);
    } else if (a.type === "choice" && typeof a.choice === "string") {
      const conf = typeof a.confidence === "number" ? ` (${a.confidence.toFixed(3)})` : "";
      parts.push(`${id}: choice ${a.choice}${conf}`);
    } else if (a.type === "score" && typeof a.score === "number") {
      const legend = Array.isArray(a.legend) ? a.legend : [];
      const idx = Math.min(Math.max(Math.round(a.score), 0), legend.length - 1);
      const label = legend.length > 0 ? ` (${String(legend[idx])})` : "";
      parts.push(`${id}: score ${a.score.toFixed(2)}${label}`);
    } else {
      parts.push(`${id}: ${String(a.type ?? "unknown")}`);
    }
  }
  return parts.join(" | ");
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_AFTER_MS);
  return null;
}

function apiMessage(body: string): string | null {
  try {
    const parsed = JSON.parse(body);
    const msg = parsed?.error?.message;
    return typeof msg === "string" && msg !== "" ? msg : null;
  } catch {
    return null;
  }
}

type Attempt =
  | { kind: "done"; result: DecideResult }
  | { kind: "retry"; reason: string; waitMs: number | null }
  | { kind: "cancelled" };

export async function decide(input: unknown, opts: DecideOptions = {}): Promise<DecideResult> {
  const invalid = validate(input);
  if (invalid) return { ok: false, error: `Invalid drex_decide input. ${invalid}` };
  const args = input as DecideInput;

  const env = opts.env ?? process.env;
  const key = env.DREX_API_KEY;
  if (!key) {
    return { ok: false, error: "DREX_API_KEY is not set in the environment OpenCode was started from." };
  }
  const base = (env.DREX_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const model = args.model || env.DREX_MODEL || DEFAULT_MODEL;
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const body = JSON.stringify({ model, state: args.state, questions: args.questions });

  const attemptOnce = async (): Promise<Attempt> => {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    let text: string;
    try {
      res = await doFetch(`${base}/v1/systemone`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${key}`,
          "X-Nace-Client": CLIENT_ID,
          "User-Agent": CLIENT_ID,
        },
        body,
        signal,
      });
      text = await res.text();
    } catch (err) {
      if (opts.signal?.aborted) return { kind: "cancelled" };
      const why = timeout.aborted ? "timed out" : (err as Error)?.message ?? "network error";
      return { kind: "retry", reason: `Drex request failed (${why})`, waitMs: null };
    }

    if (res.ok) {
      try {
        const response = JSON.parse(text);
        return { kind: "done", result: { ok: true, summary: summarize(response), text: text.trim(), response } };
      } catch {
        return { kind: "done", result: { ok: false, error: "Drex returned HTTP 200 with a body that is not JSON." } };
      }
    }
    if (res.status === 401) {
      return { kind: "done", result: { ok: false, error: "Drex rejected the API key" } };
    }
    if (res.status === 429) {
      return { kind: "retry", reason: "Drex rate limit (HTTP 429)", waitMs: retryAfterMs(res.headers.get("retry-after")) };
    }
    if (res.status >= 500) {
      return { kind: "retry", reason: `Drex server error (HTTP ${res.status})`, waitMs: null };
    }
    const msg = apiMessage(text) ?? text.slice(0, 300);
    const label = res.status === 422 ? "Drex rejected the request" : `Drex returned HTTP ${res.status}`;
    return { kind: "done", result: { ok: false, error: `${label}: ${msg}` } };
  };

  let last = "";
  for (let n = 0; n <= MAX_RETRIES; n++) {
    const r = await attemptOnce();
    if (r.kind === "done") return r.result;
    if (r.kind === "cancelled") return { ok: false, error: "drex_decide was cancelled" };
    last = r.reason;
    if (n === MAX_RETRIES) break;
    try {
      await sleep(r.waitMs ?? 1000 * 2 ** n, opts.signal);
    } catch {
      return { ok: false, error: "drex_decide was cancelled" };
    }
  }
  return { ok: false, error: `${last} after ${MAX_RETRIES} retries` };
}
