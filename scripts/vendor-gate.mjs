// Copy the Drex command gate (the Python files of nace-ai/drex-agent-skills `scripts/guardrails/`) into `guardrails/`,
// at the commit `package.json` pins in `drexGate.ref`. The gate's source has one home, drex-agent-skills; this package
// carries a copy of one commit of it, never edited here.
//
//   node scripts/vendor-gate.mjs                       download the pinned commit from GitHub
//   DREX_AGENT_SKILLS=../drex-agent-skills node ...    copy from a local checkout instead (for development)
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { repository, ref } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).drexGate;
if (!/^[0-9a-f]{40}$/.test(ref)) throw new Error(`drexGate.ref must be a full commit SHA, got ${ref}`);
const out = join(root, "guardrails");

let source;
let scratch;
if (process.env.DREX_AGENT_SKILLS) {
  source = join(process.env.DREX_AGENT_SKILLS, "scripts", "guardrails");
} else {
  scratch = mkdtempSync(join(tmpdir(), "drex-gate-"));
  const response = await fetch(`https://codeload.github.com/${repository}/tar.gz/${ref}`);
  if (!response.ok) throw new Error(`downloading ${repository}@${ref} failed: HTTP ${response.status}`);
  writeFileSync(join(scratch, "src.tgz"), Buffer.from(await response.arrayBuffer()));
  execFileSync("tar", ["-xzf", "src.tgz"], { cwd: scratch });
  const [top] = readdirSync(scratch).filter((name) => name !== "src.tgz");
  source = join(scratch, top, "scripts", "guardrails");
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
const files = readdirSync(source).filter((name) => name.endsWith(".py"));
if (!files.includes("check.py")) throw new Error(`${source} has no check.py`);
for (const name of files) cpSync(join(source, name), join(out, name));
cpSync(join(source, "..", "..", "LICENSE"), join(out, "LICENSE")); // the gate is MIT; its notice travels with it
writeFileSync(join(out, "SOURCE"), `${repository}@${process.env.DREX_AGENT_SKILLS ? "local checkout" : ref}\n`);
if (scratch) rmSync(scratch, { recursive: true, force: true });
console.log(`vendored ${files.length} gate files into guardrails/ from ${process.env.DREX_AGENT_SKILLS ?? `${repository}@${ref}`}`);
