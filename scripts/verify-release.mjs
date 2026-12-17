// Read-only checks for local documentation links, PNG limits and release invariants.
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const manifest = JSON.parse(await readFile('orca-plugin.json', 'utf8'))
const previous = JSON.parse(execFileSync('git', ['show', 'v0.2.3:orca-plugin.json'], { encoding: 'utf8' }))
for (const key of ['id', 'engines', 'execution', 'pluginApi', 'main', 'contributes', 'capabilities']) {
  assert.deepEqual(manifest[key], previous[key], `Changed runtime manifest field: ${key}`)
}
assert.equal(manifest.version, '0.2.4')
assert.equal(manifest.license, 'MIT')
assert.ok(!Object.hasOwn(manifest, 'publisher'))
assert.ok((await readFile('LICENSE', 'utf8')).includes('Copyright (c) 2026 maxichao'))
let linkCount = 0
for (const file of ['README.md', 'README.en.md', 'assets/README.md']) {
  const text = await readFile(file, 'utf8')
  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]
    if (/^https?:\/\//.test(target)) continue
    assert.ok((await stat(resolve(dirname(file), target.split('#')[0]))).isFile(), `${file}: broken local link`)
    linkCount++
  }
}
const images = [
  [manifest.icon, 256, 256, 256 * 1024],
  [manifest.cover.path, 1600, 1000, 1024 * 1024],
  ...manifest.screenshots.map((shot) => [shot.path, 1600, 1000, 1536 * 1024]),
  ['assets/panel-overview.png', 1000, 900, 1536 * 1024],
  ['assets/panel-grouping.png', 1000, 900, 1536 * 1024]
]
for (const [file, width, height, limit] of images) {
  const data = await readFile(file)
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(data.readUInt32BE(16), width)
  assert.equal(data.readUInt32BE(20), height)
  assert.ok(data.length <= limit, `${file}: too large`)
  for (let offset = 8; offset < data.length;) {
    const size = data.readUInt32BE(offset)
    const type = data.toString('ascii', offset + 4, offset + 8)
    assert.ok(!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'acTL'].includes(type), `${file}: unexpected metadata or animation`)
    offset += size + 12
  }
  console.log(`${file}: ${width}x${height}, ${data.length} bytes, no text/EXIF metadata`)
}
const runtimeFiles = ['src/context.ts', 'src/git.ts', 'src/panel.tsx', 'src/protocol.ts', 'src/store.ts', 'src/worker.ts']
for (const file of runtimeFiles) {
  const old = execFileSync('git', ['show', `v0.2.3:${file}`])
  const current = await readFile(file)
  // Working checkouts may use CRLF; compare canonical text.
  assert.equal(current.toString().replace(/\r\n/g, '\n'), old.toString().replace(/\r\n/g, '\n'), `Runtime changed: ${file}`)
}
console.log(`${linkCount} local documentation links passed; runtime sources, minimum host version and permissions unchanged`)
