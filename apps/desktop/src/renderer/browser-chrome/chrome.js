import '../src/appearance/bootstrap.ts';
/* global window, document */
// 内置浏览器 chrome UI（无框架、无 Node、仅经 contextBridge 调用受控 IPC）
const bridge = window.clipopoBridge;
const tabsEl = document.getElementById('tabs');
const urlEl = document.getElementById('url');
const backBtn = document.getElementById('back');
const fwdBtn = document.getElementById('fwd');
const reloadBtn = document.getElementById('reload');
const newTabBtn = document.getElementById('newtab');

let state = { tabs: [], activeTabId: null };

function activeTab() {
  return state.tabs.find((t) => t.id === state.activeTabId) || null;
}

function render() {
  tabsEl.textContent = '';
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === state.activeTabId ? ' active' : '');
    const title = document.createElement('button');
    title.setAttribute('aria-pressed', String(tab.id === state.activeTabId));
    title.className = 't';
    title.textContent = (tab.loading ? '⏳ ' : '') + (tab.title || tab.url || '新标签页');
    title.title = tab.url;
    const close = document.createElement('button');
    close.setAttribute('aria-label', '关闭 ' + (tab.title || tab.url || '新标签页'));
    close.className = 'x';
    close.textContent = '✕';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      void bridge.browserTabsClose({ tabId: tab.id });
    });
    el.appendChild(title);
    el.appendChild(close);
    el.addEventListener('click', () => {
      void bridge.browserTabsActivate({ tabId: tab.id });
    });
    tabsEl.appendChild(el);
  }
  const tab = activeTab();
  if (tab) {
    if (document.activeElement !== urlEl) {
      urlEl.value = tab.url;
    }
    backBtn.disabled = !tab.canGoBack;
    fwdBtn.disabled = !tab.canGoForward;
  } else {
    urlEl.value = '';
    backBtn.disabled = true;
    fwdBtn.disabled = true;
  }
}

function subscribe() {
  if (!bridge || typeof bridge.onBrowserTabsStatePush !== 'function') {
    return;
  }
  bridge.onBrowserTabsStatePush((next) => {
    state = next;
    render();
  });
  void bridge
    .browserTabsState()
    .then((res) => {
      if (res && res.ok) {
        state = res.value;
        render();
      }
    })
    .catch(() => undefined);
}

function openUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return;
  void bridge.browserTabsOpen({ url: value });
}

urlEl.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    const tab = activeTab();
    const value = urlEl.value.trim();
    if (!value) return;
    if (tab) {
      void bridge.browserTabsNavigate({ tabId: tab.id, url: value });
    } else {
      openUrl(value);
    }
    urlEl.blur();
  }
});
backBtn.addEventListener('click', () => {
  void bridge.browserTabsAction({ action: 'back' });
});
fwdBtn.addEventListener('click', () => {
  void bridge.browserTabsAction({ action: 'forward' });
});
reloadBtn.addEventListener('click', () => {
  const tab = activeTab();
  if (tab && tab.loading) {
    void bridge.browserTabsAction({ action: 'stop' });
  } else {
    void bridge.browserTabsAction({ action: 'reload' });
  }
});
newTabBtn.addEventListener('click', () => {
  urlEl.focus();
});

subscribe();
render();
