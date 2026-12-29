// Imports hosts from the AWS, DigitalOcean and Azure command-line tools.
// Each tool must already be installed and signed in; we only read its JSON output.
import { execFile } from 'node:child_process'
import type { Protocol } from '../shared/types'

export type CloudKind = 'aws' | 'digitalocean' | 'azure'

export interface CloudFound {
  ref: string
  label: string
  address: string
  protocol: Protocol
  tags: string[]
}

function runCli(cmd: string, args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      // Windows needs a shell to run the .cmd shims these tools install. The arguments
      // are fixed strings in this file, so nothing user-controlled reaches the shell.
      {
        windowsHide: true,
        maxBuffer: 32_000_000,
        timeout: 60_000,
        shell: process.platform === 'win32'
      },
      (err, out) => {
        if (err) {
          const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
          reject(
            new Error(
              missing
                ? `${cmd} is not installed or not on PATH`
                : `${cmd} failed: ${(err.message || '').split('\n')[0]}`
            )
          )
          return
        }
        try {
          resolve(JSON.parse(out))
        } catch {
          reject(new Error(`${cmd} did not return JSON`))
        }
      }
    )
  })
}

interface AwsInstance {
  InstanceId: string
  PublicIpAddress?: string
  PrivateIpAddress?: string
  State?: { Name?: string }
  Tags?: { Key: string; Value: string }[]
}

interface Droplet {
  id: number
  name: string
  status?: string
  tags?: string[]
  networks?: { v4?: { ip_address: string; type: string }[] }
}

interface AzureVm {
  id: string
  name: string
  powerState?: string
  publicIps?: string
  privateIps?: string
  resourceGroup?: string
}

/** Public address when there is one, otherwise the private address. */
function pick(...addrs: (string | null | undefined)[]): string | null {
  return addrs.find((a) => !!a) || null
}

export async function readCloud(kind: CloudKind): Promise<CloudFound[]> {
  const out: CloudFound[] = []

  if (kind === 'aws') {
    const data = (await runCli('aws', ['ec2', 'describe-instances', '--output', 'json'])) as {
      Reservations?: { Instances?: AwsInstance[] }[]
    }
    for (const r of data.Reservations ?? [])
      for (const i of r.Instances ?? []) {
        if (i.State?.Name !== 'running') continue
        const address = pick(i.PublicIpAddress, i.PrivateIpAddress)
        if (!address) continue
        const name = i.Tags?.find((t) => t.Key === 'Name')?.Value
        out.push({
          ref: i.InstanceId,
          label: name || i.InstanceId,
          address,
          protocol: 'ssh',
          tags: ['aws']
        })
      }
    return out
  }

  if (kind === 'digitalocean') {
    const droplets = (await runCli('doctl', [
      'compute',
      'droplet',
      'list',
      '--output',
      'json'
    ])) as Droplet[]
    for (const d of droplets) {
      if (d.status && d.status !== 'active') continue
      const v4 = d.networks?.v4 ?? []
      const address = pick(
        v4.find((n) => n.type === 'public')?.ip_address,
        v4.find((n) => n.type === 'private')?.ip_address
      )
      if (!address) continue
      out.push({
        ref: String(d.id),
        label: d.name,
        address,
        protocol: 'ssh',
        tags: ['digitalocean', ...(d.tags ?? [])]
      })
    }
    return out
  }

  const vms = (await runCli('az', ['vm', 'list', '--show-details', '--output', 'json'])) as AzureVm[]
  for (const vm of vms) {
    if (vm.powerState && vm.powerState !== 'VM running') continue
    const address = pick(vm.publicIps, vm.privateIps?.split(',')[0])
    if (!address) continue
    out.push({
      ref: vm.id,
      label: vm.name,
      address,
      protocol: 'ssh',
      tags: ['azure', ...(vm.resourceGroup ? [vm.resourceGroup] : [])]
    })
  }
  return out
}
