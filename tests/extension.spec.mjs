import { test, expect, startTeaching, getRules, countdown, toasts } from './extension.mjs';

const fixture = (name, query = '') => `/tests/fixtures/${name}.html${query}`;

test('learns a button, then clicks it by itself next time (SSO "Continue")', async ({ page, sw }) => {
  await page.goto(fixture('sso'));
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).click();

  // Teaching still lets your own click go through.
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
  // The link text is the URL itself, so the rule is named after the page instead.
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
  // The runner must not click again on the page where you just taught it.
  await page.waitForTimeout(3500);
  await expect(page.locator('#count')).toHaveText('1');

  await page.goto(fixture('punch', '?delay=3000'));
  await expect(page.locator('#count')).toHaveText('1', { timeout: 10_000 }); // 3s load + 2s countdown
  await expect(toasts(page)).toContainText('Clicked "Register time"');
  // No second click on the same page.
  await page.waitForTimeout(4000);
  await expect(page.locator('#count')).toHaveText('1');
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
