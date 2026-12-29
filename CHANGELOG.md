# Changelog

All notable changes to Termos are listed here. Versions follow [Semantic Versioning](https://semver.org/).
Releases before 0.6.0 are described on the [GitHub releases page](https://github.com/adriyansyah-mf/TERMOS/releases).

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

[0.6.1]: https://github.com/adriyansyah-mf/TERMOS/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/adriyansyah-mf/TERMOS/compare/v0.5.1...v0.6.0
