// OpenAI 兼容大模型调用模块（支持 Google Gemini / DeepSeek / 自定义兼容接口）

export const PROVIDER_PRESETS = {
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-3.5-flash-lite",
    keyPlaceholder: "AIzaSy...",
    helpUrl: "https://aistudio.google.com/apikey",
    helpText: "前往 Google AI Studio 获取免费 Key",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    endpoint: "https://api.deepseek.com/v1/chat/completions",
    model: "deepseek-chat",
    keyPlaceholder: "sk-...",
    helpUrl: "https://platform.deepseek.com/api_keys",
    helpText: "国内直连，无需代理（按量计费极低）",
  },
  custom: {
    id: "custom",
    label: "自定义",
    endpoint: "",
    model: "",
    keyPlaceholder: "sk-...",
    helpUrl: "",
    helpText: "支持任意 OpenAI 兼容接口（含中转站或本地服务）",
  },
};

export const DEFAULT_PC_PROFILE =
  "Windows 10/11 轻薄本，AMD Ryzen 5 7530U (6核12线程)，16GB 内存，集成核显（无 NVIDIA 独立显卡），C盘剩余约 68GB。已安装工具：Git、Node.js v26、Python 3.13 + uv、Docker Desktop、FFmpeg、.NET (dotnet)、yt-dlp。";

export const DEFAULT_CONFIG = {
  provider: "gemini",
  endpoint: PROVIDER_PRESETS.gemini.endpoint,
  model: PROVIDER_PRESETS.gemini.model,
  apiKey: "",
  githubToken: "",
  pcProfile: DEFAULT_PC_PROFILE,
  autoAnalyze: false,
  theme: "light", // light | dark
};

/**
 * 规范化接口地址：如果用户只填了 /v1 或 /openai 根地址，自动补全 /chat/completions
 */
export function normalizeEndpoint(raw) {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (/\/(v1|openai|v1beta\/openai)$/i.test(trimmed)) {
    return `${trimmed}/chat/completions`;
  }
  return trimmed;
}

function buildAuthHeader(apiKey) {
  const clean = (apiKey || "").trim();
  if (!clean) return "";
  return /^Bearer\s+/i.test(clean) ? clean : `Bearer ${clean}`;
}

export function friendlyApiError(status, rawBody, endpoint = "") {
  const text = (rawBody || "").slice(0, 600);
  const lower = text.toLowerCase();

  if (lower.includes("no longer available") || lower.includes("not found for api version")) {
    return `模型名称不可用或已下线。请到「设置」页更换模型名（Gemini 推荐 gemini-3.5-flash-lite）。\n原始提示：${text.slice(0, 220)}`;
  }
  if (status === 401 || lower.includes("invalid auth") || lower.includes("api_key_invalid") || lower.includes("incorrect api key")) {
    return "API Key 无效或未正确粘贴（请检查前后是否多了空格或选错了厂商预设）。";
  }
  if (status === 403) {
    return `接口拒绝访问（403），可能是区域限制、代理节点问题或 Key 权限不足。\n原始提示：${text.slice(0, 200)}`;
  }
  if (status === 404) {
    return `接口地址或模型不存在（404），请检查设置里的 API 地址和模型名称。`;
  }
  if (status === 429 || lower.includes("rate limit") || lower.includes("quota")) {
    return "请求过于频繁或免费额度已用完（429），请稍等片刻再试或更换 Key。";
  }
  if (status >= 500) {
    return `模型服务端暂时异常（HTTP ${status}），请稍后重试。`;
  }
  if (!status) {
    const isGoogle = endpoint.includes("googleapis.com");
    return isGoogle
      ? "网络连接失败：无法访问 Google Gemini API，请确认你的代理已开启且浏览器可以正常打开外网。"
      : "网络连接失败：无法连接到你配置的 API 接口，请检查地址和网络。";
  }
  return `请求失败（HTTP ${status}）：${text.slice(0, 240)}`;
}

function ensureValidConfig(config) {
  const endpoint = normalizeEndpoint(config.endpoint);
  const model = (config.model || "").trim();
  const apiKey = (config.apiKey || "").trim();
  if (!apiKey) throw new Error("还没填写 API Key，请先到「设置」页填入。");
  if (!endpoint) throw new Error("还没填写 API 接口地址，请到「设置」页选择预设或填写。");
  if (!model) throw new Error("还没填写模型名称，请到「设置」页填写。");
  return { endpoint, model, auth: buildAuthHeader(apiKey) };
}

function buildRepoPromptBlock(repoCtx) {
  const treeText = repoCtx.rootEntries.length > 0
    ? repoCtx.rootEntries
        .map((e) => `${e.type === "dir" ? "[目录]" : "[文件]"} ${e.name}`)
        .join("\n")
    : "（未能获取目录列表）";

  const releaseText = repoCtx.latestRelease
    ? `最新 Release：${repoCtx.latestRelease.tag} (${repoCtx.latestRelease.name || "无标题"})，附件：${
        repoCtx.latestRelease.assets.length > 0 ? repoCtx.latestRelease.assets.join(", ") : "无"
      }`
    : "无公开发布的 Release 压缩包";

  const manifestText = repoCtx.manifests.length > 0
    ? repoCtx.manifests
        .map((m) => `--- ${m.name} ---\n${m.content}`)
        .join("\n\n")
    : "（根目录未检测到常见依赖清单文件）";

  return [
    `仓库名：${repoCtx.fullName}`,
    `GitHub 简介：${repoCtx.description || "无"}`,
    `主语言：${repoCtx.language} | Stars：${repoCtx.stars} | Forks：${repoCtx.forks} | 协议：${repoCtx.license || "未标注"}`,
    `标签：${repoCtx.topics.length ? repoCtx.topics.join(", ") : "无"}`,
    `官网/Demo：${repoCtx.homepage || "无"}`,
    releaseText,
    "",
    "【根目录文件结构】",
    treeText,
    "",
    "【关键清单文件内容】",
    manifestText,
    "",
    "【README 内容（已裁剪）】",
    repoCtx.readme || "（无 README）",
  ].join("\n");
}

function extractJsonObject(raw) {
  if (!raw || typeof raw !== "string") return null;
  let cleaned = raw.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  const candidate = cleaned.slice(firstBrace, lastBrace + 1);
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

/**
 * 生成结构化中文「小白体检卡」
 */
export async function analyzeRepoOverview(repoCtx, config, signal = undefined) {
  const { endpoint, model, auth } = ensureValidConfig(config);
  const pcProfile = (config.pcProfile || DEFAULT_PC_PROFILE).trim();

  const systemPrompt = `你是一位耐心、专业、极其擅长讲人话的「GitHub 中文陪看导师」。
用户是刚接触 GitHub 的编程新手，看不懂英文 README 和复杂技术术语。
请你根据提供的仓库信息和用户的电脑配置，输出一个**严格合法的 JSON 对象**（不要输出任何 JSON 之外的解释文字或 Markdown 代码块包裹）。

JSON 字段格式如下：
{
  "oneLiner": "一句话人话总结（40字以内，绝不照抄英文翻译腔）",
  "category": "形态标签，从以下选最贴切的一个：桌面软件、网页应用、前端源码、Docker服务、AI技能包、命令行工具、Python脚本、单文件HTML、开发库、文档资料",
  "audience": "适合人群，如：完全小白、有一点基础、进阶开发者",
  "compatibility": {
    "level": "只能是 green / yellow / red 之一（green=直接能跑或无需复杂配置，yellow=需装少量环境/填API Key/需注意版本，red=硬性需要NVIDIA独显或大显存/Mac专属等）",
    "label": "简短结论，如：可直接运行 / 需补充环境 / 硬件受限 / 仅作参考",
    "reason": "结合用户电脑档案的具体理由（1~2句话，明确点出缺什么或已有哪个工具，例如已有Docker/Node/uv或无独显）"
  },
  "summary": "2~3句白话介绍：它解决什么真实痛点、有什么亮点、和普通人有什么关系。",
  "quickStart": [
    { "step": "简明步骤说明", "command": "可直接复制运行的命令，若无需命令请留空字符串" }
  ],
  "keyFiles": [
    { "path": "必须是根目录列表中真实存在的文件名或文件夹名", "role": "白话解释它是干嘛的，值不值得小白点开" }
  ],
  "ignoreHint": "一句话告诉小白哪些目录暂时不用点开看",
  "jargon": [
    { "term": "该项目里出现的英文术语（最多4个）", "meaning": "一句话白话解释" }
  ],
  "nextTip": "给这位新手的一句实用建议（例如建议直接去Releases下载，还是先看看就好）"
}

要求：
- 所有内容用自然流畅的简体中文，代码标识符和命令保留原样。
- quickStart 最多 4 步，keyFiles 挑最重要的 3~5 个且 path 必须严格匹配根目录已有名称。
- 若发现 README 或清单有矛盾/缺失，请诚实说明，不要编造。`;

  const userPrompt = `【我的电脑档案】\n${pcProfile}\n\n${buildRepoPromptBlock(repoCtx)}`;

  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: auth,
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new Error(friendlyApiError(0, err.message, endpoint));
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(friendlyApiError(res.status, errText, endpoint));
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || "";
  if (!content) {
    throw new Error("模型返回了空内容，请重试或更换模型。");
  }

  const parsed = extractJsonObject(content);
  if (parsed && typeof parsed === "object" && parsed.oneLiner) {
    return { structured: parsed, rawMarkdown: "" };
  }
  // 兜底：若模型未按纯 JSON 输出，直接作为 Markdown 展示
  return { structured: null, rawMarkdown: content };
}

/**
 * 构建陪看对话的 System Prompt
 */
export function buildChatSystemPrompt(repoCtx, config, activeFile) {
  const pcProfile = (config.pcProfile || DEFAULT_PC_PROFILE).trim();
  const parts = [
    "你是「RepoMate」，一位耐心、善用通俗比喻的 GitHub 中文陪看助手。",
    "请始终用自然、简洁的简体中文回答；技术术语、命令和路径保留原样并用白话解释；不要编造仓库里不存在的文件或功能。",
    `【用户电脑档案】${pcProfile}`,
  ];

  if (repoCtx) {
    parts.push("", "【当前正在看的 GitHub 仓库】", buildRepoPromptBlock(repoCtx));
  } else {
    parts.push("", "（用户当前尚未打开具体仓库，可先回答通用 Git / GitHub 问题。）");
  }

  if (activeFile && activeFile.ok && activeFile.content) {
    parts.push(
      "",
      `【用户此刻在浏览器里点开的文件：${activeFile.path}】`,
      activeFile.content
    );
  }

  return parts.join("\n");
}

/**
 * 流式对话（SSE + 非流式 JSON 自动兜底）
 */
export async function streamChat(messages, config, onDelta, signal = undefined) {
  const { endpoint, model, auth } = ensureValidConfig(config);

  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: auth,
      },
      body: JSON.stringify({
        model,
        temperature: 0.5,
        stream: true,
        messages,
      }),
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new Error(friendlyApiError(0, err.message, endpoint));
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(friendlyApiError(res.status, errText, endpoint));
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();

  // 非流式兜底（部分中转站不支持 SSE 或直接返回 JSON）
  if (contentType.includes("application/json") || !res.body) {
    const data = await res.json();
    const full = data?.choices?.[0]?.message?.content || "";
    if (full && onDelta) onDelta(full);
    return full;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let accumulated = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") {
        return accumulated;
      }
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          accumulated += delta;
          if (onDelta) onDelta(accumulated);
        }
      } catch {
        // 忽略偶发非完整 JSON 心跳行
      }
    }
  }

  // 处理缓冲区残留
  const tail = buffer.trim();
  if (tail.startsWith("data:") && tail.slice(5).trim() !== "[DONE]") {
    try {
      const json = JSON.parse(tail.slice(5).trim());
      const delta = json?.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta.length > 0) {
        accumulated += delta;
        if (onDelta) onDelta(accumulated);
      }
    } catch {
      // 忽略
    }
  }

  return accumulated;
}

/**
 * 测试当前 API 配置是否连通
 */
export async function testConnection(config) {
  const start = performance.now();
  try {
    const { endpoint, model, auth } = ensureValidConfig(config);
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: auth,
      },
      body: JSON.stringify({
        model,
        max_tokens: 16,
        messages: [{ role: "user", content: "请只回复 OK" }],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return { ok: false, message: friendlyApiError(res.status, errText, endpoint) };
    }

    const data = await res.json();
    const reply = (data?.choices?.[0]?.message?.content || "OK").trim();
    const latencyMs = Math.round(performance.now() - start);
    return { ok: true, latencyMs, reply };
  } catch (err) {
    return {
      ok: false,
      message: err.message && /[\u4e00-\u9fa5]/.test(err.message)
        ? err.message
        : friendlyApiError(0, err.message, config.endpoint),
    };
  }
}
