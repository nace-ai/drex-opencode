// Dependency-free build: strip TypeScript types into dist/*.js (ESM) so the package
// does not rely on the host runtime transpiling .ts from node_modules.
import { stripTypeScriptTypes } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist");
const files = [
  ["plugin/index.ts", "index.js"],
  ["plugin/gate.ts", "gate.js"],
  ["tools/lib/drex.ts", "lib/drex.js"],
  ["tools/lib/drex-tool.ts", "lib/drex-tool.js"],
];

rmSync(out, { recursive: true, force: true });
for (const [src, dest] of files) {
  const code = stripTypeScriptTypes(readFileSync(join(root, src), "utf8"), { mode: "strip" })
    .replaceAll('"../tools/lib/', '"./lib/')
    .replace(/(from "\.[^"]*)\.ts"/g, '$1.js"');
  if (/\.ts"/.test(code)) throw new Error(`${src}: a .ts import survived the rewrite`);
  mkdirSync(dirname(join(out, dest)), { recursive: true });
  writeFileSync(join(out, dest), code);
}
console.log(`built ${files.length} files into dist/`);
