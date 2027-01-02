// Docker/Podman commands are built from user and host input; none of it may escape quoting.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  actionCmd,
  logsCmd,
  parseDetect,
  parseImages,
  parseList,
  RC,
  runCmd,
  splitRc,
  sq
} from '../src/shared/docker'

test('single quoting survives quotes and substitutions', () => {
  assert.equal(sq(`a'b`), String.raw`'a'\''b'`)
  assert.equal(sq('$(reboot)'), `'$(reboot)'`)
})

test('container refs, runtimes and actions are validated', () => {
  assert.throws(() => actionCmd('docker', 'start', 'x; reboot'))
  assert.throws(() => actionCmd('docker', 'start', '$(id)'))
  assert.throws(() => actionCmd('sh' as never, 'start', 'web'))
  assert.throws(() => actionCmd('docker', 'exec' as never, 'web'))
  assert.match(actionCmd('podman', 'restart', 'web-1'), /^podman restart 'web-1' 2>&1; echo/)
  assert.match(actionCmd('docker', 'rm', 'abcdef123456'), /docker rm -f 'abcdef123456'/)
})

test('log tail is clamped', () => {
  assert.match(logsCmd('docker', 'web', 1e9), /--tail 5000 /)
  assert.match(logsCmd('docker', 'web', -3), /--tail 10 /)
})

test('run spec rejects anything that is not a port, variable or volume', () => {
  const base = { image: 'nginx:1.27', ports: [], env: [], volumes: [] }
  assert.throws(() => runCmd('docker', { ...base, image: 'nginx;id' }))
  assert.throws(() => runCmd('docker', { ...base, ports: ['80; id'] }))
  assert.throws(() => runCmd('docker', { ...base, env: ['1BAD=x'] }))
  assert.throws(() => runCmd('docker', { ...base, volumes: ['relative'] }))
  assert.throws(() => runCmd('docker', { ...base, name: '-rm' }))
  const cmd = runCmd('docker', {
    ...base,
    name: 'web',
    ports: ['127.0.0.1:8080:80', '53:53/udp'],
    env: [`MSG=it's $(fine)`],
    volumes: ['/srv/www:/usr/share/nginx/html:ro'],
    restart: 'unless-stopped',
    command: 'nginx -g daemon-off'
  })
  assert.ok(
    cmd.startsWith(
      String.raw`docker run -d --name 'web' --restart unless-stopped -p '127.0.0.1:8080:80' -p '53:53/udp' -e 'MSG=it'\''s $(fine)'`
    ),
    cmd
  )
  assert.ok(cmd.includes(`'nginx:1.27' 'nginx' '-g' 'daemon-off'`))
})

test('exit status marker is split off', () => {
  assert.deepEqual(splitRc(`hello\n${RC}0\n`), { out: 'hello', code: 0 })
  assert.deepEqual(splitRc(`denied\n${RC}1`), { out: 'denied', code: 1 })
})

test('ps and stats output are merged by id', () => {
  const out = [
    '@@ps',
    'abcdef123456\tweb\tnginx\tUp 2 hours\trunning\t0.0.0.0:80->80/tcp\t2 hours ago',
    '0123456789ab\tdb\tpostgres\tExited (0) 1 day ago\texited\t\t3 days ago',
    `${RC}0`,
    '@@stats',
    'abcdef123456\t0.50%\t12MiB / 1GiB\t1.2%'
  ].join('\n')
  const r = parseList(out)
  assert.equal(r.error, undefined)
  assert.equal(r.items.length, 2)
  assert.equal(r.items[0].cpu, '0.50%')
  assert.equal(r.items[1].state, 'exited')
  assert.equal(r.items[1].cpu, undefined)
})

test('a daemon error is reported, not parsed as rows', () => {
  const r = parseList(
    `@@ps\npermission denied while trying to connect to the Docker daemon socket\n${RC}1\n@@stats\n`
  )
  assert.equal(r.items.length, 0)
  assert.match(r.error ?? '', /permission denied/)
})

test('images and detection parse', () => {
  const r = parseImages(`sha256:abcdef1234567890\tnginx\tlatest\t187MB\t2 weeks ago\n${RC}0`)
  assert.equal(r.items[0].id, 'abcdef1234567890')
  assert.deepEqual(parseDetect('@@rt=docker\n@@rt=podman\n'), ['docker', 'podman'])
})
