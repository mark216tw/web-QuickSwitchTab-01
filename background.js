const STORAGE_KEY = "mruByWindow";
const MAX_MRU = 20;

let mruByWindow = {};
let loaded = false;
let loadPromise = null;
let writeChain = Promise.resolve();
let isSwitching = false;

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

async function seedActiveTabs() {
  await ensureLoaded();
  try {
    const activeTabs = await chrome.tabs.query({ active: true });
    let changed = false;
    for (const tab of activeTabs) {
      if (tab.id == null || tab.windowId == null) continue;
      const list = mruByWindow[tab.windowId];
      if (!list || list.length === 0) {
        mruByWindow[tab.windowId] = [tab.id];
        changed = true;
      }
    }
    if (changed) {
      persist();
    }
  } catch (error) {
    // Ignore errors if windows or tabs cannot be queried during startup.
  }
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

async function removeTabs(windowId, tabIds) {
  if (tabIds.length === 0) return;
  await ensureLoaded();
  const list = mruByWindow[windowId];
  if (!list || list.length === 0) return;
  const toRemove = new Set(tabIds);
  const next = list.filter((id) => !toRemove.has(id));
  if (next.length === list.length) return;
  mruByWindow[windowId] = next;
  persist();
}

async function removeTab(windowId, tabId) {
  await removeTabs(windowId, [tabId]);
}

async function removeWindow(windowId) {
  await ensureLoaded();
  if (windowId in mruByWindow) {
    delete mruByWindow[windowId];
    persist();
  }
}

async function replaceTab(addedTabId, removedTabId) {
  await ensureLoaded();
  let changed = false;
  for (const windowId of Object.keys(mruByWindow)) {
    const list = mruByWindow[windowId];
    const index = list.indexOf(removedTabId);
    if (index === -1) continue;
    const next = list.filter((id) => id !== addedTabId);
    const targetIndex = next.indexOf(removedTabId);
    if (targetIndex !== -1) {
      next[targetIndex] = addedTabId;
    }
    mruByWindow[windowId] = next;
    changed = true;
  }
  if (changed) {
    persist();
  }
}

async function isTabInWindow(tabId, windowId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.windowId === windowId;
  } catch (error) {
    return false;
  }
}

async function findFallbackTabId(windowId, currentTabId) {
  try {
    const tabs = await chrome.tabs.query({ windowId });
    const candidates = tabs.filter(
      (tab) => tab.id != null && tab.id !== currentTabId && typeof tab.lastAccessed === "number"
    );
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.lastAccessed - a.lastAccessed);
    return candidates[0].id;
  } catch (error) {
    return null;
  }
}

async function activateTab(windowId, tabId) {
  await chrome.tabs.update(tabId, { active: true });
  try {
    await chrome.windows.update(windowId, { focused: true });
  } catch (error) {
    // The window may have been closed between the lookup and the update.
  }
}

async function switchToPreviousTab() {
  if (isSwitching) return;
  isSwitching = true;

  try {
    await ensureLoaded();

    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const current = tabs[0];
    if (!current || current.id == null) return;

    const windowId = current.windowId;
    const currentList = getWindowList(windowId);
    if (!currentList.includes(current.id)) {
      await updateMru(windowId, current.id);
    }

    const candidates = getWindowList(windowId).filter((id) => id !== current.id);
    const staleIds = [];
    let targetId = null;

    for (const candidateId of candidates) {
      if (await isTabInWindow(candidateId, windowId)) {
        targetId = candidateId;
        break;
      }
      staleIds.push(candidateId);
    }

    if (staleIds.length > 0) {
      await removeTabs(windowId, staleIds);
    }

    if (targetId == null) {
      targetId = await findFallbackTabId(windowId, current.id);
    }

    if (targetId != null) {
      await activateTab(windowId, targetId);
    }
  } finally {
    isSwitching = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  seedActiveTabs();
});

chrome.runtime.onStartup.addListener(() => {
  seedActiveTabs();
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  updateMru(windowId, tabId);
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  if (removeInfo.isWindowClosing) {
    removeWindow(removeInfo.windowId);
    return;
  }
  removeTab(removeInfo.windowId, tabId);
});

chrome.windows.onRemoved.addListener((windowId) => {
  removeWindow(windowId);
});

chrome.tabs.onAttached.addListener(async (tabId, attachInfo) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active) {
      updateMru(attachInfo.newWindowId, tabId);
    }
  } catch (error) {
    // The tab may have been closed before we could inspect it.
  }
});

chrome.tabs.onDetached.addListener((tabId, detachInfo) => {
  removeTab(detachInfo.oldWindowId, tabId);
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  replaceTab(addedTabId, removedTabId);
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "switch-recent-tab") {
    switchToPreviousTab().catch(() => {});
  }
});
