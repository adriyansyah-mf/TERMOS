// Hardening commands: quoting, sudo wrapping, status parsing, and that the baseline parses as sh.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import {
  baselineProfile,
  HRC,
  splitStatus,
  stepCommand,
  SUDO_PROMPT
} from '../src/shared/hardening'

const sh = (cmd: string): string => execFileSync('sh', ['-c', cmd], { encoding: 'utf8' })

test('non-root steps and root logins run the command as is', () => {
  assert.ok(stepCommand('id', { user: 'alice' }).startsWith(`sh -c 'id' 2>&1;`))
  assert.ok(stepCommand('id', { root: true, user: 'root' }).startsWith(`sh -c 'id'`))
})

test('root steps use sudo -S with a marker prompt only when a password is saved', () => {
  assert.ok(
    stepCommand('id', { root: true, user: 'alice', password: true }).startsWith(
      `sudo -S -p '${SUDO_PROMPT}' sh -c 'id'`
    )
  )
  assert.ok(stepCommand('id', { root: true, user: 'alice' }).startsWith(`sudo -n sh -c 'id'`))
})

test('exit status comes back through the marker, quotes included', () => {
  const r = splitStatus(sh(stepCommand(`echo "it's"; exit 3`, { user: 'x' })))
  assert.deepEqual(r, { out: "it's", code: 3 })
  assert.equal(splitStatus(sh(stepCommand('true', { user: 'x' }))).code, 0)
  assert.deepEqual(splitStatus('no marker'), { out: 'no marker', code: -1 })
  assert.equal(splitStatus(`x\n${HRC}1`).code, 1)
})

test('every baseline command is valid sh', () => {
  const p = baselineProfile()
  assert.ok(p.steps.length >= 5)
  const ids = new Set<string>()
  for (const s of p.steps) {
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`)
    ids.add(s.id)
    for (const cmd of [s.check, s.apply ?? ''].filter(Boolean)) {
      // -n parses without running anything.
      execFileSync('sh', [
        '-n',
        '-c',
        stepCommand(cmd, { root: true, user: 'alice', password: true })
      ])
    }
  }
})

test('the empty-password check passes on a clean shadow file and fails otherwise', () => {
  const step = baselineProfile().steps.find((s) => s.id === 'empty-passwords')!
  const run = (shadow: string): number => {
    const cmd = step.check.replace('/etc/shadow', '"$F"')
    try {
      execFileSync('sh', [
        '-c',
        `F=$(mktemp); printf '%s' '${shadow}' > "$F"; ${cmd}; r=$?; rm -f "$F"; exit $r`
      ])
      return 0
    } catch (e) {
      return (e as { status: number }).status
    }
  }
  assert.equal(run('root:$6$x:1:0:99999:7:::\nbob:!:1:0:99999:7:::\n'), 0)
  assert.notEqual(run('root:$6$x:1:0:99999:7:::\nguest::1:0:99999:7:::\n'), 0)
})
