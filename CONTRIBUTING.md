# Contributing to Termos

Thanks for helping. This file covers how to set up the project, what a change needs before it is merged, and the rules that keep Termos secure.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bugs:** open a [bug report](https://github.com/adriyansyah-mf/TERMOS/issues/new?template=bug_report.yml). Remove passwords, keys, tokens, and hostnames from logs and screenshots.
- **Features:** open a [feature request](https://github.com/adriyansyah-mf/TERMOS/issues/new?template=feature_request.yml) before writing a large change, so we can agree on the approach first.
- **Security problems:** do not open an issue. Follow [SECURITY.md](SECURITY.md).

Small fixes (typos, docs, obvious bugs) can go straight to a pull request.

## Setup

Requirements: Node.js 24, Git, Python 3, and a C/C++ compiler (`build-essential` on Debian/Ubuntu, Xcode command line tools on macOS, Visual Studio Build Tools with the "Desktop development with C++" workload on Windows).

```sh
git clone https://github.com/adriyansyah-mf/TERMOS.git
cd TERMOS
npm ci        # installs dependencies and compiles node-pty and serialport for Electron
npm run dev   # starts the app with hot reload
```

If `npm ci` fails on Windows while building `node-pty` with an error about Spectre-mitigated libraries, add the "MSVC Spectre-mitigated libs" component for your Build Tools version in the Visual Studio Installer.

The sync server lives in `server/` and has its own `package.json`. See [server/README.md](server/README.md).

## Project layout

| Folder          | What is in it                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `src/main/`     | Electron main process: vault, crypto, sessions, SFTP, forwarding, Proxmox, Terraform, Docker, hardening, sync, MCP server, IPC |
| `src/preload/`  | The IPC bridge exposed to the UI                                                                                               |
| `src/renderer/` | React UI: `views/` for pages, `components/` for shared pieces                                                                  |
| `src/shared/`   | Types, API definitions, and pure helpers used by both sides                                                                    |
| `server/`       | Self-hosted sync server (Node.js and PostgreSQL)                                                                               |
| `test/`         | Unit tests                                                                                                                     |
| `site/`         | The GitHub Pages website and documentation                                                                                     |

## Checks

Run these before opening a pull request. The CI workflow (`.github/workflows/ci.yml`) runs the same ones, except the server tests, on every pull request.

```sh
npm run typecheck
npm run lint
npm run test:crypto
npm run test:iac
npm run test:docker
npm run test:hardening   # needs a POSIX sh (Linux, macOS, or Git Bash on Windows)
cd server && npm test    # only when you changed server/; needs Docker
```

Format the files you changed with Prettier: `npx prettier --write <files>`. Please do not run it over the whole repository in a feature pull request, because it reformats unrelated files and makes the diff hard to review.

## Rules for changes

### Security

Termos stores SSH keys and passwords, so some rules are not negotiable:

- The renderer has no Node access and no network access. Anything that talks to a host, a server, or the disk runs in `src/main/` and is reached through IPC.
- Every new IPC handler validates its arguments in the main process. Do not trust values sent by the UI.
- Secrets never go on a command line, in a log, or in an error message. Pass them through stdin or environment variables scoped to one process.
- Anything synced is encrypted on the device before it leaves. The server must never see plaintext. New vault collections go in `COLLECTIONS`, and in `SYNCED_COLLECTIONS` if they sync.
- MCP tools that change something on a host (run a command, restart a container, apply a plan) must call `approve()` so the user confirms them in the app.
- Changes to `src/main/crypto.ts`, `src/main/syncCrypto.ts`, `src/main/shareCodec.ts`, or the server's auth code need a test in `test/crypto.test.ts` or `server/test/`.
- Keep dependencies to a minimum. Explain in the pull request why a new one is needed.

### UI and text

- Follow [DESIGN.md](DESIGN.md): graphite surfaces, one amber accent for the main action and the active session, no emoji, monospace only for terminal output and code.
- Every user-facing string exists in both Indonesian (`id`) and English (`en`), in the `S` object of the file that uses it (`useT` in the renderer, `tr` in the main process).
- Write plain, short labels. Say what a button does ("Restart container"), not how it feels.

### Documentation

- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- Update [README.md](README.md) and `site/docs/index.html` when you add or change a feature.

## Commits and pull requests

- Branch from `termos-native` and open the pull request against it.
- Keep one topic per pull request. Split unrelated changes.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat(docker): restart containers from the host tab`, `fix(sftp): keep file mode on upload`, `docs(site): ...`, `chore(release): v0.8.0`.
- Fill in the pull request template, including how you tested the change. "Ran it against a real host" is worth saying; so is "only ran the unit tests".
- Include a screenshot for UI changes.

## Releases

Maintainers cut releases by pushing a `v*.*.*` tag; `.github/workflows/release.yml` builds and publishes the packages. Contributors do not need to bump the version.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE), the same as the project.
