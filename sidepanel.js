import {
  parseGitHubUrl,
  fetchRepoContext,
  fetchBlobContent,
  formatCount,
  formatRelativeTime,
} from "./github.js";
import {
  PROVIDER_PRESETS,
  DEFAULT_CONFIG,
  DEFAULT_PC_PROFILE,
  analyzeRepoOverview,
  buildChatSystemPrompt,
  streamChat,
  testConnection,
  normalizeEndpoint,
} from "./llm.js";
import { renderMarkdown, escapeHtml } from "./markdown.js";

const STORAGE_CONFIG_KEY = "repomate_config_v1";
const STORAGE_CACHE_KEY = "repomate_cache_v1";
const MAX_CACHE_ITEMS = 40;

const SAMPLE_REPOS = [
  { fullName: "n8n-io/n8n", desc: "最火的可视化工作流自动化平台" },
  { fullName: "heygen-com/hyperframes", desc: "用 HTML/JS 写代码直接导出 MP4 视频" },
  { fullName: "DanelRahmani/nihongo-path", desc: "无后端的日语语法与假名学习网站" },
];

// --- 全局状态 ---
let config = { ...DEFAULT_CONFIG };
let repoCache = {}; // { "owner/repo": { updatedAt, repoCtxSummary, result } }
const repoCtxMemory = new Map(); // 本次会话内完整上下文缓存
const chatThreads = new Map(); // { "owner/repo" | "__global__": [{ role, content, fileHint? }] }

let currentTabUrl = "";
let parsedUrl = { kind: "not-github" };
let activeTab = "overview";
let activeAbort = null;
let chatAbort = null;
let isAnalyzing = false;
let isStreaming = false;
let toastTimer = null;

// --- DOM 引用 ---
const elContextDot = document.getElementById("context-dot");
const elContextText = document.getElementById("context-text");
const elContextBadge = document.getElementById("context-badge");
const elOverviewBody = document.getElementById("overview-body");
const elChatFileBar = document.getElementById("chat-file-bar");
const elChatFileName = document.getElementById("chat-file-name");
const elChkIncludeFile = document.getElementById("chk-include-file");
const elChatMessages = document.getElementById("chat-messages");
const elChatQuickChips = document.getElementById("chat-quick-chips");
const elChatInput = document.getElementById("chat-input");
const elBtnSend = document.getElementById("btn-send");
const elBtnStop = document.getElementById("btn-stop");
const elChatStatusHint = document.getElementById("chat-status-hint");
const elToast = document.getElementById("toast");

// 设置表单 DOM
const elPresetHelp = document.getElementById("preset-help");
const elInpApiKey = document.getElementById("inp-apikey");
const elInpModel = document.getElementById("inp-model");
const elInpEndpoint = document.getElementById("inp-endpoint");
const elInpPc = document.getElementById("inp-pc");
const elInpGhToken = document.getElementById("inp-ghtoken");
const elChkAuto = document.getElementById("chk-auto");
const elTestResult = document.getElementById("test-result");
const elCacheInfo = document.getElementById("cache-info");
const elIconMoon = document.getElementById("icon-moon");
const elIconSun = document.getElementById("icon-sun");

// --- 工具函数 ---
function showToast(msg) {
  elToast.textContent = msg;
  elToast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    elToast.hidden = true;
  }, 1800);
}

function navigateActiveTab(url, newTab = false) {
  chrome.runtime.sendMessage({ type: "OPEN_OR_NAVIGATE", url, newTab }).catch(() => {
    window.open(url, "_blank", "noopener,noreferrer");
  });
}

function applyTheme(theme) {
  const safe = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", safe);
  elIconMoon.toggleAttribute("hidden", safe === "dark");
  elIconSun.toggleAttribute("hidden", safe !== "dark");
}

function getThreadKey() {
  return parsedUrl.kind === "repo" ? parsedUrl.fullName : "__global__";
}

function getThread() {
  const key = getThreadKey();
  if (!chatThreads.has(key)) chatThreads.set(key, []);
  return chatThreads.get(key);
}

async function loadStorage() {
  const data = await chrome.storage.local.get([STORAGE_CONFIG_KEY, STORAGE_CACHE_KEY]);
  if (data[STORAGE_CONFIG_KEY]) {
    config = { ...DEFAULT_CONFIG, ...data[STORAGE_CONFIG_KEY] };
  }
  if (data[STORAGE_CACHE_KEY] && typeof data[STORAGE_CACHE_KEY] === "object") {
    repoCache = data[STORAGE_CACHE_KEY];
  }
  applyTheme(config.theme);
  hydrateSettingsForm();
  updateCacheInfo();
}

async function saveConfig() {
  await chrome.storage.local.set({ [STORAGE_CONFIG_KEY]: config });
}

async function saveCacheEntry(fullName, entry) {
  repoCache[fullName] = entry;
  const keys = Object.keys(repoCache);
  if (keys.length > MAX_CACHE_ITEMS) {
    keys
      .sort((a, b) => (repoCache[a].updatedAt || 0) - (repoCache[b].updatedAt || 0))
      .slice(0, keys.length - MAX_CACHE_ITEMS)
      .forEach((k) => delete repoCache[k]);
  }
  await chrome.storage.local.set({ [STORAGE_CACHE_KEY]: repoCache });
  updateCacheInfo();
}

function updateCacheInfo() {
  const count = Object.keys(repoCache).length;
  elCacheInfo.textContent = `本地已缓存 ${count} 个仓库（上限 ${MAX_CACHE_ITEMS}）`;
}

// --- Tab 切换 ---
function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll(".tab").forEach((btn) => {
    const isAct = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-selected", String(isAct));
  });
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.hidden = panel.id !== `panel-${tabName}`;
  });
  if (tabName === "chat") {
    renderChatHeaderAndChips();
    renderChatMessages();
    elChatInput.focus();
  }
}

// --- URL 变更处理 ---
function handleUrlUpdate(newUrl, forceRefresh = false) {
  const normalized = newUrl || "";
  if (!forceRefresh && normalized === currentTabUrl) return;
  currentTabUrl = normalized;

  const prevFullName = parsedUrl.kind === "repo" ? parsedUrl.fullName : "";
  parsedUrl = parseGitHubUrl(normalized);
  const nextFullName = parsedUrl.kind === "repo" ? parsedUrl.fullName : "";

  updateContextBar();
  renderChatHeaderAndChips();

  // 如果只是同一个仓库内切换文件/文件夹，不必重绘体检卡
  if (!forceRefresh && prevFullName && prevFullName === nextFullName) {
    return;
  }

  // 切换了仓库：中止正在进行的旧解读
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
    isAnalyzing = false;
  }

  renderOverview();
  if (activeTab === "chat") {
    renderChatMessages();
  }

  // 若开启了“自动解读”且没有本地缓存且已填 API Key，则自动开始
  if (
    parsedUrl.kind === "repo" &&
    config.autoAnalyze &&
    config.apiKey.trim() &&
    !repoCache[parsedUrl.fullName]
  ) {
    runAnalyze(false);
  }
}

function updateContextBar() {
  if (parsedUrl.kind === "repo") {
    elContextDot.classList.add("active");
    elContextText.textContent = parsedUrl.fullName;
    elContextText.title = parsedUrl.fullName;
    if (parsedUrl.section === "blob" && parsedUrl.path) {
      elContextBadge.textContent = "查看文件中";
      elContextBadge.hidden = false;
    } else if (parsedUrl.section === "releases") {
      elContextBadge.textContent = "发布页";
      elContextBadge.hidden = false;
    } else if (parsedUrl.section === "issues" || parsedUrl.section === "pull") {
      elContextBadge.textContent = parsedUrl.section === "issues" ? "Issues" : "PR";
      elContextBadge.hidden = false;
    } else {
      elContextBadge.hidden = true;
    }
  } else if (parsedUrl.kind === "profile") {
    elContextDot.classList.remove("active");
    elContextText.textContent = `用户主页：${parsedUrl.owner}`;
    elContextBadge.hidden = true;
  } else if (parsedUrl.kind === "github-other") {
    elContextDot.classList.remove("active");
    elContextText.textContent = parsedUrl.pageHint || "GitHub";
    elContextBadge.hidden = true;
  } else {
    elContextDot.classList.remove("active");
    elContextText.textContent = "当前不是 GitHub 仓库页面";
    elContextBadge.hidden = true;
  }
}

// --- 概览页渲染 ---
function renderSampleReposHtml() {
  return `
    <div class="sample-list">
      ${SAMPLE_REPOS.map(
        (r) => `
        <button type="button" class="sample-item" data-open-url="https://github.com/${r.fullName}">
          <strong>${escapeHtml(r.fullName)}</strong>
          <span>${escapeHtml(r.desc)}</span>
        </button>`
      ).join("")}
    </div>
  `;
}

function renderOverview(errorMessage = "") {
  if (parsedUrl.kind === "not-github") {
    elOverviewBody.innerHTML = `
      <div class="card empty-state">
        <div class="empty-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path>
            <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>
          </svg>
        </div>
        <h3>打开任意 GitHub 项目即可陪看</h3>
        <p>我会帮你把英文 README 翻译成人话、判断你这台电脑能不能跑，并带你点开最关键的文件。</p>
        ${!config.apiKey.trim() ? `<button type="button" class="btn primary sm" data-goto-tab="settings">先去填入 API Key</button>` : ""}
        <p style="margin-top:6px;">也可以先点下面一个热门仓库试试：</p>
        ${renderSampleReposHtml()}
      </div>
    `;
    return;
  }

  if (parsedUrl.kind === "profile" || parsedUrl.kind === "github-other") {
    elOverviewBody.innerHTML = `
      <div class="card empty-state">
        <div class="empty-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
        </div>
        <h3>请点进一个具体的项目仓库</h3>
        <p>当前在 ${escapeHtml(parsedUrl.kind === "profile" ? `${parsedUrl.owner} 的主页` : parsedUrl.pageHint)}。点开任意 <code>作者/项目名</code> 页面后就能开始中文解读。</p>
        ${renderSampleReposHtml()}
      </div>
    `;
    return;
  }

  const { fullName, owner, repo } = parsedUrl;
  const cached = repoCache[fullName];
  const deepWikiUrl = `https://deepwiki.com/${owner}/${repo}`;
  const releasesUrl = `https://github.com/${owner}/${repo}/releases`;

  const noKeyBanner = !config.apiKey.trim()
    ? `<div class="banner warn">
         <span>还没配置大模型 API Key（支持你已跑通的 Google Gemini 或 DeepSeek）。</span>
         <div class="banner-actions">
           <button type="button" class="btn primary sm" data-goto-tab="settings">前往设置</button>
         </div>
       </div>`
    : "";

  const errBanner = errorMessage
    ? `<div class="banner error">
         <span>${escapeHtml(errorMessage)}</span>
         <div class="banner-actions">
           <button type="button" class="btn secondary sm" id="btn-retry">重试</button>
           <button type="button" class="btn ghost sm" data-goto-tab="settings">检查设置</button>
         </div>
       </div>`
    : "";

  if (!cached) {
    elOverviewBody.innerHTML = `
      ${noKeyBanner}
      ${errBanner}
      <div class="card">
        <div class="pill-row">
          <span class="pill accent">已识别仓库</span>
          <span class="pill">${escapeHtml(owner)}</span>
        </div>
        <div class="one-liner">${escapeHtml(repo)}</div>
        <p class="summary-text">点击下方按钮，我会读取该仓库的 README、根目录文件和依赖清单，3 秒为你生成专属中文体检卡。</p>
        <div style="margin-top:14px; display:flex; flex-direction:column; gap:8px;">
          <button type="button" class="btn primary full" id="btn-analyze" ${!config.apiKey.trim() ? "disabled" : ""}>
            开始中文解读
          </button>
          <div class="quick-actions">
            <button type="button" class="btn ghost sm" data-open-new="${escapeHtml(deepWikiUrl)}">去 DeepWiki 看架构</button>
            <button type="button" class="btn ghost sm" data-open-url="${escapeHtml(releasesUrl)}">查看 Releases</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  // 渲染已分析（缓存/最新）结果
  const meta = cached.repoCtxSummary || {};
  const result = cached.result || {};
  const s = result.structured;
  const timeLabel = formatRelativeTime(cached.updatedAt);
  const rootMap = new Map((meta.rootEntries || []).map((e) => [e.name, e.type]));
  const branch = meta.defaultBranch || "main";

  const headerMetaHtml = `
    <div class="meta-bar">
      <span>解读于 ${escapeHtml(timeLabel)} · ${escapeHtml(cached.model || "")}</span>
      <button type="button" class="link-btn" id="btn-reanalyze">重新分析</button>
    </div>
  `;

  const statsHtml = `
    <div class="meta-stats">
      <span>★ ${escapeHtml(formatCount(meta.stars || 0))}</span>
      <span>主语言：${escapeHtml(meta.language || "未知")}</span>
      ${meta.license ? `<span>协议：${escapeHtml(meta.license)}</span>` : ""}
      ${meta.latestReleaseTag ? `<span>最新版：${escapeHtml(meta.latestReleaseTag)}</span>` : ""}
    </div>
  `;

  if (!s && result.rawMarkdown) {
    elOverviewBody.innerHTML = `
      ${errBanner}
      ${headerMetaHtml}
      <div class="card">
        ${statsHtml}
        ${renderMarkdown(result.rawMarkdown)}
      </div>
      <div class="quick-actions">
        <button type="button" class="btn primary sm" data-goto-tab="chat">去对话页追问</button>
        <button type="button" class="btn ghost sm" data-open-new="${escapeHtml(deepWikiUrl)}">DeepWiki</button>
      </div>
    `;
    return;
  }

  const compatLevel = ["green", "yellow", "red"].includes(s?.compatibility?.level)
    ? s.compatibility.level
    : "yellow";

  const quickStartHtml = Array.isArray(s.quickStart) && s.quickStart.length > 0
    ? `<div class="card">
         <h3 class="card-title">怎么上手</h3>
         <div class="step-list">
           ${s.quickStart
             .map(
               (st, i) => `
             <div class="step-item">
               <span class="step-num">${i + 1}</span>
               <div class="step-body">
                 <div class="step-text">${escapeHtml(st.step || "")}</div>
                 ${
                   st.command
                     ? `<div class="cmd-box">
                          <code>${escapeHtml(st.command)}</code>
                          <button type="button" class="copy-btn" data-copy-encoded="${encodeURIComponent(st.command)}">复制</button>
                        </div>`
                     : ""
                 }
               </div>
             </div>`
             )
             .join("")}
         </div>
       </div>`
    : "";

  const keyFilesHtml = Array.isArray(s.keyFiles) && s.keyFiles.length > 0
    ? `<div class="card">
         <h3 class="card-title">核心文件导读（点击直达）</h3>
         <div class="file-list">
           ${s.keyFiles
             .map((kf) => {
               const cleanPath = String(kf.path || "").replace(/^\/+|\/+$/g, "");
               const isDir = rootMap.get(cleanPath) === "dir" || String(kf.path || "").endsWith("/");
               const targetUrl = `https://github.com/${owner}/${repo}/${isDir ? "tree" : "blob"}/${encodeURIComponent(branch)}/${cleanPath
                 .split("/")
                 .map(encodeURIComponent)
                 .join("/")}`;
               return `
                 <button type="button" class="file-row" data-open-url="${escapeHtml(targetUrl)}">
                   <span class="file-path">${escapeHtml(isDir ? `${cleanPath}/` : cleanPath)}</span>
                   <span class="file-role">${escapeHtml(kf.role || "")}</span>
                 </button>`;
             })
             .join("")}
         </div>
         ${s.ignoreHint ? `<div class="ignore-hint">可跳过：${escapeHtml(s.ignoreHint)}</div>` : ""}
       </div>`
    : "";

  const jargonHtml = Array.isArray(s.jargon) && s.jargon.length > 0
    ? `<div class="card">
         <details class="jargon-details">
           <summary>术语白话词典（${s.jargon.length}）</summary>
           <div class="jargon-list">
             ${s.jargon
               .map(
                 (j) => `
               <div class="jargon-item">
                 <strong>${escapeHtml(j.term || "")}</strong>：${escapeHtml(j.meaning || "")}
               </div>`
               )
               .join("")}
           </div>
         </details>
       </div>`
    : "";

  elOverviewBody.innerHTML = `
    ${errBanner}
    ${headerMetaHtml}
    <div class="card">
      <div class="pill-row">
        ${s.category ? `<span class="pill accent">${escapeHtml(s.category)}</span>` : ""}
        ${s.audience ? `<span class="pill">${escapeHtml(s.audience)}</span>` : ""}
      </div>
      <div class="one-liner">${escapeHtml(s.oneLiner || fullName)}</div>
      <p class="summary-text">${escapeHtml(s.summary || "")}</p>
      ${statsHtml}
      ${
        meta.homepage && /^https?:\/\//i.test(meta.homepage)
          ? `<button type="button" class="link-btn" data-open-new="${escapeHtml(meta.homepage)}">访问项目官网 / 在线演示 ↗</button>`
          : ""
      }
    </div>

    <div class="card compat-card ${compatLevel}">
      <div class="compat-head">
        <span class="compat-badge">
          <span class="compat-dot"></span>
          ${escapeHtml(s.compatibility?.label || "待确认")}
        </span>
        <button type="button" class="link-btn" data-goto-tab="settings">修改电脑档案</button>
      </div>
      <p class="compat-reason">${escapeHtml(s.compatibility?.reason || "")}</p>
    </div>

    ${quickStartHtml}
    ${keyFilesHtml}
    ${jargonHtml}

    ${s.nextTip ? `<div class="next-tip"><strong>建议：</strong>${escapeHtml(s.nextTip)}</div>` : ""}

    <div class="quick-actions">
      <button type="button" class="btn primary sm" data-goto-tab="chat">追问这个项目</button>
      <button type="button" class="btn secondary sm" data-open-new="${escapeHtml(deepWikiUrl)}">DeepWiki 架构</button>
      <button type="button" class="btn ghost sm" data-open-url="${escapeHtml(releasesUrl)}">Releases</button>
    </div>
  `;
}

function renderLoading(statusText) {
  elOverviewBody.innerHTML = `
    <div class="skeleton-wrap">
      <div class="loading-head">
        <span id="loading-status">${escapeHtml(statusText)}</span>
        <button type="button" class="link-btn" id="btn-cancel-analyze">取消</button>
      </div>
      <div class="card">
        <div class="skel skel-title"></div>
        <div class="skel skel-line"></div>
        <div class="skel skel-line skel-short"></div>
      </div>
      <div class="card">
        <div class="skel skel-title" style="width:40%;"></div>
        <div class="skel skel-line"></div>
        <div class="skel skel-line" style="width:80%;"></div>
      </div>
      <div class="card">
        <div class="skel skel-title" style="width:50%;"></div>
        <div class="skel skel-line"></div>
        <div class="skel skel-line"></div>
        <div class="skel skel-line skel-short"></div>
      </div>
    </div>
  `;
}

async function runAnalyze(forceFresh = false) {
  if (parsedUrl.kind !== "repo" || isAnalyzing) return;
  if (!config.apiKey.trim()) {
    switchTab("settings");
    showToast("请先填写 API Key");
    return;
  }

  const { owner, repo, fullName } = parsedUrl;
  isAnalyzing = true;
  activeAbort = new AbortController();
  const { signal } = activeAbort;

  try {
    renderLoading("正在读取仓库 README 与目录结构...");
    let repoCtx = !forceFresh ? repoCtxMemory.get(fullName) : null;
    if (!repoCtx) {
      repoCtx = await fetchRepoContext(owner, repo, config.githubToken, signal);
      repoCtxMemory.set(fullName, repoCtx);
    }

    const statusEl = document.getElementById("loading-status");
    if (statusEl) statusEl.textContent = "正在请 AI 生成中文体检卡...";

    const result = await analyzeRepoOverview(repoCtx, config, signal);

    const entry = {
      updatedAt: Date.now(),
      model: config.model,
      repoCtxSummary: {
        stars: repoCtx.stars,
        forks: repoCtx.forks,
        language: repoCtx.language,
        license: repoCtx.license,
        defaultBranch: repoCtx.defaultBranch,
        homepage: repoCtx.homepage,
        latestReleaseTag: repoCtx.latestRelease ? repoCtx.latestRelease.tag : "",
        rootEntries: repoCtx.rootEntries.map((e) => ({ name: e.name, type: e.type })),
      },
      result,
    };

    await saveCacheEntry(fullName, entry);
    isAnalyzing = false;
    activeAbort = null;
    if (parsedUrl.kind === "repo" && parsedUrl.fullName === fullName) {
      renderOverview();
    }
  } catch (err) {
    isAnalyzing = false;
    activeAbort = null;
    if (err && err.name === "AbortError") {
      renderOverview();
      return;
    }
    if (parsedUrl.kind === "repo" && parsedUrl.fullName === fullName) {
      renderOverview(err.message || "分析失败，请重试。");
    }
  }
}

// --- 陪看对话 ---
function renderChatHeaderAndChips() {
  const isBlob = parsedUrl.kind === "repo" && parsedUrl.section === "blob" && parsedUrl.path;
  if (isBlob) {
    elChatFileBar.hidden = false;
    elChatFileName.textContent = parsedUrl.path;
    elChatFileName.title = parsedUrl.path;
  } else {
    elChatFileBar.hidden = true;
  }

  const chips = isBlob
    ? [
        "用白话解释当前这个文件在干嘛",
        "这个文件里最关键的几行是哪些？",
        "这里面有哪些英文术语？",
      ]
    : parsedUrl.kind === "repo"
    ? [
        "这个项目和我之前学的 n8n/HTML 有啥关系？",
        "作者更新后我怎么拉取最新版？",
        "如果我要在自己电脑跑起来，容易踩什么坑？",
        "帮我挑 1 个最适合新手读的核心文件",
      ]
    : [
        "git clone 和 git pull 有什么区别？",
        "怎么在 GitHub 找一个项目有没有现成安装包？",
      ];

  elChatQuickChips.innerHTML = chips
    .map((c) => `<button type="button" class="chip" data-chip="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
    .join("");
}

function renderChatMessages() {
  const thread = getThread();
  if (thread.length === 0) {
    const label = parsedUrl.kind === "repo" ? `正在陪你看 <strong>${escapeHtml(parsedUrl.fullName)}</strong>` : "你可以问我任何 Git / GitHub 问题";
    elChatMessages.innerHTML = `
      <div class="empty-state" style="padding:36px 12px;">
        <div class="empty-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
        </div>
        <h3>随时用中文追问</h3>
        <p>${label}。在左边点进任意代码文件，我还能直接帮你逐段读懂它。</p>
      </div>
    `;
    return;
  }

  elChatMessages.innerHTML = thread
    .map((m) => {
      const body = m.role === "user" ? escapeHtml(m.content).replace(/\n/g, "<br/>") : renderMarkdown(m.content || "...");
      const meta = m.fileHint ? `<div class="msg-meta">已附带：${escapeHtml(m.fileHint)}</div>` : "";
      return `
        <div class="msg ${m.role}">
          ${meta}
          <div class="msg-bubble">${body}</div>
        </div>
      `;
    })
    .join("");

  elChatMessages.scrollTop = elChatMessages.scrollHeight;
}

function setStreamingUI(streaming) {
  isStreaming = streaming;
  elBtnSend.hidden = streaming;
  elBtnStop.hidden = !streaming;
  elChatInput.disabled = streaming;
  elChatStatusHint.textContent = streaming ? "AI 正在回复..." : "Shift + Enter 换行";
}

async function sendChatMessage(presetText = null) {
  if (isStreaming) return;
  const text = (presetText !== null ? presetText : elChatInput.value).trim();
  if (!text) return;

  if (!config.apiKey.trim()) {
    switchTab("settings");
    showToast("请先填写 API Key");
    return;
  }

  elChatInput.value = "";
  elChatInput.style.height = "auto";

  const thread = getThread();
  const isBlob = parsedUrl.kind === "repo" && parsedUrl.section === "blob" && parsedUrl.path && elChkIncludeFile.checked;
  const fileHint = isBlob ? parsedUrl.path : "";

  thread.push({ role: "user", content: text, fileHint });
  const assistantMsg = { role: "assistant", content: "正在准备上下文..." };
  thread.push(assistantMsg);
  renderChatMessages();

  setStreamingUI(true);
  chatAbort = new AbortController();
  const { signal } = chatAbort;

  try {
    let repoCtx = null;
    if (parsedUrl.kind === "repo") {
      repoCtx = repoCtxMemory.get(parsedUrl.fullName);
      if (!repoCtx) {
        repoCtx = await fetchRepoContext(parsedUrl.owner, parsedUrl.repo, config.githubToken, signal);
        repoCtxMemory.set(parsedUrl.fullName, repoCtx);
      }
    }

    let activeFile = null;
    if (isBlob) {
      elChatStatusHint.textContent = "正在读取当前文件内容...";
      activeFile = await fetchBlobContent(
        parsedUrl.owner,
        parsedUrl.repo,
        parsedUrl.ref,
        parsedUrl.path,
        config.githubToken,
        signal
      );
      if (!activeFile.ok) {
        showToast(activeFile.reason);
      }
    }

    elChatStatusHint.textContent = "AI 正在回复...";
    const sysPrompt = buildChatSystemPrompt(repoCtx, config, activeFile);

    // 只保留最近 10 轮历史，控制上下文长度
    const history = thread
      .slice(0, -1)
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    const messages = [{ role: "system", content: sysPrompt }, ...history];
    assistantMsg.content = "";

    const lastBubble = () => {
      const nodes = elChatMessages.querySelectorAll(".msg.assistant .msg-bubble");
      return nodes[nodes.length - 1];
    };

    let renderQueued = false;
    await streamChat(
      messages,
      config,
      (fullText) => {
        assistantMsg.content = fullText;
        if (!renderQueued) {
          renderQueued = true;
          requestAnimationFrame(() => {
            renderQueued = false;
            const bubble = lastBubble();
            if (bubble) {
              bubble.innerHTML = renderMarkdown(assistantMsg.content);
              elChatMessages.scrollTop = elChatMessages.scrollHeight;
            }
          });
        }
      },
      signal
    );

    if (!assistantMsg.content) {
      assistantMsg.content = "（模型未返回内容，请重试。）";
    }
    const bubble = lastBubble();
    if (bubble) bubble.innerHTML = renderMarkdown(assistantMsg.content);
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (!assistantMsg.content) assistantMsg.content = "（已停止生成）";
    } else {
      assistantMsg.content = `**出错了**：${err.message || "请求失败"}`;
    }
    renderChatMessages();
  } finally {
    chatAbort = null;
    setStreamingUI(false);
    elChatInput.focus();
  }
}

// --- 设置页 ---
function applyPresetToForm(presetId, overwriteFields = true) {
  const preset = PROVIDER_PRESETS[presetId] || PROVIDER_PRESETS.custom;
  document.querySelectorAll(".preset-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.preset === preset.id);
  });
  if (overwriteFields && preset.id !== "custom") {
    elInpEndpoint.value = preset.endpoint;
    elInpModel.value = preset.model;
  }
  elInpApiKey.placeholder = preset.keyPlaceholder;
  elPresetHelp.innerHTML = preset.helpUrl
    ? `<a class="md-link" href="${preset.helpUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(preset.helpText)} ↗</a>`
    : escapeHtml(preset.helpText);
}

function hydrateSettingsForm() {
  applyPresetToForm(config.provider, false);
  elInpApiKey.value = config.apiKey || "";
  elInpModel.value = config.model || "";
  elInpEndpoint.value = config.endpoint || "";
  elInpPc.value = config.pcProfile || DEFAULT_PC_PROFILE;
  elInpGhToken.value = config.githubToken || "";
  elChkAuto.checked = Boolean(config.autoAnalyze);
}

// --- 事件绑定 ---
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

document.getElementById("btn-theme").addEventListener("click", async () => {
  config.theme = config.theme === "dark" ? "light" : "dark";
  applyTheme(config.theme);
  await saveConfig();
});

document.getElementById("btn-sync").addEventListener("click", async () => {
  const res = await chrome.runtime.sendMessage({ type: "GET_ACTIVE_TAB" }).catch(() => null);
  if (res && res.ok) {
    handleUrlUpdate(res.url, true);
    showToast("已同步当前标签页");
  }
});

// 全局委托：复制按钮、打开链接、切换 Tab、概览页动作
document.addEventListener("click", async (e) => {
  const copyBtn = e.target.closest("[data-copy-encoded]");
  if (copyBtn) {
    const raw = decodeURIComponent(copyBtn.dataset.copyEncoded || "");
    try {
      await navigator.clipboard.writeText(raw);
      const old = copyBtn.textContent;
      copyBtn.textContent = "已复制";
      setTimeout(() => { copyBtn.textContent = old; }, 1300);
    } catch {
      showToast("复制失败，请手动选中复制");
    }
    return;
  }

  const openUrlBtn = e.target.closest("[data-open-url]");
  if (openUrlBtn) {
    navigateActiveTab(openUrlBtn.dataset.openUrl, false);
    return;
  }

  const openNewBtn = e.target.closest("[data-open-new]");
  if (openNewBtn) {
    navigateActiveTab(openNewBtn.dataset.openNew, true);
    return;
  }

  const gotoBtn = e.target.closest("[data-goto-tab]");
  if (gotoBtn) {
    switchTab(gotoBtn.dataset.gotoTab);
    return;
  }

  const chipBtn = e.target.closest("[data-chip]");
  if (chipBtn) {
    sendChatMessage(chipBtn.dataset.chip);
    return;
  }

  if (e.target.closest("#btn-analyze") || e.target.closest("#btn-retry")) {
    runAnalyze(false);
    return;
  }
  if (e.target.closest("#btn-reanalyze")) {
    runAnalyze(true);
    return;
  }
  if (e.target.closest("#btn-cancel-analyze")) {
    if (activeAbort) activeAbort.abort();
  }
});

// 对话输入框
elChatInput.addEventListener("input", () => {
  elChatInput.style.height = "auto";
  elChatInput.style.height = `${Math.min(110, elChatInput.scrollHeight)}px`;
});

elChatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChatMessage();
  }
});

elBtnSend.addEventListener("click", () => sendChatMessage());
elBtnStop.addEventListener("click", () => {
  if (chatAbort) chatAbort.abort();
});
document.getElementById("btn-clear-chat").addEventListener("click", () => {
  chatThreads.set(getThreadKey(), []);
  renderChatMessages();
  showToast("已清空当前对话");
});

// 设置表单事件
document.getElementById("preset-group").addEventListener("click", (e) => {
  const btn = e.target.closest(".preset-btn");
  if (!btn) return;
  applyPresetToForm(btn.dataset.preset, true);
  elTestResult.textContent = "";
});

document.getElementById("btn-toggle-key").addEventListener("click", (e) => {
  const isPwd = elInpApiKey.type === "password";
  elInpApiKey.type = isPwd ? "text" : "password";
  e.target.textContent = isPwd ? "隐藏" : "显示";
});

document.getElementById("btn-reset-pc").addEventListener("click", () => {
  elInpPc.value = DEFAULT_PC_PROFILE;
  showToast("已恢复默认电脑档案（别忘了点保存）");
});

document.getElementById("btn-test").addEventListener("click", async (e) => {
  const btn = e.target;
  btn.disabled = true;
  elTestResult.className = "test-result";
  elTestResult.textContent = "正在测试连接...";
  const draft = {
    endpoint: elInpEndpoint.value.trim(),
    model: elInpModel.value.trim(),
    apiKey: elInpApiKey.value.trim(),
  };
  const res = await testConnection(draft);
  btn.disabled = false;
  if (res.ok) {
    elTestResult.className = "test-result ok";
    elTestResult.textContent = `✓ 连接成功（${res.latencyMs}ms）`;
  } else {
    elTestResult.className = "test-result err";
    elTestResult.textContent = `✕ ${res.message}`;
  }
});

document.getElementById("btn-clear-cache").addEventListener("click", async () => {
  repoCache = {};
  repoCtxMemory.clear();
  await chrome.storage.local.remove(STORAGE_CACHE_KEY);
  updateCacheInfo();
  renderOverview();
  showToast("已清空本地缓存");
});

document.getElementById("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const activePresetBtn = document.querySelector(".preset-btn.active");
  config = {
    ...config,
    provider: activePresetBtn ? activePresetBtn.dataset.preset : "custom",
    apiKey: elInpApiKey.value.trim(),
    model: elInpModel.value.trim(),
    endpoint: normalizeEndpoint(elInpEndpoint.value.trim()),
    pcProfile: elInpPc.value.trim() || DEFAULT_PC_PROFILE,
    githubToken: elInpGhToken.value.trim(),
    autoAnalyze: elChkAuto.checked,
  };
  elInpEndpoint.value = config.endpoint;
  await saveConfig();
  showToast("设置已保存");
  renderOverview();
});

// 监听后台推送的标签页 URL 变更
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "TAB_URL_CHANGED") {
    handleUrlUpdate(msg.url);
  }
});

// --- 启动初始化 ---
async function init() {
  await loadStorage();
  const res = await chrome.runtime.sendMessage({ type: "GET_ACTIVE_TAB" }).catch(() => null);
  handleUrlUpdate(res && res.ok ? res.url : "", true);
}

init();
