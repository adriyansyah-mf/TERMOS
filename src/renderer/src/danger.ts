/**
 * Commands that destroy data or take a machine down. Checked against the line the user
 * is about to run on hosts marked as production. It is a safety net against slips, not
 * a security boundary: aliases, scripts and obfuscation will get past it.
 */
const RULES: [string, RegExp][] = [
  ['rm -r', /\brm\s+(?:-{1,2}[\w-]+\s+)*-(?:[a-zA-Z]*[rR][a-zA-Z]*|-recursive)\b/],
  ['rm /', /\brm\s+(?:-\S+\s+)*\/(?:\s|$|\*)/],
  ['mkfs / wipefs / fdisk', /\b(?:mkfs(?:\.\w+)?|wipefs|fdisk|sfdisk|parted|sgdisk)\b/],
  ['dd of=/dev', /\bdd\b[^|;&]*\bof=\/dev\//],
  ['> /dev/sdX', />\s*\/dev\/(?:sd[a-z]|nvme\d|vd[a-z]|xvd[a-z]|mmcblk\d)/],
  ['shutdown / reboot', /(?:^|[\s;&|(])(?:sudo\s+)?(?:shutdown|reboot|halt|poweroff)(?![\w.-])/],
  ['init 0/6', /\b(?:init|telinit)\s+[06]\b/],
  [
    'systemctl stop/restart',
    /\bsystemctl\s+(?:stop|restart|disable|mask|kill|reboot|poweroff|halt|isolate)\b/
  ],
  ['service stop', /\bservice\s+\S+\s+(?:stop|restart)\b/],
  ['DROP / TRUNCATE', /\b(?:drop\s+(?:table|database|schema|user)|truncate\s+(?:table\s+)?\w)/i],
  ['DELETE without WHERE', /\bdelete\s+from\s+[\w."`]+\s*(?:;|$)/i],
  ['kubectl delete/drain', /\bkubectl\s+(?:.*\s)?(?:delete|drain|cordon|replace\s+--force)\b/],
  ['helm uninstall', /\bhelm\s+(?:uninstall|delete)\b/],
  [
    'docker/podman rm/prune',
    /\b(?:docker|podman)\s+(?:rm|rmi|kill|(?:system|volume|image|container|network)\s+(?:prune|rm))\b/
  ],
  ['docker compose down -v', /\bcompose\s+down\b.*\s-v\b/],
  ['terraform destroy', /\b(?:terraform|tofu)\s+(?:destroy|apply\s+.*-destroy)\b/],
  ['chmod/chown -R on /', /\bch(?:mod|own)\s+-R\s+\S+\s+\/(?:\s|$)/],
  ['chmod 777 -R', /\bchmod\s+(?:-R\s+777|777\s+-R)\b/],
  ['git push --force', /\bgit\s+push\b.*\s(?:--force(?:-with-lease)?|-f)\b/],
  ['git reset --hard / clean', /\bgit\s+(?:reset\s+--hard|clean\s+-\w*f)/],
  ['iptables -F', /\b(?:iptables|ip6tables)\s+(?:-F|--flush)\b|\bufw\s+(?:disable|reset)\b/],
  ['fork bomb', /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/],
  ['crontab -r', /\bcrontab\s+(?:-\w*r)/],
  ['pvesh/qm destroy', /\b(?:qm|pct)\s+(?:destroy|stop)\b|\bzfs\s+destroy\b|\bzpool\s+destroy\b/]
]

export function dangerousCommand(line: string): { rule: string; text: string } | null {
  const text = line.replace(/[\r\n]+/g, ' ').trim()
  for (const [rule, re] of RULES) if (re.test(text)) return { rule, text }
  return null
}
