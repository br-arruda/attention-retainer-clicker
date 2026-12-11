import { test as base, chromium, expect } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function buildTestExtension() {
  const dir = mkdtempSync(join(tmpdir(), 'arc-ext-'));
  for (const item of ['manifest.json', 'src', 'icons']) cpSync(join(ROOT, item), join(dir, item), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  // Stands in for the popup's permission prompt, which Playwright cannot click.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

export const test = base.extend({
  context: async ({}, use) => {
    const extDir = buildTestExtension();
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
    });
    await use(context);
    await context.close();
    rmSync(extDir, { recursive: true, force: true });
  },
  sw: async ({ context }, use) => {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await expect
      .poll(() => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length))
      .toBe(1);
    await use(worker);
  },
});

export { expect };

export async function startTeaching(sw, page) {
  await sw.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url === url);
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/lib/core.js', 'src/teach.js'] });
  }, page.url());
  await expect(page.locator('[data-arc="banner"]')).toBeVisible();
}

export async function getRules(sw) {
  return sw.evaluate(async () => (await chrome.storage.local.get('rules')).rules || []);
}

export async function openPopupFor(context, sw, page) {
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, page.url());
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/popup.html?tab=${tabId}`);
  return popup;
}

export async function patchAllRules(sw, patch) {
  await sw.evaluate(async (p) => {
    const { rules = [] } = await chrome.storage.local.get('rules');
    await chrome.storage.local.set({ rules: rules.map((r) => ({ ...r, ...p })) });
  }, patch);
}

export const countdown = (page) => page.locator('[data-arc="countdown"]');
export const toasts = (page) => page.locator('[data-arc="toast"]');
