const SCRIPT_ID = 'arc-runner';
const RUNNER_FILES = ['src/lib/core.js', 'src/runner.js'];

async function grantedSitePatterns() {
  const { origins = [] } = await chrome.permissions.getAll();
  return origins.filter((o) => /^(https?|\*):\/\//.test(o));
}

async function syncContentScripts() {
  const matches = await grantedSitePatterns();
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  if (!matches.length) return;

  await chrome.scripting.registerContentScripts([
    {
      id: SCRIPT_ID,
      matches,
      js: RUNNER_FILES,
      runAt: 'document_idle',
      allFrames: true,
      persistAcrossSessions: true,
    },
  ]);
}

// Registered scripts only reach pages loaded afterwards, and an extension update orphans the old ones.
async function injectIntoOpenTabs() {
  const matches = await grantedSitePatterns();
  if (!matches.length) return;
  const tabs = await chrome.tabs.query({ url: matches });
  await Promise.all(
    tabs.map((tab) =>
      chrome.scripting
        .executeScript({ target: { tabId: tab.id, allFrames: true }, files: RUNNER_FILES })
        .catch(() => {}),
    ),
  );
}

async function syncAndInject() {
  await syncContentScripts();
  await injectIntoOpenTabs();
}

chrome.runtime.onInstalled.addListener(syncAndInject);
chrome.runtime.onStartup.addListener(syncContentScripts);
chrome.permissions.onAdded.addListener(syncAndInject);
chrome.permissions.onRemoved.addListener(syncContentScripts);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'sync') {
    syncAndInject()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  return false;
});
