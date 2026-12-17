// GitHub URL 解析与 REST API 抓取模块

const RESERVED_OWNERS = new Set([
  "", "about", "account", "apps", "blog", "codespaces", "collections",
  "contact", "copilot", "customer-stories", "dashboard", "enterprise",
  "events", "explore", "features", "issues", "join", "login", "logout",
  "marketplace", "mcp", "models", "new", "notifications", "organizations",
  "orgs", "pricing", "pulls", "readme", "search", "security", "sessions",
  "settings", "signup", "site", "solutions", "sponsors", "stars", "team",
  "topics", "trending", "users", "watching", "why-github", "wiki",
]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz",
  ".mp4", ".webm", ".mov", ".mp3", ".wav", ".ogg", ".flac",
  ".zip", ".tar", ".gz", ".7z", ".rar", ".exe", ".dll", ".so", ".dylib",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".woff", ".woff2", ".ttf", ".otf", ".eot", ".db", ".sqlite", ".bin", ".wasm",
]);

const MANIFEST_PRIORITY = [
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "dockerfile",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "cargo.toml",
  "go.mod",
  "skill.md",
  "plugin.json",
  "manifest.json",
  "cmakelists.txt",
  "pom.xml",
];

const MAX_README_CHARS = 7500;
const MAX_MANIFEST_CHARS = 2800;
const MAX_BLOB_CHARS = 12000;
const MAX_BLOB_BYTES = 260 * 1024;
const MAX_ROOT_ENTRIES = 60;

function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

export function decodeBase64Utf8(base64Str) {
  if (!base64Str) return "";
  const cleaned = base64Str.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/**
 * 解析当前浏览器标签页 URL
 */
export function parseGitHubUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { kind: "not-github" };
  }
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return { kind: "not-github" };
  }

  const host = u.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") {
    return { kind: "not-github" };
  }

  const segments = u.pathname
    .split("/")
    .filter(Boolean)
    .map(safeDecode);

  if (segments.length === 0) {
    return { kind: "github-other", pageHint: "GitHub 首页" };
  }

  const owner = segments[0];
  if (owner.startsWith("_") || RESERVED_OWNERS.has(owner.toLowerCase())) {
    return { kind: "github-other", pageHint: `GitHub · ${owner}` };
  }

  if (segments.length === 1) {
    return { kind: "profile", owner };
  }

  const repo = segments[1].replace(/\.git$/i, "");
  if (!repo) {
    return { kind: "profile", owner };
  }

  const fullName = `${owner}/${repo}`;
  let section = "home";
  let ref = "";
  let path = "";

  if (segments.length >= 3) {
    const seg = segments[2].toLowerCase();
    if ((seg === "blob" || seg === "tree") && segments.length >= 4) {
      section = seg;
      ref = segments[3];
      path = segments.slice(4).join("/");
    } else if (seg === "issues") {
      section = "issues";
      path = segments.slice(3).join("/");
    } else if (seg === "pull" || seg === "pulls") {
      section = "pull";
      path = segments.slice(3).join("/");
    } else if (seg === "releases" || seg === "tags") {
      section = "releases";
    } else {
      section = "other";
    }
  }

  return { kind: "repo", owner, repo, fullName, section, ref, path };
}

function buildHeaders(githubToken) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = (githubToken || "").trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function formatGitHubError(res, contextLabel) {
  const remaining = res.headers.get("X-RateLimit-Remaining");
  const reset = res.headers.get("X-RateLimit-Reset");

  if (res.status === 403 && remaining === "0") {
    let waitHint = "";
    if (reset) {
      const mins = Math.max(1, Math.ceil((Number(reset) * 1000 - Date.now()) / 60000));
      waitHint = `（约 ${mins} 分钟后重置）`;
    }
    return new Error(
      `GitHub API 触发匿名访问限流（60 次/小时）${waitHint}。可在「设置」页填入免费的 GitHub Token 提升到 5,000 次/小时。`
    );
  }
  if (res.status === 401) {
    return new Error("GitHub Token 无效或已过期，请在「设置」页检查或清空。");
  }
  if (res.status === 404) {
    return new Error(`${contextLabel}不存在，或这是一个私有仓库（需在「设置」页填入有权限的 GitHub Token）。`);
  }
  return new Error(`读取${contextLabel}失败（HTTP ${res.status}）。`);
}

function truncateText(text, maxLen, label = "内容") {
  if (!text) return "";
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen)}\n\n... [${label}较长，已自动截取前 ${maxLen} 字符]`;
}

function pickManifestFiles(entries) {
  const files = entries.filter((item) => item.type === "file");
  const picked = [];
  const seen = new Set();

  for (const target of MANIFEST_PRIORITY) {
    const found = files.find((f) => f.name.toLowerCase() === target);
    if (found && !seen.has(found.name)) {
      picked.push(found);
      seen.add(found.name);
      if (picked.length >= 2) return picked;
    }
  }

  // 兜底检查 .sln / .slnx / .csproj
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (
      (lower.endsWith(".csproj") || lower.endsWith(".slnx") || lower.endsWith(".sln")) &&
      !seen.has(f.name)
    ) {
      picked.push(f);
      seen.add(f.name);
      if (picked.length >= 2) break;
    }
  }
  return picked;
}

/**
 * 抓取完整仓库上下文（元信息、根目录树、README、最新 Release、关键清单文件）
 */
export async function fetchRepoContext(owner, repo, githubToken = "", signal = undefined) {
  const headers = buildHeaders(githubToken);
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  let metaRes;
  try {
    metaRes = await fetch(base, { headers, signal });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new Error("无法连接 GitHub API，请检查网络连接或浏览器代理是否正常。");
  }

  if (!metaRes.ok) {
    throw formatGitHubError(metaRes, "该仓库");
  }

  const rateLimit = {
    remaining: metaRes.headers.get("X-RateLimit-Remaining"),
    limit: metaRes.headers.get("X-RateLimit-Limit"),
  };

  const meta = await metaRes.json();

  // 并行抓取根目录、README、最新 Release
  const [contentsRes, readmeRes, releaseRes] = await Promise.allSettled([
    fetch(`${base}/contents`, { headers, signal }),
    fetch(`${base}/readme`, { headers, signal }),
    fetch(`${base}/releases/latest`, { headers, signal }),
  ]);

  let rootEntries = [];
  if (contentsRes.status === "fulfilled" && contentsRes.value.ok) {
    const data = await contentsRes.value.json();
    if (Array.isArray(data)) {
      rootEntries = data
        .map((item) => ({
          name: item.name,
          type: item.type, // dir | file | symlink
          size: item.size || 0,
          path: item.path,
          downloadUrl: item.download_url || "",
        }))
        .sort((a, b) => {
          if (a.type === "dir" && b.type !== "dir") return -1;
          if (a.type !== "dir" && b.type === "dir") return 1;
          return a.name.localeCompare(b.name);
        })
        .slice(0, MAX_ROOT_ENTRIES);
    }
  }

  let readme = "";
  if (readmeRes.status === "fulfilled" && readmeRes.value.ok) {
    try {
      const data = await readmeRes.value.json();
      if (data && data.content) {
        readme = truncateText(decodeBase64Utf8(data.content), MAX_README_CHARS, "README");
      }
    } catch {
      readme = "";
    }
  }

  let latestRelease = null;
  if (releaseRes.status === "fulfilled" && releaseRes.value.ok) {
    try {
      const rel = await releaseRes.value.json();
      latestRelease = {
        tag: rel.tag_name || "",
        name: rel.name || "",
        publishedAt: rel.published_at || "",
        htmlUrl: rel.html_url || `https://github.com/${owner}/${repo}/releases`,
        assets: Array.isArray(rel.assets)
          ? rel.assets.slice(0, 8).map((a) => a.name)
          : [],
      };
    } catch {
      latestRelease = null;
    }
  }

  // 抓取最多 2 个关键清单文件
  const manifestCandidates = pickManifestFiles(rootEntries);
  const manifests = [];
  if (manifestCandidates.length > 0) {
    const fetched = await Promise.allSettled(
      manifestCandidates.map(async (f) => {
        if (f.size > MAX_BLOB_BYTES) return null;
        const encodedPath = f.path.split("/").map(encodeURIComponent).join("/");
        const r = await fetch(`${base}/contents/${encodedPath}`, { headers, signal });
        if (!r.ok) return null;
        const json = await r.json();
        if (!json || !json.content) return null;
        return {
          name: f.name,
          content: truncateText(decodeBase64Utf8(json.content), MAX_MANIFEST_CHARS, f.name),
        };
      })
    );
    for (const item of fetched) {
      if (item.status === "fulfilled" && item.value) {
        manifests.push(item.value);
      }
    }
  }

  return {
    fullName: meta.full_name || `${owner}/${repo}`,
    owner,
    repo,
    description: meta.description || "",
    stars: meta.stargazers_count || 0,
    forks: meta.forks_count || 0,
    language: meta.language || "未知",
    topics: Array.isArray(meta.topics) ? meta.topics.slice(0, 10) : [],
    license: meta.license && meta.license.spdx_id && meta.license.spdx_id !== "NOASSERTION"
      ? meta.license.spdx_id
      : "",
    defaultBranch: meta.default_branch || "main",
    homepage: meta.homepage || "",
    updatedAt: meta.pushed_at || meta.updated_at || "",
    htmlUrl: meta.html_url || `https://github.com/${owner}/${repo}`,
    isPrivate: Boolean(meta.private),
    rootEntries,
    readme,
    latestRelease,
    manifests,
    rateLimit,
  };
}

/**
 * 抓取用户在 GitHub 当前打开的单个文本文件（/blob/ref/path）
 */
export async function fetchBlobContent(owner, repo, ref, path, githubToken = "", signal = undefined) {
  if (!path) return { ok: false, reason: "未指定文件路径。" };

  const dotIdx = path.lastIndexOf(".");
  if (dotIdx !== -1) {
    const ext = path.slice(dotIdx).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      return { ok: false, reason: `当前文件 (${ext}) 是二进制或媒体文件，无法作为文本源码读取。` };
    }
  }

  const headers = buildHeaders(githubToken);
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const refQuery = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${refQuery}`;

  let res;
  try {
    res = await fetch(url, { headers, signal });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    return { ok: false, reason: "读取当前文件失败，请检查网络或代理。" };
  }

  if (!res.ok) {
    // 兼容分支名包含 / 时 ref 被截断的情况：不带 ref 重试一次
    if (res.status === 404 && ref) {
      const fallback = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
        { headers, signal }
      ).catch(() => null);
      if (fallback && fallback.ok) {
        res = fallback;
      } else {
        return { ok: false, reason: "无法读取该文件内容（可能是特殊分支名或已删除）。" };
      }
    } else {
      return { ok: false, reason: formatGitHubError(res, "当前文件").message };
    }
  }

  const data = await res.json();
  if (Array.isArray(data)) {
    return { ok: false, reason: "当前路径是一个文件夹，不是单个文件。" };
  }
  if ((data.size || 0) > MAX_BLOB_BYTES || !data.content) {
    return { ok: false, reason: "该文件体积超过 250KB，暂不自动全文读取。" };
  }

  const decoded = decodeBase64Utf8(data.content);
  if (decoded.includes("\u0000")) {
    return { ok: false, reason: "检测到二进制内容，无法直接作为源码文本解析。" };
  }

  return {
    ok: true,
    path,
    size: data.size || decoded.length,
    content: truncateText(decoded, MAX_BLOB_CHARS, "文件"),
  };
}

export function formatCount(num) {
  if (typeof num !== "number") return "0";
  if (num >= 10000) return `${(num / 1000).toFixed(1)}k`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

export function formatRelativeTime(isoOrTs) {
  if (!isoOrTs) return "";
  const ts = typeof isoOrTs === "number" ? isoOrTs : Date.parse(isoOrTs);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
