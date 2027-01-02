## What this changes

<!-- One or two sentences. Link the issue it closes, e.g. "Closes #12". -->

## Why

<!-- The problem this solves. Skip for obvious fixes. -->

## How I tested it

<!-- Say what you actually ran: unit tests only, the app against a real host, a real Proxmox server, etc. -->

- [ ] `npm run typecheck`
- [ ] `npm run lint`
- [ ] `npm run test:crypto`, `test:iac`, `test:docker`, `test:hardening`
- [ ] `cd server && npm test` (only if `server/` changed)
- [ ] Ran the app and tried the change by hand

## Screenshots

<!-- For UI changes. Remove hostnames and other private details. -->

## Checklist

- [ ] Every new user-facing string has both `id` and `en` text
- [ ] The UI follows [DESIGN.md](https://github.com/adriyansyah-mf/TERMOS/blob/termos-native/DESIGN.md)
- [ ] New IPC handlers validate their arguments in the main process
- [ ] No secrets in command lines, logs or error messages
- [ ] MCP tools that change something call `approve()`
- [ ] `CHANGELOG.md` has a line under `[Unreleased]` (if users will notice the change)
- [ ] README and `site/docs/` updated (if a feature was added or changed)
