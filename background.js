// RepoMate 后台服务脚本（Manifest V3 Service Worker）
// 负责：点击工具栏图标直接打开侧边栏 + 监听 GitHub 标签页切换与 SPA URL 变化

function enableSidePanelOnClick() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelOnClick();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelOnClick();
});

// Service Worker 唤醒时也确保行为已启用
enableSidePanelOnClick();

function notifyActiveUrl(tabId, url) {
  chrome.runtime
    .sendMessage({ type: "TAB_URL_CHANGED", tabId, url: url || "" })
    .catch(() => {
      // 侧边栏未打开时会抛接收端不存在错误，属于正常情况
    });
}

// 切换标签页时通知侧边栏
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab) notifyActiveUrl(tab.id, tab.url);
  } catch {
    // 忽略已关闭的标签页
  }
});

// GitHub 为 SPA（Turbo 无刷新跳转），同时监听 URL 变更和加载完成
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab || !tab.active) return;
  if (changeInfo.url) {
    notifyActiveUrl(tabId, changeInfo.url);
  } else if (changeInfo.status === "complete" && tab.url) {
    notifyActiveUrl(tabId, tab.url);
  }
});

// 切换浏览器窗口焦点时同步
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab) notifyActiveUrl(tab.id, tab.url);
  } catch {
    // 忽略
  }
});

// 侧边栏初始化或切换页面时主动请求当前活动标签页
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "GET_ACTIVE_TAB") {
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then((tabs) => {
        const tab = tabs && tabs[0];
        sendResponse({ ok: true, tabId: tab ? tab.id : null, url: tab ? tab.url || "" : "" });
      })
      .catch(() => sendResponse({ ok: false, tabId: null, url: "" }));
    return true; // 保持异步消息通道
  }

  if (msg.type === "OPEN_OR_NAVIGATE" && msg.url) {
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then((tabs) => {
        const tab = tabs && tabs[0];
        if (tab && !msg.newTab) {
          return chrome.tabs.update(tab.id, { url: msg.url });
        }
        return chrome.tabs.create({ url: msg.url });
      })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});
