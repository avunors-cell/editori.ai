import { AIProviderError } from "../server/ai-types.ts";
import { generateOpenRouterText } from "../server/openrouter.ts";

try {
  const { text, model } = await generateOpenRouterText(
    "Reply with exactly OK.",
  );
  if (text !== "OK")
    throw new AIProviderError("Unexpected OpenRouter check response.");
  console.log("OpenRouter API connected.", { model });
} catch (error) {
  console.error(
    error instanceof AIProviderError
      ? error.message
      : "OpenRouter check failed.",
  );
  process.exitCode = 1;
}
