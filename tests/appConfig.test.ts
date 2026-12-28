import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

function extra(env: Record<string, string>) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GRABBIT|PINBOX|GEMINI)_/.test(k)));
  const code = "const m = require('./app.config.ts'); const c = m.default?.default ?? m.default; console.log(JSON.stringify(c.extra))";
  return JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--eval', code], { env: { ...clean, ...env } as NodeJS.ProcessEnv, encoding: 'utf8' }));
}

test('a build with no AI variables still has AI access (1.11.0 and 1.11.1 shipped without it)', () => {
  assert.match(extra({}).aiProxyUrl, /^https:/);
  assert.match(extra({ GRABBIT_AI_PROXY_URL: '' }).aiProxyUrl, /^https:/);
});

test('a Gemini key is baked in only when no proxy is set', () => {
  assert.deepEqual([extra({ GEMINI_API_KEY: 'k' }).aiProxyUrl, extra({ GEMINI_API_KEY: 'k' }).geminiApiKey], ['', 'k']);
  assert.equal(extra({ GEMINI_API_KEY: 'k', GRABBIT_AI_PROXY_URL: 'https://p' }).geminiApiKey, '');
});
