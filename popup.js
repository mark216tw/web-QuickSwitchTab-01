const COMMAND_NAME = "switch-recent-tab";

const shortcutEl = document.getElementById("shortcut");
const changeButton = document.getElementById("change");
const statusEl = document.getElementById("status");

function getShortcutsUrl() {
  const isEdge = navigator.userAgent.includes("Edg/");
  return isEdge ? "edge://extensions/shortcuts" : "chrome://extensions/shortcuts";
}

async function loadShortcut() {
  try {
    const commands = await chrome.commands.getAll();
    const command = commands.find((item) => item.name === COMMAND_NAME);
    if (command && command.shortcut) {
      shortcutEl.textContent = command.shortcut;
    } else {
      shortcutEl.textContent = "未設定";
    }
  } catch (error) {
    shortcutEl.textContent = "無法讀取";
  }
}

changeButton.addEventListener("click", async () => {
  const url = getShortcutsUrl();
  try {
    await chrome.tabs.create({ url });
    window.close();
  } catch (error) {
    statusEl.textContent = `無法自動開啟，請手動前往 ${url} 設定。`;
  }
});

loadShortcut();
