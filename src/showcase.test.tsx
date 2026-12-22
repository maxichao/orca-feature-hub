import { assert, describe, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { showcaseGroupingSnapshot, showcaseSnapshot } from './showcase'

describe('community presentation fixtures', () => {
  test('renders fictional repositories and distinct agent states without mutations', async () => {
    const host = mockHost({ requests: { 'hub.snapshot': () => showcaseSnapshot } })
    const view = await mount(panel, { host })
    assert.ok(view.find({ text: '统一结账 / Unified checkout' }))
    assert.equal(view.findAll({ type: 'Button', text: '新建需求' }).length, 1)
    assert.equal(view.find({ label: '需求名称' }), null)
    const group = { type: 'Button' as const, text: '▸ 关联工作区和分支（3）' }
    assert.ok(view.find(group))
    for (const project of showcaseSnapshot.projects) assert.equal(view.find({ text: project.name }), null)
    await view.press(group)
    for (const project of showcaseSnapshot.projects) assert.ok(view.find({ text: project.name }))
    for (const state of ['codex:运行中', 'codex:待确认', 'codex:已完成']) {
      assert.ok(view.find({ text: state }))
    }
    assert.ok(view.find({ text: '改动 3' }))
    assert.ok(!host.calls.some((call) => /create|launch|write/i.test(call.method)))
    assert.equal(view.errors.length, 0)
    view.unmount()
  })

  test('opens the real grouping preview without applying it', async () => {
    const host = mockHost({ requests: { 'hub.snapshot': () => showcaseGroupingSnapshot } })
    const view = await mount(panel, { host })
    await view.press({ text: '自动归组 (1)' })
    assert.ok(view.find({ text: /按分支自动归组/ }))
    assert.ok(view.find({ text: 'unified-checkout' }))
    assert.equal(showcaseGroupingSnapshot.autoGroups[0].repoCount, 2)
    assert.equal(showcaseGroupingSnapshot.autoGroups[0].matchedFeatureId, showcaseSnapshot.features[0].id)
    assert.ok(!showcaseGroupingSnapshot.autoGroups[0].workspaceIds.includes(showcaseSnapshot.features[0].workspaceIds[0]))
    assert.equal(host.callsOf('workspace.create').length, 0)
    assert.equal(host.callsOf('agent.launch').length, 0)
    assert.equal(view.errors.length, 0)
    view.unmount()
  })
})
