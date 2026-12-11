// Plugin entry for the `@nace-ai/drex-opencode` npm package: adds the `drex_decide` tool, and the Drex command gate
// when its options turn it on (`["@nace-ai/drex-opencode", { "gate": true }]` in opencode.json).
import type { PluginModule } from "@opencode-ai/plugin";
import { drexDecide } from "../tools/lib/drex-tool.ts";
import { createGate } from "./gate.ts";

const plugin: PluginModule = {
  id: "drex-opencode",
  server: async (input, options) => {
    const gate = createGate(input ?? {}, options ?? {});
    return gate ? { tool: { drex_decide: drexDecide }, "tool.execute.before": gate } : { tool: { drex_decide: drexDecide } };
  },
};

export default plugin;
