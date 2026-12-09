const PAUSE_MS = 60 * 60 * 1000;

const $ = (sel) => document.querySelector(sel);
const { sitePattern, urlMatches, isValidPattern, loadState: getState } = globalThis.ARC;

let currentTab = null;

const parseRepeat = (value) => (value === 'global' || value === 'once' ? value : Number(value));

function repeatLabel(select, value) {
  return [...select.options].find((o) => o.value === String(value))?.textContent ?? String(value);
}

async function setGlobalRepeat(value) {
  const { settings } = await getState();
  await chrome.storage.local.set({ settings: { ...settings, repeat: parseRepeat(value) } });
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isWebPage(url) {
  return /^https?:\/\//.test(url || '');
}

async function teach() {
  const tab = currentTab;
  if (!tab || !isWebPage(tab.url)) return;

  // First await, so the request still counts as a user gesture.
  const granted = await chrome.permissions.request({ origins: [sitePattern(tab.url)] });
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
  await forgetSiteIfUnused(rule.origin, rest);
}

async function forgetSiteIfUnused(origin, remainingRules) {
  if (!origin || remainingRules.some((r) => r.origin === origin)) return;
  await chrome.permissions.remove({ origins: [origin] }).catch(() => {});
}

function showDuplicate(li, rule, rules) {
  const owner = rule.duplicateOf && rules.find((r) => r.id === rule.duplicateOf);
  if (!owner) return;
  li.classList.add('duplicate');
  const note = li.querySelector('.duplicate-note');
  const seen = new Date(rule.duplicateSeenAt).toLocaleString();
  note.querySelector('span').textContent = `Duplicate: same button as "${owner.name}" · seen ${seen}`;
  note.querySelector('button').addEventListener('click', () => deleteRule(rule));
  note.hidden = false;
}

function formatStats(rule) {
  const count = rule.fireCount || 0;
  if (!count) return 'never fired';
  const when = new Date(rule.lastFiredAt).toLocaleString();
  return `fired ${count}× · last ${when}`;
}

async function render() {
  const [{ rules, pausedUntil, settings }, tab] = await Promise.all([getState(), activeTab()]);
  const globalRepeat = $('#repeat');
  globalRepeat.value = String(settings.repeat);
  currentTab = tab;
  const here = tab?.url || '';

  const paused = Date.now() < pausedUntil;
  $('#pause').textContent = paused
    ? `Paused until ${new Date(pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · Resume`
    : 'Pause 1h';

  const teachBtn = $('#teach');
  teachBtn.disabled = !isWebPage(here);
  if (!isWebPage(here)) $('#teach-hint').textContent = 'Open a regular web page to teach a click.';

  const matchesHere = (r) => urlMatches(r.urlPattern, here);
  const sorted = [...rules].sort((a, b) => Number(matchesHere(b)) - Number(matchesHere(a)) || b.createdAt - a.createdAt);

  const list = $('#rules');
  list.replaceChildren();
  $('#empty').hidden = rules.length > 0;

  const tpl = $('#rule-tpl');
  const onThisPage = [];
  for (const rule of sorted) {
    const li = tpl.content.firstElementChild.cloneNode(true);
    if (matchesHere(rule)) {
      li.classList.add('here');
      onThisPage.push({ rule, li });
    }

    li.querySelector('[data-global-label]').textContent = `global (${repeatLabel(globalRepeat, settings.repeat)})`;
    for (const input of li.querySelectorAll('[data-field]')) {
      const field = input.dataset.field;
      if (input.type === 'checkbox') input.checked = Boolean(rule[field]);
      else if (field === 'repeat') input.value = String(rule.repeat ?? 'global');
      else input.value = rule[field] ?? '';
      input.addEventListener('change', () => {
        let value = input.type === 'checkbox' ? input.checked : input.value;
        if (input.type === 'number') value = Math.min(30, Math.max(0, Number(value) || 0));
        if (field === 'repeat') value = parseRepeat(value);
        if (field === 'urlPattern' && !isValidPattern(value)) {
          input.classList.add('invalid');
          input.title = 'Invalid pattern, not saved';
          return;
        }
        // A new pattern may stop the overlap, so the next real collision decides again.
        const clearDuplicate = field === 'urlPattern' ? { duplicateOf: null } : {};
        patchRule(rule.id, { [field]: value, ...clearDuplicate });
      });
    }
    li.querySelector('.stats').textContent = formatStats(rule);
    li.querySelector('[data-action="delete"]').addEventListener('click', () => deleteRule(rule));
    showDuplicate(li, rule, rules);

    if (rule.origin) {
      const grant = li.querySelector('[data-action="grant"]');
      chrome.permissions.contains({ origins: [rule.origin] }).then((ok) => {
        grant.hidden = ok;
      });
      grant.addEventListener('click', () => chrome.permissions.request({ origins: [rule.origin] }).then(render));
    }
    list.appendChild(li);
  }
  if (tab && onThisPage.length) diagnose(tab.id, onThisPage);
}

const STATUS_TEXT = {
  found: ['found', 'On this page: button found'],
  ambiguous: ['problem', 'On this page: more than one matching button, so I will not click. Teach it again.'],
  missing: ['', 'On this page: button not showing right now. I keep watching while the tab is open.'],
  'no-runner': ['problem', 'Not running in this tab yet. Reload the page.'],
};

async function diagnose(tabId, entries) {
  let frames;
  try {
    frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (fps) => fps.map((fp) => (globalThis.ARC ? globalThis.ARC.findTarget(fp).status : 'no-runner')),
      args: [entries.map((e) => e.rule.target)],
    });
  } catch {
    return;
  }
  const rank = ['found', 'ambiguous', 'missing', 'no-runner'];
  entries.forEach(({ li }, i) => {
    const statuses = frames.map((f) => f.result?.[i]).filter(Boolean);
    const best = rank.find((s) => statuses.includes(s));
    if (!best) return;
    const [kind, text] = STATUS_TEXT[best];
    const el = li.querySelector('.status');
    el.className = `status ${kind}`;
    el.textContent = text;
    el.hidden = false;
  });
}

$('#teach').addEventListener('click', teach);
$('#pause').addEventListener('click', setPause);
$('#repeat').addEventListener('change', (e) => setGlobalRepeat(e.target.value));
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') render();
});
render();
