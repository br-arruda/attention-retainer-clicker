const PAUSE_MS = 60 * 60 * 1000;
const RUNNER_FILES = ['src/lib/core.js', 'src/runner.js'];

const $ = (sel) => document.querySelector(sel);
const { sitePattern, urlMatches, isValidPattern, defaultMatching, loadState: getState } = globalThis.ARC;
const params = new URLSearchParams(location.search);
const isFullView = params.get('view') === 'full';

let currentTab = null;

const parseRepeat = (value) => (value === 'global' || value === 'once' ? value : Number(value));

function repeatLabel(select, value) {
  return [...select.options].find((o) => o.value === String(value))?.textContent ?? String(value);
}

async function patchSettings(patch) {
  const { settings } = await getState();
  await chrome.storage.local.set({ settings: { ...settings, ...patch } });
}

const clampDelay = (value) => Math.min(30, Math.max(0, Number(value) || 0));

const MATCHING_LABELS = { exact: 'text and attributes', text: 'text only' };

async function activeTab() {
  // Opened as a regular page (full view, tests), the popup is itself the active tab.
  const tabParam = params.get('tab');
  if (tabParam) return chrome.tabs.get(Number(tabParam));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// The full view outlives the action, so it hands focus back to the page instead of closing.
async function backToPage() {
  if (!isFullView) {
    window.close();
    return;
  }
  await chrome.tabs.update(currentTab.id, { active: true });
  await chrome.windows.update(currentTab.windowId, { focused: true });
}

function openFullView() {
  const url = chrome.runtime.getURL(`src/popup/popup.html?view=full&tab=${currentTab.id}`);
  chrome.tabs.create({ url, index: currentTab.index + 1, windowId: currentTab.windowId });
  window.close();
}

const pageAddress = (href) => {
  const u = new URL(href);
  return `${u.origin}${u.pathname}`;
};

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
  await backToPage();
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
  $('#matching').value = settings.matching;
  $('#delay').value = String(settings.delay);
  $('#full-view').hidden = isFullView || !tab;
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
  const runNowBtn = $('#run-now');
  runNowBtn.disabled = !isWebPage(here);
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
    const siteDefault = defaultMatching(settings, rule.origin || rule.urlPattern);
    li.querySelector('[data-default-matching-label]').textContent = `default (${MATCHING_LABELS[siteDefault]})`;
    for (const input of li.querySelectorAll('[data-field]')) {
      const field = input.dataset.field;
      if (input.type === 'checkbox') input.checked = Boolean(rule[field]);
      else if (field === 'repeat') input.value = String(rule.repeat ?? 'global');
      else if (field === 'matching') input.value = rule.matching ?? 'default';
      else input.value = rule[field] ?? '';
      input.addEventListener('change', () => {
        let value = input.type === 'checkbox' ? input.checked : input.value;
        if (input.type === 'number') value = clampDelay(value);
        if (field === 'repeat') value = parseRepeat(value);
        if (field === 'urlPattern' && !isValidPattern(value)) {
          input.classList.add('invalid');
          input.title = 'Invalid pattern, not saved';
          return;
        }
        // A new pattern or matching may stop the overlap, so the next real collision decides again.
        const clearDuplicate = field === 'urlPattern' || field === 'matching' ? { duplicateOf: null } : {};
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
  liveStatus = tab && onThisPage.length ? { tabId: tab.id, entries: onThisPage } : null;
  if (liveStatus) diagnose(liveStatus.tabId, liveStatus.entries);
}

let liveStatus = null;
const STATUS_REFRESH_MS = 1000;

const STATUS_RANK = ['found', 'ambiguous', 'missing'];

// Each frame runs its own runner, so a rule's state is the best one any frame reports.
async function inspectTab(tabId) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => globalThis.ARC?.inspectRules?.() ?? null,
    });
    const reports = frames.map((f) => f.result).filter(Boolean);
    if (reports.length) {
      const byId = new Map();
      for (const state of reports.flat()) {
        const known = byId.get(state.id);
        if (!known || STATUS_RANK.indexOf(state.status) < STATUS_RANK.indexOf(known.status)) byId.set(state.id, state);
      }
      return byId;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

function hasAlreadyRun(state) {
  return state.status === 'found' && (state.alreadyClicked || state.usedOncePerPage || state.waitMs > 0);
}

function describeState(state) {
  if (!state) return ['problem', 'Not running in this tab. Press "Run rules now".'];
  if (state.status === 'ambiguous') return ['problem', 'On this page: more than one matching button, so I will not click. Teach it again.'];
  if (state.status === 'missing' && state.miss) return ['problem', missText(state.miss)];
  if (state.status === 'missing') return ['', 'On this page: button not showing right now. I keep watching while the tab is open.'];
  if (state.alreadyClicked) return ['', 'On this page: already clicked, waiting for the button to leave.'];
  if (state.usedOncePerPage) return ['', 'On this page: already clicked once on this page load.'];
  if (state.waitMs > 0) return ['', `On this page: button found, can click again in ${Math.ceil(state.waitMs / 1000)} s.`];
  return ['found', 'On this page: button found.'];
}

function missText({ attr, found, expected, relaxable }) {
  const seen = `On this page: a button with the same text has ${attr}="${found}", the rule expects "${expected}".`;
  return relaxable ? `${seen} Set Match to "text only" to accept it.` : `${seen} It does something else, so I leave it alone.`;
}

function waitReason(state) {
  if (state.alreadyClicked) return 'already clicked, waiting for the button to leave';
  if (state.usedOncePerPage) return 'already clicked once on this page load';
  return `can run again in ${Math.ceil(state.waitMs / 1000)} s`;
}

async function diagnose(tabId, entries) {
  let states;
  try {
    states = await inspectTab(tabId);
  } catch {
    return;
  }
  for (const { rule, li } of entries) {
    const [kind, text] = describeState(states?.get(rule.id));
    const el = li.querySelector('.status');
    el.className = `status ${kind}`;
    el.textContent = text;
    el.hidden = false;
  }
}

function showRunHint(text) {
  const hint = $('#run-hint');
  hint.textContent = text;
  hint.hidden = false;
}

async function forceRun(tabId, ruleIds) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (ids) => globalThis.ARC?.forceRun?.(ids),
    args: [ruleIds],
  });
  await backToPage();
}

function askToRunAgain(tabId, recent, ruleIds) {
  const list = $('#run-recent');
  list.replaceChildren(
    ...recent.map((state) => {
      const li = document.createElement('li');
      li.textContent = `"${state.name}" (${waitReason(state)})`;
      return li;
    }),
  );
  $('#run-again').onclick = () => forceRun(tabId, ruleIds);
  $('#run-cancel').onclick = () => {
    $('#run-confirm').hidden = true;
  };
  $('#run-confirm').hidden = false;
}

async function runNow() {
  const tab = currentTab;
  $('#run-hint').hidden = true;
  const { pausedUntil, rules } = await getState();
  if (Date.now() < pausedUntil) {
    showRunHint('Paused. Resume first, then run again.');
    return;
  }
  if (!rules.some((r) => r.enabled && urlMatches(r.urlPattern, tab.url))) {
    showRunHint(`No enabled rule matches ${pageAddress(tab.url)}`);
    return;
  }
  let states;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: RUNNER_FILES });
    states = await inspectTab(tab.id);
  } catch {
    showRunHint('No access to this site. Use "Grant access" on its rule.');
    return;
  }
  if (!states?.size) {
    showRunHint('No rule matches this page.');
    return;
  }
  const ruleIds = [...states.keys()];
  const recent = [...states.values()].filter(hasAlreadyRun);
  if (recent.length) askToRunAgain(tab.id, recent, ruleIds);
  else await forceRun(tab.id, ruleIds);
}

async function setDefaultDelay(value) {
  const delay = clampDelay(value);
  await patchSettings({ delay });
  const { rules } = await getState();
  const others = rules.filter((r) => r.delaySeconds !== delay);
  const panel = $('#delay-apply');
  panel.hidden = others.length === 0;
  if (panel.hidden) return;
  const noun = others.length === 1 ? 'rule uses' : 'rules use';
  $('#delay-apply-text').textContent = `New rules will wait ${delay} s. ${others.length} saved ${noun} another time. Update them too?`;
  $('#delay-apply-all').onclick = async () => {
    panel.hidden = true;
    const latest = (await getState()).rules;
    await chrome.storage.local.set({ rules: latest.map((r) => ({ ...r, delaySeconds: delay })) });
  };
  $('#delay-apply-keep').onclick = () => {
    panel.hidden = true;
  };
}

setInterval(() => {
  if (liveStatus) diagnose(liveStatus.tabId, liveStatus.entries);
}, STATUS_REFRESH_MS);

$('#teach').addEventListener('click', teach);
$('#run-now').addEventListener('click', runNow);
$('#pause').addEventListener('click', setPause);
$('#repeat').addEventListener('change', (e) => patchSettings({ repeat: parseRepeat(e.target.value) }));
$('#delay').addEventListener('change', (e) => setDefaultDelay(e.target.value));
$('#matching').addEventListener('change', (e) => patchSettings({ matching: e.target.value }));
$('#full-view').addEventListener('click', openFullView);
if (isFullView) {
  document.body.classList.add('full');
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (tabId === currentTab?.id && change.url) render();
  });
}
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') render();
});
render();
