import assert from "node:assert/strict";
import test from "node:test";
import { GeminiError, generateText } from "../server/gemini.ts";
import { editRequest, proposeEdit } from "../server/ai-edit.ts";
import { draft, timelineCaptions, trimCaptions } from "../shared/contracts.ts";
import { subtitleFile } from "../server/subtitles.ts";

// Never use credentials or the network in this suite.
const usageMetadata = {
  promptTokenCount: 4,
  candidatesTokenCount: 1,
  totalTokenCount: 5,
};
function reply(finishReason = "STOP", text = "OK") {
  return Response.json({
    responseId: "check-1",
    candidates: [
      {
        finishReason,
        content: {
          parts: [{ thought: true, text: "private" }, { text }],
        },
      },
    ],
    usageMetadata,
  });
}

test.beforeEach(() => {
  process.env.EDITORI_AI_PROVIDER = "google";
  process.env.GEMINI_API_KEY = "google-secret";
});

function fixture() {
  const owner = crypto.randomUUID();
  const sources = ["video", "image"].map((kind) => ({
    owner,
    id: crypto.randomUUID(),
    name: "private.mov",
    state: "ready",
    bytes: 100,
    meta: { kind, frames: 300, audio: kind === "video" },
  }));
  const request = editRequest.parse({
    prompt: "Move the photo first and split the video in half.",
    selected: 0,
    frame: 23,
    edit: {
      ratio: "16:9",
      size: 1080,
      format: "mp4",
      clips: sources.map((s) => ({
        asset: s.id,
        start: 0,
        frames: 150,
        fit: "contain",
        mute: false,
      })),
    },
  });
  const run = () =>
    proposeEdit(owner, request, sources, new AbortController().signal);
  return { owner, sources, request, run };
}
const segment = { clip: 1, start: 0, frames: 75, fit: "contain", mute: false };
const modelReply = (clips) =>
  reply("STOP", JSON.stringify({ ratio: "16:9", size: "1080", clips }));

test("only attaches requested media and anchors speech to a trimmed and reordered source", async (t) => {
  const { owner, sources, request } = fixture();
  request.edit.clips[0].start = 30;
  const media = t.mock.fn(async (_edit, _assets, video) => ({
    mimeType: video ? "video/mp4" : "audio/wav",
    data: "AA==",
  }));
  const run = (patch) =>
    proposeEdit(
      owner,
      editRequest.parse({ ...request, ...patch }),
      sources,
      new AbortController().signal,
      media,
    );
  const speech = [{ startSeconds: 0.5, endSeconds: 2, text: "Good morning." }];
  const send = t.mock.method(globalThis, "fetch", async () =>
    reply("STOP", JSON.stringify({ speech })),
  );
  const captioned = await run({ captions: true, prompt: "" });
  assert.equal(captioned.edit.clips[0].start, 30);
  assert.equal(captioned.edit.clips[0].frames, 150);
  assert.deepEqual(captioned.edit.clips[0].captions, [
    { start: 45, end: 90, text: "Good morning." },
  ]);
  assert.equal(captioned.edit.clips[1].captions, undefined);
  const reason = "The first person starts speaking.";
  send.mock.mockImplementation(async () =>
    reply(
      "STOP",
      JSON.stringify({
        speech,
        reason,
        ratio: "16:9",
        size: "1080",
        segments: [
          { startSeconds: 5, endSeconds: 6, fit: "keep", audio: "keep" },
          { startSeconds: 1, endSeconds: 3, fit: "keep", audio: "keep" },
        ],
      }),
    ),
  );
  const result = await run({ analyze: true, captions: true });
  assert.equal(result.reason, reason);
  assert.deepEqual(timelineCaptions(result.edit), [
    { index: 1, i: 0, start: 30, end: 60, text: "Good morning." },
  ]);
  for (const [i, type] of ["audio/wav", "video/mp4"].entries()) {
    const data = JSON.parse(send.mock.calls[i].arguments[1].body);
    assert.deepEqual(data.contents[0].parts[0].inlineData, {
      mimeType: type,
      data: "AA==",
    });
  }
  send.mock.mockImplementation(async () => modelReply([segment]));
  await run({ edit: captioned.edit });
  const body = send.mock.calls[2].arguments[1].body;
  assert(!body.includes("inlineData") && !body.includes("Good morning."));
  assert.equal(media.mock.callCount(), 2);
});

test("blocks silent captions, cross-workspace analysis and invalid transcripts", async (t) => {
  const { owner, sources, request } = fixture();
  const media = t.mock.fn(async () => ({
    mimeType: "audio/wav",
    data: "AA==",
  }));
  const run = () =>
    proposeEdit(
      owner,
      { ...request, captions: true, prompt: "" },
      sources,
      new AbortController().signal,
      media,
    );
  const send = t.mock.method(globalThis, "fetch", async () =>
    reply("STOP", JSON.stringify({ speech: [] })),
  );
  request.edit.clips[0].mute = true;
  await assert.rejects(run(), { status: 422 });
  request.edit.clips[0].mute = false;
  sources[0].owner = "other";
  await assert.rejects(run(), { status: 404 });
  assert.equal(media.mock.callCount(), 0);
  sources[0].owner = owner;
  await assert.rejects(run(), { status: 422 });
  send.mock.mockImplementation(async () =>
    reply(
      "STOP",
      JSON.stringify({
        speech: [{ startSeconds: 3, endSeconds: 1, text: "oops" }],
      }),
    ),
  );
  await assert.rejects(run(), { status: 502 });
});

test("captions follow splits and copies, and subtitle text cannot inject ASS commands", () => {
  const {
    request: { edit },
  } = fixture();
  const clip = {
    ...edit.clips[0],
    captions: [{ start: 30, end: 90, text: "{\\pos(1,2)}Hello\\Nworld" }],
  };
  const head = trimCaptions({ ...clip, frames: 60 });
  const tail = trimCaptions({ ...clip, start: 60, frames: 90 });
  const next = draft.parse({ ...edit, clips: [head, tail, head] });
  assert.deepEqual(
    timelineCaptions(next).map((c) => [c.start, c.end]),
    [
      [30, 60],
      [60, 90],
      [180, 210],
    ],
  );
  const ass = subtitleFile(next);
  assert(!ass.includes("\\pos") && !ass.includes("\\N"));
  assert.match(ass, /0:00:00\.99,0:00:01\.99/);
  for (const captions of [
    [{ start: 0, end: 151, text: "a" }],
    [{ start: 0, end: 1, text: "a\nb" }],
    [...clip.captions, ...clip.captions],
  ])
    assert.throws(() =>
      draft.parse({ ...edit, clips: [{ ...clip, captions }] }),
    );
});

test("maps numbered cuts back to owned assets without sending identifiers or filenames", async (t) => {
  const { owner, sources, request, run } = fixture();
  const original = structuredClone(request);
  const send = t.mock.method(globalThis, "fetch", async () =>
    modelReply([
      { ...segment, clip: 2, frames: 150 },
      segment,
      { ...segment, start: 75 },
    ]),
  );
  const { edit, order } = await run();
  assert.deepEqual(order, [2, 1, 1]);
  assert.deepEqual(
    edit.clips.map((c) => c.asset),
    [sources[1].id, sources[0].id, sources[0].id],
  );
  assert.equal(edit.clips[2].start, 75);
  assert.deepEqual(request, original);
  const { body } = send.mock.calls[0].arguments[1];
  for (const value of [owner, sources[0].name, ...sources.map((s) => s.id)])
    assert(!body.includes(value));
  const data = JSON.parse(body);
  assert.equal(data.generationConfig.responseMimeType, "application/json");
  assert.equal(JSON.parse(data.contents[0].parts[0].text).selectedClip, 1);
});

test("rejects invalid source ranges, invented references, extra fields and unsupported requests", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () => modelReply([]));
  for (const [clips, status] of [
    [[], 422],
    [[{ ...segment, clip: 3 }], 502],
    [[{ ...segment, start: 290 }], 422],
    [[{ ...segment, asset: crypto.randomUUID() }], 502],
    [[{ ...segment, clip: 2, start: 1 }], 422],
    [[{ ...segment, clip: 2, frames: 1800 }, segment], 422],
    [Array(21).fill(segment), 502],
  ]) {
    send.mock.mockImplementation(async () => modelReply(clips));
    await assert.rejects(fixture().run(), { status });
  }
});

test("denies cross-account and invalid input before contacting Google", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () => modelReply([]));
  const { request, sources, run } = fixture();
  assert.throws(() => editRequest.parse({ ...request, prompt: " " }));
  assert.throws(() =>
    editRequest.parse({ ...request, prompt: "x".repeat(601) }),
  );
  assert.throws(() =>
    editRequest.parse({ ...request, model: "another-model" }),
  );
  sources[0].owner = crypto.randomUUID();
  await assert.rejects(run(), { status: 404 });
  assert.equal(send.mock.callCount(), 0);
});

test("only allows one in-flight proposal and five requests per workspace per minute", async (t) => {
  const { run } = fixture();
  const send = t.mock.method(globalThis, "fetch", async () =>
    modelReply([segment]),
  );
  const first = run();
  await assert.rejects(run(), { status: 429 });
  await first;
  for (let i = 0; i < 4; i++) await run();
  await assert.rejects(run(), { status: 429 });
  assert.equal(send.mock.callCount(), 5);
  await fixture().run();
});

test("sends one capped request directly to Google with the key only in a header", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () => reply());
  const result = await generateText("test");
  assert.equal(send.mock.callCount(), 1);
  const [url, init] = send.mock.calls[0].arguments;
  assert.equal(
    url,
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent`,
  );
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers, {
    "Content-Type": "application/json",
    "x-goog-api-key": "google-secret",
  });
  assert.deepEqual(JSON.parse(init.body), {
    contents: [{ role: "user", parts: [{ text: "test" }] }],
    generationConfig: { maxOutputTokens: 512, candidateCount: 1 },
  });
  assert.deepEqual(result, {
    model: "gemini-3.1-flash-lite",
    text: "OK",
    usage: usageMetadata,
    responseId: "check-1",
  });
});

test("rejects invalid configuration and oversized input before spending", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () => reply());
  await assert.rejects(generateText(" "), GeminiError);
  await assert.rejects(generateText("é".repeat(2049)), GeminiError);
  delete process.env.GEMINI_API_KEY;
  await assert.rejects(generateText("test"), /GEMINI_API_KEY/);
  assert.equal(send.mock.callCount(), 0);
});

test("refuses partial or malformed responses and sanitizes errors without retries", async (t) => {
  const send = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("google-secret", { status: 403 }),
  );
  await assert.rejects(generateText("test"), {
    name: "Error",
    message: /^Gemini API returned HTTP 403(?!.*secret)/,
  });
  send.mock.mockImplementation(async () => reply("MAX_TOKENS"));
  await assert.rejects(generateText("test"), /No complete Gemini response/);
  send.mock.mockImplementation(async () => new Response("google-secret"));
  await assert.rejects(generateText("test"), /Could not get a valid response/);
  send.mock.mockImplementation(async () => {
    throw new Error("google-secret");
  });
  await assert.rejects(generateText("test"), /Could not get a valid response/);
  assert.equal(send.mock.callCount(), 4);
});
