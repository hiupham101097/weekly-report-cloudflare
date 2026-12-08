import { jsonResponse, readJson } from '../../lib/edgeGit.js';

async function hashSyncCode(syncCode) {
  const data = new TextEncoder().encode(`weekly-report-v1:${syncCode}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getSyncCode(request) {
  return String(request.headers.get('X-Sync-Code') || '').trim();
}

export async function onRequestGet({ request, env }) {
  if (!env?.REPORT_KV) {
    return jsonResponse(
      { ok: false, kvEnabled: false, error: 'Server chưa gắn Cloudflare KV (REPORT_KV).' },
      501,
    );
  }
  const syncCode = getSyncCode(request);
  if (syncCode.length < 4) {
    return jsonResponse({ ok: false, error: 'Mã đồng bộ cần tối thiểu 4 ký tự.' }, 400);
  }

  const key = `state:${await hashSyncCode(syncCode)}`;
  const raw = await env.REPORT_KV.get(key);
  if (!raw) {
    return jsonResponse({ ok: true, found: false, state: null });
  }
  try {
    return jsonResponse({ ok: true, found: true, state: JSON.parse(raw) });
  } catch {
    return jsonResponse({ ok: false, error: 'Dữ liệu đồng bộ bị lỗi định dạng.' }, 500);
  }
}

export async function onRequestPut({ request, env }) {
  if (!env?.REPORT_KV) {
    return jsonResponse(
      { ok: false, kvEnabled: false, error: 'Server chưa gắn Cloudflare KV (REPORT_KV).' },
      501,
    );
  }
  const syncCode = getSyncCode(request);
  if (syncCode.length < 4) {
    return jsonResponse({ ok: false, error: 'Mã đồng bộ cần tối thiểu 4 ký tự.' }, 400);
  }

  const body = await readJson(request);
  if (!body || typeof body.state !== 'object') {
    return jsonResponse({ ok: false, error: 'Thiếu dữ liệu state cần đồng bộ.' }, 400);
  }

  const serialized = JSON.stringify(body.state);
  if (serialized.length > 2 * 1024 * 1024) {
    return jsonResponse({ ok: false, error: 'Dữ liệu đồng bộ vượt quá 2MB.' }, 413);
  }

  const key = `state:${await hashSyncCode(syncCode)}`;
  await env.REPORT_KV.put(key, serialized);
  return jsonResponse({
    ok: true,
    syncedAt: new Date().toISOString(),
  });
}
