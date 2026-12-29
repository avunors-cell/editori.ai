import { aiProviders, type AIProvider } from "../shared/contracts";
import {
  generateImage as googleImage,
  generateText as googleText,
  imageModel as googleImageModel,
} from "./gemini";
import {
  generateOpenRouterImage,
  generateOpenRouterText,
  openRouterImageModel,
} from "./openrouter";

export function selectedAIProvider(): AIProvider {
  const testing = ["development", "test"].includes(process.env.NODE_ENV ?? "");
  const value =
    process.env.EDITORI_AI_PROVIDER?.trim() ||
    (testing ? "google" : "openrouter");
  const provider = aiProviders.find((option) => option === value);
  if (!provider)
    throw Error("Set EDITORI_AI_PROVIDER to openrouter or google.");
  return provider;
}

export function aiStatus() {
  const provider = selectedAIProvider();
  const keyName =
    provider === "openrouter" ? "OPENROUTER_API_KEY" : "GEMINI_API_KEY";
  const available = Boolean(process.env[keyName]?.trim());
  return {
    provider,
    available,
    reason: available
      ? undefined
      : `Set ${keyName} on the media server to enable AI edits.`,
  };
}

export function activeImageModel() {
  return selectedAIProvider() === "openrouter"
    ? openRouterImageModel()
    : googleImageModel;
}

export function generateText(...args: Parameters<typeof googleText>) {
  return selectedAIProvider() === "openrouter"
    ? generateOpenRouterText(...args)
    : googleText(...args);
}

export function generateImage(...args: Parameters<typeof googleImage>) {
  return selectedAIProvider() === "openrouter"
    ? generateOpenRouterImage(...args)
    : googleImage(...args);
}
