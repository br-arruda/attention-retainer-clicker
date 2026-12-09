const PAUSE_MS = 60 * 60 * 1000;

const $ = (sel) => document.querySelector(sel);

// Host permission pattern for a page. Match patterns ignore ports, so we drop them.
function sitePattern(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}

async function getState() {
  const { rules = [], pausedUntil = 0 } = await chrome.storage.local.get(['rules', 'pausedUntil']);
  return { rules, pausedUntil };
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isWebPage(url) {
  return /^https?:\/\//.test(url || '');
}

async function teach() {
  const tab = await activeTab();
  if (!tab || !isWebPage(tab.url)) return;
  const origin = sitePattern(tab.url);

  // Ask for this one site only. Must be the first await so it keeps the user gesture.
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) {
    $('#teach-hint').textContent = 'Without access to this site I cannot click anything here.';
    return;
  }
  await chrome.runtime.sendMessage({ type: 'sync' });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['src/lib/core.js', 'src/teach.js'],
  });
  window.close();
}

async function setPause() {
  const { pausedUntil } = await getState();
  const next = Date.now() < pausedUntil ? 0 : Date.now() + PAUSE_MS;
  await chrome.storage.local.set({ pausedUntil: next });
}

async function patchRule(id, patch) {
  const { rules } = await getState();
  await chrome.storage.local.set({ rules: rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
}

async function deleteRule(rule) {
  const { rules } = await getState();
  const rest = rules.filter((r) => r.id !== rule.id);
  await chrome.storage.local.set({ rules: rest });
  // Least privilege: drop site access when no rule needs it anymore.
  if (rule.origin && !rest.some((r) => r.origin === rule.origin)) {
    await chrome.permissions.remove({ origins: [rule.origin] }).catch(() => {});
  }
}

function formatStats(rule) {
  const count = rule.fireCount || 0;
  if (!count) return 'never fired';
  const when = new Date(rule.lastFiredAt).toLocaleString();
  return `fired ${count}× · last ${when}`;
}

async function render() {
  const [{ rules, pausedUntil }, tab] = await Promise.all([getState(), activeTab()]);
  const here = tab?.url || '';

  const paused = Date.now() < pausedUntil;
  $('#pause').textContent = paused
    ? `Paused until ${new Date(pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · Resume`
    : 'Pause 1h';

  const teachBtn = $('#teach');
  teachBtn.disabled = !isWebPage(here);
  if (!isWebPage(here)) $('#teach-hint').textContent = 'Open a regular web page to teach a click.';

  const matchesHere = (r) => {
    try {
      const body = r.urlPattern
        .split('*')
        .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      return new RegExp(`^${body}$`).test(here.split('#')[0]);
    } catch {
      return false;
    }
  };
  const sorted = [...rules].sort((a, b) => Number(matchesHere(b)) - Number(matchesHere(a)) || b.createdAt - a.createdAt);

  const list = $('#rules');
  list.replaceChildren();
  $('#empty').hidden = rules.length > 0;

  const tpl = $('#rule-tpl');
  for (const rule of sorted) {
    const li = tpl.content.firstElementChild.cloneNode(true);
    if (matchesHere(rule)) li.classList.add('here');

    for (const input of li.querySelectorAll('[data-field]')) {
      const field = input.dataset.field;
      if (input.type === 'checkbox') input.checked = Boolean(rule[field]);
      else input.value = rule[field] ?? '';
      input.addEventListener('change', () => {
        let value = input.type === 'checkbox' ? input.checked : input.value;
        if (input.type === 'number') value = Math.min(30, Math.max(0, Number(value) || 0));
        patchRule(rule.id, { [field]: value });
      });
    }
    li.querySelector('.stats').textContent = formatStats(rule);
    li.querySelector('[data-action="delete"]').addEventListener('click', () => deleteRule(rule));

    if (rule.origin) {
      const grant = li.querySelector('[data-action="grant"]');
      chrome.permissions.contains({ origins: [rule.origin] }).then((ok) => {
        grant.hidden = ok;
      });
      grant.addEventListener('click', () => chrome.permissions.request({ origins: [rule.origin] }).then(render));
    }
    list.appendChild(li);
  }
}

$('#teach').addEventListener('click', teach);
$('#pause').addEventListener('click', setPause);
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') render();
});
render();
