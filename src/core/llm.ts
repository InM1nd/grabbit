// ChatGPT and Claude with the user's own key. Plain fetch: the Anthropic SDK does not support React Native.
import type { OwnProvider } from './gemini';

export interface Llm { provider: OwnProvider; key: string }
export const LLM_NAME: Record<OwnProvider, string> = { openai: 'ChatGPT', claude: 'Claude' };
/** The small, cheap model of each provider: one short request per post. */
export const LLM_MODEL: Record<OwnProvider, string> = { openai: 'gpt-6-luna', claude: 'claude-haiku-5-5' };

const BASE: Record<OwnProvider, string> = { openai: 'https://api.openai.com/v1', claude: 'https://api.anthropic.com/v1' };
const authHeaders = ({ provider, key }: Llm): Record<string, string> =>
  provider === 'openai' ? { Authorization: `Bearer ${key}` } : { 'x-api-key': key, 'anthropic-version': '2026-10-21' };

/** Gemini schema (upper-case types, optional fields) as strict JSON Schema: every field is listed, optional ones may be null. */
export function strictSchema(s: any): any {
  const type = String(s.type).toLowerCase();
  const base = { type, ...(s.description ? { description: s.description } : {}) };
  if (type === 'array') return { ...base, items: strictSchema(s.items) };
  if (type !== 'object') return base;
  const keys = Object.keys(s.properties);
  const properties = Object.fromEntries(keys.map((k) => {
    const p = strictSchema(s.properties[k]);
    return [k, s.required?.includes(k) ? p : { anyOf: [p, { type: 'null' }] }];
  }));
  return { ...base, properties, required: keys, additionalProperties: false };
}

/** Thinking counts against the output cap, so effort is low and the cap leaves room. */
export function llmRequest(llm: Llm, prompt: string, schema: unknown, image?: { mimeType: string; data: string }) {
  const strict = strictSchema(schema);
  if (llm.provider === 'openai') return {
    url: `${BASE.openai}/responses`, headers: authHeaders(llm),
    body: {
      model: LLM_MODEL.openai, store: false, max_output_tokens: 4096, reasoning: { effort: 'low' },
      input: [{ role: 'user', content: [
        { type: 'input_text', text: prompt },
        ...(image ? [{ type: 'input_image', image_url: `data:${image.mimeType};base64,${image.data}`, detail: 'auto' }] : []),
      ] }],
      text: { format: { type: 'json_schema', name: 'post', strict: true, schema: strict } },
    },
  };
  return {
    url: `${BASE.claude}/messages`, headers: authHeaders(llm),
    body: {
      model: LLM_MODEL.claude, max_tokens: 4096,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: strict } },
      messages: [{ role: 'user', content: [
        ...(image ? [{ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } }] : []),
        { type: 'text', text: prompt },
      ] }],
    },
  };
}

/** The answer text, wherever the provider puts it (thinking/reasoning items come first). */
export function llmAnswer(provider: OwnProvider, j: any): { text: string; model: string; refused: boolean } {
  const model = String(j?.model || LLM_MODEL[provider]);
  if (provider === 'claude') {
    const text = (j?.content || []).filter((b: any) => b?.type === 'text').map((b: any) => b.text || '').join('');
    return { text, model, refused: j?.stop_reason === 'refusal' };
  }
  const parts = (j?.output || []).filter((o: any) => o?.type === 'message').flatMap((o: any) => o.content || []);
  const text = parts.filter((p: any) => p?.type === 'output_text').map((p: any) => p.text || '').join('');
  return { text, model, refused: parts.some((p: any) => p?.type === 'refusal') || j?.incomplete_details?.reason === 'content_filter' };
}

/**
 * OpenAI reports an empty balance as 429: it is a billing problem (402), waiting does not help.
 * 404 = the account has no access to the model (403): no post will get through either.
 */
export function llmErrorInfo(status: number, body: string): { status: number; message: string } {
  try {
    const e = JSON.parse(body)?.error;
    return { status: e?.code === 'insufficient_quota' || /credit balance/i.test(e?.message) ? 402 : status === 404 ? 403 : status, message: String(e?.message || `HTTP ${status}`).slice(0, 200) };
  } catch {
    return { status, message: `HTTP ${status}` };
  }
}

/** Free request that only tells whether the provider knows the key. No answer (offline, 5xx) is not a "bad key". */
export async function isKeyRejected(provider: 'gemini' | OwnProvider, key: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = provider === 'gemini'
      ? await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': key }, signal: ctrl.signal })
      : await fetch(`${BASE[provider]}/models`, { headers: authHeaders({ provider, key }), signal: ctrl.signal });
    return r.status === 401 || (provider === 'gemini' && r.status === 400);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
