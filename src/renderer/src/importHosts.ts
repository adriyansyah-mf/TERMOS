import { api, errMsg } from './api'
import { fmt } from './i18n'
import { useStore } from './store'

export type ImportKind = 'putty' | 'mobaxterm' | 'securecrt' | 'csv' | 'aws' | 'digitalocean' | 'azure'

export const IMPORT_LABELS: Record<ImportKind, string> = {
  putty: 'PuTTY',
  mobaxterm: 'MobaXterm (MobaXterm.ini)',
  securecrt: 'SecureCRT (Sessions folder)',
  csv: 'CSV (label, address, port, username, protocol, tags)',
  aws: 'AWS EC2 (uses the aws CLI)',
  digitalocean: 'DigitalOcean (uses the doctl CLI)',
  azure: 'Azure VMs (uses the az CLI)'
}

const S = {
  id: {
    done: 'Import %s: %s host baru, %s diperbarui, %s dilewati (sudah ada)',
    none: 'Import %s: tidak ada sesi yang ditemukan'
  },
  en: {
    done: 'Imported %s: %s new hosts, %s updated, %s skipped (already exist)',
    none: 'Import %s: no sessions found'
  }
}

export async function runImport(kind: ImportKind): Promise<void> {
  const { toast, lang } = useStore.getState()
  const t = S[lang]
  const name = IMPORT_LABELS[kind].split(' (')[0]
  try {
    const r = await api.importHosts(kind)
    if (!r) return
    if (!r.added && !r.updated && !r.skipped.length) toast(fmt(t.none, name))
    else toast(fmt(t.done, name, String(r.added), String(r.updated), String(r.skipped.length)))
  } catch (err) {
    toast(errMsg(err), 'error')
  }
}
