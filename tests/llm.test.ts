import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePost, AiError, SCHEMA } from '../src/core/ai';
import { canAnalyze, canUseGemini, type OwnProvider } from '../src/core/gemini';
import { isKeyRejected, strictSchema } from '../src/core/llm';
import { inboxQueue } from '../src/core/boardView';

const input: any = { meta: { url: 'https://example.com', platform: 'web', title: 'T', description: 'About React' }, boards: [{ id: 7, name: 'Код' }], image: { mimeType: 'image/jpeg', data: 'QUJD' } };
const answer = { title: 'Good', summary: 'A proper summary of the post.', tags: ['a'], board: 'Код', boardId: '7', confidence: null, newBoard: null, boardEmoji: null, boardNames: null };
const auth = (provider: OwnProvider) => ({ llm: { provider, key: 'K' }, proxyUrl: 'https://p.example.com', deviceId: 'dev-1234567890abcdef' });
const claude = (text: string, stop_reason = 'end_turn') => ({ model: 'claude-haiku-5-5', stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] });
const openai = (text: string) => ({ model: 'gpt-6-luna', status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }] });

function mock(...replies: [number, unknown][]) {
  const calls: { url: string; headers: any; body: any }[] = [];
  (globalThis as any).fetch = async (url: string, init: any) => {
    const [status, body] = replies[Math.min(calls.length, replies.length - 1)];
    calls.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) });
    return new Response(JSON.stringify(body), { status });
  };
  return calls;
}

test('Claude: request goes straight to Anthropic and the text block is parsed after thinking', async () => {
  const calls = mock([200, claude(JSON.stringify(answer))]);
  const r = await analyzePost(input, auth('claude'));
  assert.deepEqual(r.choice, { kind: 'existing', id: 7, confidence: 0.6 });
  assert.equal(calls.length, 1);
  const { url, headers, body } = calls[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(headers['x-api-key'], 'K');
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.equal(body.temperature, undefined, 'sampling parameters are a 400');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.deepEqual(body.messages[0].content.map((x: any) => x.type), ['image', 'text']);
});

test('ChatGPT: strict schema, nothing stored, image as data URL', async () => {
  const calls = mock([200, openai(JSON.stringify(answer))]);
  const r = await analyzePost(input, auth('openai'));
  assert.equal(r.title, 'Good');
  const { url, headers, body } = calls[0];
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(headers.Authorization, 'Bearer K');
  assert.equal(body.store, false);
  assert.equal(body.text.format.strict, true);
  assert.equal(body.input[0].content[1].image_url, 'data:image/jpeg;base64,QUJD');
});

test('strict schema lists every property of every object', () => {
  const walk = (s: any): void => {
    if (s.anyOf) return s.anyOf.forEach(walk);
    assert.equal(s.type, s.type.toLowerCase());
    if (s.type === 'array') walk(s.items);
    if (s.type !== 'object') return;
    assert.equal(s.additionalProperties, false);
    assert.deepEqual(s.required, Object.keys(s.properties));
    Object.values(s.properties).forEach(walk);
  };
  walk(strictSchema(SCHEMA));
});

test('a temporary failure is retried once; key, billing and refusal are not', async () => {
  let calls = mock([529, { error: { message: 'overloaded' } }], [200, claude(JSON.stringify(answer))]);
  assert.equal((await analyzePost(input, auth('claude'))).title, 'Good');
  assert.equal(calls.length, 2);

  calls = mock([401, { error: { message: 'invalid x-api-key' } }]);
  await assert.rejects(analyzePost(input, auth('claude')), (e: any) => e instanceof AiError && !e.retryable && e.keyProblem);
  assert.equal(calls.length, 1);

  calls = mock([429, { error: { code: 'insufficient_quota', message: 'no money' } }]);
  await assert.rejects(analyzePost(input, auth('openai')), (e: any) => !e.retryable && e.keyProblem);
  assert.equal(calls.length, 1);

  calls = mock([200, claude('', 'refusal')]);
  await assert.rejects(analyzePost(input, auth('claude')), (e: any) => !e.retryable && !e.keyProblem);
  assert.equal(calls.length, 1);
});

test('ChatGPT/Claude key alone is enough for descriptions but not for embeddings', () => {
  const only = { llm: { provider: 'claude' as const, key: 'K' } };
  assert.equal(canAnalyze(only), true);
  assert.equal(canUseGemini(only), false);
  assert.equal(canAnalyze({}), false);
});

test('only an explicit rejection makes a key bad', async () => {
  mock([401, {}]); assert.equal(await isKeyRejected('claude', 'K'), true);
  mock([400, {}]); assert.equal(await isKeyRejected('gemini', 'K'), true);
  mock([403, {}]); assert.equal(await isKeyRejected('openai', 'K'), false);
  mock([500, {}]); assert.equal(await isKeyRejected('openai', 'K'), false);
  (globalThis as any).fetch = async () => { throw new Error('offline'); };
  assert.equal(await isKeyRejected('claude', 'K'), false);
});

test('inbox card counts working and parked posts', () => {
  const p = (status: string, nextTryAt = 0, lastError: string | null = null) => ({ status, nextTryAt, lastError });
  assert.deepEqual(inboxQueue([p('error', 0, 'x'), p('done'), p('pending'), p('pending', 200, 'limit')], 100), { active: 1, parked: 1, reason: 'limit' });
});
