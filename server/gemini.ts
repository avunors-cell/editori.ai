import { z } from "zod";

const model = "gemini-3.1-flash-lite";
const responseSchema = z.object({
  responseId: z.string().optional(),
  candidates: z
    .array(
      z.object({
        finishReason: z.literal("STOP"),
        content: z.object({
          parts: z.array(
            z.object({ text: z.string(), thought: z.boolean().optional() }),
          ),
        }),
      }),
    )
    .length(1),
  usageMetadata: z
    .object({
      promptTokenCount: z.int().nonnegative(),
      candidatesTokenCount: z.int().nonnegative().optional(),
      totalTokenCount: z.int().nonnegative(),
    })
    .optional(),
});

export class GeminiError extends Error {}

// Called only by trusted server code. Do not expose a general-purpose model proxy.
export async function generateText(
  prompt: string,
  signal?: AbortSignal,
  structured?: {
    instruction: string;
    schema: object;
    media?: { mimeType: string; data: string };
  },
) {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new GeminiError("Set GEMINI_API_KEY from Google AI Studio.");
  if (!prompt.trim() || Buffer.byteLength(prompt) > (structured ? 12288 : 4096))
    throw new GeminiError("Invalid prompt length.");

  const timeout = AbortSignal.timeout(structured?.media ? 50_000 : 20_000);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              ...(structured?.media ? [{ inlineData: structured.media }] : []),
              { text: prompt },
            ],
          },
        ],
        ...(structured && {
          systemInstruction: { parts: [{ text: structured.instruction }] },
        }),
        generationConfig: {
          maxOutputTokens: structured?.media ? 8192 : structured ? 2048 : 512,
          candidateCount: 1,
          ...(structured && {
            responseMimeType: "application/json",
            responseJsonSchema: structured.schema,
          }),
        },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new GeminiError(
        `Gemini API returned HTTP ${response.status}. Check the Google AI Studio key and project quota.`,
      );
    }
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new GeminiError("No complete Gemini response.");
    const text = parsed.data.candidates[0].content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("")
      .trim();
    if (!text) throw new GeminiError("No Gemini text received.");
    return {
      model,
      text,
      usage: parsed.data.usageMetadata,
      responseId: parsed.data.responseId,
    };
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    if (signal?.aborted) throw new GeminiError("Gemini request cancelled.");
    if (timeout.aborted) throw new GeminiError("Gemini API timed out.");
    throw new GeminiError(
      "Could not get a valid response from the Gemini API.",
    );
  }
}
