// HCL highlighting: the tokens must always rebuild the text exactly, and common pieces get the right kind.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IAC_TEMPLATES, iacTemplate } from '../src/shared/iac'
import { tokenizeHcl } from '../src/shared/hcl'

const kindOf = (src: string, word: string): string | undefined =>
  tokenizeHcl(src).find((t) => t.s === word)?.k

test('tokens rebuild the text exactly', () => {
  const samples = [
    '',
    '\n\n',
    'a = "unterminated',
    'x = "a ${var.b + "c"} d"\n',
    'locals {\n  s = <<-EOT\n  hi ${x}\n  EOT\n}\n',
    '/* open comment',
    'é = "ü" # ok\r\n',
    ...IAC_TEMPLATES.map((id) =>
      iacTemplate(id, { node: 'pve1', templateVmid: 9000, datastore: 'local-lvm' })
    )
  ]
  for (const s of samples)
    assert.equal(
      tokenizeHcl(s)
        .map((t) => t.s)
        .join(''),
      s
    )
})

test('blocks, attributes, strings, numbers and comments', () => {
  const src =
    'resource "proxmox_virtual_environment_vm" "web" {\n  cores = 2 # two\n  on = true\n}\n'
  assert.equal(kindOf(src, 'resource'), 'block')
  assert.equal(kindOf(src, '"proxmox_virtual_environment_vm"'), 'string')
  assert.equal(kindOf(src, 'cores'), 'attr')
  assert.equal(kindOf(src, '2'), 'number')
  assert.equal(kindOf(src, 'true'), 'const')
  assert.equal(tokenizeHcl(src).find((t) => t.k === 'comment')?.s, '# two')
})

test('interpolation, references and functions', () => {
  const src = 'name = "vm-${var.name}"\nid = lookup(local.ids, 1)\n'
  assert.equal(kindOf(src, '${var.name}'), 'interp')
  assert.equal(kindOf(src, 'lookup'), 'fn')
  assert.equal(kindOf(src, 'local'), 'ref')
})

test('a hash inside a string is not a comment', () => {
  assert.equal(
    tokenizeHcl('a = "x # y"').some((t) => t.k === 'comment'),
    false
  )
})
