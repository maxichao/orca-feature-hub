// Run with Orca's orca-test-register.mjs as Node's --import loader.
// Only mounts the real panel against static fictional snapshots; no worker is loaded.
import { mkdir, writeFile } from 'node:fs/promises'
import { mockHost, mount } from 'orca/testing'
import * as panel from '../src/panel.tsx'
import { showcaseGroupingSnapshot, showcaseSnapshot } from '../src/showcase.ts'

const out = new URL('../.orca/showcase/', import.meta.url)
await mkdir(out, { recursive: true })
for (const grouping of [false, true]) {
  const host = mockHost({ requests: { 'hub.snapshot': () => grouping ? showcaseGroupingSnapshot : showcaseSnapshot } })
  const view = await mount(panel, { host, theme: 'dark' })
  if (grouping) await view.press({ text: '自动归组 (1)' })
  if (view.errors.length || host.refusals.length) throw new Error('Presentation render failed')
  await writeFile(new URL(grouping ? 'grouping.json' : 'overview.json', out), JSON.stringify(view.tree()))
  console.log(grouping ? 'grouping.json' : 'overview.json')
  view.unmount()
}
