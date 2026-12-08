import { jsonResponse, readJson, scanProjectCloud } from '../../lib/edgeGit.js';

export async function onRequestPost({ request }) {
  const body = await readJson(request);
  const project = body.project;
  if (!project) {
    return jsonResponse({ error: 'Thiếu dữ liệu dự án.' }, 400);
  }

  const scan = await scanProjectCloud(project, {
    sinceDate: body.sinceDate,
    filterByMyGitAuthor: Boolean(body.filterByMyGitAuthor),
    defaultGitAuthor: body.defaultGitAuthor || '',
    githubToken: body.githubToken || '',
    gitlabToken: body.gitlabToken || '',
  });

  return jsonResponse({ ok: true, scan });
}
