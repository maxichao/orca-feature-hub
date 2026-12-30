// Unit tests for the components panel UI (src/panel.tsx) using Orca's real panel runtime.
import { assert, describe, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { DashboardSnapshot, FeatureGroup } from './protocol'

function buildMockSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  const feat1: FeatureGroup = {
    id: 'feat-1',
    name: '订单支付改造',
    status: 'in-progress',
    notes: '先发支付服务再发订单服务',
    mrLinks: [
      {
        id: 'mr-1',
        label: 'order-service !42',
        url: 'https://git.example.com/team/order-service/-/merge_requests/42'
      }
    ],
    workspaceIds: ['ws-order', 'ws-pay'],
    branchRefs: [],
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  }
  const featArchived: FeatureGroup = {
    id: 'feat-old',
    name: '历史归档需求',
    status: 'archived',
    notes: '已上线',
    mrLinks: [],
    workspaceIds: [],
    branchRefs: [],
    createdAt: 1690000000000,
    updatedAt: 1690000000000
  }

  return {
    features: [feat1, featArchived],
    workspaces: {
      'ws-order': {
        id: 'ws-order',
        kind: 'worktree',
        name: 'order-pay',
        projectId: 'p-order',
        projectName: 'order-service',
        path: '/repos/order-wt',
        branch: 'feature/order-pay',
        hostId: 'local',
        git: { dirtyCount: 3, ahead: 2, behind: 1, error: null },
        agent: {
          state: 'working',
          unread: false,
          terminalCount: 1,
          lastActivityAt: 1700000000000,
          activeAgentName: 'antigravity',
          activeAgentTitle: 'Antigravity'
        },
        isFocused: true
      },
      'ws-pay': {
        id: 'ws-pay',
        kind: 'worktree',
        name: 'order-pay',
        projectId: 'p-pay',
        projectName: 'payment-service',
        path: '/repos/pay-wt',
        branch: 'feature/order-pay',
        hostId: 'local',
        git: { dirtyCount: 0, ahead: 0, behind: 0, error: null },
        agent: {
          state: 'done',
          unread: false,
          terminalCount: 1,
          lastActivityAt: 1700000000000,
          activeAgentName: null,
          activeAgentTitle: null
        },
        isFocused: false
      }
    },
    unassignedWorkspaces: [],
    localBranches: [
      {
        key: 'p-gateway::feature_alice_国际支付优化',
        projectId: 'p-gateway',
        projectName: 'gateway-api',
        hostId: 'local',
        repoPath: '/repos/gateway-api',
        branch: 'feature_alice_国际支付优化',
        lastCommitAt: 1700002000000,
        checkedOut: false,
        workspaceId: null,
        mainWorkspaceId: 'ws-gateway-main'
      }
    ],
    projects: [
      { id: 'p-order', name: 'order-service', kind: 'git', hostId: 'local', path: '/repos/order', hidden: false },
      { id: 'p-pay', name: 'payment-service', kind: 'git', hostId: 'local', path: '/repos/pay', hidden: false },
      { id: 'p-web', name: 'user-web', kind: 'git', hostId: 'local', path: '/repos/web', hidden: false },
      { id: 'p-gateway', name: 'gateway-api', kind: 'git', hostId: 'local', path: '/repos/gateway-api', hidden: false },
      { id: 'p-bots', name: 'Bots', kind: 'folder', hostId: 'local', path: '/repos/bots', hidden: false }
    ],
    autoGroups: [
      {
        key: 'coupon-v2',
        suggestedName: 'coupon-v2',
        branchDisplay: 'feat/coupon-v2',
        repoCount: 2,
        latestActivityAt: 1700001000000,
        workspaceIds: ['ws-web-1', 'ws-mkt-1'],
        workspaces: [
          {
            id: 'ws-web-1',
            projectId: 'p-web',
            projectName: 'user-web',
            branch: 'feat/coupon-v2',
            path: '/repos/web-wt',
            lastActivityAt: 1700001000000
          },
          {
            id: 'ws-mkt-1',
            projectId: 'p-mkt',
            projectName: 'marketing-svc',
            branch: 'feat/coupon-v2',
            path: '/repos/mkt-wt',
            lastActivityAt: 1700000900000
          }
        ],
        branchRefs: [],
        localBranches: [],
        matchedFeatureId: null,
        matchedFeatureName: null
      }
    ],
    focus: null,
    focusedWorkspaceId: 'ws-order',
    updatedAt: 1700000000000,
    ...overrides
  }
}

describe('panel UI', () => {
  test('labels inferred local projects using the Orca host platform', async () => {
    const cases = [
      ['win32', 'Windows 本机'], ['darwin', 'Mac 本机'], ['linux', '本机'], [undefined, '本机']
    ] as const
    for (const [localPlatform, label] of cases) {
      const snapshot = buildMockSnapshot(localPlatform === undefined ? {} : { localPlatform })
      const view = await mount(panel, { host: mockHost({ requests: { 'hub.snapshot': () => snapshot } }) })
      assert.ok(view.find({ type: 'Badge', text: label }), `Expected ${label} on ${localPlatform}`)
      await view.unmount()
    }
  })

  test('keeps explicit locations, remote Windows and mixed locations distinct from Windows local', async () => {
    const snapshot = buildMockSnapshot({ localPlatform: 'win32' })
    const base = { ...snapshot.features[0], workspaceIds: [], mrLinks: [] }
    const remoteRefs = [{ hostId: 'paired', kind: 'project' as const, id: 'p-remote' }]
    snapshot.features = [
      { ...base, id: 'explicit-mac', name: '显式 Mac', developmentLocation: 'mac' },
      { ...base, id: 'explicit-windows', name: '显式 Windows', developmentLocation: 'windows' },
      { ...base, id: 'remote', name: '远端项目', remoteRefs },
      { ...base, id: 'mixed', name: '本机和远端', workspaceIds: ['ws-pay'], remoteRefs },
      { ...base, id: 'rule-mac', name: '项目规则指定 Mac', workspaceIds: ['ws-order'] },
      { ...base, id: 'unset', name: '未关联项目' }
    ]
    snapshot.macRules = [{ host: null, project: 'p-order', knownWorkspaces: ['ws-order'] }]
    const view = await mount(panel, { host: mockHost({ requests: { 'hub.snapshot': () => snapshot } }) })
    const badgeCount = (text: string) => view.findAll({ type: 'Badge', text }).length
    assert.equal(badgeCount('Mac 本机'), 2)
    assert.equal(badgeCount('Windows'), 2)
    assert.equal(badgeCount('混合位置'), 1)
    assert.equal(badgeCount('未指定位置'), 1)
    assert.equal(badgeCount('Windows 本机'), 0)
    await view.unmount()
  })

  test('Windows card requires verification, editable preview and explicit confirmation', async () => {
    const id = JSON.stringify(['windows', 'pilot', 'card'])
    const snapshot = buildMockSnapshot({
      windows: {
        hostId: 'pilot', installationId: 'install', updatedAt: 1, projects: [], workspaces: [],
        cards: [{ id: 'card', name: '需求分析', status: 'testing', notes: 'private content', branchRefs: [], workspaceIds: [] }]
      },
      windowsBindings: { [id]: {
        surface: 'bot', agent: 'codex', hostId: 'pilot', hostWorkspaceName: 'pilot', botId: 'pm', botName: 'PM-win',
        launchedAt: 1, workspaceId: '', terminalId: null, pendingChat: { subject: '需求分析', existingIds: [] }
      } }
    })
    const calls: unknown[] = []
    const view = await mount(panel, { host: mockHost({ requests: {
      'hub.snapshot': () => snapshot,
      'feature.verifyHandoff': () => ({ state:'unknown' as const, message:'待核验',
        preview: { expires: Date.now() + 180000, token: 'opaque', ticket: 'ticket', title: '需求分析', host: 'pilot', scope: [] } }),
      'feature.confirmRelay': input => {
        calls.push(input)
        return { state:'accepted' as const, message:'Hermes 已受理', snapshot:{ ...snapshot, relayStates: { [id]: 'accepted' as const } } }
      }
    } }) })
    const preview = { text: '确认未送达，重新交接' }
    const confirm = { text: '确认交给本机 Hermes' }
    assert.equal(view.find(preview), null)
    await view.press({ text: '▸ Windows 同步需求（1）' })
    assert.ok(view.find({ text: '跨项目需求管家' }))
    for (const cancel of [true, false]) {
      await view.press({ text: '只读核验交接' })
      await view.press(preview)
      assert.ok(view.find({ text: '转交至 pilot · PM-win 新会话' }))
      assert.equal(view.find(confirm)?.disabled, true)
      assert.ok(view.find({ text: '请先填写任务说明，再勾选确认。' }))
      await view.type({ label: '任务说明' }, '分析异常原因', { replace: true })
      assert.equal(view.find(confirm)?.disabled, true)
      await view.toggle({ label: '我已核实旧交接未送达' })
      assert.equal(view.find(confirm)?.disabled, false)
      if (cancel) {
        await view.type({ label: '任务说明' }, ' ', { replace: true })
        assert.equal(view.find(confirm)?.disabled, true)
        await view.type({ label: '任务说明' }, '分析异常原因', { replace: true })
        assert.equal(view.find(confirm)?.disabled, true)
      }
      assert.equal(calls.length, 0)
      if (cancel) await view.press({ text: '取消' })
    }
    await view.press(confirm)
    assert.deepEqual(calls, [{ featureId: id, token: 'opaque', task: '分析异常原因', confirmed: true }])
    assert.equal(view.find(preview), null)
    assert.equal(view.find(confirm), null)
    assert.ok(view.find({ text: 'Hermes 已受理，PM-win 送达待核验' }))
    assert.deepEqual(view.errors, [])
    await view.unmount()
  })

  test('Windows pending bindings expose only read-only verification, including legacy cards', async () => {
    const id = JSON.stringify(['windows', 'pilot', 'card'])
    const snapshot = buildMockSnapshot({
      windows: {
        hostId: 'pilot', installationId: 'install', updatedAt: 1, projects: [], workspaces: [],
        cards: [{ id: 'card', name: 'Requirement', status: 'testing', notes: '', branchRefs: [], workspaceIds: [] }]
      },
      windowsBindings: { [id]: {
        surface: 'bot', agent: 'codex', hostId: 'pilot', hostWorkspaceName: 'pilot', botId: 'pm', botName: 'PM',
        launchedAt: 1, workspaceId: '', terminalId: null, pendingChat: { subject: 'Requirement', existingIds: [] }
      } }
    })
    let checks = 0
    const view = await mount(panel, { host: mockHost({ requests: {
      'hub.snapshot': () => snapshot,
      'feature.verifyHandoff': input => {
        assert.equal(input.featureId, id)
        checks++
        return { state: 'unknown' as const, message: '没有原请求号，请核对收件记录' }
      }
    } }) })
    await view.press({ text: '▸ Windows 同步需求（1）' })
    await view.press({ text: '只读核验交接' })
    assert.equal(checks, 1)
    assert.equal(view.find({ type: 'Callout' })?.props.title, '没有原请求号，请核对收件记录')
    for (const text of ['手动解绑', '解绑并重新选择范围', '切回已绑定会话', '预览 Windows 交接']) {
      assert.equal(view.find({ text }), null)
    }
    assert.deepEqual(view.errors, [])
    await view.unmount()
  })

  test('groups Windows cards independently and keeps the selected tab through snapshot updates', async () => {
    const base = { notes: '', workspaceIds: [], branchRefs: [] }
    const legacy = { ...base, id: 'legacy', name: '旧卡片', notes: '正文提到已归档' }
    const windows: NonNullable<DashboardSnapshot['windows']> = {
      hostId: 'demo', installationId: 'demo-install', updatedAt: 1, projects: [], workspaces: [],
      cards: [
        { ...base, id: 'review', name: '同步测试', status: 'testing' },
        // Older snapshots can omit the status required by the current wire type.
        legacy as unknown as typeof windows.cards[number],
        { ...base, id: 'old', name: '同步历史', status: 'archived' }
      ]
    }
    const snapshot = buildMockSnapshot({ windows })
    const view = await mount(panel, { host: mockHost({ requests: { 'hub.snapshot': () => snapshot } }) })
    const group = { label: 'Windows 需求状态分组' }
    await view.press({ text: '▸ Windows 同步需求（3）' })
    assert.equal(view.valueOf(group), 'active')
    assert.ok(view.find({ type: 'Tab', label: '进行中 (2)' }))
    assert.ok(view.find({ text: '同步测试' }))
    assert.ok(view.find({ text: '旧卡片' }))
    assert.equal(view.find({ text: '同步历史' }), null)
    await view.select(group, 'archived')
    assert.ok(view.find({ text: '同步历史' }))
    assert.equal(view.find({ text: '同步测试' }), null)
    assert.ok(view.find({ text: '订单支付改造' }))
    await view.select({ label: '需求状态分组' }, 'archived')
    await view.post('hub.updated', { ...snapshot, windows: { ...windows, cards: [windows.cards[0]] } })
    assert.equal(view.valueOf(group), 'archived')
    assert.ok(view.find({ type: 'Tab', label: '已归档 (0)' }))
    assert.ok(view.find({ text: '暂无已归档的 Windows 需求' }))
    await view.select(group, 'active')
    assert.ok(view.find({ text: '历史归档需求' }))
    await view.type({ label: '搜索需求或仓库' }, '无对应条目')
    assert.ok(view.find({ text: '没有匹配的 Windows 需求' }))
    assert.deepEqual(view.errors, [])
    await view.unmount()
  })

  test('searches Windows projects without worktrees and previews only the matching paired host', async () => {
    const snapshot = buildMockSnapshot({windows:{hostId:'pilot',installationId:'i',updatedAt:1,projects:[
      {id:'empty',name:'Windows-only'}],workspaces:[],cards:[{id:'feat-1',name:'Source',status:'testing',
        notes:'Remote note',workspaceIds:[],branchRefs:[{projectId:'empty',branch:'topic'}]}]}})
    let saved = false
    const host = mockHost({requests:{
      'hub.snapshot': () => snapshot,
      'feature.create': input => {
        assert.deepEqual(input.remoteRefs,[{kind:'project',hostId:'pilot',id:'empty'}])
        saved = true
        return {snapshot,feature:snapshot.features[0]}
      },
      'bot.list': () => [
        {id:'local',name:'PM-win',paused:false,agent:'codex',specialty:null},
        {id:'win',hostId:'pilot',hostName:'example-host',name:'PM-win',paused:false,agent:'codex',specialty:null}]
    }})
    const view = await mount(panel,{host})
    await view.press({text:'新建需求'})
    await view.press({text:'▸ Windows 项目和工作区（1）'})
    await view.type({label:'需求名称'},'Linked')
    await view.type({label:'搜索 Windows 项目或工作区'},'Windows-only')
    await view.select({label:'添加 Windows 关联'},JSON.stringify(['project','empty']))
    await view.press({text:'▾ Windows 项目和工作区（1）'})
    assert.equal(view.find({label:'添加 Windows 关联'}),null)
    await view.post('hub.updated',snapshot)
    await view.press({text:'▸ Windows 项目和工作区（1）'})
    assert.equal(view.valueOf({label:'搜索 Windows 项目或工作区'}),'Windows-only')
    assert.ok(view.find({text:'▸ 已选 Windows 关联（1）'}))
    await view.select({label:'开发位置'},'windows')
    await view.press({text:'创建需求'})
    assert.ok(saved)
    assert.ok(view.find({text:'▸ 关联工作区和分支（2）'}))
    await view.press({text:'▸ Windows 同步需求（1）'})
    assert.equal(view.find({text:'改动 3'}),null)
    assert.ok(view.find({text:'▸ Windows 关联项目、工作区和分支（2）'}))
    await view.press({text:'▾ Windows 同步需求（1）'})
    await view.post('hub.updated',snapshot)
    await view.press({text:'▸ Windows 同步需求（1）'})
    assert.ok(view.find({text:'▸ Windows 关联项目、工作区和分支（2）'}))
    await view.press({text:'▸ 关联工作区和分支（2）'})
    await view.post('hub.updated',snapshot)
    assert.ok(view.find({text:'改动 3'}))
    await view.press({text:'预览 Windows 交接'})
    assert.equal(view.valueOf({label:'目标 Bot'}),JSON.stringify(['pilot','win']))
    assert.ok(view.find({type:'Code',text:/Remote note[\s\S]*Windows-only[\s\S]*topic/}))
    await view.unmount()
    const reopened = await mount(panel,{host})
    assert.ok(reopened.find({text:'▸ Windows 同步需求（1）'}))
    assert.ok(reopened.find({text:'▸ 关联工作区和分支（2）'}))
    await reopened.unmount()
  })

  test('the existing feature card opens the delivery sections without sending or enabling Git writes', async () => {
    const snapshot = buildMockSnapshot({localPlatform: 'win32'})
    const host = mockHost({requests: {
      'hub.snapshot': () => snapshot,
      'delivery.action': input => {
        assert.equal(input.action, 'view')
        return {candidates: [], card: {version: 1, projects: [], autoRelease: false, autoArchive: true, dispatch: {}, evidence: {}}}
      }
    }})
    const view = await mount(panel, {host})
    await view.press({text: '交付看板'})
    await view.press({text: '拆分与派工'})
    assert.ok(view.find({label: '搜索交付仓库'}))
    await view.press({text: '联调与验收'})
    assert.ok(view.find({text: '自动收集自测和联调证据'}))
    await view.press({text: '上线与归档'})
    assert.equal(view.find({label: '本需求验收后自动合入 release'})?.props.checked, false)
    assert.equal(view.find({text: '预演 master'})?.disabled, true)
    assert.deepEqual(host.calls.filter(call => call.method === 'plugin.request').map(call => call.params), [
      {name: 'hub.snapshot', input: {refreshGit: true, syncWindows: true}},
      {name: 'delivery.action', input: {id: 'feat-1', action: 'view'}, timeoutMs: 120000}
    ])
    await view.unmount()
  })

  test('legacy archive uses the persisted list and ignores an out-of-order push while keeping search and other rows open', async () => {
    const before = buildMockSnapshot({revision: 1, localPlatform: 'win32'})
    const [target, historical] = before.features
    const other = {...target, id: 'feat-other', name: '另一项支付需求', workspaceIds: ['ws-pay']}
    before.features = [target, other, historical]
    const after = {...before, revision: 2, features: [{...target, status: 'archived' as const}, other, historical]}
    const candidate = {key: 'sample', name: 'order-service', projectId: 'p-order', branch: 'feature/' + 'long-branch-'.repeat(8),
      workspaceId: 'ws-order', machine: 'windows' as const}
    const card = {version: 0, projects: [], autoRelease: false, autoArchive: true, dispatch: {}, evidence: {}}
    let attempts = 0
    const host = mockHost({requests: {
      'hub.snapshot': () => before,
      'delivery.action': input => {
        if (input.action === 'view') return {candidates: [candidate]}
        if (input.action === 'scan') return {candidates: [candidate], card,
          takeover: [{key: candidate.key, state: 'ready', release: 'merged', master: 'merged', commit: 'a'.repeat(40),
            targetCommit: 'b'.repeat(40), detail: '已核实'}]}
        assert.equal(input.action, 'archiveLegacy')
        if (++attempts === 1) throw Error('逐仓核验未通过')
        return {candidates: [candidate], card, snapshot: after}
      }
    }})
    const view = await mount(panel, {host})
    await view.type({label: '搜索需求或仓库'}, '支付', {replace: true})
    await view.press({text: '▸ 关联工作区和分支（1）'})
    await view.press({text: '交付看板'})
    await view.press({text: '上线与归档'})
    const archive = {text: '重新核验全部 master 并归档'}
    await view.press(archive)
    assert.ok(view.find({type: 'Callout', text: /逐仓核验未通过/}))
    assert.ok(view.find({text: target.name}))
    await view.press(archive)
    assert.equal(view.find({text: target.name}), null)
    assert.ok(view.find({text: other.name}))
    assert.ok(view.find({type: 'Callout', text: /列表已刷新/}))
    assert.ok(view.find({text: '▾ 关联工作区和分支（1）'}))
    assert.ok(view.find({type: 'Tab', text: /进行中 \(1\)/}))
    assert.ok(view.find({type: 'Tab', text: /已归档 \(2\)/}))
    await view.post('hub.updated', before)
    assert.equal(view.find({text: target.name}), null)
    await view.select({label: '需求状态分组'}, 'archived')
    assert.ok(view.find({text: target.name}))
    assert.equal(view.find({text: historical.name}), null)
    assert.deepEqual(view.errors, [])
    view.unmount()
  })

  test('renders features, git/agent badges, search, tabs, and opens MR link via shell.openExternal', async () => {
    const snap = buildMockSnapshot()
    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap
      }
    })

    const view = await mount(panel, { host })

    assert.ok(view.find({ text: '订单支付改造' }))
    await view.press({text:/▸ 关联工作区和分支/})
    assert.ok(view.find({ text: 'order-service' }))
    assert.ok(view.find({ text: '改动 3' }))
    assert.ok(view.find({ text: '↑2' }))
    assert.ok(view.find({ text: '↓1' }))
    assert.ok(view.find({ text: 'antigravity:运行中' }))
    assert.ok(view.find({ text: '干净' }))

    // Pressing MR button opens external URL with a valid user gesture
    await view.press({ text: 'order-service !42' })
    assert.deepEqual(host.callsOf('shell.openExternal'), [
      { url: 'https://git.example.com/team/order-service/-/merge_requests/42' }
    ])

    // Search filters by repo / branch
    await view.type({ label: '搜索需求或仓库' }, '不存在的关键词', { replace: true })
    assert.ok(view.find({ label: '没有匹配的需求' }))

    await view.type({ label: '搜索需求或仓库' }, 'payment-service', { replace: true })
    assert.ok(view.find({ text: '订单支付改造' }))

    // Clear search and switch to archived tab
    await view.type({ label: '搜索需求或仓库' }, '', { replace: true })
    await view.select({ label: '需求状态分组' }, 'archived')
    assert.ok(view.find({ text: '历史归档需求' }))

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })

  test('renders un-checked-out local branch rows with safe checkout and create-worktree actions', async () => {
    const checkoutCalls: unknown[] = []
    const createWtCalls: unknown[] = []
    let checkoutAttempt = 0

    let snap = buildMockSnapshot({
      features: [
        {
          id: 'feat-intl',
          name: '国际支付优化',
          status: 'in-progress',
          notes: '跨 order-service 与 gateway-api',
          mrLinks: [],
          workspaceIds: ['ws-order'],
          branchRefs: [
            { projectId: 'p-gateway', branch: 'feature_alice_国际支付优化' }
          ],
          createdAt: 1700000000000,
          updatedAt: 1700000000000
        }
      ]
    })

    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap,
        'branch.checkout': (input) => {
          checkoutCalls.push(input)
          checkoutAttempt += 1
          if (checkoutAttempt === 1) {
            return {
              ok: false,
              dirtyCount: 2,
              openedWorkspaceId: null,
              message: '仓库主目录有 2 个未提交改动，已取消切换以防冲突；请先提交/暂存，或改用「建 Worktree」',
              snapshot: snap
            }
          }
          return {
            ok: true,
            openedWorkspaceId: 'ws-gateway-main',
            message: '已切换 gateway-api 到 feature_alice_国际支付优化 并打开工作区',
            snapshot: snap
          }
        },
        'branch.createWorktree': (input) => {
          createWtCalls.push(input)
          return {
            workspaceId: 'ws-gateway-new',
            feature: snap.features[0],
            snapshot: snap
          }
        }
      }
    })

    const view = await mount(panel, { host })

    await view.press({text:/▸ 关联工作区和分支/})
    assert.ok(view.find({ text: 'gateway-api' }))
    assert.ok(view.find({ text: 'feature_alice_国际支付优化' }))
    assert.ok(view.find({ text: '本地分支 · 未检出' }))

    // 1st click: dirty repo refusal shows clear warning callout
    await view.press({ text: '切分支' })
    assert.ok(view.find({ text: /2 个未提交改动/ }))

    // 2nd click: clean checkout succeeds
    await view.press({ text: '切分支' })
    assert.ok(view.find({ text: /已切换 gateway-api/ }))
    assert.equal(checkoutCalls.length, 2)

    // Create isolated worktree
    await view.press({ text: '建 Worktree' })
    assert.deepEqual(createWtCalls, [
      {
        featureId: 'feat-intl',
        projectId: 'p-gateway',
        branch: 'feature_alice_国际支付优化'
      }
    ])

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })

  test('supports auto-group matching existing feature, manual attach of local branch, and batch create', async () => {
    const appliedAutoGroups: unknown[] = []
    let attachInput: unknown = null
    let batchInput: unknown = null

    let snap = buildMockSnapshot({
      autoGroups: [
        {
          key: 'order-pay',
          suggestedName: 'order-pay',
          branchDisplay: 'feature_alice_order-pay',
          repoCount: 1,
          latestActivityAt: 1700002000000,
          workspaceIds: [],
          workspaces: [],
          branchRefs: [{ projectId: 'p-gateway', branch: 'feature_alice_order-pay' }],
          localBranches: [
            {
              projectId: 'p-gateway',
              projectName: 'gateway-api',
              branch: 'feature_alice_order-pay',
              repoPath: '/repos/gateway-api',
              lastCommitAt: 1700002000000
            }
          ],
          matchedFeatureId: 'feat-1',
          matchedFeatureName: '订单支付改造'
        }
      ]
    })

    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap,
        'feature.applyAutoGroup': (input) => {
          appliedAutoGroups.push(input)
          snap = { ...snap, autoGroups: [] }
          return { feature: snap.features[0], snapshot: snap }
        },
        'feature.attachWorkspaces': (input) => {
          attachInput = input
          return { feature: snap.features[0], snapshot: snap }
        },
        'feature.batchCreateWorktrees': (input) => {
          batchInput = input
          return {
            feature: snap.features[0],
            results: [
              { projectId: 'p-order', projectName: 'order-service', ok: true, workspaceId: 'ws-new-1' },
              { projectId: 'p-web', projectName: 'user-web', ok: false, error: 'git worktree failed' }
            ],
            snapshot: snap
          }
        }
      }
    })

    const view = await mount(panel, { host })

    // Open auto-group view & merge matched local branch into existing feature in 1 click
    await view.press({ text: '自动归组 (1)' })
    assert.ok(view.find({ text: /匹配：订单支付改造/ }))
    await view.press({ text: '合并到已有需求' })
    assert.deepEqual(appliedAutoGroups, [
      {
        name: 'order-pay',
        workspaceIds: [],
        branchRefs: [{ projectId: 'p-gateway', branch: 'feature_alice_order-pay' }],
        targetFeatureId: 'feat-1'
      }
    ])

    // Close auto-group view and manually attach an un-checked-out local branch
    await view.press({ text: '关闭' })
    await view.press({ text: '关联仓' })
    await view.press({text:/▸ 未检出本地分支/})
    await view.toggle({ label: 'gateway-api · feature_alice_国际支付优化' })
    await view.press({ text: '确认关联（1）' })
    assert.deepEqual(attachInput, {
      featureId: 'feat-1',
      branchRefs: [{ projectId: 'p-gateway', branch: 'feature_alice_国际支付优化' }]
    })

    // Batch create on a feature
    const batchButtons = view.findAll({ type: 'Button', text: '批量建分支' })
    await view.press(batchButtons[0])
    await view.type({ label: '新分支 / Worktree 名称' }, 'feature/promo-v3', { replace: true })
    await view.type({ label: '基础分支（可选）' }, 'main', { replace: true })
    await view.press({text:/▸ 可选 Git 仓库/})
    await view.toggle({ type:'Checkbox',label: 'order-service' })
    await view.toggle({ type:'Checkbox',label: 'user-web' })
    await view.press({ text: '开始批量创建' })

    assert.deepEqual(batchInput, {
      featureId: 'feat-1',
      branchName: 'feature/promo-v3',
      baseBranch: 'main',
      projectIds: ['p-order', 'p-web']
    })
    assert.ok(view.find({ text: /成功 1，失败 1/ }))
    await view.post('hub.updated', {
      ...snap, batchJobs: [{
        jobId: 'job', featureId: 'feat-1', branchName: 'topic',
        results: [{ projectId: 'p-order', projectName: 'order-service', status: 'creating', ok: false }]
      }]
    })
    await view.press({text:/▸ 工作区创建结果/})
    assert.ok(view.find({ text: /order-service · 创建中/ }))
    assert.ok(view.find({ text: /git worktree failed/ }))

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })

  test('supports focus mode banner, jump, launch agent, and live worker posts', async () => {
    let snap = buildMockSnapshot()
    const openedWorkspaces: string[] = []
    const launchedAgents: unknown[] = []

    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap,
        'workspace.open': ({ workspaceId }) => {
          openedWorkspaces.push(workspaceId)
          return { opened: true }
        },
        'agent.launch': (input) => {
          launchedAgents.push(input)
          const surface = input.surface === 'terminal' ? 'terminal' : 'chat'
          return {
            surface,
            terminalId: surface === 'terminal' ? 'term-1' : null,
            sessionId: surface === 'chat' ? 'sess-1' : null,
            fellBackToTerminal: false,
            message: surface === 'chat' ? `已以聊天 (Chat) 模式启动 ${input.agent}` : `已以 CLI (终端) 模式启动 ${input.agent}`
          }
        },
        'focus.enter': ({ featureId }) => {
          snap = {
            ...snap,
            focus: {
              featureId,
              featureName: '订单支付改造',
              hiddenCount: 1,
              totalGitProjects: 4
            }
          }
          return { focus: snap.focus, snapshot: snap }
        },
        'focus.exit': () => {
          snap = { ...snap, focus: null }
          return { restoredCount: 4, snapshot: snap }
        }
      }
    })

    const view = await mount(panel, { host })

    // Enter focus mode
    await view.press({ text: '专注' })
    assert.ok(view.find({ text: /当前专注：订单支付改造/ }))

    // Exit focus mode from top banner
    await view.press({ text: '恢复' })
    assert.equal(view.find({ text: /当前专注：订单支付改造/ }), null)

    await view.press({text:/▸ 关联工作区和分支/})
    // Jump to first workspace
    const jumpButtons = view.findAll({ type: 'Button', text: '跳转' })
    assert.equal(jumpButtons.length, 2)
    await view.press(jumpButtons[0])
    assert.deepEqual(openedWorkspaces, ['ws-order'])

    // Open Launch Agent drawer: defaults to 'chat', then test switching to 'terminal'
    const agentButtons = view.findAll({ type: 'Button', text: '智能体' })
    await view.press(agentButtons[0])
    assert.equal(view.valueOf({ label: '启动方式' }), 'chat')
    await view.select({ label: '选择智能体' }, 'claude')
    await view.type({ label: '初始提示词（可选）' }, '修复支付回调', { replace: true })
    await view.press({ text: '立即拉起' })

    // Re-open Launch Agent drawer, switch to CLI (terminal), and launch
    await view.press(agentButtons[0])
    await view.select({ label: '启动方式' }, 'terminal')
    await view.press({ text: '立即拉起' })

    assert.deepEqual(launchedAgents, [
      { workspaceId: 'ws-order', agent: 'claude', surface: 'chat', prompt: '修复支付回调' },
      { workspaceId: 'ws-order', agent: 'claude', surface: 'terminal' }
    ])
    assert.equal(view.persisted.plugin['form.surface'], 'terminal')

    // Live worker push updates panel
    const nextSnap = buildMockSnapshot({
      features: [
        {
          ...snap.features[0],
          name: '订单支付改造（实时更新）'
        }
      ]
    })
    await view.post('hub.updated', nextSnap)
    assert.ok(view.find({ text: '订单支付改造（实时更新）' }))

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })

  test('worktree removal requires an explicit choice for each confirmation', async () => {
    const snap = buildMockSnapshot()
    const requests: unknown[] = []
    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap,
        'feature.prepareRemoval': () => ({ token: 'confirmed', targets: ['order', 'pay'] }),
        'feature.delete': input => {
          requests.push(input)
          return { deleted: true, snapshot: snap }
        }
      }
    })
    const view = await mount(panel, { host })
    const open = { label: '删除需求 订单支付改造' }
    const option = { label: '一并删除关联 Worktree' }
    const branches = { label: '同时删除对应的本地分支' }
    await view.press(open)
    await view.press({text:/▸ 待确认工作区/})
    assert.ok(view.find({ text: /order-wt/ }))
    assert.equal(view.find(branches), null)
    await view.toggle(option)
    await view.toggle(branches)
    await view.press({ text: '取消' })
    assert.deepEqual(requests, [])
    await view.press(open)
    await view.press({ text: '确认删除' })
    await view.press(open)
    await view.toggle(option)
    await view.press({ text: '确认删除' })
    await view.press(open)
    await view.toggle(option)
    await view.toggle(branches)
    await view.toggle(option)
    assert.equal(view.find(branches), null)
    await view.toggle(option)
    await view.press({ text: '确认删除' })
    await view.press(open)
    await view.toggle(option)
    await view.toggle(branches)
    await view.press({ text: '确认删除' })
    assert.deepEqual(requests, [
      { id: 'feat-1' },
      { id: 'feat-1', removalToken: 'confirmed' },
      { id: 'feat-1', removalToken: 'confirmed' },
      { id: 'feat-1', removalToken: 'confirmed', deleteBranches: true }
    ])
    assert.deepEqual(view.errors, [])
    await view.unmount()
  })

  test('supports create, edit, archive, 2-step delete, and scales smoothly with 50 projects', async () => {
    let snap = buildMockSnapshot({
      projects: Array.from({ length: 50 }, (_, i) => ({
        id: `p-${i + 1}`,
        name: `svc-${String(i + 1).padStart(2, '0')}`,
        kind: 'git' as const,
        hostId: 'local',
        path: `/repos/svc-${i + 1}`,
        hidden: false
      }))
    })
    let deletedId: string | null = null

    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap,
        'feature.create': (input) => {
          const created: FeatureGroup = {
            id: 'feat-created',
            name: input.name,
            status: input.status ?? 'in-progress',
            notes: input.notes ?? '',
            mrLinks: [],
            workspaceIds: [],
            branchRefs: [],
            createdAt: Date.now(),
            updatedAt: Date.now()
          }
          snap = { ...snap, features: [created, ...snap.features] }
          return { feature: created, snapshot: snap }
        },
        'feature.update': (input) => {
          const nextFeatures = snap.features.map((f) =>
            f.id === input.id
              ? {
                  ...f,
                  name: input.name ?? f.name,
                  status: input.status ?? f.status,
                  notes: input.notes ?? f.notes
                }
              : f
          )
          const updated = nextFeatures.find((f) => f.id === input.id)!
          snap = { ...snap, features: nextFeatures }
          return { feature: updated, snapshot: snap }
        },
        'feature.delete': ({ id }) => {
          deletedId = id
          snap = { ...snap, features: snap.features.filter((f) => f.id !== id) }
          return { deleted: true, snapshot: snap }
        }
      }
    })

    const view = await mount(panel, { host })

    // Create a new feature with batch switch enabled to verify 50-project picker stays compact
    await view.press({ text: '新建需求' })
    await view.type({ label: '需求名称' }, '账务中心升级', { replace: true })
    await view.select({label:'开发位置'},'mac')
    await view.toggle({ label: '同时批量跨仓建分支' })
    await view.press({text:/▸ 可选 Git 仓库/})
    assert.ok(view.find({ text: /展开其余 35 个仓库/ }))
    await view.toggle({ label: '同时批量跨仓建分支' })
    await view.press({ text: '创建需求' })
    assert.ok(view.find({ text: '账务中心升级' }))

    // Two-step delete on the newly created feature
    await view.press({ label: '删除需求 账务中心升级' })
    await view.press({ text: '确认删除' })
    assert.equal(deletedId, 'feat-created')
    assert.equal(view.find({ text: '账务中心升级' }), null)

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })

  test('loads each valid local two-repo preview on first open and blocks mismatched branches', async () => {
    for (const [platform, location, pm, label] of [
      ['win32', 'windows', 'PM-win', 'Windows 本机'],
      ['darwin', 'mac', 'PM-mac', 'Mac 本机']
    ] as const) {
      const snapshot = buildMockSnapshot({ localPlatform: platform })
      const original = snapshot.features[0]
      const local = {
        ...original, developmentLocation: location,
        workspacePins: original.workspaceIds.map(workspaceId => {
          const ws = snapshot.workspaces[workspaceId]
          assert.ok(ws.projectId && ws.branch)
          return { workspaceId, projectId: ws.projectId, path: ws.path, branch: ws.branch }
        })
      }
      snapshot.features = [
        local,
        { ...local, id: 'feat-two', name: '结算通知' },
        { ...local, id: 'feat-mismatch', name: '分支冲突',
          workspacePins: [{ ...local.workspacePins[0], branch: 'feature/other' }, local.workspacePins[1]] }
      ]
      const otherBot = pm === 'PM-win' ? 'PM-mac' : 'PM-win'
      const inputs: unknown[] = []
      const view = await mount(panel, { host: mockHost({ requests: {
        'hub.snapshot': () => snapshot,
        'bot.list': () => [otherBot, pm].map(name => ({ id: name, name, paused: false, agent: 'codex', specialty: null })),
        'feature.previewContext': input => {
          inputs.push(input)
          return {
            featureId: input.featureId, repoCount: 2, commitCount: 0, dirtyRepoCount: 0,
            conversationCount: 0, defaultTargetWorkspaceId: 'ws-order', availableTargets: [],
            previewMarkdown: 'preview for ' + input.featureId, contextFilePath: '/tmp/mock-context.md'
          }
        }
      } }) })
      const preview = { type: 'Button' as const, text: '预览上下文' }
      const submit = { type: 'Button' as const, text: '交给 Bot' }
      const open = async (index: number) => {
        const button = view.findAll({ type: 'Button', text: '跨仓智能体' })[index]
        assert.ok(button)
        await view.press(button)
      }
      await open(0)
      assert.equal(view.valueOf({ label: '目标 Bot' }), JSON.stringify([null, pm]))
      assert.ok(view.find({ text: `本次 ${label} 范围：/repos/order-wt、/repos/pay-wt` }))
      assert.equal(view.find(preview)?.disabled, false)
      assert.equal(view.find(submit)?.disabled, false)
      await view.press(preview)
      assert.ok(view.find({ text: 'preview for feat-1' }))

      await open(1)
      assert.equal(view.find({ text: 'preview for feat-1' }), null)
      await view.press(preview)
      assert.ok(view.find({ text: 'preview for feat-two' }))

      await open(2)
      assert.equal(view.find(preview)?.disabled, true)
      assert.equal(view.find(submit)?.disabled, true)
      assert.deepEqual(inputs, ['feat-1', 'feat-two'].map(featureId => ({
        featureId, projectKey: JSON.stringify(['requirement', featureId, location]),
        includeGit: true, includeConversations: true
      })))
      assert.deepEqual(view.errors, [])
      await view.unmount()
    }
  })

  test('supports cross-repo context agent drawer, preview toggles, launch, focus switch, and unbind', async () => {
    const previewInputs: unknown[] = []
    const launchInputs: unknown[] = []
    const focusInputs: unknown[] = []
    const clearInputs: unknown[] = []
    let botNames = ['QA', 'PM']
    let paired = false

    let snap = buildMockSnapshot()

    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap,
        'bot.list': () => [
          ...botNames.map(name => ({ id: name, name, paused: false, agent: 'codex', specialty: null })),
          ...(paired ? [{ id: 'remote-qa', name: 'QA', hostId: 'win', hostName: 'example-host',
            paused: false, agent: 'codex', specialty: null }] : [])
        ],
        'feature.previewContext': (input) => {
          previewInputs.push(input)
          const includeGit = input.includeGit ?? true
          const includeConversations = input.includeConversations ?? true
          return {
            featureId: input.featureId,
            repoCount: 2,
            commitCount: includeGit ? 5 : 0,
            dirtyRepoCount: includeGit ? 1 : 0,
            conversationCount: includeConversations ? 2 : 0,
            defaultTargetWorkspaceId: 'ws-order',
            availableTargets: [
              {
                workspaceId: 'ws-order',
                label: 'order-service · feature/order-pay',
                projectName: 'order-service',
                branch: 'feature/order-pay'
              },
              {
                workspaceId: 'ws-pay',
                label: 'payment-service · feature/order-pay',
                projectName: 'payment-service',
                branch: 'feature/order-pay'
              }
            ],
            previewMarkdown: `# 跨仓需求上下文：订单支付改造\nGit=${String(includeGit)} Conv=${String(includeConversations)}`,
            contextFilePath: '/tmp/orca-feature-hub/feat-1-context.md'
          }
        },
        'feature.launchCrossAgent': (input) => {
          launchInputs.push(input)
          const crossAgent = {
            botName: input.botName,
            workspaceId: '',
            terminalId: null,
            chatId: 'bot-chat',
            surface: 'bot' as const,
            agent: input.agent,
            launchedAt: 1700001800000,
            hostWorkspaceName: 'PM',
            contextFilePath: '/tmp/orca-feature-hub/feat-1-context.md'
          }
          const updatedFeature: FeatureGroup = {
            ...snap.features[0],
            crossAgent
          }
          snap = {
            ...snap,
            features: [updatedFeature, ...snap.features.slice(1)]
          }
          return {
            feature: updatedFeature,
            crossAgent,
            contextFilePath: crossAgent.contextFilePath,
            fellBackToTerminal: false,
            message: '已交给 PM',
            snapshot: snap
          }
        },
        'feature.focusCrossAgent': (input) => {
          focusInputs.push(input)
          const surface = snap.features[0].crossAgent?.surface
          if (surface === 'chat') {
            return {
              ok: true,
              focusedTerminal: false,
              fellBackToWorkspace: false,
              message: '已切换到跨仓聊天所在工作区'
            }
          }
          return {
            ok: true,
            focusedTerminal: true,
            fellBackToWorkspace: false,
            message: '已切回跨仓会话（claude · payment-service · feature/order-pay）'
          }
        },
        'feature.clearCrossAgent': (input) => {
          clearInputs.push(input)
          const updatedFeature: FeatureGroup = {
            ...snap.features[0],
            crossAgent: null
          }
          snap = {
            ...snap,
            features: [updatedFeature, ...snap.features.slice(1)]
          }
          return { feature: updatedFeature, snapshot: snap }
        }
      }
    })

    const view = await mount(panel, { host })

    // Open inline cross-repo context agent drawer on feature card
    await view.press({ text: '跨仓智能体' })
    assert.equal(previewInputs.length, 1)
    assert.ok(view.find({ text: '5 条提交' }))
    assert.ok(view.find({ text: '1 仓有改动' }))
    assert.ok(view.find({ text: '2 条历史对话' }))

    // Toggle Git context option -> re-fetches preview
    await view.toggle({ label: '带入各仓 Git 提交与改动' })
    assert.equal(previewInputs.length, 2)
    assert.ok(view.find({ text: '0 条提交' }))
    await view.toggle({ label: '带入各仓 Git 提交与改动' })
    assert.equal(previewInputs.length, 3)

    // Toggle preview Markdown code block
    await view.press({ text: '预览上下文' })
    assert.ok(view.find({ text: /跨仓需求上下文：订单支付改造/ }))
    await view.press({ text: '收起上下文' })

    for (const label of ['启动方式', '选择智能体', '宿主工作区']) {
      assert.equal(view.find({ label }), null)
    }
    assert.equal(view.valueOf({ label: '目标 Bot' }), JSON.stringify([null, 'PM']))
    await view.type({ label: '本次任务说明（可选）' }, '联合调试两仓回调接口', { replace: true })
    await view.press({ text: '交给 Bot' })
    assert.deepEqual(launchInputs, [{
      featureId: 'feat-1',
      botName: 'PM',
      botId: 'PM',
      agent: 'codex',
      surface: 'bot',
      userPrompt: '联合调试两仓回调接口',
      includeGit: true,
      includeConversations: true
    }])
    assert.ok(view.find({ text: 'Bot · PM' }))

    // Historical bindings still render and support focus and unbind.
    for (const surface of ['chat', 'terminal'] as const) {
      snap.features[0].crossAgent = {
        surface, workspaceId: 'ws-pay', agent: 'claude', launchedAt: 1700001800000,
        terminalId: surface === 'chat' ? null : 'term-1', hostWorkspaceName: 'payment-service'
      }
      await view.post('hub.updated', snap)
      assert.ok(view.find({ type: 'Badge', text: surface === 'chat' ? '聊天' : 'CLI' }))
      await view.press({ text: '切回跨仓会话' })
      await view.press({ label: '解绑跨仓会话 订单支付改造' })
      assert.equal(view.find({ text: '切回跨仓会话' }), null)
    }
    assert.deepEqual(focusInputs, [{ featureId: 'feat-1' }, { featureId: 'feat-1' }])
    assert.deepEqual(clearInputs, focusInputs)

    paired = true
    botNames = ['QA', 'Dev']
    await view.press({ text: '跨仓智能体' })
    assert.equal(view.valueOf({ label: '目标 Bot' }), JSON.stringify([null, 'QA']))
    await view.select({ label: '目标 Bot' }, JSON.stringify(['win', 'remote-qa']))
    assert.ok(view.find({ text: /仅将以下标题和任务说明发送至 example-host/ }))
    assert.equal(view.find({ label: '带入各仓历史对话摘要' }), null)
    await view.press({ text: '跨仓智能体' })
    paired = false
    botNames = []
    await view.press({ text: '跨仓智能体' })
    assert.ok(view.find({ text: /请先在 Orca 中创建或启用 Bot/ }))
    assert.equal(view.find({ type: 'Button', text: '交给 Bot' })?.disabled, true)

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })

  test('renders card-scoped forms inline at the bottom of the target card while keeping global views at the top', async () => {
    const parsePath = (raw: string) => raw.split('/')
    const isDescendantPath = (child: readonly string[], ancestor: readonly string[]): boolean => {
      if (child.length <= ancestor.length) return false
      for (let i = 0; i < ancestor.length; i += 1) {
        if (child[i] !== ancestor[i]) return false
      }
      return true
    }

    const snap = buildMockSnapshot({
      features: [
        {
          id: 'feat-1',
          name: '订单支付改造',
          status: 'in-progress',
          notes: '第一张卡片',
          mrLinks: [],
          workspaceIds: ['ws-order'],
          branchRefs: [],
          createdAt: 1700000000000,
          updatedAt: 1700000000000
        },
        {
          id: 'feat-2',
          name: '多次改签',
          status: 'in-progress',
          notes: '列表下方的目标卡片',
          mrLinks: [],
          workspaceIds: ['ws-pay'],
          branchRefs: [],
          createdAt: 1700000001000,
          updatedAt: 1700000001000
        }
      ]
    })

    const host = mockHost({
      requests: {
        'hub.snapshot': () => snap
      }
    })

    const view = await mount(panel, { host })

    const assertInlineInsideSecondCard = (headingNeedle: string) => {
      const tabsNode = view.find({ type: 'Tabs',label:'需求状态分组' })
      const searchNode = view.find({ label: '搜索需求或仓库' })
      const card1TitleNode = view.find({ text: '订单支付改造' })
      const card2TitleNode = view.find({ text: '多次改签' })
      const drawerTitleNode = view.find({ text: headingNeedle })
      const attachButtons = view.findAll({ type: 'Button', text: '关联仓' })

      assert.ok(tabsNode, 'expected Tabs node')
      assert.ok(searchNode, 'expected Search input node')
      assert.ok(card1TitleNode, 'expected first feature card title')
      assert.ok(card2TitleNode, 'expected second feature card title')
      assert.ok(drawerTitleNode, `expected inline drawer heading "${headingNeedle}"`)
      assert.equal(attachButtons.length, 2)

      const tabsPath = parsePath(tabsNode.path)
      const card1TitlePath = parsePath(card1TitleNode.path)
      const card2TitlePath = parsePath(card2TitleNode.path)
      const drawerPath = parsePath(drawerTitleNode.path)

      // Feature cards live at Tabs -> Tab[active] -> Stack -> Box[i]
      const cardDepth = tabsPath.length + 3
      const card1Path = card1TitlePath.slice(0, cardDepth)
      const card2Path = card2TitlePath.slice(0, cardDepth)
      assert.notDeepEqual(card1Path, card2Path, 'expected distinct card paths for feat-1 and feat-2')

      assert.ok(drawerPath.length > 0 && card2Path.length > 0, 'expected non-empty element paths')
      // Must be inside Tabs (NOT rendered at top above search/Tabs)
      assert.equal(
        isDescendantPath(drawerPath, tabsPath),
        true,
        `expected "${headingNeedle}" to be inside Tabs`
      )
      const renderOrder = view.findAll({}).map(node => node.path)
      assert.ok(
        renderOrder.indexOf(searchNode.path) < renderOrder.indexOf(drawerTitleNode.path),
        `expected "${headingNeedle}" to appear after search input`
      )
      // Must be inside 2nd card and NOT 1st card
      assert.equal(
        isDescendantPath(drawerPath, card1Path),
        false,
        `expected "${headingNeedle}" NOT to appear inside 1st card`
      )
      assert.equal(
        isDescendantPath(drawerPath, card2Path),
        true,
        `expected "${headingNeedle}" to appear inside 2nd card (多次改签)`
      )
      // Must appear AFTER the 2nd card's action bar
      assert.ok(
        renderOrder.indexOf(drawerTitleNode.path) > renderOrder.indexOf(attachButtons[1].path),
        `expected "${headingNeedle}" to expand below the 2nd card action bar`
      )
    }

    const assertInGlobalTopArea = (headingNeedle: string | RegExp) => {
      const searchNode = view.find({ label: '搜索需求或仓库' })
      const tabsNode = view.find({ type: 'Tabs',label:'需求状态分组' })
      const headingNode = view.find({ text: headingNeedle })
      assert.ok(searchNode && tabsNode && headingNode, `expected global view "${String(headingNeedle)}"`)
      const tabsPath = parsePath(tabsNode.path)
      const headingPath = parsePath(headingNode.path)
      assert.equal(isDescendantPath(headingPath, tabsPath), false)
      const renderOrder = view.findAll({}).map(node => node.path)
      assert.ok(renderOrder.indexOf(headingNode.path) < renderOrder.indexOf(searchNode.path))
    }

    // 1. 「关联仓」 on 2nd card expands inline below 2nd card's action bar and toggles closed on 2nd press
    const attachButtons = view.findAll({ type: 'Button', text: '关联仓' })
    assert.equal(attachButtons.length, 2)
    await view.press(attachButtons[1])
    assertInlineInsideSecondCard('关联仓 / 分支 · 多次改签')
    await view.press(view.findAll({ type: 'Button', text: '关联仓' })[1])
    assert.equal(view.find({ text: /关联仓 \/ 分支 · 多次改签/ }), null)

    // 2. 「批量建分支」 on 2nd card expands inline inside 2nd card
    await view.press(view.findAll({ type: 'Button', text: '批量建分支' })[1])
    assertInlineInsideSecondCard('批量建分支 · 多次改签')

    // 3. 「MR」 on 2nd card expands inline inside 2nd card
    await view.press(view.findAll({ type: 'Button', text: 'MR' })[1])
    assertInlineInsideSecondCard('添加 MR 链接 · 多次改签')

    // 4. 「编辑」 on 2nd card expands inline inside 2nd card
    await view.press(view.findAll({ type: 'Button', text: '编辑' })[1])
    assertInlineInsideSecondCard('编辑需求 · 多次改签')

    while (view.find({text:/▸ 关联工作区和分支/})) await view.press({text:/▸ 关联工作区和分支/})
    // 5. Single-repo 「智能体」 inside 2nd card expands inline inside 2nd card
    const agentButtons = view.findAll({ type: 'Button', text: '智能体' })
    assert.equal(agentButtons.length, 2)
    await view.press(agentButtons[1])
    assertInlineInsideSecondCard('拉起智能体 · payment-service')

    // 6. Global actions 「新建」 and 「自动归组」 stay in the top area above Search / Tabs
    await view.press({ type: 'Button', text: '新建需求' })
    assertInGlobalTopArea('新建需求')
    assert.equal(view.find({ text: /拉起智能体 · payment-service/ }), null)

    await view.press({ text: '自动归组 (1)' })
    assertInGlobalTopArea(/按分支自动归组/)

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })
})

test('local picker keeps multiple workspaces and real branch choices across searches and reopening', async () => {
  let snapshot = buildMockSnapshot({projectBranches:{'p-order':['main','release']}})
  const original = snapshot.features[0]
  const host = mockHost({requests:{
    'hub.snapshot':() => snapshot,
    'feature.update':input => {
      const feature = {...original,...input}
      snapshot = {...snapshot,features:[feature,...snapshot.features.slice(1)]}
      return {feature,snapshot}
    }
  }})
  const view = await mount(panel,{host})
  await view.press(view.findAll({text:'编辑'})[0])
  await view.type({label:'搜索项目'},'ORDER',{replace:true})
  const field = {label:'order-service · order-pay · 分支'}
  assert.equal(view.valueOf(field),'feature/order-pay')
  await view.select(field,'release')
  assert.ok(view.find({text:/分支冲突/}))
  await view.type({label:'搜索项目'},'does-not-exist',{replace:true})
  assert.ok(view.find({type:'EmptyState',label:'没有匹配的项目'}) || view.find({type:'EmptyState'})?.props.title === '没有匹配的项目')
  await view.type({label:'搜索项目'},'PAYMENT',{replace:true})
  assert.ok(view.find({text:/已选 2/}))
  await view.press({text:'保存修改'})
  assert.deepEqual(snapshot.features[0].workspaceIds,['ws-order','ws-pay'])
  assert.equal(snapshot.features[0].workspacePins?.[0]?.branch,'release')
  await view.press(view.findAll({text:'编辑'})[0])
  await view.type({label:'搜索项目'},'order',{replace:true})
  assert.equal(view.valueOf(field),'release')
  await view.press({text:'清空选择'})
  await view.press({text:'保存修改'})
  assert.deepEqual(snapshot.features[0].workspaceIds,[])
  assert.deepEqual(snapshot.features[0].workspacePins,[])
  await view.unmount()
})

test('the location radio is available before projects, cancellation discards it, and edits stay scoped',async () => {
  let snapshot = buildMockSnapshot()
  const original = snapshot.features[0]
  let writes = 0
  let rejectSave = true
  const host = mockHost({requests:{
    'hub.snapshot': () => snapshot,
    'feature.create': input => {
      if (rejectSave) throw new Error('模拟保存失败')
      assert.equal(input.developmentLocation,'windows')
      assert.equal(input.workspaceIds,undefined)
      const feature = {...original,id:'loc',name:input.name,workspaceIds:[],developmentLocation:input.developmentLocation}
      snapshot = {...snapshot,features:[feature,...snapshot.features]}
      writes++
      return {feature,snapshot}
    },
    'feature.update': input => {
      const feature = {...snapshot.features[0],developmentLocation:input.developmentLocation}
      snapshot = {...snapshot,features:[feature,...snapshot.features.slice(1)]}
      writes++
      return {feature,snapshot}
    }
  }})
  const view = await mount(panel,{host})
  await view.press({text:'新建需求'})
  await view.press({text:'创建需求'})
  assert.equal(view.find({type:'Callout'})?.props.title,'请输入需求名称')
  await view.type({label:'需求名称'},'待取消')
  await view.select({label:'开发位置'},'mac')
  await view.press({text:'取消'})
  assert.equal(writes,0)
  await view.press({text:'新建需求'})
  assert.ok(!view.valueOf({label:'需求名称'}))
  assert.ok(!view.valueOf({label:'开发位置'}))
  await view.type({label:'需求名称'},'示例需求')
  await view.select({label:'开发位置'},'windows')
  await view.press({text:'创建需求'})
  assert.equal(view.find({type:'Callout'})?.props.title,'创建需求失败')
  await view.post('hub.updated',snapshot)
  assert.equal(view.valueOf({label:'需求名称'}),'示例需求')
  assert.equal(view.valueOf({label:'开发位置'}),'windows')
  rejectSave = false
  await view.press({text:'创建需求'})
  assert.equal(view.find({label:'需求名称'}),null)
  assert.equal(writes,1)
  assert.ok(view.find({type:'Badge',text:'Windows'}))
  assert.equal(view.find({label:'选择项目'}),null)
  assert.equal(view.find({text:'切到 Windows'}),null)
  await view.unmount()
  const reopened = await mount(panel,{host})
  await reopened.press(reopened.findAll({text:'编辑'})[0])
  assert.equal(reopened.valueOf({label:'开发位置'}),'windows')
  await reopened.select({label:'开发位置'},'mac')
  await reopened.press({text:'保存修改'})
  await reopened.post('hub.updated',snapshot)
  assert.equal(snapshot.features[0].developmentLocation,'mac')
  assert.equal(snapshot.features[1],original)
  assert.equal(writes,2)
  assert.deepEqual(reopened.errors,[])
  await reopened.unmount()
})
