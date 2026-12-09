import { tool } from "@opencode-ai/plugin";
import { decide } from "./drex.ts";

const question = tool.schema.object({
  type: tool.schema.enum(["noul", "choice", "score"]).describe(
    "noul = yes/no (returns a 0-1 probability of yes); choice = pick one option; score = rate on a scale",
  ),
  instructions: tool.schema.string().describe("The question to answer about the state"),
  criteria: tool.schema
    .any()
    .optional()
    .describe(
      'Required for choice: object of option name to what it means, e.g. {"retry":"Retry the migration","rollback":"Roll back"}. ' +
        'Required for score: array of level descriptions from lowest to highest, e.g. ["low","medium","high"]. Omit for noul.',
    ),
});

export const drexDecide = tool({
  description:
    "Ask Drex, a decision model, to decide about a situation. Describe the situation in `state` and put one or more " +
    "questions in `questions` (keyed by your own ids). Drex returns calibrated probabilities per question: " +
    "a yes/no probability (noul), the chosen option with probabilities (choice), or a score on your scale (score). " +
    "Use it for judgement calls such as routing, urgency, severity, or what to do next, then act on the answer.",
  args: {
    state: tool.schema.string().describe("What to decide about. Give the full text; it is never truncated."),
    questions: tool.schema.record(tool.schema.string(), question).describe("Question id to question. At least one."),
    model: tool.schema.string().optional().describe("Drex model. Leave unset to use the configured default."),
  },
  async execute(args, context) {
    const result = await decide(args, { signal: context.abort });
    if (!result.ok) {
      context.metadata({ title: "drex_decide failed", metadata: { error: result.error } });
      return { output: `drex_decide error: ${result.error}`, metadata: { error: true } };
    }
    context.metadata({ title: result.summary, metadata: { response: result.response } });
    return { output: `${result.summary}\n${result.text}`, metadata: { response: result.response } };
  },
});
