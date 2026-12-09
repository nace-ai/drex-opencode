// Plugin entry for the `@nace-ai/drex-opencode` npm package: adds the `drex_decide` tool.
import type { PluginModule } from "@opencode-ai/plugin";
import { drexDecide } from "../tools/lib/drex-tool.ts";

const plugin: PluginModule = {
  id: "drex-opencode",
  server: async () => ({ tool: { drex_decide: drexDecide } }),
};

export default plugin;
