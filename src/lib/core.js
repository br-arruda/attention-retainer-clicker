// Shared helpers for the teach and runner content scripts.
// Exposed as globalThis.ARC so both scripts (and tests) can use them.
(() => {
  if (globalThis.ARC) return;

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

  // Attributes that tend to be stable across page loads.
  const DATA_ATTRS = ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy', 'data-se', 'name'];

  // Never learn or auto-click anything that sounds destructive or financial.
  const DENY =
    /\b(delete|remove|destroy|merge|approve|reject|deny|pay|purchase|buy|checkout|transfer|withdraw|unsubscribe|excluir|apagar|remover|pagar|comprar|aprovar|rejeitar|transferir)\b/i;

  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 120);

  function textOf(el) {
    if (el.tagName === 'INPUT') return norm(el.value);
    return norm(el.innerText || el.textContent);
  }

  // Text that changes on every visit (URLs, e-mails, long numbers) cannot identify a button.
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
    for (const attr of DATA_ATTRS) {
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

  // Score how well an element matches a fingerprint. Any contradiction disqualifies it.
  function score(el, fp) {
    let points = 0;
    if (fp.id) {
      if (el.id === fp.id) points += 4;
      else return -1;
    }
    for (const [attr, value] of Object.entries(fp.data || {})) {
      if (el.getAttribute(attr) === value) points += 3;
      else return -1;
    }
    if (fp.ariaLabel) {
      if (norm(el.getAttribute('aria-label')) === fp.ariaLabel) points += 3;
      else return -1;
    }
    if (fp.textIsStable) {
      if (textOf(el) === fp.text) points += 3;
      else return -1;
    }
    if (fp.cssPath) {
      try {
        if (el.matches(fp.cssPath)) points += 2;
      } catch {
        /* invalid selector, ignore */
      }
    }
    return points;
  }

  // Returns { status: 'found', el } | { status: 'ambiguous' } | { status: 'missing' }.
  function findTarget(fp, root = document) {
    const candidates = [...root.querySelectorAll(fp.tag)].filter(
      (el) => isVisible(el) && (!fp.role || el.getAttribute('role') === fp.role),
    );
    let best = -1;
    let winners = [];
    for (const el of candidates) {
      const s = score(el, fp);
      if (s < 2) continue;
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

  function isDenied(el) {
    const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
    if (DENY.test(label)) return true;
    // Never submit a form that carries a password.
    return Boolean(el.closest('form')?.querySelector('input[type="password"]'));
  }

  function globToRegExp(glob) {
    const body = glob
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${body}$`);
  }

  function urlMatches(pattern, href) {
    try {
      return globToRegExp(pattern).test(href.split('#')[0]);
    } catch {
      return false;
    }
  }

  // Default pattern: same origin and path, with ids/hashes turned into wildcards, any query.
  function defaultPattern(loc) {
    const segments = loc.pathname
      .split('/')
      .map((s) => (/^\d+$/.test(s) || /^[0-9a-f-]{8,}$/i.test(s) || /^[A-Za-z0-9_-]{24,}$/.test(s) ? '*' : s));
    return `${loc.origin}${segments.join('/')}*`;
  }

  // Human name for a rule. Falls back to the page title when the button has no stable label.
  function describe(fp, pageTitle = '') {
    const label = (fp.textIsStable && fp.text) || fp.ariaLabel || fp.data?.name;
    if (label) return label;
    const kind = fp.tag === 'a' ? 'Link' : 'Button';
    return pageTitle ? `${kind} on "${norm(pageTitle).slice(0, 60)}"` : kind;
  }

  // ---------- In-page UI (shadow DOM, so page styles do not leak in) ----------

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

  // Countdown card with cancel. Resolves true when it reaches zero, false if cancelled.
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

  // ---------- Storage ----------

  async function loadState() {
    const { rules = [], pausedUntil = 0 } = await chrome.storage.local.get(['rules', 'pausedUntil']);
    return { rules, pausedUntil };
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
    isDenied,
    isVisible,
    urlMatches,
    globToRegExp,
    defaultPattern,
    describe,
    looksDynamic,
    ui: { toast, countdown, banner, highlightBox },
    loadState,
    saveRule,
    updateRule,
    teaching: false,
    // "<href>|<ruleId>" pairs the runner must not fire again on this page.
    doneKeys: new Set(),
  };
})();
