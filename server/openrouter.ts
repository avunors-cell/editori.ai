import { z } from "zod";
import {
  AIProviderError,
  imageEditInstruction,
  maxAIImageBytes,
  type AIMedia,
  type StructuredEdit,
} from "./ai-types";

const endpoint = "https://openrouter.ai/api/v1/";
const usage = z.object({
  input_tokens: z.int().nonnegative(),
  output_tokens: z.int().nonnegative(),
  total_tokens: z.int().nonnegative(),
});
const textResponse = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  status: z.literal("completed"),
  error: z.null().optional(),
  output: z.array(
    z.object({
      type: z.string(),
      role: z.string().optional(),
      status: z.string().optional(),
      content: z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .optional(),
    }),
  ),
  usage: usage.nullish(),
});
const imageResponse = z.object({
  data: z.tuple([
    z.object({
      b64_json: z.string().min(1),
      media_type: z.string().optional(),
    }),
  ]),
});

export const openRouterTextModel = () =>
  process.env.EDITORI_OPENROUTER_TEXT_MODEL?.trim() ||
  "google/gemini-3.1-flash-lite";
export const openRouterImageModel = () =>
  process.env.EDITORI_OPENROUTER_IMAGE_MODEL?.trim() ||
  "google/gemini-3.1-flash-lite-image";

async function readJson(response: Response, limit: number): Promise<unknown> {
  if (!response.body)
    throw new AIProviderError("OpenRouter returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new AIProviderError(
          "OpenRouter returned a response that was too large.",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

async function post(
  path: "responses" | "images",
  body: object,
  timeoutMs: number,
  responseLimit: number,
  signal?: AbortSignal,
) {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key)
    throw new AIProviderError("Set OPENROUTER_API_KEY on the media server.");
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(endpoint + path, {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new AIProviderError(
        `OpenRouter returned HTTP ${response.status}. Check your API key, available credits, and model access.`,
      );
    }
    return await readJson(response, responseLimit);
  } catch (error) {
    if (error instanceof AIProviderError) throw error;
    if (signal?.aborted)
      throw new AIProviderError("OpenRouter request cancelled.");
    if (timeout.aborted)
      throw new AIProviderError("OpenRouter request timed out.");
    throw new AIProviderError(
      "Could not get a valid response from OpenRouter.",
    );
  }
}

function mediaPart(media: AIMedia) {
  if (media.mimeType === "video/mp4")
    return {
      type: "input_video",
      video_url: "data:video/mp4;base64," + media.data,
    };
  if (media.mimeType === "audio/wav")
    return {
      type: "input_audio",
      input_audio: { data: media.data, format: "wav" },
    };
  throw new AIProviderError("Unsupported timeline media type.");
}

export async function generateOpenRouterText(
  prompt: string,
  signal?: AbortSignal,
  structured?: StructuredEdit,
) {
  if (!prompt.trim() || Buffer.byteLength(prompt) > (structured ? 12288 : 4096))
    throw new AIProviderError("Invalid prompt length.");
  const model = openRouterTextModel();
  const raw = await post(
    "responses",
    {
      model,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            ...(structured?.media ? [mediaPart(structured.media)] : []),
          ],
        },
      ],
      max_output_tokens: structured?.media ? 8192 : structured ? 2048 : 512,
      ...(structured && {
        instructions: structured.instruction,
        text: {
          format: {
            type: "json_schema",
            name: "edit_proposal",
            strict: true,
            schema: structured.schema,
          },
        },
        provider: { require_parameters: true },
      }),
    },
    structured?.media ? 50_000 : 20_000,
    1_000_000,
    signal,
  );
  const parsed = textResponse.safeParse(raw);
  if (!parsed.success)
    throw new AIProviderError("No complete OpenRouter text response.");
  const message = parsed.data.output.find(
    (item) =>
      item.type === "message" &&
      item.role === "assistant" &&
      item.status === "completed",
  );
  const text = message?.content
    ?.filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("")
    .trim();
  if (!text) throw new AIProviderError("No OpenRouter text received.");
  const tokens = parsed.data.usage;
  return {
    model: parsed.data.model ?? model,
    text,
    responseId: parsed.data.id,
    usage: tokens
      ? {
          promptTokenCount: tokens.input_tokens,
          candidatesTokenCount: tokens.output_tokens,
          totalTokenCount: tokens.total_tokens,
        }
      : undefined,
  };
}

function imageMimeType(data: string) {
  const prefix = Buffer.from(data.slice(0, 16), "base64");
  if (
    prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255)
    return "image/jpeg";
  if (
    prefix.toString("ascii", 0, 4) === "RIFF" &&
    prefix.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  throw new AIProviderError("OpenRouter returned an unsupported image.");
}

export async function generateOpenRouterImage(
  prompt: string,
  image: AIMedia,
  signal?: AbortSignal,
) {
  if (!prompt.trim() || prompt.length > 600)
    throw new AIProviderError("Invalid prompt length.");
  const model = openRouterImageModel();
  const raw = await post(
    "images",
    {
      model,
      prompt: imageEditInstruction + "\n\nUser request: " + prompt,
      input_references: [
        {
          type: "image_url",
          image_url: { url: `data:${image.mimeType};base64,${image.data}` },
        },
      ],
      response_format: "b64_json",
    },
    50_000,
    35_000_000,
    signal,
  );
  const parsed = imageResponse.safeParse(raw);
  if (!parsed.success)
    throw new AIProviderError("No edited image received from OpenRouter.");
  const { b64_json: data, media_type: reportedType } = parsed.data.data[0];
  if (Buffer.byteLength(data, "base64") > maxAIImageBytes)
    throw new AIProviderError("The retouched photo is too large.");
  const mimeType = imageMimeType(data);
  if (reportedType && reportedType !== mimeType)
    throw new AIProviderError("OpenRouter returned an invalid image format.");
  return { model, mimeType, data, text: "" };
}
