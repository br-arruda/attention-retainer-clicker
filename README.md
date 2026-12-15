# Attention Retainer Clicker

A Chromium extension (Chrome, Vivaldi, Edge, Brave) for the little "attention toll" pages that sit between
you and what you were doing: the SSO "Continue" screen, the redirect notice, the factor picker that never
remembers your choice, the slow page where you just need to press one button.

You show it the button **once**. From then on, whenever that page shows up, it waits for the button, shows a
short countdown inside the page and clicks it for you. If you are distracted for a few seconds, the flow keeps
moving instead of waiting for you to remember why that tab is open.

![Countdown shown inside the page before the click](docs/countdown.png)

## How it works

1. Open the page with the annoying button, open the extension (toolbar icon or `Alt+Shift+K`) and press
   **Teach a click on this page**. The browser asks for access to that one site.
2. A banner asks you to click the button you want remembered. Click it as you normally would. Your click goes
   through, and the rule is saved.

   ![Teach mode highlighting the button under the cursor](docs/teach.png)

3. On any page matching the rule, the extension watches for the button for as long as the tab is open. Slow
   pages are fine, and so is a modal that pops up hours later, like "Your session has expired" on a dashboard
   left open. When the button shows up it gets a 3 second countdown and a click. Press **Esc** or **Cancel** to
   stop it. For links, the countdown also shows the destination host, so you can see where you are going.

Rules live in the popup, where you can rename them, edit the URL pattern, change the delay, switch them off,
delete them or pause everything for an hour. Rules that match the current tab also say whether their button is
on the page right now, which helps when a rule does not fire.

When two rules aim at the same element on a page, only the older one clicks. The newer one turns amber in the
popup with `Duplicate: same button as "…"` and the time it was seen, so you know it can go. Rules that merely
look alike are never flagged, only rules that actually collided on a real page.

![Popup with the list of rules](docs/popup.png)

**Full view** opens the same panel in a tab, with room for the whole URL patterns and many rules side by side.
It stays tied to the tab it was opened from: Teach and Run rules now act on that tab and bring it to the front.

![Full view with rules side by side](docs/full-view.png)

### URL patterns

| Pattern | Matches |
|---|---|
| `https://github.com/orgs/*/sso*` | `*` is anything, including nothing |
| `https://github.com/orgs/{org-a,org-b,org-c}/sso*` | `{a,b,c}` is one of the listed values |
| `re:^https://github.com/orgs/(org-a\|org-b)/sso` | `re:` takes a regular expression, no need to escape `/` |

A pattern that does not compile turns red in the popup and is not saved.

Teaching suggests a pattern from the page address, with ids turned into `*`. Okta and GitHub get wider
suggestions, because the same prompt shows up for every app, org and repo:

| Page taught | Suggested pattern |
|---|---|
| `https://acme.okta.com/app/githubcloud/exk2b0qlgvfhZIU6v697/sso/saml?…` | `https://acme.okta.com/app/githubcloud/*/sso/saml*` |
| `https://github.com/orgs/acme/sso?…` | `https://github.com/orgs/*/sso*` |
| `https://github.com/acme/infra/pull/123/changes` | `https://github.com/*/*/pull*` |

### Recognizing the button

By default a button is recognized by its text, its `aria-label`, its id and test attributes such as `data-se`,
`data-testid` or `name`. Some sites render the same button with different test attributes on different screens.
Okta shows "Back to sign in" with `data-se="cancel"` on one screen and `data-se="go-back"` on another. For those,
**text only** treats ids and test attributes as hints: the text and the `aria-label` still have to match, so a
look-alike "Select" for another sign-in factor is never picked.

The global setting **Recognize a button by** defaults to **text and attributes**, Okta defaults to **text only**,
and each rule can override both with **Match**. When a button with the same text is on the page but an
attribute keeps it from matching, the status line of the rule names the attribute and the two values.

### Waiting before the click

**Wait before clicking** in the popup sets the countdown for new rules, 3 seconds by default. Each rule keeps its
own **Delay**. After changing the setting, the popup offers to update every saved rule to the new time as well,
or to apply it to new rules only.

### Clicking again

A button is clicked once per appearance: if it stays on screen it is not clicked again. When it goes away and
comes back (a page that re-renders after the click, a modal that returns), the rule waits for the repeat
interval before clicking again. The global setting in the popup defaults to **after 1 min**, and each rule can
override it:

- **right away**, **after 30 s**, **after 1 min**, **after 5 min**, **after 15 min**
- **once per page load**: never again until the page is loaded again

### After updating the extension

Tabs that were already open get the new version right away, no reload needed. If a rule still does not fire,
open the popup on that tab and read the status line of the rule.

### When it looks stuck

**Run rules now** in the popup brings the extension back to life on the current tab and runs the rules of that
page immediately, past the repeat interval. The usual countdown, the destructive-button block and the duplicate
check still apply. If a rule whose button is on screen already ran and is still within its interval, the popup
asks before running it again:

![Popup asking before running a rule again](docs/run-again.png)

If no enabled rule matches the page, the popup shows the address it checked, so a pattern can be fixed against it.

The status line of each rule on the current tab updates every second while the popup is open and says why it is
not clicking: button not on the page, more than one match, already clicked and waiting for the button to leave,
or the seconds left in the repeat interval.

## Examples

| Page | What you teach |
|---|---|
| GitHub organization SSO screen (`github.com/orgs/<org>/sso`) | **Continue** |
| Google "Redirect Notice" when opening links from chat or mail | The destination link (it changes every time, so the rule matches it by position, and the countdown shows the host) |
| An identity provider asking which verification method to use | The **Select** button of your usual method. Approving on your phone stays with you |
| A slow internal page with a single action button | That button. The extension waits until it renders |

## Safety and privacy

- **Per-site access only.** The extension has no access to any site until you teach a click there, and then
  only to that site. Deleting the last rule for a site removes the access again.
- **Never clicks destructive or financial buttons.** Buttons whose label mentions delete, remove, merge,
  approve, reject, pay, purchase, transfer and similar words cannot be learned or clicked. Neither can a
  button inside a form with a password field.
- **Always cancelable.** Every click is preceded by a visible countdown (0 to 30 seconds, default 2).
- **Loop guard.** If the same rule fires 3 times within a minute, it stops and tells you.
- **One unique match or nothing.** If the page changes and the button can no longer be told apart from other
  buttons, nothing is clicked.
- **Local only.** Rules are stored in `chrome.storage.local` on your machine. The extension makes no network
  requests and has no telemetry.

## Install

Until it is published in a store, load it unpacked:

1. Clone this repository and build it (only Node is needed, no dependencies):

   ```bash
   npm run build   # writes the extension to dist/extension
   ```

2. Open `chrome://extensions` (Vivaldi: `vivaldi://extensions`, Edge: `edge://extensions`).
3. Turn on **Developer mode** and choose **Load unpacked**, pointing at the `dist/extension` folder.
   After pulling changes, run `npm run build` again and press the reload icon on the extension card.
4. Optional: pin the icon in the toolbar. The `Alt+Shift+K` shortcut can be changed at
   `chrome://extensions/shortcuts`.

## Limitations

- Teach mode works in the top frame. Buttons inside iframes from other sites cannot be taught yet.
- Buttons inside shadow DOM (some web components) are not found yet.
- On some systems the popup closes while the browser shows the site access prompt. If that happens, accept
  the prompt and press **Teach a click on this page** again.

## Development

```bash
npm install
npx playwright install chromium
npm run build         # dist/extension, the folder to load unpacked
npm test              # end-to-end tests: Chromium with the extension loaded, against local fixture pages
npm run screenshots   # regenerates the images in docs/
npm run icons         # regenerates icons/ (no dependencies)
npm run zip           # dist/attention-retainer-clicker.zip, ready for a store upload
```

The fixtures in `tests/fixtures/` imitate the real pages (SSO screen, redirect notice, factor picker, slow page,
danger zone). The test copy of the extension gets a host permission for `127.0.0.1` up front, standing in for
the permission you grant in the popup.

Layout:

| Path | What it is |
|---|---|
| `src/lib/core.js` | Button fingerprinting and matching, URL patterns, in-page UI, storage helpers |
| `src/teach.js` | Teach mode, injected on demand |
| `src/runner.js` | Waits for learned buttons and clicks them after the countdown |
| `src/background.js` | Registers the runner only on the sites you granted |
| `src/popup/` | Rules list, teach button, pause |

## License

[MIT](LICENSE)
