(() => {
  const ARC = globalThis.ARC;
  if (!ARC || ARC.teaching) return;
  ARC.teaching = true;

  const banner = ARC.ui.banner('Click the button you want me to remember · Esc cancels');
  const highlight = ARC.ui.highlightBox();
  const isOurs = (e) => e.composedPath().some((n) => n.id === 'arc-host');

  const swallow = (e) => {
    if (isOurs(e) || !ARC.clickableAncestor(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  function onMove(e) {
    if (isOurs(e)) return;
    highlight.show(ARC.clickableAncestor(e.target));
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    stop();
    ARC.ui.toast('Teaching cancelled');
  }

  async function onClick(e) {
    if (isOurs(e)) return;
    const el = ARC.clickableAncestor(e.target);
    if (!el) return;
    e.preventDefault();
    e.stopImmediatePropagation();

    if (ARC.isDenied(el)) {
      ARC.ui.toast(
        "I won't auto-click this one: it looks destructive, financial or part of a password form. Pick another button or press Esc.",
        5000,
      );
      return;
    }

    stop();
    const target = ARC.fingerprint(el);
    const { settings } = await ARC.loadState();
    const rule = {
      id: crypto.randomUUID(),
      name: ARC.describe(target, document.title),
      origin: ARC.sitePattern(location.href),
      urlPattern: ARC.defaultPattern(location),
      target,
      delaySeconds: settings.delay,
      enabled: true,
      createdAt: Date.now(),
      fireCount: 0,
    };
    // You are already clicking it, so the runner must not click it again.
    ARC.clickedWhileVisible.add(`${location.href.split('#')[0]}|${rule.id}`);
    await ARC.saveRule(rule);
    ARC.ui.toast(`Learned "${rule.name}". Next time I'll click it after ${rule.delaySeconds}s.`);
    setTimeout(() => el.click(), 800);
  }

  const listeners = [
    ['mousemove', onMove],
    ['pointerdown', swallow],
    ['mousedown', swallow],
    ['pointerup', swallow],
    ['mouseup', swallow],
    ['click', onClick],
    ['keydown', onKey],
  ];

  function stop() {
    for (const [type, fn] of listeners) window.removeEventListener(type, fn, true);
    banner.remove();
    highlight.remove();
    ARC.teaching = false;
  }

  for (const [type, fn] of listeners) window.addEventListener(type, fn, true);
})();
