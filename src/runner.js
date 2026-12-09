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

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
      /* sessionStorage can be blocked by site policy, the loop guard is best effort */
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
    // Clicking may navigate away, so the stats write goes first.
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
      const result = ARC.findTarget(rule.target);

      // Re-arm only when the button leaves, so one that stays on screen is never clicked twice.
      if (result.status !== 'found') {
        ARC.clickedWhileVisible.delete(key);
        continue;
      }
      if (ARC.clickedWhileVisible.has(key)) continue;
      ARC.clickedWhileVisible.add(key);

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

    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-hidden'],
    });
    // Single-page apps can change the URL without touching the DOM.
    setInterval(schedule, 1000);
    schedule();
  }

  start();
})();
