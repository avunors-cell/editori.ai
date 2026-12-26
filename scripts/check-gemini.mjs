import { GeminiError, generateText } from "../server/gemini.ts";

try {
  const { text, model, responseId, usage } = await generateText(
    "Reply with exactly the two letters OK and nothing else.",
  );
  if (text !== "OK") throw new GeminiError("Unexpected Gemini check response.");
  console.log("Gemini API connected.", { model, responseId, usage });
} catch (error) {
  console.error(
    error instanceof GeminiError ? error.message : "Gemini check failed.",
  );
  process.exitCode = 1;
}
