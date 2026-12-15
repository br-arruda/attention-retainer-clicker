import { test, expect, startTeaching, getRules, patchAllRules, openPopupFor, countdown, toasts } from './extension.mjs';

const fixture = (name, query = '') => `/tests/fixtures/${name}.html${query}`;

test('learns a button, then clicks it by itself next time (SSO "Continue")', async ({ page, sw }) => {
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/done\.html\?from=sso/);
  const rules = await getRules(sw);
  expect(rules).toHaveLength(1);
  expect(rules[0].name).toBe('Continue');
  expect(rules[0].urlPattern).toBe('http://127.0.0.1:4173/tests/fixtures/sso.html*');

  await page.goto(fixture('sso', '?return_to=/somewhere'));
  await expect(countdown(page)).toContainText('Clicking Continue');
  await expect(page).toHaveURL(/done\.html\?from=sso/, { timeout: 5000 });
  expect((await getRules(sw))[0].fireCount).toBe(1);
});

test('Esc cancels the countdown and nothing is clicked', async ({ page, sw }) => {
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done\.html/);

  await page.goto(fixture('sso'));
  await expect(countdown(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(countdown(page)).toHaveCount(0);
  await expect(toasts(page)).toContainText('Auto-click cancelled');
  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/sso\.html/);
});

test('follows a redirect notice whose link text changes every time, showing where it goes', async ({ page, sw, baseURL }) => {
  const dest = (n) => encodeURIComponent(`${baseURL}/tests/fixtures/done.html?n=${n}`);
  await page.goto(fixture('redirect', `?q=${dest(1)}`));
  await startTeaching(sw, page);
  await page.getByRole('link', { name: /done\.html\?n=1/ }).click();
  await expect(page).toHaveURL(/done\.html\?n=1/);
  expect((await getRules(sw))[0].name).toBe('Link on "Redirect Notice"');

  await page.goto(fixture('redirect', `?q=${dest(2)}`));
  await expect(countdown(page)).toContainText('127.0.0.1:4173');
  await expect(page).toHaveURL(/done\.html\?n=2/, { timeout: 5000 });
});

test('waits for a slow page to render the button, and clicks it only once', async ({ page, sw }) => {
  await page.goto(fixture('punch', '?delay=200'));
  await page.getByRole('button', { name: 'Register time' }).waitFor();
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await expect(page.locator('#count')).toHaveText('1');
  await page.waitForTimeout(3500);
  await expect(page.locator('#count')).toHaveText('1');

  await page.goto(fixture('punch', '?delay=3000'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 10_000 }); // 3s load + 3s countdown
  await expect(toasts(page)).toContainText('Clicked "Register time"');
  await page.waitForTimeout(4000);
  await expect(page.locator('#count')).toHaveText('1');
});

test('clicks a modal that appears late, and again each time it comes back (session expired)', async ({ page, sw }) => {
  await page.goto(fixture('session'));
  await page.getByRole('button', { name: 'Sign in' }).waitFor();
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#count')).toHaveText('1');
  await patchAllRules(sw, { repeat: 0 });

  await page.goto(fixture('session', '?after=1500&again=1500'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 8000 });
  await expect(page.locator('#count')).toHaveText('2', { timeout: 8000 });
});

test('a button that re-renders after the click waits for the repeat interval (1 min by default)', async ({ page, sw }) => {
  await page.goto(fixture('rerender'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await expect(page.locator('#count')).toHaveText('1');

  await page.goto(fixture('rerender'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await page.waitForTimeout(5000);
  await expect(page.locator('#count')).toHaveText('1');

  await patchAllRules(sw, { repeat: 0 });
  await expect(page.locator('#count')).toHaveText('2', { timeout: 6000 });
});

test('the repeat interval ends on its own, with no page change to wake the runner', async ({ page, sw }) => {
  await page.goto(fixture('rerender'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await patchAllRules(sw, { repeat: 4 });

  await page.goto(fixture('rerender'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await expect(page.locator('#count')).toHaveText('2', { timeout: 9000 });
});

test('a single-page app changing the URL without touching the page still triggers the rule', async ({ page, sw, baseURL }) => {
  await page.goto(fixture('spa', '?step=2'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await patchAllRules(sw, { urlPattern: `${baseURL}/tests/fixtures/spa.html?step=2` });

  await page.goto(fixture('spa', '?step=1&push=1500'));
  await page.waitForTimeout(1000);
  await expect(page.locator('#count')).toHaveText('0');
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
});

test('a button revealed only by a stylesheet change, with no DOM mutation, is still clicked', async ({ page, sw }) => {
  await page.goto(fixture('cssom'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Proceed' }).click();

  await page.goto(fixture('cssom', '?reveal=1500'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 8000 });
});

test('two rules aiming at the same button: only the older clicks, the newer is flagged as duplicate', async ({ page, sw, context }) => {
  await page.goto(fixture('rerender'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  const [original] = await getRules(sw);
  await sw.evaluate(async (rule) => {
    const copy = { ...rule, id: 'copy', name: 'Register time (again)', urlPattern: '*rerender*', createdAt: Date.now() };
    await chrome.storage.local.set({ rules: [rule, copy] });
  }, original);

  await page.goto(fixture('rerender'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await page.waitForTimeout(4000);
  await expect(page.locator('#count')).toHaveText('1');
  const copy = (await getRules(sw)).find((r) => r.id === 'copy');
  expect(copy.duplicateOf).toBe(original.id);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/popup.html`);
  await expect(popup.locator('.rule.duplicate')).toHaveCount(1);
  await expect(popup.locator('.rule.duplicate .duplicate-note')).toContainText('same button as "Register time"');
});

test('"once per page load" clicks once until the page is loaded again', async ({ page, sw }) => {
  await page.goto(fixture('rerender'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await sw.evaluate(() => chrome.storage.local.set({ settings: { repeat: 'once' } }));

  await page.goto(fixture('rerender'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await page.waitForTimeout(5000);
  await expect(page.locator('#count')).toHaveText('1');

  await page.reload();
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
});

test('tabs opened before an install or update get the runner without a reload', async ({ page, sw, context }) => {
  await sw.evaluate(() => chrome.scripting.unregisterContentScripts());
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done\.html/);

  await page.goto(fixture('sso'));
  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/sso\.html/);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/popup.html`);
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'sync' }));
  await expect(page).toHaveURL(/done\.html/, { timeout: 6000 });
});

test('"Run rules now" brings back a runner the tab lost and clicks right away', async ({ page, sw, context }) => {
  await sw.evaluate(() => chrome.scripting.unregisterContentScripts());
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done\.html/);

  await page.goto(fixture('sso'));
  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/sso\.html/);

  const popup = await openPopupFor(context, sw, page);
  await expect(popup.locator('.rule.here .status')).toContainText('Not running in this tab');
  await popup.getByRole('button', { name: 'Run rules now' }).click();
  await expect(page).toHaveURL(/done\.html/, { timeout: 6000 });
});

test('"Run rules now" asks before clicking again a button that already ran', async ({ page, sw, context }) => {
  await page.goto(fixture('rerender'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();

  await page.goto(fixture('rerender'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await page.getByRole('button', { name: 'Register time' }).waitFor();

  const popup = await openPopupFor(context, sw, page);
  await expect(popup.locator('.rule.here .status')).toContainText('can click again in');
  await popup.getByRole('button', { name: 'Run rules now' }).click();
  await expect(popup.locator('#run-confirm')).toBeVisible();
  await expect(popup.locator('#run-recent')).toContainText('"Register time" (can run again in');

  await popup.getByRole('button', { name: 'Cancel' }).click();
  await expect(popup.locator('#run-confirm')).toBeHidden();
  await page.waitForTimeout(3000);
  await expect(page.locator('#count')).toHaveText('1');

  await popup.getByRole('button', { name: 'Run rules now' }).click();
  await popup.getByRole('button', { name: 'Run again' }).click();
  await expect(page.locator('#count')).toHaveText('2', { timeout: 6000 });
});

test('"Run rules now" says which address matched nothing, and works once the pattern is fixed', async ({ page, sw, context }) => {
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done\.html/);
  await patchAllRules(sw, { urlPattern: 'http://127.0.0.1:4173/tests/fixtures/other-org/sso*' });

  await page.goto(fixture('sso'));
  const popup = await openPopupFor(context, sw, page);
  await popup.getByRole('button', { name: 'Run rules now' }).click();
  await expect(popup.locator('#run-hint')).toHaveText('No enabled rule matches http://127.0.0.1:4173/tests/fixtures/sso.html');

  const pattern = popup.locator('.rule input[data-field="urlPattern"]');
  await pattern.fill('http://127.0.0.1:4173/tests/fixtures/*sso*');
  await pattern.press('Enter');
  await expect(popup.locator('.rule.here')).toHaveCount(1);
  await popup.getByRole('button', { name: 'Run rules now' }).click();
  await expect(page).toHaveURL(/done\.html/, { timeout: 6000 });
});

test('a button whose test attribute changes between screens: the popup says why, "text only" clicks it', async ({ page, sw, context }) => {
  await page.goto(fixture('back', '?screen=cancel'));
  await startTeaching(sw, page);
  await page.getByRole('link', { name: 'Back to sign in' }).click();
  await expect(page.locator('#clicked')).toHaveText('cancel');

  await page.goto(fixture('back', '?screen=go-back'));
  const popup = await openPopupFor(context, sw, page);
  await expect(popup.locator('.rule.here .status')).toContainText('data-se="go-back", the rule expects "cancel"');
  await expect(page.locator('#clicked')).toHaveText('none');

  await popup.locator('.rule.here select[data-field="matching"]').selectOption('text');
  await expect(page.locator('#clicked')).toHaveText('go-back', { timeout: 6000 });
  expect((await getRules(sw))[0].matching).toBe('text');
});

test('full view opens the panel in a tab tied to the page and stays open after running', async ({ page, sw, context }) => {
  await page.goto(fixture('rerender'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await page.goto(fixture('rerender'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await page.getByRole('button', { name: 'Register time' }).waitFor();

  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, page.url());
  const full = await context.newPage();
  await full.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/popup.html?view=full&tab=${tabId}`);
  await expect(full.locator('body')).toHaveClass(/full/);
  await expect(full.locator('#full-view')).toBeHidden();
  await expect(full.locator('.rule.here')).toHaveCount(1);

  await full.getByRole('button', { name: 'Run rules now' }).click();
  await full.getByRole('button', { name: 'Run again' }).click();
  await expect(page.locator('#count')).toHaveText('2', { timeout: 6000 });
  expect(full.isClosed()).toBe(false);
});

test('new rules wait 3 s, and changing the wait offers to update the saved ones', async ({ page, sw, context }) => {
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done\.html/);
  expect((await getRules(sw))[0].delaySeconds).toBe(3);

  await page.goto(fixture('rerender'));
  const popup = await openPopupFor(context, sw, page);
  const delay = popup.locator('#delay');
  await expect(delay).toHaveValue('3');

  await delay.fill('5');
  await delay.press('Enter');
  await expect(popup.locator('#delay-apply-text')).toHaveText('New rules will wait 5 s. 1 saved rule uses another time. Update them too?');
  await popup.getByRole('button', { name: 'Only new rules' }).click();
  await expect(popup.locator('#delay-apply')).toBeHidden();
  expect((await getRules(sw))[0].delaySeconds).toBe(3);

  await delay.fill('4');
  await delay.press('Enter');
  await popup.getByRole('button', { name: 'Update all' }).click();
  await expect.poll(async () => (await getRules(sw))[0].delaySeconds).toBe(4);
  await expect(popup.locator('.rule input[data-field="delaySeconds"]')).toHaveValue('4');

  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await expect.poll(async () => (await getRules(sw)).map((r) => r.delaySeconds).sort()).toEqual([4, 4]);
});

test('popup tells whether the button is on the current page', async ({ page, sw }) => {
  await page.goto(fixture('session'));
  await page.getByRole('button', { name: 'Sign in' }).waitFor();
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await page.goto(fixture('session'));
  await expect(countdown(page)).toBeVisible();
  await page.keyboard.press('Escape');

  const statuses = await sw.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    const { rules } = await chrome.storage.local.get('rules');
    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: (fps) => fps.map((fp) => (globalThis.ARC ? globalThis.ARC.findTarget(fp).status : 'no-runner')),
      args: [rules.map((r) => r.target)],
    });
    return frames.map((f) => f.result[0]);
  }, page.url());
  expect(statuses).toContain('found');
});

test('picks the right option among look-alike buttons (Okta factor list)', async ({ page, sw }) => {
  await page.goto(fixture('okta'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Select to get a push notification to the Okta Verify app.' }).click();
  await expect(page.locator('#chosen')).toHaveText('Okta Verify');

  await page.goto(fixture('okta'));
  await expect(page.locator('#chosen')).toHaveText('Okta Verify', { timeout: 5000 });
});

test('refuses to learn destructive buttons or password forms', async ({ page, sw }) => {
  await page.goto(fixture('danger'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Delete this repository' }).click();
  await expect(toasts(page)).toContainText("I won't auto-click this one");
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect(await getRules(sw)).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-arc="banner"]')).toHaveCount(0);
});

test('pausing stops every rule', async ({ page, sw }) => {
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done\.html/);

  await sw.evaluate(() => chrome.storage.local.set({ pausedUntil: Date.now() + 60 * 60 * 1000 }));
  await page.goto(fixture('sso'));
  await page.waitForTimeout(3500);
  await expect(countdown(page)).toHaveCount(0);
  await expect(page).toHaveURL(/sso\.html/);
});
