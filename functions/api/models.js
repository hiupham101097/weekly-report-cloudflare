import { jsonResponse, readJson } from '../../lib/edgeGit.js';
import { listGeminiModels } from '../../lib/edgeAi.js';

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  const apiKey = String(body.apiKey || env?.GEMINI_API_KEY || '').trim();
  const result = await listGeminiModels(apiKey);
  return jsonResponse(result, 200);
}
