import { test, expect, startTeaching, countdown, openPopupFor } from './extension.mjs';

test.skip(!process.env.SHOTS, 'screenshots only on demand');

test('shots', async ({ page, sw, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto('/tests/fixtures/sso.html');
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Continue' }).hover();
  await page.screenshot({ path: 'docs/teach.png' });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/done/);

  const dest = encodeURIComponent(`${baseURL}/tests/fixtures/done.html?n=1`);
  await page.goto(`/tests/fixtures/redirect.html?q=${dest}`);
  await startTeaching(sw, page);
  await page.getByRole('link', { name: /done/ }).click();

  await page.goto('/tests/fixtures/sso.html');
  await expect(countdown(page)).toBeVisible();
  await page.screenshot({ path: 'docs/countdown.png' });
  await page.keyboard.press('Escape');

  const id = new URL(sw.url()).host;
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 460 });
  await popup.goto(`chrome-extension://${id}/src/popup/popup.html`);
  await popup.waitForTimeout(500);
  await popup.screenshot({ path: 'docs/popup.png' });

  await page.goto('/tests/fixtures/rerender.html');
  await startTeaching(sw, page);
  await page.getByRole('button', { name: 'Register time' }).click();
  await page.goto('/tests/fixtures/rerender.html');
  await expect(page.locator('#count')).toHaveText('1', { timeout: 6000 });
  await page.getByRole('button', { name: 'Register time' }).waitFor();
  const runNowPopup = await openPopupFor(context, sw, page);
  await runNowPopup.setViewportSize({ width: 380, height: 300 });
  await runNowPopup.getByRole('button', { name: 'Run rules now' }).click();
  await expect(runNowPopup.locator('#run-confirm')).toBeVisible();
  await runNowPopup.screenshot({ path: 'docs/run-again.png' });

  const tabId = new URL(runNowPopup.url()).searchParams.get('tab');
  const full = await context.newPage();
  await full.setViewportSize({ width: 1100, height: 620 });
  await full.goto(`chrome-extension://${id}/src/popup/popup.html?view=full&tab=${tabId}`);
  await full.waitForTimeout(1500);
  await full.screenshot({ path: 'docs/full-view.png' });
});
