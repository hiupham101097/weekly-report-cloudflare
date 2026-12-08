import {
  jsonResponse,
  readJson,
  matchProjectsForQuestion,
  scanProjectCloud,
} from '../../../lib/edgeGit.js';
import { generateQuickReplyEdge } from '../../../lib/edgeAi.js';

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  const question = String(body.question || '').trim();
  if (!question) {
    return jsonResponse({ error: 'Hãy nhập câu sếp vừa hỏi.' }, 400);
  }

  const projects = Array.isArray(body.projects) ? body.projects : [];
  const settings = body.settings || {};
  const apiKey = String(body.apiKey || env?.GEMINI_API_KEY || '').trim();

  let targetProjects = [];
  if (body.projectId && body.projectId !== 'auto') {
    const found = projects.find((p) => p.id === body.projectId);
    if (found) targetProjects = [found];
  } else {
    const { matched } = matchProjectsForQuestion(question, projects);
    targetProjects =
      matched.length > 0 ? matched.slice(0, 2) : projects.filter((p) => p.active !== false);
  }

  const sinceDate =
    body.sinceDate || new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);

  const scans = await Promise.all(
    targetProjects.map((p) =>
      scanProjectCloud(p, {
        sinceDate,
        filterByMyGitAuthor: Boolean(settings.filterByMyGitAuthor),
        defaultGitAuthor: settings.defaultGitAuthor || '',
        githubToken: body.githubToken || '',
        gitlabToken: body.gitlabToken || '',
      }),
    ),
  );

  const result = await generateQuickReplyEdge({
    question,
    styleModifier: body.styleModifier || 'normal',
    settings,
    projects: targetProjects,
    scans,
    apiKey,
  });

  return jsonResponse({
    ok: true,
    result,
    scannedProjects: targetProjects.map((p) => ({
      id: p.id,
      displayName: p.displayName,
    })),
    scans,
  });
}
