// Runner: on pages you granted access to, wait for a learned button and click it
// after a visible, cancelable countdown.
(() => {
  const ARC = globalThis.ARC;
  if (!ARC || ARC.runnerStarted) return;
  ARC.runnerStarted = true;

  const LOOP_LIMIT = 3;
  const LOOP_WINDOW_MS = 60_000;

  let rules = [];
  let pausedUntil = 0;
  let busy = false;
  let scheduled = false;
  const firstSeen = new Map();

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Loop guard: if a rule keeps firing on the same site, something is off. Stop and say so.
  function recentFires(id) {
    try {
      const list = JSON.parse(sessionStorage.getItem(`arc:${id}`) || '[]');
      return list.filter((t) => Date.now() - t < LOOP_WINDOW_MS);
    } catch {
      return [];
    }
  }

  function recordFire(id) {
    try {
      const list = recentFires(id);
      list.push(Date.now());
      sessionStorage.setItem(`arc:${id}`, JSON.stringify(list));
    } catch {
      /* storage blocked: the guard is best effort */
    }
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
    const ok = await ARC.ui.countdown({ label, dest: destinationOf(el), seconds: rule.delaySeconds ?? 2 });
    if (!ok || ARC.teaching || Date.now() < pausedUntil) return;

    let target = el;
    if (!ARC.isVisible(target)) {
      const again = ARC.findTarget(rule.target);
      if (again.status !== 'found') {
        ARC.ui.toast(`"${label}" disappeared, nothing clicked`);
        return;
      }
      target = again.el;
    }

    recordFire(rule.id);
    ARC.ui.toast(`Clicked "${label}"`);
    // Clicking may navigate away, so give the stats write a moment first.
    await Promise.race([
      ARC.updateRule(rule.id, { lastFiredAt: Date.now(), fireCount: (rule.fireCount || 0) + 1 }),
      sleep(300),
    ]).catch(() => {});
    target.click();
  }

  async function tick() {
    scheduled = false;
    if (busy || ARC.teaching || Date.now() < pausedUntil) return;
    const href = location.href.split('#')[0];

    for (const rule of rules) {
      if (!rule.enabled || !ARC.urlMatches(rule.urlPattern, href)) continue;
      const key = `${href}|${rule.id}`;
      if (ARC.doneKeys.has(key)) continue;
      if (!firstSeen.has(key)) firstSeen.set(key, Date.now());
      if (Date.now() - firstSeen.get(key) > (rule.waitSeconds ?? 60) * 1000) {
        ARC.doneKeys.add(key);
        continue;
      }

      const result = ARC.findTarget(rule.target);
      if (result.status !== 'found') continue;
      ARC.doneKeys.add(key);

      if (ARC.isDenied(result.el)) continue;
      if (recentFires(rule.id).length >= LOOP_LIMIT) {
        ARC.ui.toast(`Skipped "${rule.name}": it already fired ${LOOP_LIMIT} times in the last minute`, 5000);
        continue;
      }

      busy = true;
      try {
        await fire(rule, result.el);
      } finally {
        busy = false;
      }
      return;
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(tick, 150);
  }

  async function start() {
    ({ rules, pausedUntil } = await ARC.loadState());
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.rules) rules = changes.rules.newValue || [];
      if (changes.pausedUntil) pausedUntil = changes.pausedUntil.newValue || 0;
      schedule();
    });

    // Slow pages and single-page apps: re-check when the DOM changes, plus a slow heartbeat.
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-hidden'],
    });
    setInterval(schedule, 1000);
    schedule();
  }

  start();
})();
