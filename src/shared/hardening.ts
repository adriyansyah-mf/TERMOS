import type { HardeningProfile, HardeningStep } from './types'

/**
 * Server hardening checklists. A step has a `check` (exit 0 = already done) and an
 * optional `apply`. Commands run over their own SSH exec channel, without a TTY.
 */

export const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** Marker printed before the check/apply exit status so it survives sudo noise. */
export const HRC = '@@termos-hrc='
/** sudo prints this instead of its prompt; the password is sent only when it appears. */
export const SUDO_PROMPT = '@@termos-sudo@@'

/**
 * The shell command sent for one step. Root steps go through sudo when the login user
 * is not root: `-S` reads the saved password from stdin (never from the command line)
 * after sudo prints SUDO_PROMPT,
 * otherwise `-n` fails at once instead of waiting for a prompt that cannot be answered.
 */
export function stepCommand(
  cmd: string,
  opts: { root?: boolean; user: string; password?: boolean }
): string {
  const inner = `sh -c ${sq(cmd)}`
  const wrapped =
    !opts.root || opts.user === 'root'
      ? inner
      : opts.password
        ? `sudo -S -p '${SUDO_PROMPT}' ${inner}`
        : `sudo -n ${inner}`
  return `${wrapped} 2>&1; echo "${HRC}$?"`
}

export function splitStatus(out: string): { out: string; code: number } {
  const i = out.lastIndexOf(HRC)
  if (i < 0) return { out: out.trim(), code: -1 }
  return { out: out.slice(0, i).trim(), code: Number(out.slice(i + HRC.length).trim()) }
}

/** Last lines only: results are stored in the vault and synced. */
export function tailOutput(out: string, lines = 12, chars = 2000): string {
  return out.split('\n').slice(-lines).join('\n').slice(-chars)
}

export function newStep(): HardeningStep {
  return {
    id: Math.random().toString(36).slice(2, 10),
    title: '',
    check: '',
    apply: '',
    root: true
  }
}

const SSH_DROPIN = '/etc/ssh/sshd_config.d/10-termos-hardening.conf'
const RELOAD_SSH =
  'sshd -t && (systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || service ssh reload)'
const APT =
  'command -v apt-get >/dev/null || { echo "apt-get not found: this step is for Debian/Ubuntu"; exit 1; }'
// A drop-in only works when the main config includes the folder (Debian 12+, Ubuntu 22.04+).
const NEED_DROPIN =
  "grep -Eqi '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config.d/' /etc/ssh/sshd_config || { echo 'sshd_config does not include sshd_config.d; edit it by hand'; exit 1; }"

/** Starter checklist for Debian and Ubuntu servers. Users copy and edit it. */
export function baselineProfile(): Omit<HardeningProfile, 'id' | 'updatedAt'> {
  return {
    label: 'Linux baseline (Debian/Ubuntu)',
    description:
      'Common first steps for an internet-facing Debian or Ubuntu server. Read each command before running it.',
    steps: [
      {
        id: 'ssh-root',
        title: 'SSH: no root login',
        description:
          'Refuses to run when you are logged in as root, so you cannot lock yourself out. Log in as a sudo user first.',
        root: true,
        check: "sshd -T 2>/dev/null | grep -qi '^permitrootlogin no'",
        apply: [
          'if [ -z "$SUDO_USER" ] || [ "$SUDO_USER" = root ]; then echo "You are logged in as root. Create a sudo user and log in as it first."; exit 1; fi',
          NEED_DROPIN,
          `touch ${SSH_DROPIN}`,
          `sed -i '/^PermitRootLogin/d' ${SSH_DROPIN}`,
          `echo 'PermitRootLogin no' >> ${SSH_DROPIN}`,
          RELOAD_SSH
        ].join('\n')
      },
      {
        id: 'ssh-password',
        title: 'SSH: key login only (no passwords)',
        description:
          'Refuses to run unless your user has an authorized_keys file, so key login keeps working.',
        root: true,
        check: "sshd -T 2>/dev/null | grep -qi '^passwordauthentication no'",
        apply: [
          'U="${SUDO_USER:-$(id -un)}"',
          'H=$(getent passwd "$U" | cut -d: -f6)',
          '[ -s "$H/.ssh/authorized_keys" ] || { echo "$U has no ~/.ssh/authorized_keys; add your key first"; exit 1; }',
          NEED_DROPIN,
          `touch ${SSH_DROPIN}`,
          `sed -i '/^PasswordAuthentication/d;/^KbdInteractiveAuthentication/d' ${SSH_DROPIN}`,
          `printf 'PasswordAuthentication no\\nKbdInteractiveAuthentication no\\n' >> ${SSH_DROPIN}`,
          RELOAD_SSH
        ].join('\n')
      },
      {
        id: 'updates',
        title: 'Automatic security updates',
        root: true,
        check:
          'dpkg -s unattended-upgrades >/dev/null 2>&1 && grep -qs \'Unattended-Upgrade "1"\' /etc/apt/apt.conf.d/20auto-upgrades',
        apply: [
          APT,
          'export DEBIAN_FRONTEND=noninteractive',
          'apt-get update -qq && apt-get install -y -qq unattended-upgrades',
          `printf 'APT::Periodic::Update-Package-Lists "1";\\nAPT::Periodic::Unattended-Upgrade "1";\\n' > /etc/apt/apt.conf.d/20auto-upgrades`
        ].join('\n')
      },
      {
        id: 'firewall',
        title: 'Firewall on (ufw), SSH allowed',
        description:
          'Allows the port sshd listens on before enabling, then denies other incoming traffic.',
        root: true,
        check: "ufw status 2>/dev/null | grep -q 'Status: active'",
        apply: [
          APT,
          'export DEBIAN_FRONTEND=noninteractive',
          'command -v ufw >/dev/null || { apt-get update -qq && apt-get install -y -qq ufw; }',
          "P=$(sshd -T 2>/dev/null | awk '/^port /{print $2}')",
          'for p in ${P:-22}; do ufw allow "$p/tcp"; done',
          'ufw default deny incoming',
          'ufw default allow outgoing',
          'ufw --force enable'
        ].join('\n')
      },
      {
        id: 'fail2ban',
        title: 'fail2ban running',
        root: true,
        check: 'systemctl is-active --quiet fail2ban',
        apply: [
          APT,
          'export DEBIAN_FRONTEND=noninteractive',
          'apt-get update -qq && apt-get install -y -qq fail2ban',
          'systemctl enable --now fail2ban'
        ].join('\n')
      },
      {
        id: 'sysctl',
        title: 'Kernel network hardening (sysctl)',
        root: true,
        check:
          '[ "$(sysctl -n net.ipv4.tcp_syncookies)" = 1 ] && [ "$(sysctl -n net.ipv4.conf.all.accept_redirects)" = 0 ] && [ "$(sysctl -n net.ipv4.conf.all.send_redirects)" = 0 ] && [ "$(sysctl -n kernel.kptr_restrict)" -ge 1 ]',
        apply: [
          "cat > /etc/sysctl.d/90-termos-hardening.conf <<'EOF'",
          'net.ipv4.tcp_syncookies = 1',
          'net.ipv4.conf.all.accept_redirects = 0',
          'net.ipv4.conf.default.accept_redirects = 0',
          'net.ipv4.conf.all.send_redirects = 0',
          'net.ipv4.conf.all.rp_filter = 1',
          'kernel.kptr_restrict = 2',
          'kernel.dmesg_restrict = 1',
          'EOF',
          'sysctl --system >/dev/null'
        ].join('\n')
      },
      {
        id: 'empty-passwords',
        title: 'No accounts with an empty password',
        description: 'Check only: fix any account it lists by hand.',
        root: true,
        check: '! awk -F: \'($2 == "") {print $1; found=1} END {exit !found}\' /etc/shadow',
        apply: ''
      }
    ]
  }
}
