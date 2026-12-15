(() => {
  const ARC = globalThis.ARC;
  if (!ARC || ARC.runnerStarted) return;
  ARC.runnerStarted = true;

  const LOOP_LIMIT = 3;
  const LOOP_WINDOW_MS = 60_000;
  const SAFETY_POLL_MS = 2000;
  const FORCE_WINDOW_MS = 15_000;

  let rules = [];
  let pausedUntil = 0;
  let settings = { ...ARC.DEFAULT_SETTINGS };
  let busy = false;
  let scheduled = false;
  let observer = null;
  let safetyPoll = null;
  let wakeTimer = null;
  let wakeTime = Infinity;
  const listeners = new AbortController();
  const firedOnThisPageLoad = new Set();
  const forcedUntil = new Map();

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function firesInSession(id) {
    try {
      return JSON.parse(sessionStorage.getItem(`arc:${id}`) || '[]');
    } catch {
      return [];
    }
  }

  function recentFires(id) {
    return firesInSession(id).filter((t) => Date.now() - t < LOOP_WINDOW_MS);
  }

  function recordFire(id) {
    try {
      const list = [...recentFires(id), Date.now()];
      sessionStorage.setItem(`arc:${id}`, JSON.stringify(list));
    } catch {
      /* sessionStorage can be blocked by site policy, the loop guard is best effort */
    }
  }

  // The stored timestamp can lose the race against a navigating click, the session copy cannot.
  function lastFiredAt(rule) {
    return Math.max(rule.lastFiredAt || 0, ...firesInSession(rule.id));
  }

  function nextAllowedAt(rule) {
    const repeat = ARC.repeatFor(rule, settings);
    if (repeat === 'once') return firedOnThisPageLoad.has(rule.id) ? Infinity : 0;
    return lastFiredAt(rule) + Number(repeat) * 1000;
  }

  function wakeAt(time) {
    if (!Number.isFinite(time) || time >= wakeTime) return;
    clearTimeout(wakeTimer);
    wakeTime = time;
    wakeTimer = setTimeout(() => {
      wakeTime = Infinity;
      schedule();
    }, Math.max(0, time - Date.now()));
  }

  function destinationOf(el) {
    if (el.tagName !== 'A' || !el.href) return '';
    try {
      return new URL(el.href).host;
    } catch {
      return '';
    }
  }

  async function fire(rule, el) {
    const label = rule.name || ARC.describe(rule.target);
    const ok = await ARC.ui.countdown({ label, dest: destinationOf(el), seconds: rule.delaySeconds ?? settings.delay });
    if (!ok || ARC.teaching || Date.now() < pausedUntil || !ARC.hasExtensionContext()) return;

    let target = el;
    if (!ARC.isVisible(target)) {
      const again = ARC.findTarget(rule.target, matchingOf(rule));
      if (again.status !== 'found') {
        ARC.ui.toast(`"${label}" disappeared, nothing clicked`);
        return;
      }
      target = again.el;
    }

    recordFire(rule.id);
    firedOnThisPageLoad.add(rule.id);
    ARC.ui.toast(`Clicked "${label}"`);
    // Clicking may navigate away, so the stats write goes first.
    await Promise.race([
      ARC.updateRule(rule.id, { lastFiredAt: Date.now(), fireCount: (rule.fireCount || 0) + 1 }),
      sleep(300),
    ]).catch(() => {});
    target.click();
  }

  function stop() {
    observer?.disconnect();
    listeners.abort();
    clearInterval(safetyPoll);
    clearTimeout(wakeTimer);
  }

  async function tick() {
    scheduled = false;
    if (!ARC.hasExtensionContext()) {
      stop();
      return;
    }
    if (busy || ARC.teaching) return;
    if (Date.now() < pausedUntil) {
      wakeAt(pausedUntil);
      return;
    }
    const href = currentHref();
    const ruleByElement = new Map();
    let next = null;

    for (const rule of rulesForThisPage()) {
      const key = `${href}|${rule.id}`;
      const result = ARC.findTarget(rule.target, matchingOf(rule));

      // Re-arm only when the button leaves, so one that stays on screen is never clicked twice.
      if (result.status !== 'found') {
        ARC.clickedWhileVisible.delete(key);
        continue;
      }
      const owner = ruleByElement.get(result.el);
      if (owner) {
        markDuplicate(rule, owner);
        continue;
      }
      ruleByElement.set(result.el, rule);

      if (next || ARC.isDenied(result.el)) continue;
      if (isForced(rule)) {
        next = { rule, el: result.el, key };
        continue;
      }
      if (ARC.clickedWhileVisible.has(key)) continue;
      const allowedAt = nextAllowedAt(rule);
      if (Date.now() < allowedAt) {
        wakeAt(allowedAt);
        continue;
      }
      if (recentFires(rule.id).length >= LOOP_LIMIT) {
        ARC.clickedWhileVisible.add(key);
        ARC.ui.toast(`Skipped "${rule.name}": it already fired ${LOOP_LIMIT} times in the last minute`, 5000);
        continue;
      }
      next = { rule, el: result.el, key };
    }

    if (!next) return;
    ARC.clickedWhileVisible.add(next.key);
    forcedUntil.delete(next.rule.id);
    busy = true;
    try {
      await fire(next.rule, next.el);
    } finally {
      busy = false;
      schedule();
    }
  }

  const currentHref = () => location.href.split('#')[0];

  function rulesForThisPage() {
    const href = currentHref();
    return rules.filter((rule) => rule.enabled && ARC.urlMatches(rule.urlPattern, href));
  }

  const matchingOf = (rule) => ARC.matchingFor(rule, settings, currentHref());

  function isForced(rule) {
    return (forcedUntil.get(rule.id) ?? 0) > Date.now();
  }

  function inspectRules() {
    const href = currentHref();
    return rulesForThisPage().map((rule) => {
      const allowedAt = nextAllowedAt(rule);
      const matching = matchingOf(rule);
      const { status } = ARC.findTarget(rule.target, matching);
      return {
        id: rule.id,
        name: rule.name,
        status,
        miss: status === 'missing' ? ARC.explainMiss(rule.target, matching) : null,
        alreadyClicked: ARC.clickedWhileVisible.has(`${href}|${rule.id}`),
        usedOncePerPage: !Number.isFinite(allowedAt),
        waitMs: Number.isFinite(allowedAt) ? Math.max(0, allowedAt - Date.now()) : 0,
      };
    });
  }

  function forceRun(ruleIds) {
    for (const id of ruleIds) forcedUntil.set(id, Date.now() + FORCE_WINDOW_MS);
    schedule();
  }

  function markDuplicate(rule, owner) {
    if (rule.duplicateOf === owner.id) return;
    rule.duplicateOf = owner.id;
    ARC.updateRule(rule.id, { duplicateOf: owner.id, duplicateSeenAt: Date.now() }).catch(() => {});
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(tick, 150);
  }

  async function start() {
    ({ rules, pausedUntil, settings } = await ARC.loadState());
    ARC.inspectRules = inspectRules;
    ARC.forceRun = forceRun;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.rules) rules = changes.rules.newValue || [];
      if (changes.pausedUntil) pausedUntil = changes.pausedUntil.newValue || 0;
      if (changes.settings) settings = { ...ARC.DEFAULT_SETTINGS, ...changes.settings.newValue };
      schedule();
    });

    observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-hidden'],
    });
    listenForChangesOutsideTheDom();
    schedule();
  }

  // These change what is on screen or which rules apply without any DOM mutation.
  function listenForChangesOutsideTheDom() {
    const opts = { signal: listeners.signal, passive: true };
    window.addEventListener('popstate', schedule, opts);
    window.addEventListener('hashchange', schedule, opts);
    window.addEventListener('focus', schedule, opts);
    document.addEventListener('visibilitychange', schedule, opts);
    document.addEventListener('transitionend', schedule, { ...opts, capture: true });
    document.addEventListener('animationend', schedule, { ...opts, capture: true });
    globalThis.navigation?.addEventListener('currententrychange', schedule, opts);
    // Safety net for what raises no event at all, like a stylesheet rule inserted by script.
    safetyPoll = setInterval(schedule, SAFETY_POLL_MS);
  }

  start();
})();
