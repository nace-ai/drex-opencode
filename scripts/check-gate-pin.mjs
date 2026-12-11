// Refuse to publish while `drexGate.ref` is not on drex-agent-skills' default branch. A commit that only a pull
// request's branch holds disappears when that branch is force-pushed or deleted, and then `npm run vendor` (and with it
// `build`, `prepack` and CI) can no longer fetch the gate. Runs as `prepublishOnly`; `npm run check-pin` runs it by hand.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { repository, ref } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).drexGate;
const headers = { Accept: "application/vnd.github+json", "User-Agent": "drex-opencode-check-pin" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function github(path) {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub ${path} failed: HTTP ${response.status}`);
  return response.json();
}

const { default_branch: branch } = await github("");
const { status } = await github(`/compare/${branch}...${ref}`);
// `behind` or `identical`: every commit of ref is already on the branch.
if (status !== "behind" && status !== "identical") {
  console.error(
    `drexGate.ref ${ref} is not on ${repository}'s ${branch} (compare status: ${status}). ` +
      `Move it to the commit that merged the gate there, run npm run vendor and the tests, then publish.`,
  );
  process.exit(1);
}
console.log(`drexGate.ref ${ref} is on ${repository}'s ${branch}`);
