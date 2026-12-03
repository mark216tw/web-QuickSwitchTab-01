const STORAGE_KEY = "mruByWindow";
const MAX_MRU = 20;

let mruByWindow = {};
let loaded = false;
let loadPromise = null;
let writeChain = Promise.resolve();

async function ensureLoaded() {
  if (loaded) return;
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const result = await chrome.storage.session.get(STORAGE_KEY);
        mruByWindow = result[STORAGE_KEY] || {};
      } catch (error) {
        mruByWindow = {};
      }
      loaded = true;
    })();
  }
  await loadPromise;
}

function persist() {
  const snapshot = mruByWindow;
  writeChain = writeChain
    .then(() => chrome.storage.session.set({ [STORAGE_KEY]: snapshot }))
    .catch(() => {});
  return writeChain;
}

function getWindowList(windowId) {
  return mruByWindow[windowId] ? mruByWindow[windowId].slice() : [];
}

async function updateMru(windowId, tabId) {
  await ensureLoaded();
  const list = getWindowList(windowId).filter((id) => id !== tabId);
  list.unshift(tabId);
  if (list.length > MAX_MRU) {
    list.length = MAX_MRU;
  }
  mruByWindow[windowId] = list;
  persist();
}

async function removeTab(windowId, tabId) {
  await ensureLoaded();
  const list = mruByWindow[windowId];
  if (!list || !list.includes(tabId)) return;
  mruByWindow[windowId] = list.filter((id) => id !== tabId);
  persist();
}

async function removeWindow(windowId) {
  await ensureLoaded();
  if (windowId in mruByWindow) {
    delete mruByWindow[windowId];
    persist();
  }
}

async function tabExists(tabId) {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch (error) {
    return false;
  }
}

async function switchToPreviousTab() {
  await ensureLoaded();

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const current = tabs[0];
  if (!current) return;

  const windowId = current.windowId;
  const candidates = getWindowList(windowId).filter((id) => id !== current.id);

  for (const candidateId of candidates) {
    if (await tabExists(candidateId)) {
      await chrome.tabs.update(candidateId, { active: true });
      try {
        await chrome.windows.update(windowId, { focused: true });
      } catch (error) {
        // The window may have been closed between the lookup and the update.
      }
      return;
    }
    await removeTab(windowId, candidateId);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureLoaded();
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  updateMru(windowId, tabId);
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  removeTab(removeInfo.windowId, tabId);
  if (removeInfo.isWindowClosing) {
    removeWindow(removeInfo.windowId);
  }
});

chrome.windows.onRemoved.addListener((windowId) => {
  removeWindow(windowId);
});

chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
  updateMru(attachInfo.newWindowId, tabId);
});

chrome.tabs.onDetached.addListener((tabId, detachInfo) => {
  removeTab(detachInfo.oldWindowId, tabId);
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "switch-recent-tab") {
    switchToPreviousTab().catch(() => {});
  }
});
