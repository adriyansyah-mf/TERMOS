/** Distro badge for a host card: brand colour plus a short mark, from the detected os-release ID. */
const DISTROS: Record<string, { name: string; mark: string; bg: string; fg?: string }> = {
  ubuntu: { name: 'Ubuntu', mark: 'Ub', bg: '#e95420' },
  debian: { name: 'Debian', mark: 'De', bg: '#a80030' },
  raspbian: { name: 'Raspberry Pi OS', mark: 'Pi', bg: '#c51a4a' },
  centos: { name: 'CentOS', mark: 'Ce', bg: '#932279' },
  rhel: { name: 'Red Hat', mark: 'RH', bg: '#ee0000' },
  fedora: { name: 'Fedora', mark: 'Fe', bg: '#3c6eb4' },
  rocky: { name: 'Rocky Linux', mark: 'Ro', bg: '#10b981' },
  almalinux: { name: 'AlmaLinux', mark: 'Al', bg: '#0f4266' },
  ol: { name: 'Oracle Linux', mark: 'Ol', bg: '#c74634' },
  amzn: { name: 'Amazon Linux', mark: 'Am', bg: '#ff9900', fg: '#1b1b1b' },
  arch: { name: 'Arch Linux', mark: 'Ar', bg: '#1793d1' },
  manjaro: { name: 'Manjaro', mark: 'Mj', bg: '#35bf5c', fg: '#1b1b1b' },
  alpine: { name: 'Alpine', mark: 'Ap', bg: '#0d597f' },
  opensuse: { name: 'openSUSE', mark: 'Su', bg: '#73ba25', fg: '#1b1b1b' },
  'opensuse-leap': { name: 'openSUSE Leap', mark: 'Su', bg: '#73ba25', fg: '#1b1b1b' },
  'opensuse-tumbleweed': { name: 'openSUSE Tumbleweed', mark: 'Su', bg: '#73ba25', fg: '#1b1b1b' },
  sles: { name: 'SUSE Linux Enterprise', mark: 'Su', bg: '#30ba78', fg: '#1b1b1b' },
  gentoo: { name: 'Gentoo', mark: 'Ge', bg: '#54487a' },
  nixos: { name: 'NixOS', mark: 'Nx', bg: '#5277c3' },
  kali: { name: 'Kali Linux', mark: 'Ka', bg: '#367bf0' },
  linuxmint: { name: 'Linux Mint', mark: 'Mi', bg: '#86be43', fg: '#1b1b1b' },
  pop: { name: 'Pop!_OS', mark: 'Po', bg: '#48b9c7', fg: '#1b1b1b' },
  proxmox: { name: 'Proxmox', mark: 'Px', bg: '#e57000' },
  freebsd: { name: 'FreeBSD', mark: 'Fb', bg: '#ab2b28' },
  openbsd: { name: 'OpenBSD', mark: 'Ob', bg: '#f2ca30', fg: '#1b1b1b' },
  macos: { name: 'macOS', mark: 'Mac', bg: '#6b6b70' }
}

export function OsBadge({ os, fallback }: { os?: string; fallback: string }): React.JSX.Element {
  const d = os ? DISTROS[os] : undefined
  if (d)
    return (
      <div
        className="host-card-icon os"
        style={{ background: d.bg, color: d.fg ?? '#fff' }}
        title={d.name}
        aria-label={d.name}
      >
        {d.mark}
      </div>
    )
  // Known to be Linux-ish but not in the table: neutral badge with the id.
  if (os)
    return (
      <div className="host-card-icon os" title={os} aria-label={os}>
        {os.slice(0, 2).replace(/^./, (c) => c.toUpperCase())}
      </div>
    )
  return (
    <div className="host-card-icon" aria-hidden>
      {fallback}
    </div>
  )
}
