# Agent Notes

## Verification

- Frontend unit tests: `cd frontend && npm test` (vitest). The script sets `NODE_OPTIONS=--no-experimental-webstorage` because Node 26 registers a broken built-in `localStorage` global that blocks vitest from copying jsdom's implementation onto the test global; without the flag every test touching localStorage fails in beforeEach. Do not remove the flag while on Node 26+.
- Browser regressions are manual, never CI: `HUB_BINARY=$(pwd)/target/debug/gotty-hub GOTTY_BINARY=/usr/local/bin/gotty CHROMIUM_EXECUTABLE=/usr/bin/google-chrome WORKSPACE_SUITE=<suite> node tests/workspace-regressions.cjs` — binary paths must be absolute, and the playwright-cache chromium version often mismatches, so prefer the system chrome via CHROMIUM_EXECUTABLE.
- `npm run build` in frontend/ is the production build check; `npx tsc --noEmit` alone does not catch asset pipeline issues.

## Integration and browser suites

- `tests/run-integration.py` needs a gotty binary: `GOTTY_BIN=/usr/local/bin/gotty python3 tests/run-integration.py` (default `/tmp/gotty-hub-tools/gotty` usually missing). It chains smoke, security, ip-access, recovery and admin API suites against one live hub.
- `tests/ip-access-browser.cjs` proves the passwordless boot flow through a tiny XFF-annotating proxy: `HUB_BINARY=$(pwd)/target/debug/gotty-hub CHROMIUM_EXECUTABLE=/usr/bin/google-chrome node tests/ip-access-browser.cjs`. Direct loopback browsers resolve no client IP by design (fail-closed), so the proxy hop is required.

## IP allowlist invariants

- `x-hub-client-ip` is an internal pseudo-header stripped then re-set by the origin middleware; never trust a client-supplied copy and never remove the strip.
- IP-bound sessions must stay exact-address bound in `session()`; rule edits revoke via `access::revoke_unmatched` with first-inserted-match-wins semantics.
- Direct trusted-loopback requests without forwarding headers resolve no client IP on purpose; do not "fix" that into a peer fallback.

## Virtual keyboard

- Core invariant: opening/closing the keyboard must never change terminal cols/rows or emit geometry frames. Any regression here sends SIGWINCH to every shared client. Test with the `virtual-keyboard` workspace suite before merging keyboard changes.
- Keyboard DOM/controller is framework-free on purpose; do not refactor it into React rendering (repeat timers, drag geometry and composition state must survive render cycles untouched).
