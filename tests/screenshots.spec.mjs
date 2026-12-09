// Regenerates the README screenshots. Run with: npm run screenshots
import { test, expect, startTeaching, countdown } from './extension.mjs';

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
});
