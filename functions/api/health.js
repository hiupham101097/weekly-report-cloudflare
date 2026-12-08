import { jsonResponse } from '../../lib/edgeGit.js';

export async function onRequestGet({ env }) {
  return jsonResponse({
    ok: true,
    runtime: 'cloudflare-pages',
    kvEnabled: Boolean(env?.REPORT_KV),
    hasServerGeminiKey: Boolean(env?.GEMINI_API_KEY?.trim()),
  });
}
