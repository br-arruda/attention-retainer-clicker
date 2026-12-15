(() => {
  const hasExtensionContext = () => Boolean(globalThis.chrome?.runtime?.id);
  // A copy left behind by an extension reload has lost its context and must be replaced.
  if (globalThis.ARC?.hasExtensionContext()) return;

  const CLICKABLE = [
    'button',
    'a[href]',
    'input[type="submit"]',
    'input[type="button"]',
    'input[type="image"]',
    '[role="button"]',
    '[role="link"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="tab"]',
    'summary',
  ].join(',');

  const STABLE_ATTRIBUTES = ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy', 'data-se', 'name'];

  const DESTRUCTIVE_OR_FINANCIAL =
    /\b(delete|remove|destroy|merge|approve|reject|deny|pay|purchase|buy|checkout|transfer|withdraw|unsubscribe|excluir|apagar|remover|pagar|comprar|aprovar|rejeitar|transferir)\b/i;

  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 120);

  function textOf(el) {
    if (el.tagName === 'INPUT') return norm(el.value);
    return norm(el.innerText || el.textContent);
  }

  function looksDynamic(text) {
    return /https?:\/\/|www\.|\S+@\S+\.\S+/i.test(text) || text.replace(/\D/g, '').length >= 6;
  }

  function looksGeneratedId(id) {
    return !id || /\d{3,}|[a-f0-9]{8,}|^:r|^ember|^react|[_-][a-z0-9]{6,}$/i.test(id);
  }

  function clickableAncestor(node) {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    return el?.closest?.(CLICKABLE) || null;
  }

  function cssPath(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && !looksGeneratedId(node.id)) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      let sel = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName);
        if (same.length > 1) sel += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(sel);
      node = parent;
    }
    return parts.join(' > ');
  }

  function fingerprint(el) {
    const text = textOf(el);
    const data = {};
    for (const attr of STABLE_ATTRIBUTES) {
      const value = el.getAttribute(attr);
      if (value) data[attr] = value;
    }
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      text,
      textIsStable: Boolean(text) && !looksDynamic(text),
      ariaLabel: norm(el.getAttribute('aria-label')),
      id: looksGeneratedId(el.id) ? '' : el.id,
      data,
      cssPath: cssPath(el),
    };
  }

  function isVisible(el) {
    if (!el.isConnected || el.disabled) return false;
    if (el.getClientRects().length === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  // "text" trusts the visible label and treats ids and test attributes as hints, for sites
  // that render the same button with different attributes on different screens.
  function score(el, fp, matching = 'exact') {
    const loose = matching === 'text' && fp.textIsStable;
    let points = 0;
    if (fp.id) {
      if (el.id === fp.id) points += 4;
      else if (!loose) return -1;
    }
    for (const [attr, value] of Object.entries(fp.data || {})) {
      if (el.getAttribute(attr) === value) points += 3;
      else if (!loose) return -1;
    }
    if (fp.ariaLabel) {
      if (norm(el.getAttribute('aria-label')) === fp.ariaLabel) points += 3;
      else return -1;
    }
    if (fp.textIsStable) {
      if (textOf(el) === fp.text) points += 3;
      else return -1;
    }
    if (fp.cssPath && safeMatches(el, fp.cssPath)) points += 2;
    return points;
  }

  function safeMatches(el, selector) {
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  }

  const candidatesFor = (fp) =>
    [...document.querySelectorAll(fp.tag)].filter((el) => !fp.role || el.getAttribute('role') === fp.role);

  function findTarget(fp, matching = 'exact') {
    let best = -1;
    let winners = [];
    for (const el of candidatesFor(fp)) {
      const s = score(el, fp, matching);
      // Visibility forces style computation, so it only runs on elements that already scored.
      if (s < 2 || !isVisible(el)) continue;
      if (s > best) {
        best = s;
        winners = [el];
      } else if (s === best) {
        winners.push(el);
      }
    }
    if (winners.length === 1) return { status: 'found', el: winners[0] };
    if (winners.length > 1) return { status: 'ambiguous' };
    return { status: 'missing' };
  }

  // Names the first attribute that kept a same-looking button from matching, so a miss can be fixed.
  function explainMiss(fp, matching = 'exact') {
    if (!fp.textIsStable) return null;
    const lookalike = candidatesFor(fp).find((el) => textOf(el) === fp.text && isVisible(el));
    if (!lookalike) return null;
    const loose = matching === 'text';
    const found = (attr) => lookalike.getAttribute(attr);
    if (fp.ariaLabel && norm(found('aria-label')) !== fp.ariaLabel)
      return { attr: 'aria-label', found: norm(found('aria-label')), expected: fp.ariaLabel, relaxable: false };
    if (loose) return null;
    if (fp.id && lookalike.id !== fp.id) return { attr: 'id', found: lookalike.id, expected: fp.id, relaxable: true };
    for (const [attr, value] of Object.entries(fp.data || {})) {
      if (found(attr) !== value) return { attr, found: found(attr) ?? '', expected: value, relaxable: true };
    }
    return null;
  }

  function isDenied(el) {
    const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
    return DESTRUCTIVE_OR_FINANCIAL.test(label) || isInPasswordForm(el);
  }

  function isInPasswordForm(el) {
    return Boolean(el.closest('form')?.querySelector('input[type="password"]'));
  }

  const escapeRegExp = (text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

  function globToRegExp(glob) {
    let body = '';
    let braceDepth = 0;
    for (const char of glob) {
      if (char === '*') body += '.*';
      else if (char === '{') {
        braceDepth += 1;
        body += '(?:';
      } else if (char === '}' && braceDepth > 0) {
        braceDepth -= 1;
        body += ')';
      } else if (char === ',' && braceDepth > 0) body += '|';
      else body += escapeRegExp(char);
    }
    if (braceDepth !== 0) throw new SyntaxError(`Unclosed "{" in ${glob}`);
    return new RegExp(`^${body}$`);
  }

  const REGEX_PREFIX = 're:';

  function patternToRegExp(pattern) {
    return pattern.startsWith(REGEX_PREFIX) ? new RegExp(pattern.slice(REGEX_PREFIX.length)) : globToRegExp(pattern);
  }

  function isValidPattern(pattern) {
    try {
      patternToRegExp(pattern);
      return Boolean(pattern.trim());
    } catch {
      return false;
    }
  }

  function urlMatches(pattern, href) {
    try {
      return patternToRegExp(pattern).test(href.split('#')[0]);
    } catch {
      return false;
    }
  }

  const looksLikeId = (s) =>
    /^\d+$/.test(s) || /^[0-9a-f-]{8,}$/i.test(s) || /^[A-Za-z0-9_-]{24,}$/.test(s);

  // Okta app ids look like exk2b0qlgvfhZIU6v697: one per integrated app, so one per GitHub org.
  const looksLikeOktaId = (s) => looksLikeId(s) || /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9]{16,}$/.test(s);

  const GITHUB_RESERVED = new Set(['settings', 'login', 'sessions', 'notifications', 'marketplace', 'apps', 'search']);

  // The same SSO prompt shows up for every org and repo, so one rule should cover them all.
  function githubPath(segments) {
    const [, first, , third] = segments;
    if (first === 'orgs' && segments.length >= 3) return ['', 'orgs', '*', ...segments.slice(3)];
    if (third && !GITHUB_RESERVED.has(first)) return ['', '*', '*', third];
    return segments.map((s) => (looksLikeId(s) ? '*' : s));
  }

  const SITE_PROFILES = [
    {
      host: /(^|\.)okta\.com$/,
      matching: 'text',
      path: (segments) => segments.map((s) => (looksLikeOktaId(s) ? '*' : s)),
    },
    { host: /(^|\.)github\.com$/, path: githubPath },
  ];

  function siteProfile(href) {
    try {
      const { hostname } = new URL(href);
      return SITE_PROFILES.find((p) => p.host.test(hostname)) || null;
    } catch {
      return null;
    }
  }

  function defaultPattern(loc) {
    const segments = loc.pathname.split('/');
    const profile = siteProfile(loc.href);
    const path = profile?.path ? profile.path(segments) : segments.map((s) => (looksLikeId(s) ? '*' : s));
    return `${loc.origin}${path.join('/')}*`;
  }

  const MATCHING = ['exact', 'text'];

  function defaultMatching(settings, href) {
    return siteProfile(href)?.matching || settings.matching;
  }

  function matchingFor(rule, settings, href) {
    return MATCHING.includes(rule.matching) ? rule.matching : defaultMatching(settings, href);
  }

  // Host permissions are match patterns, and match patterns cannot carry a port.
  function sitePattern(href) {
    const u = new URL(href);
    return `${u.protocol}//${u.hostname}/*`;
  }

  function describe(fp, pageTitle = '') {
    const label = (fp.textIsStable && fp.text) || fp.ariaLabel || fp.data?.name;
    if (label) return label;
    const kind = fp.tag === 'a' ? 'Link' : 'Button';
    return pageTitle ? `${kind} on "${norm(pageTitle).slice(0, 60)}"` : kind;
  }

  const STYLE = `
    :host { all: initial; }
    .wrap { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
      display: flex; flex-direction: column; gap: 8px; align-items: flex-end;
      font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .card { background: #1f2430; color: #f3f4f6; border-radius: 10px; padding: 10px 14px;
      box-shadow: 0 6px 24px rgba(0,0,0,.35); max-width: 380px; display: flex; gap: 12px; align-items: center;
      font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .card b { color: #fff; }
    .dest { color: #fbbf24; font-weight: 600; word-break: break-all; }
    .count { font-variant-numeric: tabular-nums; font-weight: 700; color: #93c5fd; min-width: 1.5em; text-align: center; }
    button { all: unset; cursor: pointer; background: #374151; color: #fff; border-radius: 6px; padding: 4px 10px; font-size: 13px; }
    button:hover { background: #4b5563; }
    .banner { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647; }
    .hl { position: fixed; pointer-events: none; border: 2px solid #f59e0b; border-radius: 6px;
      background: rgba(245, 158, 11, .12); z-index: 2147483646; display: none; }
  `;

  let host = null;
  let root = null;
  let wrap = null;

  function ensureHost() {
    if (host?.isConnected) return;
    host = document.createElement('arc-ui');
    host.id = 'arc-host';
    root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    wrap = document.createElement('div');
    wrap.className = 'wrap';
    root.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);
  }

  function card(content) {
    ensureHost();
    const el = document.createElement('div');
    el.className = 'card';
    el.setAttribute('role', 'status');
    if (typeof content === 'string') el.textContent = content;
    else el.append(...content);
    wrap.appendChild(el);
    return el;
  }

  function span(text, className) {
    const el = document.createElement(className === 'b' ? 'b' : 'span');
    if (className && className !== 'b') el.className = className;
    el.textContent = text;
    return el;
  }

  function toast(message, ms = 3500) {
    const el = card(message);
    el.dataset.arc = 'toast';
    setTimeout(() => el.remove(), ms);
    return el;
  }

  function countdown({ label, dest, seconds }) {
    return new Promise((resolve) => {
      let left = Math.max(0, Math.round(seconds));
      const count = span(String(left), 'count');
      const text = document.createElement('span');
      text.append('Clicking ', span(label, 'b'));
      if (dest) text.append(' → ', span(dest, 'dest'));
      text.append(' · Esc cancels');
      const cancel = document.createElement('button');
      cancel.textContent = 'Cancel';
      const el = card([count, text, cancel]);
      el.dataset.arc = 'countdown';

      let timer = null;
      const finish = (ok) => {
        clearInterval(timer);
        window.removeEventListener('keydown', onKey, true);
        el.remove();
        resolve(ok);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          finish(false);
          toast('Auto-click cancelled');
        }
      };
      cancel.addEventListener('click', () => {
        finish(false);
        toast('Auto-click cancelled');
      });
      window.addEventListener('keydown', onKey, true);
      if (left === 0) {
        finish(true);
        return;
      }
      timer = setInterval(() => {
        left -= 1;
        count.textContent = String(Math.max(left, 0));
        if (left <= 0) finish(true);
      }, 1000);
    });
  }

  function banner(message) {
    ensureHost();
    const el = document.createElement('div');
    el.className = 'card banner';
    el.textContent = message;
    el.dataset.arc = 'banner';
    root.appendChild(el);
    return el;
  }

  function highlightBox() {
    ensureHost();
    const el = document.createElement('div');
    el.className = 'hl';
    root.appendChild(el);
    return {
      show(target) {
        if (!target) {
          el.style.display = 'none';
          return;
        }
        const r = target.getBoundingClientRect();
        Object.assign(el.style, {
          display: 'block',
          left: `${r.left - 3}px`,
          top: `${r.top - 3}px`,
          width: `${r.width + 6}px`,
          height: `${r.height + 6}px`,
        });
      },
      remove() {
        el.remove();
      },
    };
  }

  const DEFAULT_SETTINGS = { repeat: 60, matching: 'exact', delay: 3 };

  async function loadState() {
    const { rules = [], pausedUntil = 0, settings = {} } = await chrome.storage.local.get([
      'rules',
      'pausedUntil',
      'settings',
    ]);
    return { rules, pausedUntil, settings: { ...DEFAULT_SETTINGS, ...settings } };
  }

  function repeatFor(rule, settings) {
    return rule.repeat === undefined || rule.repeat === 'global' ? settings.repeat : rule.repeat;
  }

  async function saveRule(rule) {
    const { rules } = await loadState();
    const same = (r) =>
      r.urlPattern === rule.urlPattern && r.target.cssPath === rule.target.cssPath && r.target.text === rule.target.text;
    const next = rules.filter((r) => !same(r));
    next.push(rule);
    await chrome.storage.local.set({ rules: next });
  }

  async function updateRule(id, patch) {
    const { rules } = await loadState();
    await chrome.storage.local.set({ rules: rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  }

  globalThis.ARC = {
    CLICKABLE,
    clickableAncestor,
    fingerprint,
    findTarget,
    explainMiss,
    matchingFor,
    defaultMatching,
    isDenied,
    isVisible,
    urlMatches,
    isValidPattern,
    globToRegExp,
    defaultPattern,
    describe,
    sitePattern,
    looksDynamic,
    ui: { toast, countdown, banner, highlightBox },
    hasExtensionContext,
    DEFAULT_SETTINGS,
    repeatFor,
    loadState,
    saveRule,
    updateRule,
    teaching: false,
    clickedWhileVisible: new Set(),
  };
})();
