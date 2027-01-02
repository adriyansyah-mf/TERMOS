import type { ProxmoxServer } from './types'

/**
 * Infrastructure as Code helpers for Proxmox: what may be edited, which credentials the
 * Terraform provider gets, and starter code. Pure functions, shared by main and renderer.
 */

export type IacCommand = 'init' | 'validate' | 'fmt' | 'plan' | 'apply' | 'destroy'

export interface IacTool {
  bin: 'terraform' | 'tofu' | null
  version: string
}

export interface IacOutput {
  serverId: string
  cmd: IacCommand
  chunk?: string
  /** Set once on the final event. `code` is null when the process was killed. */
  done?: boolean
  code?: number | null
}

/** Only flat `.tf` / `.tfvars` files in the workspace folder can be read or written. */
export const IAC_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(tf|tfvars)$/
export const IAC_MAX_BYTES = 512 * 1024
const SERVER_ID = /^[\w-]{1,64}$/

export const isIacFile = (name: string): boolean => IAC_FILE.test(name)
export const isServerId = (id: string): boolean => SERVER_ID.test(id)

/**
 * Environment for the bpg/proxmox provider. Credentials travel only in the process
 * environment, never in a file inside the workspace.
 */
export function iacEnv(s: ProxmoxServer): Record<string, string> {
  const env: Record<string, string> = {
    PROXMOX_VE_ENDPOINT: s.url.replace(/\/+$/, '') + '/'
  }
  if (s.authType === 'token') {
    env.PROXMOX_VE_API_TOKEN = `${s.tokenId ?? ''}=${s.tokenSecret ?? ''}`
  } else {
    const user = s.username?.includes('@') ? s.username : `${s.username ?? ''}@${s.realm || 'pam'}`
    env.PROXMOX_VE_USERNAME = user
    env.PROXMOX_VE_PASSWORD = s.password ?? ''
  }
  // A pinned fingerprint means the user already accepted this (self-signed) certificate.
  if (s.fingerprint) env.PROXMOX_VE_INSECURE = 'true'
  return env
}

export const PROVIDER_FILE = `terraform {
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = ">= 0.60"
    }
  }
}

# Endpoint and credentials are supplied by Termos from the saved server.
provider "proxmox" {}
`

export interface IacContext {
  node: string
  /** First VM template on the node, if any. */
  templateVmid?: number
  datastore?: string
}

export type IacTemplateId = 'clone' | 'empty' | 'lxc'

export const IAC_TEMPLATES: IacTemplateId[] = ['clone', 'empty', 'lxc']

/** Starter resources for the "new VM" workflow. */
export function iacTemplate(id: IacTemplateId, c: IacContext): string {
  const ds = c.datastore || 'local-lvm'
  if (id === 'clone')
    return `resource "proxmox_virtual_environment_vm" "web" {
  name      = "web-01"
  node_name = "${c.node}"

  clone {
    vm_id = ${c.templateVmid ?? 9000} # VM template to copy
  }

  cpu {
    cores = 2
  }

  memory {
    dedicated = 2048
  }

  agent {
    enabled = true
  }

  initialization {
    ip_config {
      ipv4 {
        address = "dhcp"
      }
    }
  }
}
`
  if (id === 'empty')
    return `resource "proxmox_virtual_environment_vm" "blank" {
  name      = "blank-01"
  node_name = "${c.node}"

  cpu {
    cores = 2
  }

  memory {
    dedicated = 2048
  }

  disk {
    datastore_id = "${ds}"
    interface    = "scsi0"
    size         = 20
  }

  network_device {
    bridge = "vmbr0"
  }

  cdrom {
    file_id = "local:iso/debian-12.iso" # an ISO already uploaded to the node
  }
}
`
  return `resource "proxmox_virtual_environment_container" "ct" {
  node_name = "${c.node}"

  initialization {
    hostname = "ct-01"

    ip_config {
      ipv4 {
        address = "dhcp"
      }
    }
  }

  operating_system {
    template_file_id = "local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst"
    type             = "debian"
  }

  cpu {
    cores = 1
  }

  memory {
    dedicated = 512
  }

  disk {
    datastore_id = "${ds}"
    size         = 8
  }

  network_interface {
    name   = "veth0"
    bridge = "vmbr0"
  }
}
`
}
