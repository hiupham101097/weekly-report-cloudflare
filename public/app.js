import {
  listGeminiModelsDirect,
  matchProjectsForQuestion,
  generateQuickReplyDirect,
  generateWeeklyReportDirect,
} from '/browserAi.js';

const STATE_STORAGE_KEY = 'weekly_report_cf_state_v1';
const SECRETS_STORAGE_KEY = 'weekly_report_cf_secrets_v1';

const STATUS_META = {
  doing: { label: 'Đang làm', next: 'waiting', cls: 'status-doing' },
  waiting: { label: 'Đang chờ', next: 'done', cls: 'status-waiting' },
  done: { label: 'Đã xong', next: 'blocked', cls: 'status-done' },
  blocked: { label: 'Đang vướng', next: 'doing', cls: 'status-blocked' },
};

function makeId(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function getIsoWeekId(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function defaultState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    settings: {
      greeting: 'Dạ anh',
      tonePreset: 'polite_friendly',
      customStyleRules:
        'Xưng em - anh, văn phong gần gũi, lịch sự, lễ phép, dùng từ tự nhiên (ví dụ: rùi, ạ), ngắn gọn để copy forward ngay, KHÔNG dùng dấu sao ** hay gạch đầu dòng cứng nhắc.',
      sampleMessages: [
        'Dạ anh\neMed thì đang chờ trục xác nhận về các mục ABC\nFizaHUB em đã up tính năng báo cáo thuế lên 2 store rùi\nVNetrip đã làm hết các tính năng ABC XYZ',
      ],
      geminiModel: 'gemini-4-hydrogen',
      filterByMyGitAuthor: true,
      defaultGitAuthor: '',
    },
    projects: [],
    reports: [],
    quickReplies: [],
  };
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STATE_STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    return {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
      quickReplies: Array.isArray(parsed.quickReplies) ? parsed.quickReplies : [],
    };
  } catch {
    return defaultState();
  }
}

function loadLocalSecrets() {
  try {
    const raw = localStorage.getItem(SECRETS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      geminiApiKey: parsed.geminiApiKey || '',
      githubToken: parsed.githubToken || '',
      gitlabToken: parsed.gitlabToken || '',
      syncCode: parsed.syncCode || '',
    };
  } catch {
    return { geminiApiKey: '', githubToken: '', gitlabToken: '', syncCode: '' };
  }
}

const appState = {
  data: loadLocalState(),
  secrets: loadLocalSecrets(),
  serverInfo: { kvEnabled: false, hasServerGeminiKey: false },
  modelOptions: [],
  activeTab: 'quick',
  quickModifier: 'normal',
  lastQuickResult: null,
  lastWeeklyResult: null,
  lastWeeklyPeriod: { from: '', to: '' },
  selectedWeeklyIds: new Set(),
  modalRepos: [],
  scanCache: {},
  showArchivedByProject: {},
  lastSyncedAt: '',
};

const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), duration);
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi HTTP ${res.status}`);
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function saveSecretsLocal() {
  localStorage.setItem(SECRETS_STORAGE_KEY, JSON.stringify(appState.secrets));
}

let autoSyncTimer = null;
function persistState({ pushCloud = true } = {}) {
  appState.data.updatedAt = new Date().toISOString();
  localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify(appState.data));

  if (pushCloud && appState.serverInfo.kvEnabled && appState.secrets.syncCode.trim().length >= 4) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      pushStateToCloud(true).catch(() => {});
    }, 900);
  }
}

async function pushStateToCloud(silent = false) {
  const syncCode = appState.secrets.syncCode.trim();
  if (!appState.serverInfo.kvEnabled) {
    if (!silent) showToast('Server chưa bật Cloudflare KV (REPORT_KV).');
    return;
  }
  if (syncCode.length < 4) {
    if (!silent) showToast('Nhập mã đồng bộ ít nhất 4 ký tự.');
    return;
  }
  const res = await api('/api/sync', {
    method: 'PUT',
    headers: { 'X-Sync-Code': syncCode },
    body: JSON.stringify({ state: appState.data }),
  });
  appState.lastSyncedAt = res.syncedAt;
  renderTopbarAndSettings();
  if (!silent) showToast('Đã đẩy dữ liệu lên Cloudflare KV!');
}

async function pullStateFromCloud(silent = false) {
  const syncCode = appState.secrets.syncCode.trim();
  if (!appState.serverInfo.kvEnabled) {
    if (!silent) showToast('Server chưa bật Cloudflare KV (REPORT_KV).');
    return;
  }
  if (syncCode.length < 4) {
    if (!silent) showToast('Nhập mã đồng bộ ít nhất 4 ký tự.');
    return;
  }
  const res = await api('/api/sync', {
    method: 'GET',
    headers: { 'X-Sync-Code': syncCode },
  });
  if (!res.found || !res.state) {
    if (!silent) showToast('Chưa có dữ liệu nào trên Cloud cho mã này.');
    return;
  }
  const base = defaultState();
  appState.data = {
    ...base,
    ...res.state,
    settings: { ...base.settings, ...(res.state.settings || {}) },
    projects: Array.isArray(res.state.projects) ? res.state.projects : [],
    reports: Array.isArray(res.state.reports) ? res.state.reports : [],
    quickReplies: Array.isArray(res.state.quickReplies) ? res.state.quickReplies : [],
  };
  persistState({ pushCloud: false });
  appState.lastSyncedAt = new Date().toISOString();
  renderAll();
  if (!silent) showToast('Đã tải dữ liệu từ Cloudflare KV!');
}

function hasUsableGeminiKey() {
  return Boolean(appState.secrets.geminiApiKey.trim() || appState.serverInfo.hasServerGeminiKey);
}

function switchTab(tabName) {
  appState.activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
}

function renderTopbarAndSettings() {
  const { secrets, serverInfo, data } = appState;
  const aiReady = hasUsableGeminiKey();

  const pill = $('apiStatusBtn');
  pill.classList.toggle('ok', aiReady);
  $('apiStatusLabel').textContent = aiReady ? 'Gemini sẵn sàng' : 'Chưa có Key';

  if (serverInfo.kvEnabled && secrets.syncCode.trim().length >= 4) {
    $('cloudStatusText').textContent = appState.lastSyncedAt
      ? `☁️ Cloud Sync: ${formatDateTime(appState.lastSyncedAt)}`
      : '☁️ Cloudflare KV Sync sẵn sàng';
  } else {
    $('cloudStatusText').textContent = '☁️ Cloudflare Pages • Lưu cục bộ trình duyệt';
  }

  const badge = $('settingsApiKeyBadge');
  if (secrets.geminiApiKey.trim()) {
    const k = secrets.geminiApiKey.trim();
    badge.textContent = `Key cá nhân (${k.slice(0, 6)}...${k.slice(-4)})`;
    badge.className = 'badge badge-success';
  } else if (serverInfo.hasServerGeminiKey) {
    badge.textContent = 'Đang dùng Key của Server';
    badge.className = 'badge badge-success';
  } else {
    badge.textContent = 'Chưa cấu hình';
    badge.className = 'badge badge-warn';
  }

  $('apiKeyStatusDetail').textContent = secrets.geminiApiKey.trim()
    ? 'Đang dùng Gemini API Key lưu trên trình duyệt này. Để trống rồi bấm Kiểm tra & Lưu nếu muốn xóa.'
    : serverInfo.hasServerGeminiKey
      ? 'Server Cloudflare đã gắn sẵn GEMINI_API_KEY — bạn có thể dùng luôn hoặc nhập key riêng để ghi đè.'
      : 'Chưa có API Key — app vẫn chạy được chế độ nháp cơ bản + Copy prompt AI.';

  // KV UI
  const kvBadge = $('kvStatusBadge');
  if (serverInfo.kvEnabled) {
    kvBadge.textContent = 'KV đã bật';
    kvBadge.className = 'badge badge-success';
    $('kvSyncSection').classList.remove('hidden');
    $('kvDisabledNote').classList.add('hidden');
    $('syncCodeInput').value = secrets.syncCode || '';
    $('kvSyncMeta').textContent = appState.lastSyncedAt
      ? `Lần đồng bộ gần nhất: ${formatDateTime(appState.lastSyncedAt)}`
      : 'Nhập cùng một mã trên Mac & Điện thoại để đồng bộ tự động.';
  } else {
    kvBadge.textContent = 'Lưu trình duyệt';
    kvBadge.className = 'badge badge-soft';
    $('kvSyncSection').classList.add('hidden');
    $('kvDisabledNote').classList.remove('hidden');
  }

  $('githubTokenInput').value = secrets.githubToken || '';
  $('gitlabTokenInput').value = secrets.gitlabToken || '';

  const s = data.settings;
  $('greetingInput').value = s.greeting || 'Dạ anh';
  $('styleRulesInput').value = s.customStyleRules || '';
  $('sampleMessageInput').value = (s.sampleMessages || [])[0] || '';
  $('defaultGitAuthorInput').value = s.defaultGitAuthor || '';
  $('filterByMyGitAuthorCheckbox').checked = Boolean(s.filterByMyGitAuthor);

  const modelSel = $('geminiModelSelect');
  if (appState.modelOptions.length) {
    modelSel.innerHTML = appState.modelOptions
      .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`)
      .join('');
  }
  if (s.geminiModel && ![...modelSel.options].some((o) => o.value === s.geminiModel)) {
    const opt = document.createElement('option');
    opt.value = s.geminiModel;
    opt.textContent = s.geminiModel;
    modelSel.appendChild(opt);
  }
  modelSel.value = s.geminiModel || 'gemini-4-hydrogen';
}

async function refreshAvailableModels(silent = false) {
  const btn = $('btnRefreshModels');
  if (btn) btn.disabled = true;
  try {
    const personalKey = appState.secrets.geminiApiKey.trim();
    const res = personalKey
      ? await listGeminiModelsDirect(personalKey)
      : await api('/api/models', {
          method: 'POST',
          body: JSON.stringify({}),
        });
    if (res.ok && res.modelOptions?.length) {
      appState.modelOptions = res.modelOptions;
      renderTopbarAndSettings();
      if (!silent) showToast(`Đã tải ${res.modelOptions.length} model Gemini mới nhất!`);
    } else if (!silent) {
      showToast(res.error || 'Chưa có API Key để tải danh sách model.');
    }
  } catch (err) {
    if (!silent) showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function scanProjectsForClient(targetProjects, sinceDate) {
  return Promise.all(
    targetProjects.map(async (p) => {
      if (!p.repos?.length) {
        return {
          projectId: p.id,
          displayName: p.displayName,
          totalCommits: 0,
          repos: [],
          manualGitLog: String(p.manualGitLog || '').trim(),
        };
      }
      try {
        const res = await api('/api/scan-repos', {
          method: 'POST',
          body: JSON.stringify({
            project: p,
            sinceDate,
            filterByMyGitAuthor: Boolean(appState.data.settings.filterByMyGitAuthor),
            defaultGitAuthor: appState.data.settings.defaultGitAuthor || '',
            githubToken: appState.secrets.githubToken || '',
            gitlabToken: appState.secrets.gitlabToken || '',
          }),
        });
        return res.scan;
      } catch {
        return {
          projectId: p.id,
          displayName: p.displayName,
          totalCommits: 0,
          repos: [],
          manualGitLog: String(p.manualGitLog || '').trim(),
        };
      }
    }),
  );
}

function renderQuickProjectSelector() {
  const sel = $('quickProjectSelect');
  const prev = sel.value;
  const projects = appState.data.projects || [];
  sel.innerHTML = '<option value="auto">✨ Tự nhận diện</option>';
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.displayName;
    sel.appendChild(opt);
  }
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function renderRecentQuickReplies() {
  const list = appState.data.quickReplies || [];
  const card = $('recentQuickRepliesCard');
  const container = $('recentQuickRepliesList');
  if (!list.length) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  container.innerHTML = list
    .slice(0, 5)
    .map(
      (item, idx) => `
      <div class="history-item">
        <div class="history-meta">
          <span><strong>Hỏi:</strong> ${escapeHtml(item.question)}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-copy-qr="${idx}">Copy</button>
        </div>
        <pre class="history-message">${escapeHtml(item.reply)}</pre>
      </div>
    `,
    )
    .join('');

  container.querySelectorAll('[data-copy-qr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = list[Number(btn.dataset.copyQr)];
      if (item && (await copyText(item.reply))) showToast('Đã copy tin nhắn!');
    });
  });
}

function renderWeeklySection() {
  const projects = appState.data.projects || [];
  const chipsContainer = $('weeklyProjectChips');

  if (appState.selectedWeeklyIds.size === 0 && projects.length > 0) {
    projects.filter((p) => p.active !== false).forEach((p) => appState.selectedWeeklyIds.add(p.id));
  }

  if (!projects.length) {
    chipsContainer.innerHTML =
      '<p class="tiny-hint">Chưa có dự án nào. Hãy sang tab <strong>Dự án</strong> để thêm dự án đầu tiên nhé!</p>';
  } else {
    chipsContainer.innerHTML = projects
      .map((p) => {
        const active = appState.selectedWeeklyIds.has(p.id);
        const pendingCount = (p.tasks || []).filter((t) => !t.reportedInWeekId).length;
        return `
          <button type="button" class="chip ${active ? 'active' : ''}" data-weekly-proj="${p.id}">
            ${active ? '✓ ' : ''}${escapeHtml(p.displayName)} (${pendingCount})
          </button>
        `;
      })
      .join('');

    chipsContainer.querySelectorAll('[data-weekly-proj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.weeklyProj;
        if (appState.selectedWeeklyIds.has(id)) appState.selectedWeeklyIds.delete(id);
        else appState.selectedWeeklyIds.add(id);
        renderWeeklySection();
      });
    });
  }

  const dateInput = $('weeklySinceDate');
  if (!dateInput.value) {
    const lastReport = (appState.data.reports || [])[0];
    dateInput.value =
      lastReport?.periodTo || new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  }

  const reports = appState.data.reports || [];
  const historyEl = $('weeklyHistoryList');
  if (!reports.length) {
    historyEl.innerHTML = '<p class="empty-text">Chưa có báo cáo tuần nào được chốt.</p>';
  } else {
    historyEl.innerHTML = reports
      .map(
        (r) => `
        <div class="history-item">
          <div class="history-meta">
            <span><strong>${escapeHtml(r.id)}</strong> • ${formatDateTime(r.createdAt)}</span>
            <div class="inline-row">
              <button type="button" class="btn btn-ghost btn-sm" data-copy-report="${escapeHtml(r.id)}">Copy</button>
              <button type="button" class="btn btn-danger-ghost btn-sm" data-del-report="${escapeHtml(r.id)}">Xóa</button>
            </div>
          </div>
          <pre class="history-message">${escapeHtml(r.finalMessage)}</pre>
        </div>
      `,
      )
      .join('');

    historyEl.querySelectorAll('[data-copy-report]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rep = reports.find((x) => x.id === btn.dataset.copyReport);
        if (rep && (await copyText(rep.finalMessage))) showToast(`Đã copy báo cáo ${rep.id}!`);
      });
    });

    historyEl.querySelectorAll('[data-del-report]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.delReport;
        if (!confirm(`Xóa bản lưu báo cáo ${id}?`)) return;
        appState.data.reports = appState.data.reports.filter((r) => r.id !== id);
        persistState();
        renderAll();
        showToast('Đã xóa bản lưu báo cáo.');
      });
    });
  }
}

function renderProjectsList() {
  const container = $('projectsList');
  const projects = appState.data.projects || [];

  if (!projects.length) {
    container.innerHTML = `
      <div class="card">
        <p class="empty-text">
          Bạn chưa thêm dự án nào.<br />
          Bấm <strong>+ Thêm dự án</strong> để đặt tên hiển thị tùy ý (VD: <em>eMed, FizaHUB, VNetrip</em>), gắn repo GitHub/GitLab hoặc ghi chú tiến độ.
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = projects
    .map((p) => {
      const activeTasks = (p.tasks || []).filter((t) => !t.reportedInWeekId);
      const archivedTasks = (p.tasks || []).filter((t) => t.reportedInWeekId);
      const showArchived = Boolean(appState.showArchivedByProject[p.id]);
      const repoLabel =
        p.repos?.length > 0
          ? p.repos.map((r) => `${r.provider === 'gitlab' ? 'GitLab' : 'GitHub'}: ${r.repo}`).join(' • ')
          : p.manualGitLog?.trim()
            ? 'Đã dán git log thủ công'
            : 'Chỉ ghi chú (chưa gắn repo)';

      const scan = appState.scanCache[p.id];
      const scanHtml = scan
        ? `<div class="scan-summary-box">
            <strong>Git 7 ngày qua:</strong> ${scan.totalCommits} commit${scan.authorFilterUsed ? ` (lọc: ${escapeHtml(scan.authorFilterUsed)})` : ''}.
            ${
              scan.repos
                .filter((r) => r.error)
                .map((r) => `<div style="color:var(--danger)">⚠ ${escapeHtml(r.repo)}: ${escapeHtml(r.error)}</div>`)
                .join('')
            }
            ${
              scan.repos
                .flatMap((r) => r.commits.slice(0, 4))
                .map((c) => `<div>• [${c.date}] ${escapeHtml(c.subject)}</div>`)
                .join('') || '<div class="tiny-hint">Không có commit mới trong khoảng thời gian này.</div>'
            }
          </div>`
        : '';

      const renderTaskRow = (t, isArchived = false) => {
        const meta = STATUS_META[t.status] || STATUS_META.doing;
        return `
          <div class="task-item ${isArchived ? 'archived' : ''}">
            <button
              type="button"
              class="task-status-btn ${meta.cls}"
              data-cycle-task="${p.id}::${t.id}"
              title="Bấm để đổi trạng thái"
            >${meta.label}</button>
            <div class="task-body">
              <div class="task-text">${escapeHtml(t.text)}</div>
              <div class="task-sub">
                ${t.carriedOverFromWeek ? `<span>↩ Từ ${escapeHtml(t.carriedOverFromWeek)}</span> · ` : ''}
                ${isArchived ? `<span>✓ Đã báo cáo (${escapeHtml(t.reportedInWeekId)})</span>` : formatDateTime(t.updatedAt)}
              </div>
            </div>
            <button type="button" class="task-del-btn" data-del-task="${p.id}::${t.id}" title="Xóa task">✕</button>
          </div>
        `;
      };

      return `
        <div class="project-card ${p.active === false ? 'inactive' : ''}">
          <div class="project-top">
            <div>
              <div class="project-title-row">
                <h3 class="project-name">${escapeHtml(p.displayName)}</h3>
                ${p.aliases?.length ? `<span class="badge badge-soft">${escapeHtml(p.aliases.join(', '))}</span>` : ''}
              </div>
              <div class="project-meta">🔗 ${escapeHtml(repoLabel)}</div>
            </div>
            <div class="project-actions">
              ${p.repos?.length ? `<button type="button" class="btn btn-ghost btn-sm" data-scan-proj="${p.id}" title="Quét commit GitHub/GitLab">🔍 Git</button>` : ''}
              <button type="button" class="btn btn-ghost btn-sm" data-edit-proj="${p.id}">Sửa</button>
            </div>
          </div>

          <form class="input-row mt-10" data-add-task-form="${p.id}">
            <input type="text" class="input" name="taskText" placeholder="Ghi nhanh tiến độ / task mới rồi bấm Enter..." autocomplete="off" />
            <select class="select" name="taskStatus" style="width: auto; min-width: 112px; font-size: 13px;">
              <option value="doing">Đang làm</option>
              <option value="waiting">Đang chờ</option>
              <option value="done">Đã xong</option>
              <option value="blocked">Vướng</option>
            </select>
            <button type="submit" class="btn btn-primary btn-sm">+</button>
          </form>

          <div class="task-list">
            ${
              activeTasks.length
                ? activeTasks.map((t) => renderTaskRow(t, false)).join('')
                : '<p class="tiny-hint mt-6">Chưa có ghi chú task nào cho tuần này.</p>'
            }
          </div>

          ${
            archivedTasks.length > 0
              ? `<div class="mt-8">
                  <button type="button" class="btn btn-ghost btn-sm" data-toggle-archived="${p.id}">
                    ${showArchived ? 'Ẩn' : 'Xem'} ${archivedTasks.length} task đã báo cáo các tuần trước
                  </button>
                  ${showArchived ? `<div class="task-list">${archivedTasks.map((t) => renderTaskRow(t, true)).join('')}</div>` : ''}
                </div>`
              : ''
          }

          ${scanHtml}
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-add-task-form]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const proj = appState.data.projects.find((p) => p.id === form.dataset.addTaskForm);
      if (!proj) return;
      const text = form.querySelector('[name="taskText"]').value.trim();
      const status = form.querySelector('[name="taskStatus"]').value;
      if (!text) return;
      const now = new Date().toISOString();
      proj.tasks.unshift({
        id: makeId('task'),
        text,
        status,
        note: '',
        createdAt: now,
        updatedAt: now,
        carriedOverFromWeek: null,
        reportedInWeekId: null,
      });
      persistState();
      renderAll();
      showToast('Đã lưu ghi chú!');
    });
  });

  container.querySelectorAll('[data-cycle-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [projId, taskId] = btn.dataset.cycleTask.split('::');
      const proj = appState.data.projects.find((p) => p.id === projId);
      const task = proj?.tasks.find((t) => t.id === taskId);
      if (!task) return;
      task.status = (STATUS_META[task.status] || STATUS_META.doing).next;
      task.reportedInWeekId = null;
      task.updatedAt = new Date().toISOString();
      persistState();
      renderAll();
    });
  });

  container.querySelectorAll('[data-del-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [projId, taskId] = btn.dataset.delTask.split('::');
      const proj = appState.data.projects.find((p) => p.id === projId);
      if (!proj) return;
      proj.tasks = proj.tasks.filter((t) => t.id !== taskId);
      persistState();
      renderAll();
      showToast('Đã xóa ghi chú.');
    });
  });

  container.querySelectorAll('[data-edit-proj]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const proj = appState.data.projects.find((p) => p.id === btn.dataset.editProj);
      if (proj) openProjectModal(proj);
    });
  });

  container.querySelectorAll('[data-scan-proj]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const proj = appState.data.projects.find((p) => p.id === btn.dataset.scanProj);
      if (!proj) return;
      btn.disabled = true;
      btn.textContent = 'Đang quét...';
      try {
        const res = await api('/api/scan-repos', {
          method: 'POST',
          body: JSON.stringify({
            project: proj,
            filterByMyGitAuthor: appState.data.settings.filterByMyGitAuthor,
            defaultGitAuthor: appState.data.settings.defaultGitAuthor,
            githubToken: appState.secrets.githubToken,
            gitlabToken: appState.secrets.gitlabToken,
          }),
        });
        appState.scanCache[proj.id] = res.scan;
        renderProjectsList();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
        btn.textContent = '🔍 Git';
      }
    });
  });

  container.querySelectorAll('[data-toggle-archived]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleArchived;
      appState.showArchivedByProject[id] = !appState.showArchivedByProject[id];
      renderProjectsList();
    });
  });
}

function renderAll() {
  renderTopbarAndSettings();
  renderQuickProjectSelector();
  renderRecentQuickReplies();
  renderWeeklySection();
  renderProjectsList();
}

// ===== Project Modal =====
function renderModalRepos() {
  const box = $('projectReposList');
  if (!appState.modalRepos.length) {
    box.innerHTML = '<span class="tiny-hint">Chưa gắn repo nào (vẫn có thể thêm dự án chỉ ghi chú).</span>';
    return;
  }
  box.innerHTML = appState.modalRepos
    .map(
      (r, idx) => `
      <div class="folder-pill">
        <span>🔗 <strong>${r.provider === 'gitlab' ? 'GitLab' : 'GitHub'}</strong>: ${escapeHtml(r.repo)}${r.branch ? ` (${escapeHtml(r.branch)})` : ''}</span>
        <button type="button" class="task-del-btn" data-remove-repo="${idx}">✕</button>
      </div>
    `,
    )
    .join('');

  box.querySelectorAll('[data-remove-repo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.modalRepos.splice(Number(btn.dataset.removeRepo), 1);
      renderModalRepos();
    });
  });
}

function openProjectModal(project = null) {
  $('editProjectId').value = project?.id || '';
  $('projectModalTitle').textContent = project ? `Sửa dự án: ${project.displayName}` : 'Thêm dự án mới';
  $('projectDisplayNameInput').value = project?.displayName || '';
  $('projectAliasesInput').value = (project?.aliases || []).join(', ');
  $('projectManualGitLogInput').value = project?.manualGitLog || '';
  $('projectGitAuthorInput').value = project?.gitAuthor || '';
  $('repoSlugInput').value = '';
  $('repoBranchInput').value = '';
  appState.modalRepos = (project?.repos || []).map((r) => ({ ...r }));
  $('btnDeleteProject').classList.toggle('hidden', !project);
  renderModalRepos();
  $('projectModal').classList.remove('hidden');
  $('projectDisplayNameInput').focus();
}

function closeProjectModal() {
  $('projectModal').classList.add('hidden');
}

// ===== Events =====
function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  $('apiStatusBtn').addEventListener('click', () => switchTab('settings'));

  $('quickModifierGroup').querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      appState.quickModifier = chip.dataset.mod;
      $('quickModifierGroup')
        .querySelectorAll('.chip')
        .forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  $('btnGenQuickReply').addEventListener('click', async () => {
    const question = $('bossQuestionInput').value.trim();
    if (!question) {
      showToast('Hãy nhập hoặc dán câu sếp vừa hỏi nhé!');
      $('bossQuestionInput').focus();
      return;
    }

    const btn = $('btnGenQuickReply');
    btn.disabled = true;
    btn.textContent = '⏳ Đang tổng hợp note & git...';
    try {
      const personalKey = appState.secrets.geminiApiKey.trim();
      const useBrowserDirect = Boolean(personalKey || !appState.serverInfo.hasServerGeminiKey);
      let res;

      if (useBrowserDirect) {
        const allProjects = appState.data.projects || [];
        const selectedId = $('quickProjectSelect').value;
        let targetProjects = [];
        if (selectedId && selectedId !== 'auto') {
          const found = allProjects.find((p) => p.id === selectedId);
          if (found) targetProjects = [found];
        } else {
          const { matched } = matchProjectsForQuestion(question, allProjects);
          targetProjects =
            matched.length > 0 ? matched.slice(0, 2) : allProjects.filter((p) => p.active !== false);
        }
        const sinceDate = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
        const scans = await scanProjectsForClient(targetProjects, sinceDate);
        const result = await generateQuickReplyDirect({
          question,
          styleModifier: appState.quickModifier,
          settings: appState.data.settings,
          projects: targetProjects,
          scans,
          apiKey: personalKey,
        });
        res = {
          ok: true,
          result,
          scannedProjects: targetProjects.map((p) => ({ id: p.id, displayName: p.displayName })),
          scans,
        };
      } else {
        res = await api('/api/generate/quick-reply', {
          method: 'POST',
          body: JSON.stringify({
            question,
            projectId: $('quickProjectSelect').value,
            styleModifier: appState.quickModifier,
            projects: appState.data.projects,
            settings: appState.data.settings,
            githubToken: appState.secrets.githubToken,
            gitlabToken: appState.secrets.gitlabToken,
          }),
        });
      }
      appState.lastQuickResult = res;
      const r = res.result;

      $('quickResultCard').classList.remove('hidden');
      $('quickReplyOutput').value = r.message || '';

      const modeBadge = $('quickResultModeBadge');
      const notice = $('quickFallbackNotice');
      const copyPromptBtn = $('btnCopyQuickPrompt');

      if (r.mode === 'gemini_api') {
        modeBadge.textContent = `Gemini (${r.modelUsed})`;
        modeBadge.className = 'badge badge-success';
        notice.classList.add('hidden');
        copyPromptBtn.classList.add('hidden');
      } else {
        modeBadge.textContent = 'Bản nháp offline';
        modeBadge.className = 'badge badge-warn';
        notice.textContent = r.aiError
          ? `Không gọi được Gemini (${r.aiError}). Đang dùng bản nháp nhanh — bạn có thể sửa tay hoặc Copy prompt AI.`
          : 'Chưa gắn Gemini API Key nên đang dùng bản nháp cơ bản. Vào tab Cài đặt (30 giây) để gắn Key miễn phí.';
        notice.classList.remove('hidden');
        copyPromptBtn.classList.remove('hidden');
      }

      const hlBox = $('quickHighlightsBox');
      if (r.codeHighlights?.length) {
        $('quickHighlightsList').innerHTML = r.codeHighlights
          .map((h) => `<li>${escapeHtml(h)}</li>`)
          .join('');
        hlBox.classList.remove('hidden');
      } else {
        hlBox.classList.add('hidden');
      }

      appState.data.quickReplies.unshift({
        id: makeId('qr'),
        createdAt: new Date().toISOString(),
        question,
        reply: r.message,
        matchedProjectName: r.matchedProjectName,
      });
      if (appState.data.quickReplies.length > 25) {
        appState.data.quickReplies = appState.data.quickReplies.slice(0, 25);
      }
      persistState();
      renderRecentQuickReplies();
      $('quickResultCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Tạo câu trả lời ngay';
    }
  });

  $('btnCopyQuickReply').addEventListener('click', async () => {
    if (await copyText($('quickReplyOutput').value.trim())) {
      showToast('Đã copy câu trả lời! Dán gửi sếp ngay nhé.');
    }
  });

  $('btnCopyQuickPrompt').addEventListener('click', async () => {
    const p = appState.lastQuickResult?.result?.antigravityPrompt;
    if (p && (await copyText(p))) showToast('Đã copy prompt AI!');
  });

  $('btnSaveQuickToNote').addEventListener('click', () => {
    const targetId =
      $('quickProjectSelect').value !== 'auto'
        ? $('quickProjectSelect').value
        : appState.lastQuickResult?.scannedProjects?.[0]?.id;
    const proj = appState.data.projects.find((p) => p.id === targetId);
    if (!proj) {
      showToast('Hãy chọn 1 dự án cụ thể ở trên trước khi lưu vào note.');
      return;
    }
    const suggested =
      appState.lastQuickResult?.result?.suggestedNoteUpdate ||
      $('quickReplyOutput').value.trim().split('\n').slice(-1)[0];
    const text = prompt(`Lưu ghi chú vào dự án ${proj.displayName}:`, suggested);
    if (!text?.trim()) return;
    const now = new Date().toISOString();
    proj.tasks.unshift({
      id: makeId('task'),
      text: text.trim(),
      status: 'doing',
      note: '',
      createdAt: now,
      updatedAt: now,
      carriedOverFromWeek: null,
      reportedInWeekId: null,
    });
    persistState();
    renderAll();
    showToast('Đã lưu cập nhật vào note dự án!');
  });

  $('btnGenWeeklyReport').addEventListener('click', async () => {
    const ids = [...appState.selectedWeeklyIds];
    if (!ids.length) {
      showToast('Hãy chọn ít nhất 1 dự án để tổng hợp báo cáo tuần.');
      return;
    }

    const btn = $('btnGenWeeklyReport');
    btn.disabled = true;
    btn.textContent = '⏳ Đang quét git & tổng hợp tuần...';
    try {
      const personalKey = appState.secrets.geminiApiKey.trim();
      const useBrowserDirect = Boolean(personalKey || !appState.serverInfo.hasServerGeminiKey);
      let res;

      if (useBrowserDirect) {
        const idSet = new Set(ids);
        const targetProjects = (appState.data.projects || []).filter((p) => idSet.has(p.id));
        const lastReport = appState.data.reports[0] || null;
        const periodFrom =
          $('weeklySinceDate').value ||
          lastReport?.periodTo ||
          new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
        const periodTo = new Date().toISOString().slice(0, 10);
        const scans = await scanProjectsForClient(targetProjects, periodFrom);
        const result = await generateWeeklyReportDirect({
          settings: appState.data.settings,
          projects: targetProjects,
          scans,
          lastReport,
          extraContext: $('weeklyExtraContext').value.trim(),
          periodFrom,
          periodTo,
          apiKey: personalKey,
        });
        res = { ok: true, periodFrom, periodTo, result, scans };
      } else {
        res = await api('/api/generate/weekly-report', {
          method: 'POST',
          body: JSON.stringify({
            projectIds: ids,
            projects: appState.data.projects,
            settings: appState.data.settings,
            lastReport: appState.data.reports[0] || null,
            sinceDate: $('weeklySinceDate').value,
            extraContext: $('weeklyExtraContext').value.trim(),
            githubToken: appState.secrets.githubToken,
            gitlabToken: appState.secrets.gitlabToken,
          }),
        });
      }
      appState.lastWeeklyResult = res;
      appState.lastWeeklyPeriod = { from: res.periodFrom, to: res.periodTo };
      const r = res.result;

      $('weeklyResultCard').classList.remove('hidden');
      $('weeklyReportOutput').value = r.message || '';

      const badge = $('weeklyModeBadge');
      const notice = $('weeklyFallbackNotice');
      const copyPromptBtn = $('btnCopyWeeklyPrompt');

      if (r.mode === 'gemini_api') {
        badge.textContent = `Gemini (${r.modelUsed})`;
        badge.className = 'badge badge-success';
        notice.classList.add('hidden');
        copyPromptBtn.classList.add('hidden');
      } else {
        badge.textContent = 'Bản nháp offline';
        badge.className = 'badge badge-warn';
        notice.textContent = r.aiError
          ? `Không gọi được Gemini (${r.aiError}). Đang dùng bản nháp nhanh.`
          : 'Chưa gắn Gemini API Key nên đang dùng bản nháp cơ bản. Gắn Key miễn phí ở tab Cài đặt.';
        notice.classList.remove('hidden');
        copyPromptBtn.classList.remove('hidden');
      }

      if (r.missingFromNotes?.length) {
        $('weeklyMissingList').innerHTML = r.missingFromNotes
          .map((m) => `<li>${escapeHtml(m)}</li>`)
          .join('');
        $('weeklyMissingBox').classList.remove('hidden');
      } else {
        $('weeklyMissingBox').classList.add('hidden');
      }

      if (r.codeHighlights?.length) {
        $('weeklyHighlightsList').innerHTML = r.codeHighlights
          .map((h) => `<li>${escapeHtml(h)}</li>`)
          .join('');
        $('weeklyHighlightsBox').classList.remove('hidden');
      } else {
        $('weeklyHighlightsBox').classList.add('hidden');
      }

      $('weeklyResultCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Tổng hợp báo cáo tuần';
    }
  });

  $('btnCopyWeeklyReport').addEventListener('click', async () => {
    if (await copyText($('weeklyReportOutput').value.trim())) {
      showToast('Đã copy báo cáo tuần! Forward ngay thôi.');
    }
  });

  $('btnCopyWeeklyPrompt').addEventListener('click', async () => {
    const p = appState.lastWeeklyResult?.result?.antigravityPrompt;
    if (p && (await copyText(p))) showToast('Đã copy prompt báo cáo tuần!');
  });

  $('btnFinalizeWeekly').addEventListener('click', () => {
    const finalMessage = $('weeklyReportOutput').value.trim();
    if (!finalMessage) {
      showToast('Báo cáo đang trống.');
      return;
    }
    if (
      !confirm(
        'Chốt báo cáo tuần này?\n• Lưu vào lịch sử tuần\n• Các task "Đã xong" sẽ được ẩn khỏi tuần sau\n• Các task "Đang làm / Đang chờ" sẽ được tự động giữ lại',
      )
    ) {
      return;
    }

    const baseWeekId = getIsoWeekId();
    const existingCount = appState.data.reports.filter((r) => r.id.startsWith(baseWeekId)).length;
    const weekId = existingCount > 0 ? `${baseWeekId}-${existingCount + 1}` : baseWeekId;
    const includedSet = new Set(appState.selectedWeeklyIds);
    let archivedCount = 0;
    let carriedCount = 0;

    for (const p of appState.data.projects) {
      if (!includedSet.has(p.id)) continue;
      for (const t of p.tasks) {
        if (t.reportedInWeekId) continue;
        if (t.status === 'done') {
          t.reportedInWeekId = weekId;
          archivedCount += 1;
        } else {
          if (!t.carriedOverFromWeek) t.carriedOverFromWeek = weekId;
          carriedCount += 1;
        }
      }
    }

    appState.data.reports.unshift({
      id: weekId,
      createdAt: new Date().toISOString(),
      periodFrom: appState.lastWeeklyPeriod.from || $('weeklySinceDate').value,
      periodTo: appState.lastWeeklyPeriod.to || new Date().toISOString().slice(0, 10),
      finalMessage,
      includedProjectIds: [...includedSet],
      archivedCount,
      carriedCount,
    });
    if (appState.data.reports.length > 100) {
      appState.data.reports = appState.data.reports.slice(0, 100);
    }

    persistState();
    renderAll();
    showToast(
      `Đã chốt ${weekId}! Lưu ${archivedCount} task xong, giữ ${carriedCount} task sang tuần sau.`,
      3500,
    );
  });

  // Project Modal
  $('btnOpenAddProject').addEventListener('click', () => openProjectModal(null));
  $('btnCloseProjectModal').addEventListener('click', closeProjectModal);
  $('btnCancelProjectModal').addEventListener('click', closeProjectModal);

  $('btnAddRepo').addEventListener('click', () => {
    const provider = $('repoProviderSelect').value;
    const repo = $('repoSlugInput').value.trim();
    const branch = $('repoBranchInput').value.trim();
    if (!repo) {
      showToast('Nhập tên repo (VD: owner/repo hoặc link GitLab).');
      return;
    }
    appState.modalRepos.push({ provider, repo, branch });
    $('repoSlugInput').value = '';
    $('repoBranchInput').value = '';
    renderModalRepos();
  });

  $('btnSaveProject').addEventListener('click', () => {
    const id = $('editProjectId').value;
    const displayName = $('projectDisplayNameInput').value.trim();
    if (!displayName) {
      showToast('Vui lòng nhập tên hiển thị cho dự án.');
      return;
    }

    const pendingRepo = $('repoSlugInput').value.trim();
    if (pendingRepo) {
      appState.modalRepos.push({
        provider: $('repoProviderSelect').value,
        repo: pendingRepo,
        branch: $('repoBranchInput').value.trim(),
      });
    }

    const aliases = $('projectAliasesInput')
      .value.split(',')
      .map((a) => a.trim())
      .filter(Boolean);
    const manualGitLog = $('projectManualGitLogInput').value.trim();
    const gitAuthor = $('projectGitAuthorInput').value.trim();
    const now = new Date().toISOString();

    if (id) {
      const proj = appState.data.projects.find((p) => p.id === id);
      if (proj) {
        proj.displayName = displayName;
        proj.aliases = aliases;
        proj.repos = appState.modalRepos;
        proj.manualGitLog = manualGitLog;
        proj.gitAuthor = gitAuthor;
        proj.updatedAt = now;
      }
    } else {
      const newProj = {
        id: makeId('proj'),
        displayName,
        aliases,
        repos: appState.modalRepos,
        manualGitLog,
        gitAuthor,
        active: true,
        tasks: [],
        createdAt: now,
        updatedAt: now,
      };
      appState.data.projects.push(newProj);
      appState.selectedWeeklyIds.add(newProj.id);
    }

    persistState();
    closeProjectModal();
    renderAll();
    showToast(id ? 'Đã cập nhật dự án!' : `Đã thêm dự án ${displayName}!`);
  });

  $('btnDeleteProject').addEventListener('click', () => {
    const id = $('editProjectId').value;
    if (!id || !confirm('Xóa dự án này cùng toàn bộ ghi chú của nó?')) return;
    appState.data.projects = appState.data.projects.filter((p) => p.id !== id);
    appState.selectedWeeklyIds.delete(id);
    persistState();
    closeProjectModal();
    renderAll();
    showToast('Đã xóa dự án.');
  });

  // Settings
  $('btnTestAndSaveKey').addEventListener('click', async () => {
    const key = $('apiKeyInput').value.trim();
    const btn = $('btnTestAndSaveKey');
    btn.disabled = true;
    btn.textContent = 'Đang kiểm tra...';
    try {
      if (!key) {
        appState.secrets.geminiApiKey = '';
        saveSecretsLocal();
        renderTopbarAndSettings();
        showToast('Đã xóa Gemini API Key cá nhân trên trình duyệt này.');
        return;
      }

      const test = await listGeminiModelsDirect(key);
      if (!test.ok) {
        showToast(test.error || 'API Key không hợp lệ.', 4000);
        return;
      }

      appState.secrets.geminiApiKey = key;
      saveSecretsLocal();
      $('apiKeyInput').value = '';

      if (test.modelOptions?.length) {
        appState.modelOptions = test.modelOptions;
        appState.data.settings.geminiModel = test.recommendedModel || test.modelOptions[0].id;
        persistState();
      }
      renderTopbarAndSettings();
      showToast(`API Key hợp lệ! Đã tải ${test.modelOptions?.length || 0} model Gemini.`, 3200);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Kiểm tra & Lưu';
    }
  });

  $('btnRefreshModels').addEventListener('click', () => refreshAvailableModels(false));

  $('geminiModelSelect').addEventListener('change', () => {
    const model = $('geminiModelSelect').value;
    appState.data.settings.geminiModel = model;
    persistState();
    showToast(`Đã đổi sang model ${model}!`);
  });

  $('btnSaveGitTokens').addEventListener('click', () => {
    appState.secrets.githubToken = $('githubTokenInput').value.trim();
    appState.secrets.gitlabToken = $('gitlabTokenInput').value.trim();
    saveSecretsLocal();
    showToast('Đã lưu GitHub/GitLab tokens cục bộ trên trình duyệt này.');
  });

  $('btnSaveSettings').addEventListener('click', () => {
    const sample = $('sampleMessageInput').value.trim();
    appState.data.settings = {
      ...appState.data.settings,
      greeting: $('greetingInput').value.trim() || 'Dạ anh',
      customStyleRules: $('styleRulesInput').value.trim(),
      sampleMessages: sample ? [sample] : [],
      geminiModel: $('geminiModelSelect').value,
      defaultGitAuthor: $('defaultGitAuthorInput').value.trim(),
      filterByMyGitAuthor: $('filterByMyGitAuthorCheckbox').checked,
    };
    persistState();
    renderTopbarAndSettings();
    showToast('Đã lưu cài đặt văn phong!');
  });

  // Cloud Sync (KV)
  $('syncCodeInput').addEventListener('change', () => {
    appState.secrets.syncCode = $('syncCodeInput').value.trim();
    saveSecretsLocal();
    renderTopbarAndSettings();
  });

  $('btnPushCloud').addEventListener('click', async () => {
    appState.secrets.syncCode = $('syncCodeInput').value.trim();
    saveSecretsLocal();
    try {
      await pushStateToCloud(false);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnPullCloud').addEventListener('click', async () => {
    appState.secrets.syncCode = $('syncCodeInput').value.trim();
    saveSecretsLocal();
    try {
      await pullStateFromCloud(false);
    } catch (err) {
      showToast(err.message);
    }
  });

  // JSON Export / Import
  $('btnExportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(appState.data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `weekly-report-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Đã xuất file JSON sao lưu!');
  });

  $('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.projects)) {
        throw new Error('File JSON không đúng định dạng báo cáo.');
      }
      const base = defaultState();
      appState.data = {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings || {}) },
      };
      appState.selectedWeeklyIds.clear();
      persistState();
      renderAll();
      showToast(`Đã nhập thành công ${appState.data.projects.length} dự án!`);
    } catch (err) {
      showToast(`Lỗi nhập file: ${err.message}`, 3500);
    } finally {
      e.target.value = '';
    }
  });
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  bindEvents();
  renderAll();

  try {
    const health = await api('/api/health');
    appState.serverInfo = {
      kvEnabled: Boolean(health.kvEnabled),
      hasServerGeminiKey: Boolean(health.hasServerGeminiKey),
    };
    renderTopbarAndSettings();

    if (hasUsableGeminiKey()) {
      refreshAvailableModels(true);
    }
    if (appState.serverInfo.kvEnabled && appState.secrets.syncCode.trim().length >= 4) {
      pullStateFromCloud(true).catch(() => {});
    }
  } catch {
    // offline shell still usable
  }
}

init();
