import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/fixtures/unit.html');
});

test('URL patterns: * matches anything, the hash is ignored', async ({ page }) => {
  const results = await page.evaluate(() => {
    const m = globalThis.ARC.urlMatches;
    return [
      m('https://github.com/orgs/*/sso*', 'https://github.com/orgs/acme/sso?return_to=%2Fpulls'),
      m('https://github.com/orgs/*/sso*', 'https://github.com/orgs/acme/settings'),
      m('https://a.test/x*', 'https://a.test/x#frag'),
      m('https://a.test/x.y', 'https://a.test/xzy'),
    ];
  });
  expect(results).toEqual([true, false, true, false]);
});

test('URL patterns: {a,b} picks one of a list, re: takes a regex without escaping slashes', async ({ page }) => {
  const results = await page.evaluate(() => {
    const m = globalThis.ARC.urlMatches;
    const orgs = 'https://github.com/orgs/{org-a,org-b,org-c}/sso*';
    const regex = 're:^https://github.com/orgs/(org-a|org-b)/sso';
    return [
      m(orgs, 'https://github.com/orgs/org-b/sso?return_to=x'),
      m(orgs, 'https://github.com/orgs/org-d/sso'),
      m(regex, 'https://github.com/orgs/org-a/sso?return_to=x'),
      m(regex, 'https://github.com/orgs/org-c/sso'),
    ];
  });
  expect(results).toEqual([true, false, true, false]);
});

test('invalid patterns are rejected', async ({ page }) => {
  const valid = await page.evaluate(() =>
    ['https://a.test/{x,y', 're:^https://a.test/(x', '   ', 'https://a.test/*'].map(globalThis.ARC.isValidPattern),
  );
  expect(valid).toEqual([false, false, false, true]);
});

test('default pattern keeps the path and turns ids into wildcards', async ({ page }) => {
  const patterns = await page.evaluate(() => {
    const d = (href) => globalThis.ARC.defaultPattern(new URL(href));
    return [
      d('https://sso.example.com/orgs/acme/sso?return_to=x'),
      d('https://login.example.com/signin/verify/123456/factor'),
      d('https://www.google.com/url?q=https://x.test'),
    ];
  });
  expect(patterns).toEqual([
    'https://sso.example.com/orgs/acme/sso*',
    'https://login.example.com/signin/verify/*/factor*',
    'https://www.google.com/url*',
  ]);
});

test('identical buttons with nothing to tell them apart are reported as ambiguous', async ({ page }) => {
  const status = await page.evaluate(() => {
    const fp = { tag: 'button', role: '', text: 'Go', textIsStable: true, ariaLabel: '', id: '', data: {}, cssPath: '' };
    return globalThis.ARC.findTarget(fp).status;
  });
  expect(status).toBe('ambiguous');
});

test('text that looks like a URL or a long number is not used to identify a button', async ({ page }) => {
  const flags = await page.evaluate(() =>
    ['https://x.test/a', 'Continue', 'Order 123456', 'someone@example.com'].map(globalThis.ARC.looksDynamic),
  );
  expect(flags).toEqual([true, false, true, true]);
});

test('default pattern on Okta and GitHub covers every app, org and repo', async ({ page }) => {
  const patterns = await page.evaluate(() => {
    const d = (href) => globalThis.ARC.defaultPattern(new URL(href));
    return [
      d('https://acme.okta.com/app/githubcloud/exk2b0qlgvfhZIU6v697/sso/saml?SAMLRequest=x'),
      d('https://acme.okta.com/oauth2/v1/authorize?client_id=x'),
      d('https://github.com/orgs/acme/sso?return_to=x'),
      d('https://github.com/acme/infra/pull/123/changes'),
      d('https://github.com/settings/tokens/new'),
    ];
  });
  expect(patterns).toEqual([
    'https://acme.okta.com/app/githubcloud/*/sso/saml*',
    'https://acme.okta.com/oauth2/v1/authorize*',
    'https://github.com/orgs/*/sso*',
    'https://github.com/*/*/pull*',
    'https://github.com/settings/tokens/new*',
  ]);
});

test('Okta recognizes buttons by text unless the rule or the global setting says otherwise', async ({ page }) => {
  const modes = await page.evaluate(() => {
    const { matchingFor } = globalThis.ARC;
    const exact = { repeat: 60, matching: 'exact' };
    const okta = 'https://acme.okta.com/oauth2/v1/authorize';
    return [
      matchingFor({}, exact, okta),
      matchingFor({ matching: 'default' }, exact, 'https://github.com/x'),
      matchingFor({ matching: 'exact' }, exact, okta),
      matchingFor({}, { ...exact, matching: 'text' }, 'https://github.com/x'),
    ];
  });
  expect(modes).toEqual(['text', 'exact', 'exact', 'text']);
});

test('"text only" ignores a different test attribute but never a different aria-label', async ({ page }) => {
  const results = await page.evaluate(() => {
    const { findTarget, explainMiss } = globalThis.ARC;
    document.body.insertAdjacentHTML(
      'beforeend',
      '<a href="#" data-se="go-back">Back to sign in</a><a href="#" role="button" aria-label="Select Google Authenticator.">Select</a>',
    );
    const back = { tag: 'a', role: '', text: 'Back to sign in', textIsStable: true, ariaLabel: '', id: '', data: { 'data-se': 'cancel' }, cssPath: '' };
    const factor = { tag: 'a', role: 'button', text: 'Select', textIsStable: true, ariaLabel: 'Select to get a push notification.', id: '', data: {}, cssPath: '' };
    return [
      findTarget(back, 'exact').status,
      explainMiss(back, 'exact'),
      findTarget(back, 'text').status,
      findTarget(factor, 'text').status,
      explainMiss(factor, 'text').relaxable,
    ];
  });
  expect(results).toEqual([
    'missing',
    { attr: 'data-se', found: 'go-back', expected: 'cancel', relaxable: true },
    'found',
    'missing',
    false,
  ]);
});
