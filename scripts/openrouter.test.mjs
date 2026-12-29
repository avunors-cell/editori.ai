import assert from "node:assert/strict";
import test from "node:test";
import {
  aiStatus,
  generateImage,
  generateText,
} from "../server/ai-provider.ts";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZ0AAAAASUVORK5CYII=";
const fixtureUsage = { input_tokens: 7, output_tokens: 4, total_tokens: 11 };

function openRouterReply(text) {
  return Response.json({
    status: "completed",
    error: null,
    id: "response-fixture",
    output: [
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text }],
      },
    ],
    usage: fixtureUsage,
  });
}

test.beforeEach(() => {
  delete process.env.EDITORI_AI_PROVIDER;
  delete process.env.EDITORI_OPENROUTER_TEXT_MODEL;
  delete process.env.EDITORI_OPENROUTER_IMAGE_MODEL;
  delete process.env.NODE_ENV;
  process.env.OPENROUTER_API_KEY = "router-test-secret";
  process.env.GEMINI_API_KEY = "google-test-secret";
});

test("OpenRouter is the default and keeps text-only edits free of media", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/responses");
    assert.equal(options.headers.Authorization, "Bearer router-test-secret");
    assert.equal(options.headers["x-goog-api-key"], undefined);
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "google/gemini-3.1-flash-lite");
    assert.deepEqual(body.input[0].content, [
      { type: "input_text", text: "Trim the last second." },
    ]);
    return openRouterReply("OK");
  });
  assert.deepEqual(aiStatus(), {
    provider: "openrouter",
    available: true,
    reason: undefined,
  });
  const result = await generateText("Trim the last second.");
  assert.equal(result.text, "OK");
  assert.equal(result.usage.totalTokenCount, 11);
});

test("OpenRouter receives structured video and caption requests as private inline media", async (t) => {
  const schema = {
    type: "object",
    properties: {},
    additionalProperties: false,
  };
  const parts = [];
  process.env.EDITORI_OPENROUTER_TEXT_MODEL = "google/gemini-3.1-flash-lite";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.instructions, "Return the edit plan.");
    assert.deepEqual(body.text.format, {
      type: "json_schema",
      name: "edit_proposal",
      strict: true,
      schema,
    });
    assert.equal(body.provider.require_parameters, true);
    parts.push(body.input[0].content[1]);
    return openRouterReply("{}");
  });
  for (const mimeType of ["video/mp4", "audio/wav"]) {
    await generateText("Edit the media", undefined, {
      instruction: "Return the edit plan.",
      schema,
      media: { mimeType, data: "dGVzdA==" },
    });
  }
  assert.deepEqual(parts, [
    { type: "input_video", video_url: "data:video/mp4;base64,dGVzdA==" },
    { type: "input_audio", input_audio: { data: "dGVzdA==", format: "wav" } },
  ]);
});

test("OpenRouter retouches an uploaded image and rejects URL-only results", async (t) => {
  let returnUrl = false;
  process.env.EDITORI_OPENROUTER_IMAGE_MODEL = "google/gemini-3.1-flash-image";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/images");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "google/gemini-3.1-flash-image");
    assert.match(body.prompt, /Brighten shadows/);
    assert.equal(body.response_format, "b64_json");
    assert.deepEqual(body.input_references, [
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64," + png },
      },
    ]);
    return Response.json({
      data: [
        returnUrl
          ? { url: "https://example.com/photo.png" }
          : { b64_json: png },
      ],
    });
  });
  const original = { mimeType: "image/png", data: png };
  assert.equal(
    (await generateImage("Brighten shadows", original)).mimeType,
    "image/png",
  );
  returnUrl = true;
  await assert.rejects(
    generateImage("Brighten shadows", original),
    /No edited image received/,
  );
});

test("failed OpenRouter calls do not retry or fall back to the Google key", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: { message: "router-test-secret" } },
      { status: 429 },
    ),
  );
  await assert.rejects(generateText("Trim this"), {
    message: /OpenRouter returned HTTP 429/,
  });
  assert.equal(fetch.mock.callCount(), 1);
  delete process.env.OPENROUTER_API_KEY;
  assert.equal(aiStatus().available, false);
  await assert.rejects(generateText("Trim again"), /OPENROUTER_API_KEY/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("Google AI Studio can be selected explicitly when both credentials exist", async (t) => {
  process.env.EDITORI_AI_PROVIDER = "google";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\//);
    assert.equal(options.headers["x-goog-api-key"], "google-test-secret");
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({
      candidates: [
        { finishReason: "STOP", content: { parts: [{ text: "OK" }] } },
      ],
    });
  });
  assert.equal(aiStatus().provider, "google");
  assert.equal((await generateText("Trim this")).text, "OK");
});

test("the local development default uses Google AI Studio", () => {
  process.env.NODE_ENV = "development";
  assert.equal(aiStatus().provider, "google");
  process.env.EDITORI_AI_PROVIDER = "openrouter";
  assert.equal(aiStatus().provider, "openrouter");
});
