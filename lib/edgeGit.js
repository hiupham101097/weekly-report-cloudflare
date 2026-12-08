export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export function stripVietnameseTones(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function matchProjectsForQuestion(question, projects = []) {
  const qNorm = stripVietnameseTones(question);
  const stopWords = new Set([
    'viec', 'toi', 'dau', 'roi', 'em', 'anh', 'chua', 'xong',
    'nay', 'tuan', 'nhu', 'the', 'nao', 'ben', 'cho', 'cua', 'du', 'an',
  ]);
  const tokens = qNorm
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t));

  const scored = projects.map((project) => {
    let score = 0;
    const nameNorm = stripVietnameseTones(project.displayName);
    if (nameNorm && qNorm.includes(nameNorm)) score += 100;

    for (const alias of project.aliases || []) {
      const aNorm = stripVietnameseTones(alias);
      if (aNorm && qNorm.includes(aNorm)) score += 80;
    }

    const activeTasks = (project.tasks || []).filter((t) => !t.reportedInWeekId);
    for (const task of activeTasks) {
      const tNorm = stripVietnameseTones(`${task.text} ${task.note || ''}`);
      for (const tok of tokens) {
        if (tNorm.includes(tok)) score += 15;
      }
    }

    for (const tok of tokens) {
      if (nameNorm.includes(tok)) score += 25;
      for (const r of project.repos || []) {
        if (stripVietnameseTones(r.repo || '').includes(tok)) score += 20;
      }
    }

    return { project, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const matched = scored.filter((s) => s.score > 0).map((s) => s.project);
  return { matched, bestMatch: matched[0] || null };
}

function normalizeGitHubRepo(input) {
  const clean = String(input || '').trim();
  const urlMatch = clean.match(/github\.com\/([^/\s]+\/[^/\s#?]+)/i);
  const raw = urlMatch ? urlMatch[1] : clean;
  return raw.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
}

function normalizeGitLabTarget(repoInput, hostInput) {
  const clean = String(repoInput || '').trim();
  let host = String(hostInput || 'https://gitlab.com').trim().replace(/\/+$/, '');
  let projectPath = clean;

  if (/^https?:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      host = `${parsed.protocol}//${parsed.host}`;
      projectPath = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    } catch {
      // keep raw
    }
  } else {
    projectPath = clean.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }

  return { host, projectPath };
}

export async function fetchRepoCommits(repoCfg, options = {}) {
  const provider = (repoCfg.provider || 'github').toLowerCase();
  const sinceDate =
    options.sinceDate || new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const sinceIso = `${sinceDate}T00:00:00Z`;
  const authorFilter = String(options.authorFilter || '').trim().toLowerCase();

  const base = {
    provider,
    repo: repoCfg.repo || '',
    branch: repoCfg.branch || '',
    commits: [],
    allTeamCommitCount: 0,
    error: null,
  };

  if (!repoCfg.repo?.trim()) {
    base.error = 'Chưa nhập tên repo';
    return base;
  }

  try {
    if (provider === 'github') {
      const slug = normalizeGitHubRepo(repoCfg.repo);
      const url = new URL(`https://api.github.com/repos/${slug}/commits`);
      url.searchParams.set('since', sinceIso);
      url.searchParams.set('per_page', '50');
      if (repoCfg.branch?.trim()) url.searchParams.set('sha', repoCfg.branch.trim());

      const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'weekly-report-cloudflare-pages',
      };
      const token = String(options.githubToken || '').trim();
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(url.toString(), { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        base.error = data?.message || `GitHub HTTP ${res.status}`;
        return base;
      }

      const all = (Array.isArray(data) ? data : []).map((c) => ({
        hash: (c.sha || '').slice(0, 7),
        date: (c.commit?.author?.date || '').slice(0, 10),
        author: c.commit?.author?.name || c.author?.login || '',
        email: c.commit?.author?.email || '',
        subject: String(c.commit?.message || '').split('\n')[0].trim(),
      }));

      base.allTeamCommitCount = all.length;
      base.commits = authorFilter
        ? all.filter(
            (c) =>
              c.email.toLowerCase().includes(authorFilter) ||
              c.author.toLowerCase().includes(authorFilter),
          )
        : all;
      return base;
    }

    if (provider === 'gitlab') {
      const { host, projectPath } = normalizeGitLabTarget(repoCfg.repo, repoCfg.host);
      const encoded = encodeURIComponent(projectPath);
      const url = new URL(`${host}/api/v4/projects/${encoded}/repository/commits`);
      url.searchParams.set('since', sinceIso);
      url.searchParams.set('per_page', '50');
      if (repoCfg.branch?.trim()) url.searchParams.set('ref_name', repoCfg.branch.trim());

      const headers = { 'User-Agent': 'weekly-report-cloudflare-pages' };
      const token = String(options.gitlabToken || '').trim();
      if (token) headers['PRIVATE-TOKEN'] = token;

      const res = await fetch(url.toString(), { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        base.error = data?.message || `GitLab HTTP ${res.status}`;
        return base;
      }

      const all = (Array.isArray(data) ? data : []).map((c) => ({
        hash: (c.short_id || c.id || '').slice(0, 7),
        date: (c.committed_date || c.created_at || '').slice(0, 10),
        author: c.author_name || '',
        email: c.author_email || '',
        subject: String(c.title || c.message || '').split('\n')[0].trim(),
      }));

      base.allTeamCommitCount = all.length;
      base.commits = authorFilter
        ? all.filter(
            (c) =>
              c.email.toLowerCase().includes(authorFilter) ||
              c.author.toLowerCase().includes(authorFilter),
          )
        : all;
      return base;
    }

    base.error = `Chưa hỗ trợ provider: ${provider}`;
    return base;
  } catch (err) {
    base.error = err.message || 'Lỗi kết nối Git API';
    return base;
  }
}

export async function scanProjectCloud(project, options = {}) {
  const effectiveAuthor = options.filterByMyGitAuthor
    ? project.gitAuthor || options.defaultGitAuthor || ''
    : '';

  const repoResults = [];
  for (const repoCfg of project.repos || []) {
    const scanned = await fetchRepoCommits(repoCfg, {
      sinceDate: options.sinceDate,
      authorFilter: effectiveAuthor,
      githubToken: options.githubToken,
      gitlabToken: options.gitlabToken,
    });
    repoResults.push(scanned);
  }

  const pastedLog = String(project.manualGitLog || '').trim();
  const totalCommits = repoResults.reduce((sum, r) => sum + r.commits.length, 0);

  return {
    projectId: project.id,
    displayName: project.displayName,
    authorFilterUsed: effectiveAuthor,
    totalCommits,
    repos: repoResults,
    manualGitLog: pastedLog,
  };
}
