const STATUS_LABELS_VI = {
  doing: 'Đang làm',
  waiting: 'Đang chờ xác nhận / bên khác',
  done: 'Đã xong',
  blocked: 'Đang vướng',
};

const NON_CHAT_MODEL_PATTERN =
  /(-image|-tts|-transcribe|-robotics|-computer-use|nano-banana|customtools|embedding|imagen|veo|lyria)/i;

const MODEL_PRIORITY = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
  'gemini-pro-latest',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];

const MODEL_DESCRIPTIONS_VI = {
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen — Nhanh, mới nhất, rất hợp viết tin nhắn hàng ngày',
  'gemini-4-neon': 'Gemini 4 Neon — Rất mạnh & nhanh (khuyên dùng)',
  'gemini-4-carbon': 'Gemini 4 Carbon — Mạnh nhất (suy luận sâu & tổng hợp phức tạp)',
  'gemini-4-argon': 'Gemini 4 Argon — (Đang chuyển sang Carbon)',
  'gemini-3.8-flash': 'Gemini 3.8 Flash — Rất nhanh & thông minh',
  'gemini-3.7-flash': 'Gemini 3.7 Flash — Nhanh, ổn định',
  'gemini-3.6-flash': 'Gemini 3.6 Flash — Nhanh, tiết kiệm',
  'gemini-3.5-flash': 'Gemini 3.5 Flash — Nhanh',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro Preview — Chi tiết',
  'gemini-pro-latest': 'Gemini Pro Latest — Tự cập nhật bản Pro mới nhất',
  'gemini-flash-latest': 'Gemini Flash Latest — Tự cập nhật bản Flash mới nhất',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
};

export function describeModel(id) {
  return MODEL_DESCRIPTIONS_VI[id] || id;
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

function formatProjectContext(project, scanResult) {
  const activeTasks = (project.tasks || []).filter((t) => !t.reportedInWeekId);
  const lines = [];
  lines.push(`### Dự án: ${project.displayName}`);
  if (project.aliases?.length) {
    lines.push(`- Tên gọi tắt / từ khóa: ${project.aliases.join(', ')}`);
  }

  if (activeTasks.length > 0) {
    lines.push('- Ghi chú & Task hiện tại của tôi (ưu tiên cao nhất):');
    for (const t of activeTasks) {
      const carryTag = t.carriedOverFromWeek ? ' [từ tuần trước]' : '';
      const notePart = t.note ? ` (ghi chú thêm: ${t.note})` : '';
      lines.push(
        `  * [${STATUS_LABELS_VI[t.status] || t.status}]${carryTag} ${t.text}${notePart}`,
      );
    }
  } else {
    lines.push('- Ghi chú & Task hiện tại: (chưa ghi note mới)');
  }

  if (scanResult?.repos?.length) {
    lines.push('- Tình hình Source Code (GitHub / GitLab API):');
    for (const r of scanResult.repos) {
      if (r.error) {
        lines.push(`  * Repo ${r.repo}: chưa lấy được commit (${r.error})`);
        continue;
      }
      lines.push(
        `  * Repo ${r.repo} (${r.commits.length} commit của tôi / ${r.allTeamCommitCount} commit toàn team):`,
      );
      for (const c of r.commits.slice(0, 20)) {
        lines.push(`    - [${c.date}] ${c.subject}`);
      }
    }
  }

  const pastedLog = String(scanResult?.manualGitLog || project.manualGitLog || '').trim();
  if (pastedLog) {
    lines.push('- Git log dán thủ công gần đây:');
    lines.push(
      pastedLog
        .split('\n')
        .slice(0, 25)
        .map((l) => `    ${l}`)
        .join('\n'),
    );
  }

  return lines.join('\n');
}

function buildStyleSection(settings = {}) {
  const samples = (settings.sampleMessages || []).filter(Boolean);
  const lines = [
    '## Yêu cầu văn phong bắt buộc:',
    `- Lời mở đầu mặc định: "${settings.greeting || 'Dạ anh'}"`,
    `- Quy tắc giọng văn: ${settings.customStyleRules || 'Xưng em - anh, gần gũi, lịch sự, lễ phép, gọn gàng để copy forward ngay.'}`,
    '- QUAN TRỌNG: Đầu ra tin nhắn phải là văn bản thuần (plain text) để copy gửi Zalo/Telegram/Slack ngay. KHÔNG dùng markdown như **in đậm**, # tiêu đề, hay mã code.',
    '- KHÔNG bịa đặt tính năng hay thông tin không có trong ghi chú hoặc source code.',
    '- Chuyển đổi commit message kỹ thuật sang ngôn ngữ nghiệp vụ tự nhiên, dễ hiểu với sếp.',
  ];

  if (samples.length > 0) {
    lines.push('- Tin nhắn mẫu thực tế của tôi (học đúng nhịp câu và độ thân mật):');
    samples.forEach((s, idx) => {
      lines.push(`  Mẫu ${idx + 1}:\n${s.split('\n').map((l) => `    ${l}`).join('\n')}`);
    });
  }

  return lines.join('\n');
}

export async function listGeminiModelsDirect(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    return { ok: false, error: 'Vui lòng nhập Gemini API Key.' };
  }

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(cleanKey)}`,
      { method: 'GET' },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      return { ok: false, error: `API Key không hợp lệ hoặc bị từ chối: ${msg}` };
    }

    const models = (data.models || [])
      .filter(
        (m) =>
          m.name?.includes('gemini') &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          !NON_CHAT_MODEL_PATTERN.test(m.name),
      )
      .map((m) => m.name.replace(/^models\//, ''));

    models.sort((a, b) => {
      const ia = MODEL_PRIORITY.indexOf(a);
      const ib = MODEL_PRIORITY.indexOf(b);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      }
      return b.localeCompare(a, undefined, { numeric: true });
    });

    return {
      ok: true,
      recommendedModel: models[0] || 'gemini-4-hydrogen',
      availableModels: models,
      modelOptions: models.map((id) => ({ id, label: describeModel(id) })),
    };
  } catch (err) {
    return {
      ok: false,
      error: `Không kết nối được tới Google Gemini API: ${err.message}`,
    };
  }
}

async function callGeminiJsonDirect({ apiKey, model, systemInstruction, userPrompt }) {
  const targetModel = model || 'gemini-4-hydrogen';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    targetModel,
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature: 0.45,
      responseMimeType: 'application/json',
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API lỗi HTTP ${res.status}`);
  }

  const rawText =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || '';

  if (!rawText) throw new Error('Gemini API không trả về nội dung.');

  try {
    return JSON.parse(rawText);
  } catch {
    const stripped = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    try {
      return JSON.parse(stripped);
    } catch {
      return { message: stripped, codeHighlights: [] };
    }
  }
}

function formatOfflineTaskPhrase(task) {
  const raw = String(task.text || '').trim();
  const lower = raw.toLowerCase();
  if (task.status === 'done') {
    if (/^(đã\s|xong\s|hoàn\s|up\s)/.test(lower)) return raw;
    return `đã xong ${raw}`;
  }
  if (task.status === 'waiting') {
    if (/^(đang\s+chờ|chờ\s)/.test(lower)) {
      return lower.startsWith('đang') ? raw : `đang ${raw.charAt(0).toLowerCase()}${raw.slice(1)}`;
    }
    return `đang chờ ${raw}`;
  }
  if (task.status === 'blocked') {
    if (/^(đang\s+vướng|vướng\s|bị\s)/.test(lower)) return raw;
    return `đang vướng ${raw}`;
  }
  if (/^(đang\s)/.test(lower)) return raw;
  return `đang làm ${raw}`;
}

function buildOfflineQuickReply({ question, settings, projects, scans }) {
  const greeting = settings?.greeting || 'Dạ anh';
  const primary = projects[0];
  if (!primary) {
    return {
      message: `${greeting}, em đang kiểm tra lại tiến độ phần "${question}" rồi em báo lại anh ngay ạ.`,
      codeHighlights: [],
      matchedProjectName: null,
      suggestedNoteUpdate: '',
    };
  }

  const activeTasks = (primary.tasks || []).filter((t) => !t.reportedInWeekId);
  const scan = scans.find((s) => s.projectId === primary.id);
  const commits = (scan?.repos || []).flatMap((r) => r.commits || []);

  const parts = [];
  if (activeTasks.length > 0) {
    parts.push(
      `${primary.displayName} hiện ${activeTasks.slice(0, 3).map(formatOfflineTaskPhrase).join(', ')}`,
    );
  } else if (commits.length > 0) {
    parts.push(
      `${primary.displayName} em mới cập nhật phần: ${commits
        .slice(0, 3)
        .map((c) => c.subject)
        .join('; ')}`,
    );
  } else {
    parts.push(`${primary.displayName} em đang rà soát lại để cập nhật tiếp`);
  }

  return {
    message: `${greeting}\n${parts.join('. ')} ạ.`,
    codeHighlights: commits
      .slice(0, 5)
      .map((c) => `[${primary.displayName}] ${c.date}: ${c.subject}`),
    matchedProjectName: primary.displayName,
    suggestedNoteUpdate: '',
  };
}

function buildOfflineWeeklyReport({ settings, projects, scans }) {
  const greeting = settings?.greeting || 'Dạ anh';
  const lines = [greeting];
  const codeHighlights = [];

  for (const project of projects) {
    const activeTasks = (project.tasks || []).filter((t) => !t.reportedInWeekId);
    const scan = scans.find((s) => s.projectId === project.id);
    const commits = (scan?.repos || []).flatMap((r) => r.commits || []);

    for (const c of commits.slice(0, 4)) {
      codeHighlights.push(`[${project.displayName}] ${c.date}: ${c.subject}`);
    }

    if (activeTasks.length > 0) {
      lines.push(`${project.displayName} thì em ${activeTasks.map(formatOfflineTaskPhrase).join(', ')}`);
    } else if (commits.length > 0) {
      lines.push(
        `${project.displayName} em đã cập nhật ${commits.length} mục (${commits
          .slice(0, 2)
          .map((c) => c.subject)
          .join(', ')})`,
      );
    }
  }

  return { message: lines.join('\n'), codeHighlights, missingFromNotes: [] };
}

export async function generateQuickReplyDirect({
  question,
  styleModifier = 'normal',
  settings = {},
  projects = [],
  scans = [],
  apiKey = '',
}) {
  const modifierHint =
    styleModifier === 'short'
      ? 'Viết thật ngắn gọn, chỉ 1-2 câu đi thẳng vào trọng tâm.'
      : styleModifier === 'detailed'
        ? 'Viết chi tiết hơn một chút (2-4 câu), nêu rõ phần đã xong và bước tiếp theo.'
        : styleModifier === 'eta'
          ? 'Trả lời rõ hiện trạng và khéo léo thêm chỗ "[thời gian dự kiến]" để người dùng tự điền hẹn xong.'
          : 'Độ dài vừa phải, tự nhiên như tin nhắn trả lời sếp hàng ngày.';

  const contextBlocks = projects.map((p) =>
    formatProjectContext(
      p,
      scans.find((s) => s.projectId === p.id),
    ),
  );

  const systemInstruction = [
    'Bạn là trợ lý soạn tin nhắn phản hồi tiến độ công việc cho lập trình viên gửi sếp/quản lý.',
    buildStyleSection(settings),
    'Trả về JSON hợp lệ theo schema:',
    '{"message": "string", "matchedProjectName": "string | null", "codeHighlights": ["string"], "suggestedNoteUpdate": "string"}',
  ].join('\n\n');

  const userPrompt = [
    `Sếp vừa nhắn hỏi: "${question}"`,
    `Yêu cầu độ dài / sắc thái: ${modifierHint}`,
    'Dữ liệu dự án liên quan (ghi chú + lịch sử git):',
    contextBlocks.length ? contextBlocks.join('\n\n') : '(Chưa có dự án nào được cấu hình)',
    'Hãy soạn tin nhắn phản hồi bắt đầu bằng lời chào phù hợp (VD: "Dạ anh..."), trả lời đúng trọng tâm câu sếp hỏi.',
  ].join('\n\n');

  const antigravityPrompt = `Hãy đóng vai trợ lý báo cáo tiến độ của tôi.\n${userPrompt}\n\n${buildStyleSection(settings)}`;

  if (!apiKey) {
    return {
      ...buildOfflineQuickReply({ question, settings, projects, scans }),
      mode: 'offline_fallback',
      modelUsed: null,
      antigravityPrompt,
    };
  }

  try {
    const model = settings.geminiModel || 'gemini-4-hydrogen';
    const parsed = await callGeminiJsonDirect({ apiKey, model, systemInstruction, userPrompt });
    return {
      message: String(parsed.message || '').trim(),
      matchedProjectName: parsed.matchedProjectName || projects[0]?.displayName || null,
      codeHighlights: Array.isArray(parsed.codeHighlights) ? parsed.codeHighlights : [],
      suggestedNoteUpdate: String(parsed.suggestedNoteUpdate || '').trim(),
      mode: 'gemini_api',
      modelUsed: model,
      antigravityPrompt,
    };
  } catch (err) {
    return {
      ...buildOfflineQuickReply({ question, settings, projects, scans }),
      mode: 'offline_fallback',
      aiError: err.message,
      modelUsed: null,
      antigravityPrompt,
    };
  }
}

export async function generateWeeklyReportDirect({
  settings = {},
  projects = [],
  scans = [],
  lastReport = null,
  extraContext = '',
  periodFrom = '',
  periodTo = '',
  apiKey = '',
}) {
  const contextBlocks = projects.map((p) =>
    formatProjectContext(
      p,
      scans.find((s) => s.projectId === p.id),
    ),
  );

  const systemInstruction = [
    'Bạn là trợ lý tổng hợp báo cáo tuần đa dự án cho lập trình viên gửi sếp/quản lý.',
    buildStyleSection(settings),
    'Quy tắc tổng hợp:',
    '1. Ưu tiên thông tin ghi chú/task của người dùng làm xương sống.',
    '2. Dùng dữ liệu Git/Source Code để làm rõ chi tiết nếu note ghi vắn tắt, hoặc phát hiện việc đã code nhưng quên note (liệt kê vào missingFromNotes).',
    '3. Đối chiếu với báo cáo tuần trước (nếu có) để tránh lặp việc đã xong.',
    '4. Dùng ĐÚNG tên hiển thị (displayName) của từng dự án.',
    'Trả về JSON hợp lệ theo schema:',
    '{"message": "string", "codeHighlights": ["string"], "missingFromNotes": ["string"]}',
  ].join('\n\n');

  const userPromptParts = [
    `Hãy tổng hợp báo cáo tuần (${periodFrom || '7 ngày gần nhất'} → ${periodTo || 'hôm nay'}) cho các dự án sau:`,
    contextBlocks.length ? contextBlocks.join('\n\n') : '(Chưa có dự án nào được chọn)',
  ];

  if (lastReport?.finalMessage) {
    userPromptParts.push(
      `## Báo cáo tuần gần nhất trước đó (${lastReport.id}, ngày ${lastReport.periodTo || ''}) để đối chiếu tránh lặp:\n${lastReport.finalMessage}`,
    );
  }
  if (extraContext?.trim()) {
    userPromptParts.push(`## Ghi chú bổ sung riêng cho lần báo cáo này:\n${extraContext.trim()}`);
  }

  const userPrompt = userPromptParts.join('\n\n');
  const antigravityPrompt = `Hãy tổng hợp báo cáo tuần cho tôi theo đúng văn phong gần gũi, lịch sự, lễ phép để forward ngay.\n\n${userPrompt}\n\n${buildStyleSection(settings)}`;

  if (!apiKey) {
    return {
      ...buildOfflineWeeklyReport({ settings, projects, scans }),
      mode: 'offline_fallback',
      modelUsed: null,
      antigravityPrompt,
    };
  }

  try {
    const model = settings.geminiModel || 'gemini-4-hydrogen';
    const parsed = await callGeminiJsonDirect({ apiKey, model, systemInstruction, userPrompt });
    return {
      message: String(parsed.message || '').trim(),
      codeHighlights: Array.isArray(parsed.codeHighlights) ? parsed.codeHighlights : [],
      missingFromNotes: Array.isArray(parsed.missingFromNotes) ? parsed.missingFromNotes : [],
      mode: 'gemini_api',
      modelUsed: model,
      antigravityPrompt,
    };
  } catch (err) {
    return {
      ...buildOfflineWeeklyReport({ settings, projects, scans }),
      mode: 'offline_fallback',
      aiError: err.message,
      modelUsed: null,
      antigravityPrompt,
    };
  }
}
