import { expect, test } from "vitest";
import { chatClient, parseJson } from "./ai";

const env = { AI_BASE_URL: "https://ai.test/v1", AI_API_KEY: "k", AI_MODEL: "big", AI_FAST_MODEL: "small", APP_URL: "https://app.test" };

/** A streamed reply cut at awkward places, with keep-alive comments, as OpenRouter sends it. */
function sse(events: object[]): Response {
  const body = `: OPENROUTER PROCESSING\n\n${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;
  const pieces = body.match(/[\s\S]{1,7}/g)!;
  return new Response(new ReadableStream({ start(c) { for (const p of pieces) c.enqueue(new TextEncoder().encode(p)); c.close(); } }));
}

test("chatClient sends one streamed request and reads text, citations, usage and the JSON reply", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return sse([
      { choices: [{ delta: { content: '{"ok":', reasoning: "hm" } }] },
      { choices: [{ delta: { content: "true}", annotations: [{ type: "url_citation", url_citation: { url: "https://a.dev", title: "A" } }] } }] },
      { choices: [{ delta: { content: "" }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3, cost: 0.5, prompt_tokens_details: { cached_tokens: 2 }, server_tool_use_details: { web_search_requests: 1 } } },
    ]);
  }) as typeof fetch;
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
  const r = await chatClient(env, f)({ system: "S", user: [{ type: "text", text: "hi" }, { type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,JVBERi0=" } }], effort: "high", maxTokens: 100, schema });

  expect(r).toEqual({ text: '{"ok":true}', json: { ok: true }, finish: "stop", citations: [{ url: "https://a.dev", title: "A" }], usage: { input: 7, output: 3, cached: 2, cost: 0.5, searches: 1 } });
  expect(sent[0].url).toBe("https://ai.test/v1/chat/completions");
  expect((sent[0].init.headers as Record<string, string>).authorization).toBe("Bearer k");
  expect(JSON.parse(sent[0].init.body as string)).toEqual({
    model: "big", stream: true, max_tokens: 100, reasoning: { effort: "high" },
    messages: [{ role: "system", content: "S" }, { role: "user", content: [{ type: "text", text: "hi" }, { type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,JVBERi0=" } }] }],
    response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema } },
    provider: { require_parameters: true },
    plugins: [{ id: "file-parser", pdf: { engine: "cloudflare-ai" } }],
  });

  await chatClient(env, f)({ user: "q", fast: true, maxTokens: 10 });
  expect(JSON.parse(sent[1].init.body as string)).toEqual({ model: "small", stream: true, max_tokens: 10, messages: [{ role: "user", content: "q" }] });
});

test("chatClient throws on an HTTP error and on an error sent mid-stream", async () => {
  const down = (async () => new Response("no credits", { status: 402 })) as unknown as typeof fetch;
  await expect(chatClient(env, down)({ user: "q", maxTokens: 10 })).rejects.toThrow("AI request failed: 402 no credits");
  const mid = (async () => sse([{ choices: [{ delta: { content: "a" } }] }, { error: { message: "provider died" }, choices: [{ finish_reason: "error" }] }])) as unknown as typeof fetch;
  await expect(chatClient(env, mid)({ user: "q", maxTokens: 10 })).rejects.toThrow("provider died");
});

test("parseJson takes the whole text, a fenced block, or the braced part", () => {
  expect(parseJson('{"a":1}')).toEqual({ a: 1 });
  expect(parseJson('Here:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
  expect(parseJson('Sure! {"a":3} Done.')).toEqual({ a: 3 });
  expect(parseJson("no json")).toBeUndefined();
});
