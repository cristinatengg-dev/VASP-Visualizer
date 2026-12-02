const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { readChatStream } = require("../src/platform/model-stream");
test("stream parser handles fragmented UTF-8, usage-only tail and ignores raw reasoning channels", async () => {
  const event = (d) => "data: " + JSON.stringify(d) + "\r\n\r\n";
  const body = Buffer.from(
    event({
      choices: [
        {
          delta: {
            reasoning_content: "DO_NOT_DISPLAY_RAW_THOUGHT",
            reasoning_summary: "核对已提供的条件。",
          },
        },
      ],
    }) +
      event({
        model: "test-model-v1",
        choices: [{ delta: { content: "中文答案" } }],
      }) +
      event({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
      event({
        choices: [],
        usage: { prompt_tokens: 17, completion_tokens: 9, total_tokens: 26 },
      }) +
      "data: [DONE]\n\n",
  );
  const chunks = Array.from({ length: Math.ceil(body.length / 7) }, (_, i) =>
    body.subarray(i * 7, (i + 1) * 7),
  );
  let text = "",
    summary = "";
  const result = await readChatStream(
    {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: Readable.from(chunks),
    },
    {
      model: "test-model-v1",
      onDelta: (t) => (text += t),
      onSummary: (t) => (summary += t),
    },
  );
  assert.equal(text, "中文答案");
  assert.equal(summary, "核对已提供的条件。");
  assert.equal(result.tokens.input, 17);
  assert.equal(result.tokens.cached, null);
  assert.ok(!JSON.stringify(result).includes("DO_NOT_DISPLAY"));
  assert.equal(result.streamed, true);
});
test("early EOF and malformed stream frames fail instead of marking a partial answer complete", async () => {
  for (const body of [
    'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
    "data: not-json\n\n",
  ]) {
    await assert.rejects(
      readChatStream(
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: Readable.from([body]),
        },
        { model: "test-model-v1" },
      ),
      { status: 502 },
    );
  }
});

function response(frames, status = 200) {
  return {status, headers: {"content-type": "text/event-stream"}, body: Readable.from(frames)};
}
const frame = (data) => "data: " + JSON.stringify(data) + "\n\n";
const delta = (model, content) => frame({ model, choices: [{ delta: { content } }] });

test("stream model identity is required when requested and stays consistent across chunks", async () => {
  for (const frames of [
    [delta(undefined, "unattributed")],
    [delta("model-a", "first part"), delta("model-b", "wrong model")],
  ]) {
    const emitted = [];
    await assert.rejects(readChatStream(response(frames), {
      requireModel: true,
      onDelta: (part) => emitted.push(part),
    }), { status: 502 });
    assert.deepEqual(emitted, frames.length === 1 ? [] : ["first part"]);
  }
});

test("error responses discard provider diagnostics and a cancelled stream stops delivering text", async () => {
  for (const status of [401, 403, 404, 429, 503]) {
    await assert.rejects(readChatStream(response(["provider-internal-message"], status), {}), (error) =>
      error.status === 502 && error.message.includes(String(status)) && !error.message.includes("provider-internal-message"));
  }
  const abort = new AbortController();
  const emitted = [];
  await assert.rejects(readChatStream(response([delta("test-model", "first"), delta("test-model", "second")]), {
    signal: abort.signal,
    onDelta: (part) => { emitted.push(part); abort.abort(); },
  }), { name: "AbortError" });
  assert.deepEqual(emitted, ["first"]);
});

test("a JSON completion preserves absent and zero usage separately; empty or malformed bodies fail", async () => {
  const json = (body) => ({ status: 200, headers: {}, body: Readable.from([body]) });
  const result = await readChatStream(json(JSON.stringify({
    model: "test-model", id: "call", choices: [{message: {content: "结果"}, finish_reason: "stop"}],
    usage: {prompt_tokens: 0, completion_tokens: 3},
  })), {requireModel: true});
  assert.equal(result.actualModel, "test-model");
  assert.equal(result.providerRequestId, "call");
  assert.equal(result.text, "结果");
  assert.deepEqual(result.tokens, { input: 0, cached: null, output: 3, total: null });
  for (const body of ["", "null", "[]", '{"choices":[]}', "not-json"]) {
    await assert.rejects(readChatStream(json(body), {requireModel: true}), {status: 502});
  }
});
