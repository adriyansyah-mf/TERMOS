# Changelog

All notable changes to Termos are listed here. Versions follow [Semantic Versioning](https://semver.org/).
Releases before 0.6.0 are described on the [GitHub releases page](https://github.com/adriyansyah-mf/TERMOS/releases).

## [Unreleased]

## [0.8.2] - 2027-01-02

### Added

- **Restart and Stop in the Containers panel.** Docker and Podman containers listed in the side panel now have **Restart** and **Stop** next to **Open shell**. The full set (start, pause, kill, remove, logs) stays in the **Docker** button.
- **Syntax highlighting in the Infrastructure as Code editor.** Terraform / OpenTofu (HCL) code is colored: blocks, attributes, strings, `${}` interpolation, numbers, `true` / `false` / `null`, functions, references such as `var.` and `local.`, and comments.

### Fixed

- **Dialogs close with Esc again while a terminal has focus.** The terminal swallowed the key, so dialogs such as the Docker manager could not be closed with Esc. With two dialogs open, Esc closes only the top one, and the key is no longer sent to the shell.
- **The Docker manager has a Close button.**

## [0.8.1] - 2027-01-02

### Fixed

- **2FA no longer replaces the password.** With a TOTP secret set and no saved password, the default mode sent the authenticator code at the `Password:` prompt, so you could not log in with your password. The password prompt now always gets your password (saved, or asked for), and the code only answers a `Verification code:` prompt. Hosts whose password *is* the code should pick **The password** in **Send the 2FA code as**.

## [0.8.0] - 2027-01-02

### Added

- **Server hardening.** A new **Hardening** view holds checklists (profiles) whose steps have a check command and an apply command. Each SSH host shows which steps are done; **Check** runs the checks and **Start auto hardening** applies the pending steps in order, re-checking each and stopping at the first failure. Includes a Debian / Ubuntu baseline with lockout guards. Profiles and results are stored in the vault and sync. Root steps use sudo; a saved password is sent on stdin only when sudo asks.
- **Docker manager.** Hosts with Docker or Podman get a **Docker** button in the terminal toolbar: all containers with state, ports, CPU and memory; start, stop, restart, pause, kill, remove; logs, inspect, shell; images pull, remove and run with ports, environment, volumes and restart policy.
- **More MCP tools.** `docker_list_containers`, `docker_logs`, `docker_container_action`, `list_hardening_profiles`, `hardening_status`, `hardening_check`, `hardening_apply`, `proxmox_list_resources`, `proxmox_guest_action`, `iac_list_files`, `iac_read_file`, `iac_write_file` and `iac_run`. Anything that changes a host asks for approval.
- **New logo and app icon.**
- **Infrastructure as Code for Proxmox.** **Proxmox > Infrastructure as Code** has a code editor and runs Terraform or OpenTofu (from your `PATH`) against the selected server: init, validate, format, plan, apply and destroy with live output. Apply uses the saved plan and is disabled after an edit. Starter code for a cloned VM, an ISO VM and an LXC container. Credentials reach the `bpg/proxmox` provider through environment variables, not files.
- **Contributor guides.** `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue forms for bugs and feature requests, a pull request template, and a CI workflow that runs typecheck, lint and tests on every pull request.

## [0.7.1] - 2027-01-02

### Security

- Updated `ws` to 8.23.4 (several denial-of-service advisories) and `semver` to 7.8.6.

0.7.0 was tagged but never published: its build stopped at the dependency audit. 0.7.1 is the first release with the 0.7.0 features below.

## [0.7.0] - 2027-01-02

### Added

- **MCP server for AI agents.** **Settings > MCP server** starts a local Model Context Protocol server (`127.0.0.1`, bearer token) so Claude Code, Claude Desktop, Cursor and other MCP clients can use your saved SSH hosts. Tools: `list_hosts`, `run_command`, `list_snippets`, `run_snippet`, `list_directory`, `read_file`, `write_file`. Commands and file writes ask for approval first; credentials are never returned. Ready-to-copy client config, recent activity log, optional auto-start when the vault unlocks. The server stops when the vault locks.
- **Snippet variables.** Write `{{name}}` or `{{name:default}}` in a snippet; Termos asks for the values when it runs. Login snippets use the defaults.
- **Project website** with the full feature list and documentation.

### Fixed

- On Windows without Pageant running, password and key logins no longer fail with "Failed to retrieve identities from agent".

## [0.6.1] - 2026-12-29

### Added

- **2FA code as the password.** A new **Send the 2FA code as** setting for hosts whose SSH password *is* the authenticator code (**The password**), or the saved password followed by the code (**Password + code**). **Automatic** now also sends the code at the `Password:` prompt when no password is saved. Works with both the `password` and `keyboard-interactive` methods, and with the System OpenSSH and Mosh engines.

### Fixed

- With a TOTP secret set, Termos first asks the server which login methods it accepts, so a one-time code is never spent on a method the server would refuse.

## [0.6.0] - 2026-12-29

### Added

- **Two-factor login (TOTP / Google Authenticator).** A new **2FA** field in the host and group form stores a TOTP secret. When the server asks for a `Verification code:`, Termos fills it in automatically, for the built-in engine, the System OpenSSH engine and Mosh.
  - Import the secret by scanning a QR image (file picker, paste a screenshot with `Ctrl+V`, or drag and drop), or type a base32 secret or `otpauth://totp/...` link.
  - Google Authenticator export QR codes (`otpauth-migration://`) are supported; pick the account when the export holds several.
  - Live code preview with a countdown, so you can check it against your phone before saving.
  - SHA1, SHA256 and SHA512, 6 to 8 digits and custom periods (verified against the RFC 6238 test vectors).
  - A second connection within the same 30 s window (terminal plus SFTP, or a reconnect) sends the next period's code, so `pam_google_authenticator`'s reuse protection does not reject it.
  - If the server rejects the code, Termos stops retrying and asks you to type it.
- **Two-pane SFTP.** Tick **Two panes** to list a local folder beside the remote one, and move files with **→ Upload** and **← Download**.
- **Cloud host import** from AWS EC2 (`aws`), DigitalOcean (`doctl`) and Azure VMs (`az`). The tools must already be installed and signed in. Running instances only; DigitalOcean tags are kept.
- **Port knocking field** in the host form (TCP or UDP steps, first hop only).

### Fixed

- Empty port-knocking rows (port 0) left in the host form are now skipped instead of being knocked.
- A keyboard-interactive round with no prompts no longer opens an empty dialog.

[0.7.1]: https://github.com/adriyansyah-mf/TERMOS/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/adriyansyah-mf/TERMOS/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/adriyansyah-mf/TERMOS/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/adriyansyah-mf/TERMOS/compare/v0.5.1...v0.6.0
