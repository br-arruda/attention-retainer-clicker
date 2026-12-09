// Playwright fixtures that load the extension into Chromium.
// The test copy gets a host permission for 127.0.0.1, standing in for the permission
// you grant in the popup (Playwright cannot click Chrome's permission prompt).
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
  manifest.host_permissions = ['http://127.0.0.1/*'];
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

export const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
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
    // Wait until the runner is registered for the granted site.
    await expect
      .poll(() => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length))
      .toBe(1);
    await use(worker);
  },
});

export { expect };

// Same as pressing "Teach a click on this page" in the popup.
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

export const countdown = (page) => page.locator('[data-arc="countdown"]');
export const toasts = (page) => page.locator('[data-arc="toast"]');
