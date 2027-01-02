// Infrastructure as Code: which files may be touched and which credentials reach Terraform.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IAC_TEMPLATES, iacEnv, iacTemplate, isIacFile, isServerId } from '../src/shared/iac'
import type { ProxmoxServer } from '../src/shared/types'

const base: ProxmoxServer = {
  id: 's1',
  updatedAt: 0,
  label: 'pve',
  url: 'https://10.0.0.5:8006/',
  authType: 'token',
  tokenId: 'root@pam!termos',
  tokenSecret: 'abc'
}

test('only flat .tf and .tfvars names are accepted', () => {
  for (const ok of ['main.tf', 'variables.tf', 'prod.auto.tfvars', 'a-b_c.tf'])
    assert.ok(isIacFile(ok), ok)
  for (const bad of [
    '../main.tf',
    'a/b.tf',
    'a\b.tf',
    '.tf',
    'main.sh',
    'main.tf.bak',
    'tfplan',
    '',
    '.hidden.tf'
  ])
    assert.ok(!isIacFile(bad), bad)
})

test('server ids cannot escape the workspace folder', () => {
  assert.ok(isServerId('k3j2-AB_9'))
  for (const bad of ['', '..', '../x', 'a/b', 'a b']) assert.ok(!isServerId(bad), bad)
})

test('token login maps to the provider API token variable', () => {
  const env = iacEnv({ ...base, fingerprint: 'AA:BB' })
  assert.equal(env.PROXMOX_VE_ENDPOINT, 'https://10.0.0.5:8006/')
  assert.equal(env.PROXMOX_VE_API_TOKEN, 'root@pam!termos=abc')
  assert.equal(env.PROXMOX_VE_INSECURE, 'true')
  assert.equal(env.PROXMOX_VE_PASSWORD, undefined)
})

test('password login adds the realm and omits insecure without a pinned certificate', () => {
  const env = iacEnv({
    ...base,
    authType: 'password',
    username: 'admin',
    realm: 'pve',
    password: 'pw'
  })
  assert.equal(env.PROXMOX_VE_USERNAME, 'admin@pve')
  assert.equal(env.PROXMOX_VE_PASSWORD, 'pw')
  assert.equal(env.PROXMOX_VE_API_TOKEN, undefined)
  assert.equal(env.PROXMOX_VE_INSECURE, undefined)
})

test('templates fill in the node and never print "undefined"', () => {
  for (const id of IAC_TEMPLATES) {
    const code = iacTemplate(id, { node: 'pve2' })
    assert.ok(code.includes('node_name = "pve2"'), id)
    assert.ok(!code.includes('undefined'), id)
  }
  assert.ok(iacTemplate('clone', { node: 'n', templateVmid: 9100 }).includes('vm_id = 9100'))
})
