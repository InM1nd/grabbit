import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import * as db from './db';
import { newDeviceId, type GeminiAuthObj } from './core/gemini';
import { getSettings, type AiProvider } from './settings';

const extra = (Constants.expoConfig?.extra as any) || {};
const PROXY_URL: string = extra.aiProxyUrl || '';
/** Legacy/dev builds can still bake a key (only when no proxy URL is configured). */
const BUILD_KEY: string = PROXY_URL ? '' : extra.geminiApiKey || '';
const KEY_ITEM: Record<AiProvider, string> = { gemini: 'gemini_user_key', openai: 'openai_user_key', claude: 'claude_user_key' };

const userKeys: Partial<Record<AiProvider, string>> = {};
let deviceId: string | null = null;
let loaded: Promise<void> | null = null;

async function load() {
  for (const p of Object.keys(KEY_ITEM) as AiProvider[]) {
    try { userKeys[p] = (await SecureStore.getItemAsync(KEY_ITEM[p])) || undefined; } catch { userKeys[p] = undefined; }
  }
  let id = await db.getSetting('device_id');
  if (!id) { id = newDeviceId(); await db.setSetting('device_id', id); }
  deviceId = id;
}
export function ensureAiAuth() { return (loaded ??= load().catch(() => { loaded = null; })); }

/** Gemini access (own key or proxy), plus the ChatGPT/Claude key when that provider is selected. */
export async function getGeminiAuth(): Promise<GeminiAuthObj> {
  await ensureAiAuth();
  const p = getSettings().aiProvider;
  const own = p === 'gemini' ? undefined : userKeys[p];
  return {
    key: userKeys.gemini || BUILD_KEY || undefined, proxyUrl: PROXY_URL || undefined, deviceId: deviceId || undefined,
    ...(p !== 'gemini' && own ? { llm: { provider: p, key: own } } : {}),
  };
}

export type AiMode = 'own' | 'proxy' | 'build' | 'none';
export function aiMode(): AiMode {
  if (userKeys[getSettings().aiProvider] || userKeys.gemini) return 'own';
  if (BUILD_KEY) return 'build';
  return PROXY_URL ? 'proxy' : 'none';
}
export const hasUserKey = (p: AiProvider) => !!userKeys[p];

export async function setUserKey(p: AiProvider, key: string | null) {
  const k = key?.trim() || null;
  if (k) await SecureStore.setItemAsync(KEY_ITEM[p], k);
  else await SecureStore.deleteItemAsync(KEY_ITEM[p]);
  userKeys[p] = k ?? undefined;
}
