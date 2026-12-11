// The Drex command gate for OpenCode: a `tool.execute.before` hook that hands each bash, write, edit, read, grep, glob
// and apply_patch call to the gate's Python entry point (`guardrails/check.py`, vendored from nace-ai/drex-agent-skills at
// the commit in package.json's `drexGate`) and stops the call when the gate says so. The rules, the questions, the
// thresholds, the policy file, the cache and the sign-in are that one copy of code, shared with Claude Code and Codex.
//
// Measured on OpenCode 1.19.5 (CON-550, CON-555):
// - A throw from `tool.execute.before` blocks the call, and the model sees the message. That is how a call is stopped.
// - The hook has no timeout (a hung hook held a call for 100 s), so the child process is killed at this adapter's own
//   deadline and the call is stopped, saying why.
// - `opencode run` rejects every permission request and `permission.ask` never fires, so there is no way to ask the
//   person: the gate's ask comes back as a deny whose reason says how to let the call run.
// - The `task` tool starts a subagent in a child session whose first user message is the parent model's own prompt,
//   so the user's messages are always read from the top session: a model must not be able to ask for a call itself.
//
// Once the options turn it on, the gate fails closed: when it cannot run (no Python 3.9, no check.py) each gated call
// is stopped with the reason, never let through unchecked. `DREX_GATE=off` is how a person turns it off.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const GATED = new Set(["bash", "write", "edit", "read", "grep", "glob", "apply_patch"]);
export const DEADLINE_MS = 15_000; // the gate keeps its own 10 s budget inside this
const MESSAGES_MS = 2_000; // finding the top session and reading its messages, together
const PROBE_MS = 10_000;
const RECHECK_MS = 30_000; // how long a failed readiness check stands before the next gated call checks again
const MAX_SESSION_DEPTH = 8;
const REQUESTS_TTL_MS = 60_000; // a top session's messages are read again after this even without an event
const HOW_TO_ALLOW =
  "OpenCode cannot ask the user here, so the gate stops the call. Tell the user, who can start OpenCode with " +
  "DREX_GATE=off to turn the gate off.";

export type GateOptions = {
  /** Turn the gate on: `["@nace-ai/drex-opencode", { "gate": true }]` in opencode.json. Off by default. */
  gate?: boolean | string;
  /** The Python interpreter, 3.9 or later. Default `python3`, or `DREX_GATE_PYTHON`. */
  python?: string;
  /** A directory holding the gate's `check.py`, instead of the copy in this package. Or `DREX_GATE_DIR`. */
  gateDir?: string;
  /** This adapter's deadline for one call, in milliseconds. */
  deadlineMs?: number;
};

type Context = { directory?: string; worktree?: string; client?: any };
type Answer = { decision: string; reason: string; by: string | null; message: string | null; asked?: boolean };

const word = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");
const off = (value: string | undefined) => ["off", "0", "false", "no"].includes(word(value));
const on = (value: unknown) => value === true || ["on", "1", "true", "yes"].includes(word(value));

export function gateDir(options: GateOptions = {}): string {
  return options.gateDir ?? process.env.DREX_GATE_DIR ?? fileURLToPath(new URL("../guardrails/", import.meta.url));
}

/** Whether `python` runs and is 3.9 or later. Asynchronous, so OpenCode's server is not blocked while it starts. */
export function pythonWorks(python: string, timeoutMs = PROBE_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(python, ["-c", "import sys; print(sys.version_info >= (3, 9))"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve(false);
      return;
    }
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve(code === 0 && out.trim() === "True");
    });
  });
}

const roots = new Map<string, string>(); // a session's parent never changes, so its top session is found once

/** The session a person typed into: `sessionID` itself, or the top of its chain of `task` subagent sessions. */
async function topSession(client: any, sessionID: string): Promise<string> {
  const known = roots.get(sessionID);
  if (known) return known;
  if (!client?.session?.get) return sessionID; // a client that cannot be asked about parents has no subagents
  let id = sessionID;
  for (let depth = 0; depth < MAX_SESSION_DEPTH; depth++) {
    const response: any = await client.session.get({ path: { id } });
    const info = response?.data ?? (typeof response?.id === "string" ? response : undefined);
    if (!info) throw new Error("session not found"); // never take a failed lookup for a top session
    if (typeof info.parentID !== "string" || !info.parentID) {
      roots.set(sessionID, id);
      return id;
    }
    id = info.parentID;
  }
  throw new Error("session chain too deep");
}

async function messagesOf(client: any, id: string): Promise<string[]> {
  const response: any = await client.session.messages({ path: { id } });
  const messages: any[] = Array.isArray(response) ? response : (response?.data ?? []);
  return messages
    .filter((m) => m?.info?.role === "user")
    .map((m) =>
      (m.parts ?? [])
        .filter((p: any) => p?.type === "text" && !p.synthetic && !p.ignored && typeof p.text === "string")
        .map((p: any) => p.text)
        .join("\n")
        .trim(),
    )
    .filter((text) => text.length > 0);
}

/** `work` within MESSAGES_MS: its result, or null when it failed or ran out of time. */
async function inTime<T>(work: () => Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MESSAGES_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([work(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The user's own messages, oldest first, from the top session (a subagent's prompt is the model's, not the
 * user's); none when OpenCode could not be asked in time. Read afresh on each call. */
export async function userRequests(client: any, sessionID: string): Promise<string[]> {
  if (!client?.session?.messages) return [];
  return (await inTime(async () => messagesOf(client, await topSession(client, sessionID)))) ?? [];
}

/**
 * The user's messages for each gated call without reading the whole session every time: one read per top session,
 * kept until OpenCode reports a user message added, changed or removed (`event`), or for REQUESTS_TTL_MS at most.
 * Calls that arrive together share one read. `read` gives null when the messages could not be read in time.
 */
export function requestReader(client: any) {
  const cache = new Map<string, { requests: string[]; at: number }>();
  const pending = new Map<string, Promise<string[]>>();
  const userMessages = new Set<string>(); // user messages seen in events, so their parts' events count too
  let generation = 0;
  const invalidate = () => {
    generation++;
    cache.clear();
    pending.clear();
  };

  const fresh = (top: string): Promise<string[]> => {
    const shared = pending.get(top);
    if (shared) return shared;
    const started = generation;
    const reading = messagesOf(client, top).then(
      (requests) => {
        if (started === generation) cache.set(top, { requests, at: Date.now() });
        if (pending.get(top) === reading) pending.delete(top);
        return requests;
      },
      (error) => {
        if (pending.get(top) === reading) pending.delete(top);
        throw error;
      },
    );
    pending.set(top, reading);
    return reading;
  };

  return {
    async read(sessionID: string): Promise<string[] | null> {
      if (!client?.session?.messages) return [];
      return inTime(async () => {
        const top = await topSession(client, sessionID);
        const hit = cache.get(top);
        return hit && Date.now() - hit.at < REQUESTS_TTL_MS ? hit.requests : fresh(top);
      });
    },
    event(event: any) {
      const props = event?.properties;
      if (event?.type === "message.updated" && props?.info?.role === "user") {
        if (typeof props.info.id === "string") userMessages.add(props.info.id);
        invalidate();
      } else if (event?.type === "message.part.updated" && userMessages.has(props?.part?.messageID)) {
        invalidate();
      } else if (event?.type === "message.removed" || event?.type === "message.part.removed") {
        invalidate();
      }
    },
  };
}

/** Run the gate's entry point on one call: its answer, or a stop when it fails or passes the deadline. */
export function runGate(python: string, check: string, call: object, deadlineMs: number): Promise<Answer> {
  return new Promise((resolve) => {
    const stopped = (why: string): Answer => ({
      decision: "deny",
      reason: `Drex guard: ${why}, so the call is stopped. ${HOW_TO_ALLOW}`,
      by: "unavailable",
      message: null,
    });
    let child;
    try {
      child = spawn(python, [check], { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      resolve(stopped("the gate could not start"));
      return;
    }
    let out = "";
    let done = false;
    const finish = (answer: Answer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(answer);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(stopped(`the gate did not answer within ${Math.round(deadlineMs / 1000)} s`));
    }, deadlineMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", () => finish(stopped("the gate could not start")));
    child.on("close", () => {
      try {
        const answer = JSON.parse(out.trim().split("\n").pop() ?? "");
        if (typeof answer?.decision === "string" && typeof answer?.reason === "string") return finish(answer);
      } catch {}
      finish(stopped("the gate failed"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(call));
  });
}

async function log(client: any, level: string, message: string) {
  try {
    await client?.app?.log?.({ body: { service: "drex-guard", level, message } });
  } catch {}
  try {
    await client?.tui?.showToast?.({ body: { message, variant: level === "error" ? "error" : "warning" } });
  } catch {}
}

/** The gate's hooks (`tool.execute.before`, and `event` to keep its copy of the user's messages current), or none
 * when the gate is off (the default). Once on, a gate that cannot run stops
 * each gated call with the reason. */
export function createGate(ctx: Context, options: GateOptions = {}) {
  if (!on(options.gate) || off(process.env.DREX_GATE)) return undefined;
  const python = options.python ?? process.env.DREX_GATE_PYTHON ?? "python3";
  const check = `${gateDir(options).replace(/\/$/, "")}/check.py`;
  const deadlineMs = options.deadlineMs ?? DEADLINE_MS;
  let ready = false;
  let checking: Promise<string | null> | undefined;
  let checkedAt = -Infinity;
  let problem: string | null = null;
  let told = false;
  let toldRequests = false;
  const requests = requestReader(ctx.client);

  // Why the gate cannot run, or null. A success stands; a failure is checked again after RECHECK_MS.
  const readiness = async (): Promise<string | null> => {
    if (ready) return null;
    if (!checking && Date.now() - checkedAt >= RECHECK_MS) {
      checking = (async () => {
        if (!existsSync(check)) return `${check} is missing`;
        return (await pythonWorks(python)) ? null : `${python} 3.9 or later was not found`;
      })().then((found) => {
        checkedAt = Date.now();
        problem = found;
        ready = found === null;
        checking = undefined;
        return found;
      });
    }
    return checking ? checking : problem;
  };

  const before = async (input: { tool: string; sessionID: string; callID: string }, output: { args: any }) => {
    if (!GATED.has(input.tool)) return;
    const why = await readiness();
    if (why) {
      if (!told) {
        told = true;
        await log(ctx.client, "error", `Drex guard cannot run: ${why}. Gated calls are stopped until it can, or until OpenCode starts with DREX_GATE=off.`);
      }
      throw new Error(
        `Drex guard: the gate cannot run (${why}), so the call is stopped. Tell the user, who can fix that ` +
          "(Python 3.9 or later as python3 or DREX_GATE_PYTHON, and a complete install of @nace-ai/drex-opencode), " +
          "or start OpenCode with DREX_GATE=off to turn the gate off.",
      );
    }
    const call = {
      agent: "opencode",
      tool: input.tool,
      arguments: output.args ?? {},
      cwd: ctx.directory ?? process.cwd(),
      project_dir: ctx.worktree && ctx.worktree !== "/" ? ctx.worktree : (ctx.directory ?? process.cwd()),
      session_id: input.sessionID,
      requests: [] as string[],
      can_ask: false,
    };
    const read = await requests.read(input.sessionID);
    if (read === null && !toldRequests) {
      toldRequests = true;
      await log(ctx.client, "warn", "Drex guard could not read your messages in time, so Drex judges this call as one you did not ask for.");
    }
    call.requests = read ?? [];
    const answer = await runGate(python, check, call, deadlineMs);
    if (answer.message) await log(ctx.client, "warn", answer.message);
    if (answer.decision !== "allow") throw new Error(answer.reason);
  };
  return {
    "tool.execute.before": before,
    event: async ({ event }: { event: any }) => requests.event(event),
  };
}
