# Termos

A desktop SSH client for sysadmins. Keep hosts, keys and passwords in one encrypted vault, open SSH/Telnet/Serial terminals, move files over SFTP, manage port forwarding, and control Proxmox VMs and containers from a single app. Sync across devices and share with your team through a server you run yourself.

Termos runs on Linux, Windows and macOS. The optional sync server runs in Docker.

Website and documentation: <https://adriyansyah-mf.github.io/TERMOS/>.

- [Features](#features)
- [Installation](#installation)
- [Getting started](#getting-started)
- [Feature guide](#feature-guide)
- [Self-hosted sync server](#self-hosted-sync-server)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Data location and backup](#data-location-and-backup)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Building from source](#building-from-source)
- [Project layout](#project-layout)
- [Not available yet](#not-available-yet)
- [License](#license)

## Features

### Connections

| Protocol | Details |
|---|---|
| SSH | Built-in engine (ssh2): password, key, SSH agent, agent forwarding, keyboard-interactive, automatic TOTP 2FA codes (Google Authenticator QR import), environment variables, keepalive, X11 forwarding |
| SSH via system OpenSSH | For SSH certificates and FIDO2/YubiKey keys (`ssh` on PATH) |
| Post-quantum key exchange | `mlkem768x25519-sha256` supported by the built-in engine |
| Jump hosts | Chain several hosts (equivalent to `ProxyJump`) |
| Proxy | SOCKS4, SOCKS5, HTTP CONNECT, or a command (`ProxyCommand`) |
| Mosh | Through the system `mosh` binary |
| Telnet | Including window size (NAWS) and terminal type negotiation |
| Serial | `/dev/ttyUSB*` and `COM*` ports, baud rates from 1200 to 230400 |
| Local terminal | Default shell (`$SHELL` on Linux/macOS, PowerShell/cmd on Windows) |

### Terminal

- Tabs, and up to 6 split panes per tab with grid, column or row layouts; drag panes to reorder
- Save the current tabs and panes as a workspace and reopen it later
- Command palette (`Ctrl+K` or `Ctrl+Shift+P`) for hosts, workspaces, snippets and actions
- On-screen search, clear screen, configurable scrollback
- App-wide themes: sidebar, buttons, tables, dialogs and menu icons all follow the theme (Termos Graphite, Termos Ember, Tokyo Night, Catppuccin Mocha, Nord, Dracula, Solarized Dark, One Light). The terminal palette can be chosen separately per host
- One-click reconnect when a connection drops
- Copy/paste with `Ctrl+Shift+C` / `Ctrl+Shift+V`, or right-click (copies when there is a selection, pastes otherwise)
- Per-host charset (UTF-8, Latin-1 and others)
- Optional per-host session log to file
- Session recording to asciinema `.cast` files, with a built-in player
- trzsz file transfer and drag-and-drop upload straight into a terminal pane
- Confirmation guard for dangerous commands on hosts marked as production

### Side panels

- **Host monitor**: live CPU, memory, swap, disk, load and network for the connected host
- **Containers**: list Docker, Podman and Kubernetes containers on the host and open a shell in one click
- **SFTP**: file browser next to the terminal (see below)

### Docker and Podman

- Detected on each SSH session; a **Docker** button appears when the host has Docker or Podman
- All containers with state, ports, CPU and memory; start, stop, restart, pause, resume, kill, remove
- Logs with auto refresh, inspect as JSON, open a shell in a new pane
- Images: list, pull, remove, and run a container with ports, environment, volumes and restart policy

### Server hardening

- Hardening profiles: checklists whose steps have a check command and an apply command
- Debian / Ubuntu baseline to start from (SSH, automatic updates, ufw, fail2ban, sysctl, empty passwords)
- Automatic checklist per host, and **Start auto hardening** to apply the pending steps in order
- Profiles and results are stored in the encrypted vault and sync

### Hosts and vault

- Nested groups; group settings (user, port, key, proxy, jump host, theme) are inherited by the hosts inside
- Tags, search, sort by name, address or last used
- Distro badge on host cards
- Quick connect: type `user@address:port` without saving a host
- Import from `~/.ssh/config` (Host, HostName, User, Port, IdentityFile, ProxyJump, ForwardAgent)
- Import from PuTTY, MobaXterm, SecureCRT and CSV
- Login snippets: commands that run automatically after connecting

### Keychain

- Generate Ed25519, ECDSA P-256 or RSA 4096 keys
- Import keys from a file or pasted text (including passphrase-protected keys and `*-cert.pub` certificates)
- Identities: a username plus password/key shared by many hosts
- Proxy list
- Copy the public key, or the command that installs it into `authorized_keys`

### SFTP

- Panel beside the terminal: browse folders, upload, download (files and folders), drag and drop files from the desktop
- Two-pane mode: tick **Two panes** to list a local folder beside the remote one, then send files with **→ Upload** and **← Download**
- Create folders, rename, delete, change permissions (`chmod`)
- Open and edit text files in place (up to 2 MB, save with `Ctrl+S`)
- Transfer progress

### Port forwarding

- Local (`-L`), Remote (`-R`) and Dynamic/SOCKS5 (`-D`)
- Start and stop manually, or automatically when a host connects

### Snippets and history

- Save frequently used commands; run them in the active pane or broadcast to every pane at once
- Variables: `{{name}}` or `{{name:default}}` in a snippet are asked when it runs
- Per-host command history (lines typed at a password prompt are not recorded)

### Proxmox VE

- Log in with an API token or username/password; self-signed certificates are pinned the first time you trust them
- View nodes, VMs and containers with CPU, RAM, disk, uptime and tags
- Start, shutdown, reboot, suspend, resume and force stop
- Snapshots: create, roll back, delete
- Per-node task log
- SSH to a node (custom SSH port supported), `pct enter` into a container, VM serial console (`qm terminal`), noVNC web console
- Save a VM or container as an SSH host
- **Infrastructure as Code**: write Terraform or OpenTofu in a built-in editor and run init, validate, format, plan, apply and destroy against the server, with live output

### AI agents (MCP)

- One-click local MCP server in **Settings > MCP server** for Claude Code, Claude Desktop, Cursor and other MCP clients
- Tools: hosts, commands, snippets, files over SFTP, Docker containers and logs, hardening status / check / apply, Proxmox resources and guest actions, Terraform files and runs
- Listens on `127.0.0.1` only with a bearer token; credentials are never handed to the agent; commands and file writes ask for approval
- Setup and client config: [MCP guide](https://adriyansyah-mf.github.io/TERMOS/docs/#mcp)

### Local security

- Encrypted vault (Argon2id + XChaCha20-Poly1305) protected by a master password
- Optional: unlock the vault through the system keychain (gnome-keyring/KWallet/Windows)
- Auto-lock after inactivity (default 15 minutes), and when the computer sleeps or the screen locks
- SSH host key verification, with a warning when a host key changes
- Interface language selectable in Settings: English or Bahasa Indonesia (stored in `prefs.json`, also applies on the lock screen)

### Sync and teams (requires your own server)

- Sync the vault across devices with end-to-end encryption: the server only stores encrypted data
- Team vaults: share hosts, keys, identities, groups and snippets with team members
- Fingerprint verification when adding members
- Live terminal session sharing through a link; viewers can optionally be allowed to type
- List logged-in devices, revoke a device, change the account password

## Installation

Download the latest files from the [Releases](https://github.com/adriyansyah-mf/TERMOS/releases) page.

| System | File | How to install |
|---|---|---|
| Debian, Ubuntu, Kali, Mint | `termos-<version>-amd64.deb` | `sudo apt install ./termos-<version>-amd64.deb` |
| Fedora, RHEL, Rocky, openSUSE | `termos-<version>-x86_64.rpm` | `sudo dnf install ./termos-<version>-x86_64.rpm` (openSUSE: `sudo zypper install ./termos-<version>-x86_64.rpm`) |
| Other Linux | `termos-<version>-x86_64.AppImage` | `chmod +x termos-<version>-x86_64.AppImage`, then run it |
| NixOS | `termos-<version>.nix` | `nix-build termos-<version>.nix`, then `./result/bin/termos` |
| Windows 10/11 (64-bit) | `termos-<version>-setup-x64.exe` | Run the installer |
| macOS 12+ (Apple Silicon) | `termos-<version>-arm64.dmg` | Open the DMG and drag Termos to Applications |
| macOS 12+ (Intel) | `termos-<version>-x64.dmg` | Open the DMG and drag Termos to Applications |

Linux and Windows builds are x86_64; macOS is available for arm64 and x64.

### Verifying downloads

Every release includes `SHA256SUMS` and a GitHub Actions build attestation.

```sh
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify termos-<version>-amd64.deb --repo adriyansyah-mf/TERMOS
```

The attestation proves the file was built by the workflow in this repository from the recorded commit, not uploaded by hand.

### Requirements

- Linux: a modern glibc (Ubuntu 22.04+, Debian 12+, Fedora 38+ or equivalent). The `.deb`/`.rpm` packages install `libsecret`, `nss` and `libXtst` automatically.
- Optional: `mosh` for Mosh connections, the OpenSSH client (`ssh`) for the OpenSSH engine, gnome-keyring or KWallet to unlock the vault without a password.
- Windows: Windows 10 1809 or newer (ConPTY).
- macOS: macOS 12 or newer. The DMG is not signed: right-click the app and choose Open the first time, or remove the quarantine flag with `xattr -d com.apple.quarantine /Applications/Termos.app`.
- NixOS: `termos-<version>.nix` builds from the same release `.deb` (`dpkg` + `autoPatchelfHook`) and needs unprivileged user namespaces (the NixOS default) for the Chromium sandbox. If they are disabled on your system, run `termos --no-sandbox`.

## Getting started

1. **Create a vault.** On first launch Termos asks for a master password (at least 8 characters). Everything is encrypted with it. The password cannot be recovered: if you forget it, the vault cannot be opened.
2. **Add a host.** Open Hosts and click **New host**: enter a name, address and username, then a password or key. Or click **Import ~/.ssh/config**.
3. **Connect.** Double-click the host row, press Enter, or click **Connect**. On the first connection Termos shows the host key fingerprint; compare it, then choose **Trust**.
4. **Try quick connect.** Press `Ctrl+K`, type `root@192.168.1.10` and press Enter.

## Feature guide

### Groups and setting inheritance

Create a group (**New group**) and fill in the settings shared by every host inside, for example username `deploy` and key `office-key`. Hosts in the group with an empty field automatically use the group's value. The host form shows "Inherited from group ..." under inherited fields.

### SSH keys

1. Open **Keychain** and click **New SSH key**. Pick Ed25519 (recommended), give it a name and an optional passphrase.
2. Click **Public key**, then **Copy install command**. Run that command once on the server (logged in with a password).
3. In the host form, choose the key in the **SSH key** field.

For SSH certificates or YubiKey/FIDO2, paste the key and its certificate, then choose **SSH engine: System OpenSSH** in the host form.

### Two-factor login (Google Authenticator / TOTP)

For servers that ask for a `Verification code:` after the password (for example `pam_google_authenticator`), Termos can answer the code itself:

1. In the host (or group) form, find **2FA / Google Authenticator (TOTP)**.
2. Click **Scan QR from image…** and pick a screenshot of the enrollment QR code, or paste the screenshot with `Ctrl+V`, or drop it on the field. A base32 secret or an `otpauth://totp/...` link can also be typed in. Google Authenticator export QR codes (`otpauth-migration://`) work too; if one holds several accounts, pick the right one.
3. Check that the code shown under the field matches your authenticator app.
4. Choose **Send the 2FA code as**:
   - **Verification code** (default): the code answers a `Verification code:` prompt. The `Password:` prompt always gets your password (saved, or typed when none is saved).
   - **The password**: the server's password *is* the authenticator code, even if a password is saved.
   - **Password + code**: the saved password followed by the code, typed as one password (common with RADIUS setups).
5. Save.

On connect, the code is sent automatically (built-in engine, System OpenSSH engine and Mosh). If the server rejects it, Termos stops and asks you to type the code. A second connection within the same 30 seconds (terminal plus SFTP) sends the next period's code, because the server refuses a code that was already used. TOTP depends on the clock: keep the computer's time synced. The secret is stored in the encrypted vault, like passwords.

### Jump hosts and proxies

In the host form, under **Jump host**, add the intermediate hosts in order. Termos connects to the first host, then forwards the connection to the next, the same as `ssh -J`.

Proxies are created in **Keychain**, under Proxy, and selected in the host form. The **Command** type accepts `%h` (host), `%p` (port) and `%r` (user), for example `nc -X 5 -x proxy:1080 %h %p`.

### Workspaces and split panes

Split a tab into up to 6 panes and pick a grid, columns or rows layout; drag panes to reorder them. Save the arrangement as a workspace and reopen it from the command palette.

### Command palette

Press `Ctrl+K` (or `Ctrl+Shift+P`) and start typing. It searches hosts, workspaces, snippets and app actions. Typing `user@host:port` connects directly.

### Session recording

Turn on recording for a session to save it as an asciinema `.cast` file. Recordings can be replayed in the built-in player.

### Host monitor and containers

While connected to an SSH host, open the side panels from the terminal toolbar. The monitor shows CPU, memory, swap, disk, load and network. The container panel lists Docker, Podman and Kubernetes containers and opens a shell in the one you pick. If none of `docker`, `podman` or `kubectl` is usable on the host, the panel says so.

### Docker manager

When the host has `docker` or `podman`, a **Docker** (or **Podman**) button appears in the terminal toolbar. It lists every container with status, ports, CPU and memory and lets you start, stop, restart, pause, kill or remove them, read logs (with auto refresh), inspect, and open a shell in a new pane. The **Images** tab pulls, removes and runs images; **Run container** takes ports, environment, volumes and a restart policy, and every value is validated and quoted before it reaches the host. *Permission denied* means the SSH user may not use the Docker socket: add it to the `docker` group.

### Server hardening

Open **Hardening** in the sidebar. Start from **Add the Linux baseline example** or write a profile: each step has a check command (exit 0 = done) and an optional apply command, and can run as root. **Check** runs the checks on a host without changing anything; **Start auto hardening** applies the pending steps one at a time, re-checks each, and stops at the first failure. Root steps use `sudo` when the login user is not root: the host's saved password is sent on stdin only when sudo asks for it; without one, sudo must be `NOPASSWD`. The baseline refuses to turn off root login while you are logged in as root, or password login when your user has no `authorized_keys`. Profiles and results live in the vault and sync. Details: [hardening guide](https://adriyansyah-mf.github.io/TERMOS/docs/#hardening).

### Production guard

Mark a host as production and Termos asks for confirmation before sending commands that match dangerous patterns.

### Importing hosts

Use **Import** in the Hosts view to bring in hosts from `~/.ssh/config`, PuTTY, MobaXterm, SecureCRT or a CSV file.

Cloud hosts come from the vendor CLIs, which must already be installed and signed in:

- **AWS EC2** uses `aws ec2 describe-instances` (running instances; public IP, or private IP if none)
- **DigitalOcean** uses `doctl compute droplet list` (active droplets; tags are kept)
- **Azure VMs** uses `az vm list --show-details` (running VMs)

Port knocking is set per host under the host form's connection settings. Knocks run before the SSH connection on the first hop.

### SFTP

While connected to a saved SSH host, click **SFTP** in the terminal toolbar. Click to select (Ctrl+click for several), double-click or press Enter to open a folder or file. Drag files from your file manager onto the panel to upload.

### Port forwarding

Open **Port forwarding** and click **New rule**:

| Type | Example | Meaning |
|---|---|---|
| Local | bind `127.0.0.1:5432`, target `127.0.0.1:5432` | A database on the server is reachable from your laptop at `localhost:5432` |
| Remote | server bind `0.0.0.0:8080`, target `127.0.0.1:3000` | An app on your laptop (port 3000) is reachable from the server on port 8080 |
| Dynamic | bind `127.0.0.1:1080` | A SOCKS5 proxy on your laptop; traffic exits through the server |

Tick a rule in the host form (**Automatic port forwarding**) to start it every time that host connects.

### Snippets

Open **Snippets** and create a command (multi-line is fine). In a terminal tab, the **Snippet** button runs it in the active pane. If the tab has several panes, tick **Broadcast snippet** to send it to all of them.

### Proxmox

1. In Proxmox: **Datacenter > Permissions > API Tokens > Add**. Pick a user (for example `root@pam`) and name the token (for example `termos`). If **Privilege Separation** is ticked, give the token its own role under **Permissions > Add > API Token Permission** (for example path `/`, role `PVEVMAdmin` to control VMs, or `PVEAuditor` for read-only).
2. In Termos: open **Proxmox**, then **New server**. Enter the URL (`https://proxmox-ip:8006`), the token ID (`root@pam!termos`) and the secret.
3. **Test connection**. If the certificate is self-signed, Termos shows its SHA-256 fingerprint; compare it with **Datacenter > node > System > Certificates**, then **Trust & retest**.
4. For the **SSH** button on a node, set **SSH host for node** to a saved host, or leave it empty (Termos SSHes as `root` to the node IP).

`pct enter` (containers) and **Serial** (VMs; needs a serial console enabled on the VM) run over SSH to the node. **SSH** on a VM uses the IP reported by the QEMU guest agent or the container interface.

#### Creating VMs with Terraform

Needs `terraform` or `tofu` on your `PATH`. Open **Proxmox > Infrastructure as Code**.

1. **Init** downloads the [`bpg/proxmox`](https://registry.terraform.io/providers/bpg/proxmox/latest) provider. The starter `main.tf` already declares it.
2. Write resources in the editor, or pick **Insert example** (VM cloned from a template, empty VM with an ISO, LXC container). The node, first VM template and a storage are filled in from your server.
3. **Validate**, then **Plan**. **Apply** is enabled only after a plan, and applies exactly that plan. Editing the code discards it.
4. **Destroy** removes everything the code manages, after a confirmation.

The server's endpoint and credentials reach the provider through environment variables (`PROXMOX_VE_*`); they are not written to any file. Files live in Termos's data folder under `iac/<server>/` (**Open folder**), and the Terraform state there is **not encrypted**. Some provider features (uploading files, importing disks) also need SSH access; add an `ssh` block to the `provider "proxmox"` section for those.

### Syncing across devices

1. Run the server (see [Self-hosted sync server](#self-hosted-sync-server)).
2. Open **Sync & team** (`Ctrl+8`): enter the server address, **Check server**, then **Register new account**. The account password is different from the vault master password and must be at least 10 characters.
3. On another device, open Termos, create a vault, then **Sign in** with the same account.

Synced: hosts, groups, keys, identities, proxies, snippets, forwarding rules, known hosts and Proxmox servers. Command history and display settings stay on each device.

### Teams

1. **Sync & team**, **New team**.
2. Open **Members**, **Add member**, and type your teammate's username. Termos shows the fingerprint of their account key; ask your teammate to read out the **Your account fingerprint** from their own Termos over a call or chat. Add them only if the two match.
3. Move items into the team with the **Stored in** field in the host/group/identity/snippet form, or in the key details.

Keys and identities used by team hosts must also be in the same team so other members can connect.

### Live session sharing

1. In a terminal tab, click **Share**. Tick **Allow viewers to type** if needed, then **Start sharing**.
2. Send the link that appears to your teammate (they need an account on the same server).
3. Your teammate opens **Hosts**, **Join shared session**, and pastes the link.

You can revoke typing permission, remove a viewer or stop sharing at any time from the same dialog.

## Self-hosted sync server

The server lives in [`server/`](server/): Node.js + PostgreSQL 17, run with Docker Compose. In short:

```sh
git clone https://github.com/adriyansyah-mf/TERMOS.git
cd TERMOS/server
./setup.sh                      # creates the database password (Docker secret) and .env
docker compose up -d --build    # API on 127.0.0.1:8080
```

For internet access with automatic HTTPS, set `TERMOS_DOMAIN` in `.env` and run:

```sh
docker compose --profile https up -d --build
```

The first account to register becomes the admin. After that, other people register with one-time invites created by the admin under **Sync & team > Server admin**. Configuration, backup and update details are in [`server/README.md`](server/README.md).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+1` to `Ctrl+9` | Switch menu: Hosts, Keychain, Snippets, Port forwarding, Proxmox, Known hosts, History, Sync & team, Settings |
| `Ctrl+K` / `Ctrl+Shift+P` | Command palette and quick connect (`Cmd` on macOS) |
| `Ctrl+Shift+T` | New local terminal |
| `Ctrl+Shift+W` | Close the active tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste in the terminal |
| Right-click in terminal | Copy the selection, or paste if nothing is selected |
| Middle-click on a tab | Close the tab |
| `Enter` on a host row | Connect |
| `Ctrl+S` in the SFTP editor | Save the file |
| `Esc` | Close a dialog |

## Data location and backup

| System | Folder |
|---|---|
| Linux | `~/.config/Termos/data/` |
| Windows | `%APPDATA%\Termos\data\` |
| macOS | `~/Library/Application Support/Termos/data/` |

Contents:

- `vault.json`: the whole vault, encrypted with the master password. This is the only file you need to back up.
- `quick-unlock.bin`: the vault key wrapped by the system keychain (only if that feature is enabled).
- `logs/`: session logs (only for hosts that enable them).

The interface language (`id`/`en`) is stored in `prefs.json`, one folder above `data/`; it is not sensitive and does not need a backup. To back up, just copy `vault.json`. It cannot be opened without the master password, so it is safe to keep in the cloud, but do not lose the password.

## Security

A summary follows; the threat model, cryptography and limits are detailed in [SECURITY.md](SECURITY.md).

- Local vault: Argon2id (64 MiB, 3 passes) + XChaCha20-Poly1305.
- Sync: the encryption key is derived from the account password on the device and never sent; the server only stores ciphertext bound to the record's ID and time, so it cannot be silently altered.
- Teams: the team key is sealed to each member's X25519 key, with fingerprint verification.
- Session sharing: the key exists only in the link; frames are bound to direction and sequence number (they cannot be replayed or reflected by the relay).
- App: Electron 44 with sandbox, strict CSP, no network access from the UI, security fuses, auto-lock.
- Server: PostgreSQL on an internal network, read-only non-root containers, rate limiting, quotas, HTTPS.

## Troubleshooting

**The AppImage will not start on Ubuntu 22.04+.** AppImage needs FUSE 2: `sudo apt install libfuse2` (Ubuntu 24.04: `libfuse2t64`). Alternatively, use the `.deb`.

**The AppImage exits with a sandbox message.** On some distros user namespaces are restricted (for example AppArmor on Ubuntu 24.04). Use the `.deb`/`.rpm` package, or run `./termos-*.AppImage --no-sandbox` (this disables the Chromium sandbox for the UI).

**Windows SmartScreen warns about the installer.** The installer is not signed with a code signing certificate. Choose **More info > Run anyway** after verifying `SHA256SUMS`.

**macOS says the app cannot be opened.** The DMG is not signed. Right-click the app and choose Open, or run `xattr -d com.apple.quarantine /Applications/Termos.app`.

**"System keychain unavailable".** Unlocking with the keychain needs a running gnome-keyring or KWallet. Without one, Termos deliberately refuses because Electron's fallback storage is not safe. The master password still works.

**"Host key CHANGED".** The server's fingerprint differs from the stored one. If the server was reinstalled, delete its entry in **Known hosts** and connect again. Otherwise, do not continue.

**Proxmox: "Self-signed certificate not trusted yet".** Normal for a fresh Proxmox. Compare the fingerprint with Proxmox's Certificates page before trusting it.

**Sync: "Servers on the internet must use https://".** Termos only accepts `http://` for localhost and local-network addresses. Deploy the server with the `https` profile.

**Sync login or vault unlock feels slow (2 to 3 seconds).** By design: Argon2id with 64 MiB slows down password guessing.

## Building from source

Requirements: Node.js 24, Git, Python 3, a C/C++ compiler (`build-essential` on Debian/Ubuntu, Visual Studio Build Tools on Windows). For `.rpm` packages: `rpm` (`rpmbuild`).

```sh
git clone https://github.com/adriyansyah-mf/TERMOS.git
cd TERMOS
npm ci                 # installs dependencies and compiles node-pty/serialport for Electron
npm run dev            # run in development mode
```

Other commands:

| Command | Purpose |
|---|---|
| `npm run typecheck` | TypeScript checks |
| `npm run lint` | ESLint |
| `npm run test:crypto` | Cryptography unit tests |
| `npm run test:iac` / `test:docker` / `test:hardening` | Terraform, Docker and hardening unit tests |
| `npm run build:linux` | AppImage, deb and rpm packages into `dist/` |
| `npm run build:win` | Windows installer into `dist/` |
| `npm run build:mac` | macOS DMG into `dist/` (on macOS) |
| `cd server && npm test` | Server tests (starts a temporary PostgreSQL in Docker) |

### Cutting a release

The workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) builds every package on GitHub Actions:

```sh
git tag v0.2.0
git push origin v0.2.0
```

The workflow runs a dependency audit, typecheck, lint and the crypto tests, builds the packages, and publishes a release containing the files, `SHA256SUMS` and attestations. Run it manually from the Actions tab for a test build without creating a release.

## Project layout

```
src/
  main/            Electron main process: vault, crypto, SSH/Telnet/Serial/PTY sessions,
                   SFTP, port forwarding, Proxmox, sync, session sharing, host monitor,
                   recordings, importers, IPC
  preload/         IPC bridge exposed to the UI (contextBridge)
  renderer/        React UI: views/ (pages), components/ (terminal, SFTP, palette, dialogs)
  shared/          data types and API definitions shared by main and UI
server/            self-hosted sync server (Node.js + PostgreSQL, Docker)
test/              unit tests (crypto, Terraform, Docker, hardening)
build/             icons and packaging hooks (Electron fuses)
patches/           patch-package patches (ssh2 post-quantum key exchange)
DESIGN.md          UI design direction
SECURITY.md        threat model and security details
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and the rules for changes, and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Not available yet

- Android/iOS apps
- Command autocomplete

## License

This project is licensed under the [MIT License](LICENSE).
