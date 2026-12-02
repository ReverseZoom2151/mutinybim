# Check expanded labels in a real browser

Run `npm run test:ui-local -- <path-to-chrome-or-chromium>` after installing the
workspace dependencies. The check uses your existing browser in a temporary
profile. It starts a loopback-only server for the fixture and needs no accounts.

The fixture uses the real Coordination evidence panel and editor stylesheet.
It expands the displayed text, opens the rule details at a 240 px panel width,
and verifies that the primary action fits and can receive keyboard focus, in
both light and dark. It does not change the app's display language or add
a translation system.
