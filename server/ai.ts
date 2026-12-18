import type { Env } from "./env";

/** A user message part: text, or a PDF that OpenRouter's file-parser turns into text. */
export type Part = { type: "text"; text: string } | { type: "file"; file: { filename: string; file_data: string } };

export interface ChatRequest {
  system?: string;
  user: string | Part[];
  /** AI_FAST_MODEL instead of AI_MODEL: short replies the user waits for. */
  fast?: boolean;
  effort?: "low" | "medium" | "high";
  maxTokens: number;
  /** Strict JSON Schema for the reply; routed only to providers that enforce it. The parsed reply is in `json`. */
  schema?: Record<string, unknown>;
  /** OpenRouter server tools (openrouter:web_search, openrouter:web_fetch): OpenRouter makes the requests, never this server. */
  tools?: object[];
  timeoutMs?: number;
}

export interface ChatReply {
  text: string;
  json?: unknown;
  /** stop, length (max tokens), content_filter (refused) or the provider's own reason. */
  finish: string;
  citations: { url: string; title: string }[];
  usage: { input: number; output: number; cached: number; cost: number; searches: number };
}

export type Chat = (req: ChatRequest) => Promise<ChatReply>;

/** Chat completions on an OpenAI-compatible API (OpenRouter by default), streamed so long builds never hit an idle timeout. */
export function chatClient(env: Pick<Env, "AI_BASE_URL" | "AI_API_KEY" | "AI_MODEL" | "AI_FAST_MODEL" | "APP_URL">, f: typeof fetch = fetch): Chat {
  return async (r) => {
    const files = typeof r.user !== "string" && r.user.some((p) => p.type === "file");
    const res = await f(`${env.AI_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.AI_API_KEY}`, "content-type": "application/json", "http-referer": env.APP_URL, "x-title": "Questie" },
      body: JSON.stringify({
        model: r.fast ? env.AI_FAST_MODEL : env.AI_MODEL,
        stream: true,
        max_tokens: r.maxTokens,
        ...(r.effort && { reasoning: { effort: r.effort } }),
        messages: [...(r.system ? [{ role: "system", content: r.system }] : []), { role: "user", content: r.user }],
        ...(r.schema && {
          response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema: r.schema } },
          provider: { require_parameters: true },
        }),
        ...(r.tools && { tools: r.tools }),
        ...(files && { plugins: [{ id: "file-parser", pdf: { engine: "cloudflare-ai" } }] }),
      }),
      ...(r.timeoutMs && { signal: AbortSignal.timeout(r.timeoutMs) }),
    });
    if (!res.ok || !res.body) throw new Error(`AI request failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const out: ChatReply = { text: "", finish: "", citations: [], usage: { input: 0, output: 0, cached: 0, cost: 0, searches: 0 } };
    let buf = "";
    const take = (line: string) => {
      const data = /^data:\s?(.*)$/.exec(line.trim())?.[1]; // ": OPENROUTER PROCESSING" keep-alives have no data
      if (!data || data === "[DONE]") return;
      const ev = JSON.parse(data);
      if (ev.error) throw new Error(`AI request failed: ${ev.error.message ?? JSON.stringify(ev.error)}`.slice(0, 400));
      const ch = ev.choices?.[0];
      out.text += ch?.delta?.content ?? "";
      for (const a of ch?.delta?.annotations ?? []) if (a.type === "url_citation") out.citations.push({ url: a.url_citation.url, title: a.url_citation.title ?? "" });
      if (ch?.finish_reason) out.finish = ch.finish_reason;
      const u = ev.usage;
      if (u) out.usage = { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, cost: u.cost ?? 0, searches: u.server_tool_use_details?.web_search_requests ?? 0 };
    };
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buf + chunk).split("\n");
      buf = lines.pop()!;
      lines.forEach(take);
    }
    take(buf);
    if (r.schema) out.json = parseJson(out.text);
    return out;
  };
}

/** The JSON in a reply: the whole text, its first ```json block, or its outermost {...}; undefined when none parses. */
export function parseJson(text: string): unknown {
  for (const t of [text, /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text)?.[1], text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
    if (!t) continue;
    try { return JSON.parse(t); } catch { /* try the next form */ }
  }
  return undefined;
}
