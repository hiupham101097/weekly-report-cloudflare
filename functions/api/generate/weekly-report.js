import { jsonResponse, readJson, scanProjectCloud } from '../../../lib/edgeGit.js';
import { generateWeeklyReportEdge } from '../../../lib/edgeAi.js';

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  const allProjects = Array.isArray(body.projects) ? body.projects : [];
  const settings = body.settings || {};
  const apiKey = String(body.apiKey || env?.GEMINI_API_KEY || '').trim();

  const selectedIds =
    Array.isArray(body.projectIds) && body.projectIds.length > 0
      ? new Set(body.projectIds)
      : null;

  const targetProjects = selectedIds
    ? allProjects.filter((p) => selectedIds.has(p.id))
    : allProjects.filter((p) => p.active !== false);

  const lastReport = body.lastReport || null;
  const periodFrom =
    body.sinceDate ||
    lastReport?.periodTo ||
    new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const periodTo = new Date().toISOString().slice(0, 10);

  const scans = await Promise.all(
    targetProjects.map((p) =>
      scanProjectCloud(p, {
        sinceDate: periodFrom,
        filterByMyGitAuthor: Boolean(settings.filterByMyGitAuthor),
        defaultGitAuthor: settings.defaultGitAuthor || '',
        githubToken: body.githubToken || '',
        gitlabToken: body.gitlabToken || '',
      }),
    ),
  );

  const result = await generateWeeklyReportEdge({
    settings,
    projects: targetProjects,
    scans,
    lastReport,
    extraContext: body.extraContext || '',
    periodFrom,
    periodTo,
    apiKey,
  });

  return jsonResponse({
    ok: true,
    periodFrom,
    periodTo,
    result,
    scans,
  });
}
