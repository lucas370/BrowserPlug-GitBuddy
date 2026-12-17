# RepoMate · GitHub 中文陪看 AI 助手

一款轻量、零构建的 Chrome / Edge 浏览器侧边栏扩展（Manifest V3），专为看不懂英文 README 或刚接触 GitHub 的中文用户打造。

打开任意 GitHub 仓库时，它固定在浏览器右侧陪你浏览代码：3 秒生成中文「小白体检卡」、结合你的电脑配置判断能不能跑、带你点开核心文件，并支持随时用中文流式追问。

## 核心功能

- **概览体检卡**：自动读取 `README.md`、根目录结构、最新 Release 与关键依赖清单（`package.json`、`Dockerfile`、`pyproject.toml` 等），输出：
  - 一句话人话总结与项目形态标签（桌面软件 / 前端源码 / Docker 服务 / AI 技能包等）
  - 电脑兼容性体检（绿 / 黄 / 红灯），对照你自定义的「我的电脑档案」给出结论
  - 极简上手步骤与可一键复制的命令
  - 核心文件导读（点击直接跳转到 GitHub 对应文件或目录）
  - 术语白话词典（可折叠）
- **陪看对话（流式输出）**：
  - 自动感知你在 GitHub 当前点开的源码文件，可选一键附带源码让 AI 逐段讲解
  - 支持 SSE 流式打字机回复、停止生成、按仓库隔离对话记录
  - 内置零依赖安全 Markdown 渲染器，代码块支持一键复制
- **灵活配置与本地缓存**：
  - 内置 **Google Gemini**（OpenAI 兼容接口）、**DeepSeek** 与 **自定义 OpenAI 兼容** 预设
  - 提供「测试连接」按钮与中文报错诊断
  - 分析结果自动缓存在本地（最多 40 个仓库），再次打开同一仓库秒开不耗额度
  - 支持浅色 / 暗黑双主题切换

## 安装使用（30 秒零编译）

本项目采用纯原生 HTML / CSS / JS 编写，无需 `npm install` 或打包：

1. 下载或克隆本仓库到本地文件夹（例如 `D:\反重力\01-ai陪看`）。
2. 打开 Chrome 或 Edge 扩展管理页：
   - **Chrome**：地址栏输入 `chrome://extensions/`
   - **Edge**：地址栏输入 `edge://extensions/`
3. 开启 **「开发人员模式」**（Developer mode），点击 **「加载已解压的扩展程序」**（或「加载解压缩的扩展」），选中本项目文件夹。
4. 点击浏览器右上角拼图图标，将 **RepoMate** 固定到工具栏，点击图标即可唤出右侧边栏。
5. 首次使用请切换到 **「设置」** 标签页，填入你的 API Key（例如 Google Gemini 的 `AIzaSy...`），点 **「测试连接」** 并保存。

## 隐私与权限说明

- 你的 **API Key** 与可选 **GitHub Token** 仅保存在浏览器本地 `chrome.storage.local` 中，不会上传到任何第三方服务器。
- `host_permissions` 中的 `https://*/*` 仅用于向 GitHub API 与你自行配置的自定义大模型接口发起请求。
- 可选填写 GitHub Token：不填也能查看所有公开仓库（每小时 60 次请求上限）；填入后可提升至每小时 5,000 次，并支持查看私有仓库。

## 项目目录结构

```text
.
├── manifest.json     # Chrome / Edge Manifest V3 扩展清单
├── background.js     # 后台脚本：监听标签页与 GitHub SPA 路由变化
├── sidepanel.html    # 侧边栏主界面骨架（概览 / 对话 / 设置）
├── sidepanel.css     # 侧边栏样式表（浅色 / 暗黑主题与骨架屏）
├── sidepanel.js      # 主交互逻辑、状态管理与本地缓存
├── github.js         # GitHub URL 解析与 REST API 数据抓取
├── llm.js            # OpenAI 兼容模型调用（流式 + 兜底）与中文提示词
├── markdown.js       # 零依赖安全 Markdown 渲染器（防 XSS）
├── icons/            # 16 / 48 / 128px PNG 插件图标
├── .gitignore        # Git 忽略清单
├── LICENSE           # MIT 开源协议
└── README.md         # 中文说明文档
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
