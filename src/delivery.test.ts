import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliveryBoard } from './delivery-board'
import { acceptedFingerprint, dispatchKey, evidenceLifetime, readReport, type DeliveryCandidate, type DeliveryCard, type DeliveryMessage, type DeliveryTakeoverScan, type MergeTarget } from './delivery'
import { deliveryScope } from './delivery-scope'
import type { DashboardSnapshot, FeatureGroup } from './protocol'

const projects = ['a','b','c'].map(key => ({key, name: `Repo ${key}`, projectId: key, workspaceId: 'ws-' + key,
  branch: 'feature/example', machine: 'windows'} satisfies DeliveryCandidate))
const draft = (items: DeliveryCandidate[]) => items.map(({key}) => ({key, task: 'Implement ' + key, acceptance: 'Pass tests for ' + key}))
const commit = 'a'.repeat(40)
const targetCommit = '1'.repeat(40)
const id = 'feat-example'

function fixture(initial = projects.slice(0, 2)) {
  let now = 1700000000000
  let cards: Record<string, DeliveryCard> = {}
  const context = {name: 'Delivery', notes: 'Independent repositories', archived: false, complete: true, candidates: initial}
  const sends: DeliveryMessage[] = []
  const replies = new Map<string, unknown>()
  const pushes: {key: string; target: MergeTarget}[] = []
  const reject = new Set<string>()
  const head = new Map(projects.map(p => [p.key, commit]))
  const production = new Set<string>()
  const scans = new Map<string, DeliveryTakeoverScan>()
  let archiveCalls = 0
  let lost = false
  const board = deliveryBoard({
    now: () => now,
    load: async () => structuredClone(cards),
    save: async next => { cards = structuredClone(next) },
    context: async () => context,
    inspect: async (_id, project) => scans.get(project.key) ?? ({key: project.key, commit: head.get(project.key)!, summary: 'Existing delivery commit', state: 'ready', detail: 'verified', release: 'unmerged', master: 'unmerged'}),
    locate: async (_id, project) => ({path: project.key}),
    bot: async machine => ({bot: 'PM-' + machine}),
    send: async message => {
      sends.push({...message})
      if (lost) throw Error('timeout')
      return {state: 'sent'}
    },
    report: async message => replies.has(message.token) ? {chat: message.token, raw: replies.get(message.token)} : null,
    open: async () => {},
    archive: async () => { archiveCalls++; context.archived = true },
    git: {
      verifiedHead: async located => head.get(located.key) === located.commit,
      preview: async located => ({...located, targetCommit, remote: 'origin', url: 'isolated'}),
      merge: async (located, target, _plan, current) => {
        assert.ok(await current())
        if (reject.has(located.key)) return {key: located.key, state: 'blocked', detail: 'Conflict'}
        pushes.push({key: located.key, target})
        return {key: located.key, state: 'merged', detail: 'pushed'}
      },
      production: async located => production.has(located.key) ? {...located, targetCommit, checkedAt: now} : null
    }
  })
  function finish(message: DeliveryMessage, data: object) {
    replies.set(message.token, {orcaSessionId: message.token, kind: 'chat', state: 'done', entries: [
      {kind: 'message', role: 'user', text: 'FH-DELIVERY ' + message.token},
      {kind: 'message', role: 'assistant', text: '```fh-delivery\n' + JSON.stringify({...data, token: message.token, finishedAt: now}) + '\n```'}
    ]})
  }
  async function accept() {
    const saved = cards[id]
    for (const project of saved.projects) finish(saved.dispatch[dispatchKey(project)], {kind: 'self-test', key: project.key,
      branch: project.branch, result: 'passed', commit, total: 2, passed: 2, summary: 'Ran isolated tests'})
    await board.handle({id, action: 'integrate'})
    finish(sends.at(-1)!, {kind: 'integration', result: 'passed', version: saved.version,
      projects: saved.projects.map(({key}) => ({key, commit, result: 'passed', summary: 'Verified integration'}))})
    const view = await board.handle({id, action: 'accept'})
    assert.ok(view.card && acceptedFingerprint(view.card, now))
    return view.card
  }
  return {board, context, sends, pushes, reject, head, production, scans, finish, accept, cards: () => cards, archiveCalls: () => archiveCalls,
    seedEmpty: () => { cards[id] = {version: 0, projects: [], autoArchive: true, autoRelease: false, dispatch: {}, evidence: {}} },
    setLost: () => { lost = true }, age: () => { now += evidenceLifetime + 1 }}
}

test('delivery scope versions preserve unaffected dispatches, supplement once and keep ambiguous sends pending', async () => {
  const f = fixture()
  assert.equal((await f.board.handle({id, action: 'view'})).card, undefined)
  await f.board.handle({id, action: 'scope', expected: 0, rows: draft(f.context.candidates)})
  await f.board.handle({id, action: 'dispatch'})
  assert.equal(f.sends.length, 2)
  f.context.candidates = projects
  await assert.rejects(f.board.handle({id, action: 'dispatch'}), /范围/)
  await f.board.handle({id, action: 'scope', expected: 1, rows: draft(projects)})
  f.setLost()
  await f.board.handle({id, action: 'dispatch'})
  await f.board.handle({id, action: 'dispatch'})
  assert.equal(f.sends.length, 3)
  assert.equal(f.cards()[id].dispatch[dispatchKey(f.cards()[id].projects[2])].state, 'pending')
  await assert.rejects(f.board.handle({id, action: 'scope', expected: 1, rows: draft(projects)}), /变化/)
})

test('proposal can be collected before first scope; stale or moved commits invalidate acceptance', async () => {
  const f = fixture()
  await f.board.handle({id, action: 'suggest'})
  f.finish(f.sends[0], {kind: 'scope', projects: draft(f.context.candidates)})
  assert.equal((await f.board.handle({id, action: 'refresh'})).suggestion?.length, 2)
  await f.board.handle({id, action: 'scope', expected: 0, rows: draft(f.context.candidates)})
  await f.board.handle({id, action: 'dispatch'})
  await f.accept()
  f.head.set('a', 'b'.repeat(40))
  await assert.rejects(f.board.handle({id, action: 'preview', target: 'master'}), /验收/)
  f.head.set('a', commit)
  await f.accept()
  f.age()
  assert.equal((await f.board.handle({id, action: 'refresh'})).card?.accepted, undefined)
})

test('background defaults to no Git writes; release partial failure retries explicitly; master and archive require proof', async () => {
  const f = fixture()
  await f.board.handle({id, action: 'scope', expected: 0, rows: draft(f.context.candidates)})
  await f.board.handle({id, action: 'dispatch'})
  await f.accept()
  await f.board.tick()
  assert.equal(f.pushes.length, 0)
  await f.board.handle({id, action: 'policy', autoRelease: true, autoArchive: true})
  f.reject.add('b')
  await f.board.tick()
  assert.deepEqual(f.pushes, [{key: 'a', target: 'release'}])
  assert.equal(f.cards()[id].results?.rows[1].state, 'blocked')
  await f.board.tick()
  assert.equal(f.pushes.length, 1)
  f.reject.clear()
  let plan = (await f.board.handle({id, action: 'preview', target: 'release'})).plan!
  await f.board.handle({id, action: 'merge', token: plan.token, confirmation: 'release'})
  plan = (await f.board.handle({id, action: 'preview', target: 'master'})).plan!
  await assert.rejects(f.board.handle({id, action: 'merge', token: plan.token, confirmation: 'release'}), /确认/)
  assert.equal(f.pushes.filter(p => p.target === 'master').length, 0)
  await f.board.handle({id, action: 'merge', token: plan.token, confirmation: 'master'})
  assert.equal(f.pushes.filter(p => p.target === 'master').length, 2)
  f.production.add('a')
  await f.board.tick()
  assert.equal(f.context.archived, false)
  f.production.add('b')
  await f.board.tick()
  assert.equal(f.context.archived, true)
  assert.equal(f.cards()[id].snapshot?.proof.length, 2)
})

test('legacy cards can be taken over idempotently from verified commits without dispatch', async () => {
  const f = fixture()
  const rows = draft(f.context.candidates).map((row, index) => ({...row, commit}))
  const first = await f.board.handle({id, action: 'takeover', confirmation: '接管', rows})
  assert.equal(first.card?.projects.length, 2)
  assert.equal(f.sends.length, 0)
  assert.match(first.card?.takeover?.fingerprint ?? '', /^takeover:/)
  const releasePlan = await f.board.handle({id, action: 'preview', target: 'release'})
  assert.equal(releasePlan.plan?.rows.length, 2)
  const second = await f.board.handle({id, action: 'takeover', confirmation: '接管', rows})
  assert.equal(second.card?.takeover?.fingerprint, first.card?.takeover?.fingerprint)
})

test('legacy card scan supplies commits and takeover needs no manual SHA or dispatch', async () => {
  const f = fixture()
  const scanned = await f.board.handle({id, action: 'scan'})
  assert.equal(scanned.takeover?.every(row => row.state === 'ready' && row.commit === commit), true)
  const adopted = await f.board.handle({id, action: 'takeover', confirmation: '接管'})
  assert.equal(adopted.card?.projects.length, 2)
  assert.equal((await f.board.handle({id, action: 'preview', target: 'master'})).plan?.rows.length, 2)
  assert.equal(f.sends.length, 0)
})

test('legacy takeover derives complete scope from verified bindings with blank notes and accepts partial remote containment', async () => {
  const f = fixture()
  f.seedEmpty()
  f.context.notes = '   '
  f.scans.set('a', {key: 'a', commit, summary: 'Existing delivery commit', state: 'ready', detail: 'verified', release: 'unmerged', master: 'unmerged'})
  f.scans.set('b', {key: 'b', commit, summary: 'Existing delivery commit', state: 'ready', detail: 'verified', release: 'unmerged', master: 'merged'})
  const adopted = await f.board.handle({id, action: 'takeover', confirmation: '接管'})
  assert.equal(adopted.card?.version, 1)
  assert.equal(adopted.card?.projects.length, 2)
  assert.ok(adopted.card?.projects.every(project => project.task === '' && project.acceptance === ''))
  assert.equal(adopted.card?.evidence && Object.keys(adopted.card.evidence).length, 0)
  assert.equal(adopted.card?.accepted, undefined)
  assert.equal(adopted.card?.dispatch && Object.keys(adopted.card.dispatch).length, 0)
  const fingerprint = adopted.card?.takeover?.fingerprint
  const repeated = await f.board.handle({id, action: 'takeover', confirmation: '接管'})
  assert.equal(repeated.card?.takeover?.fingerprint, fingerprint)
  assert.equal(f.sends.length, 0)
})

test('legacy takeover still blocks unknown, dirty, drifted, incomplete and mismatched bindings', async () => {
  for (const failure of [
    {state: 'unknown', release: 'unknown', master: 'unknown'},
    {state: 'dirty', release: 'unmerged', master: 'unmerged'},
    {state: 'drift', release: 'unmerged', master: 'unmerged'}
  ] as const) {
    const f = fixture()
    f.context.notes = ''
    f.scans.set('b', {key: 'b', commit, summary: 'Existing commit', detail: 'not verified', ...failure})
    await assert.rejects(f.board.handle({id, action: 'takeover', confirmation: '接管'}), /接管证据不足/)
    assert.equal(f.cards()[id], undefined)
    assert.equal(f.sends.length, 0)
  }
  const incomplete = fixture()
  incomplete.context.complete = false
  await assert.rejects(incomplete.board.handle({id, action: 'takeover', confirmation: '接管'}), /关联仓库、工作区或分支不完整/)
  assert.equal(incomplete.cards()[id], undefined)
  const malformed = fixture()
  await assert.rejects(malformed.board.handle({id, action: 'takeover', confirmation: '接管', rows: [
    {key: 'a', task: '', acceptance: '', commit}, {key: 'wrong', task: '', acceptance: '', commit}
  ]}), /唯一关联仓库或完整需求提交/)
  assert.equal(malformed.cards()[id], undefined)
  await assert.rejects(malformed.board.handle({id, action: 'takeover', confirmation: '接管', expectedCommits: [
    ['a', 'b'.repeat(40)], ['b', commit]
  ]}), /提交已漂移/)
  assert.equal(malformed.cards()[id], undefined)
})

test('legacy archive rechecks an empty-notes card and snapshots existing commits without creating acceptance evidence', async () => {
  const f = fixture()
  f.context.notes = ''
  for (const project of f.context.candidates) f.scans.set(project.key, {key: project.key, commit, targetCommit, summary: 'Existing commit', state: 'ready',
    detail: 'verified', release: 'unmerged', master: 'merged'})
  const preview = await f.board.handle({id, action: 'scan'})
  assert.ok(preview.takeover?.every(row => row.master === 'merged'))
  const result = await f.board.handle({id, action: 'archiveLegacy'})
  assert.equal(result.card?.version, 0)
  assert.equal(result.card?.projects.length, 0)
  assert.deepEqual(result.card?.legacySnapshot?.proof.map(row => row.commit), [commit, commit])
  assert.deepEqual(result.card?.legacySnapshot?.proof.map(row => row.targetCommit), [targetCommit, targetCommit])
  assert.equal(result.card?.accepted, undefined)
  assert.equal(result.card?.evidence && Object.keys(result.card.evidence).length, 0)
  assert.equal(f.sends.length, 0)
  assert.equal(f.archiveCalls(), 1)
  await assert.rejects(f.board.handle({id, action: 'archiveLegacy'}), /归档交付不能修改/)
  assert.equal(f.archiveCalls(), 1)
})

test('legacy archive blocks partial, unknown, dirty, and wrong-branch evidence', async () => {
  for (const failure of [
    {state: 'ready', master: 'unmerged'},
    {state: 'unknown', master: 'unknown'},
    {state: 'dirty', master: 'merged'},
    {state: 'drift', master: 'merged'}
  ] as const) {
    const f = fixture()
    f.context.notes = ''
    for (const project of f.context.candidates) f.scans.set(project.key, {key: project.key, commit, targetCommit, summary: 'Existing commit',
      state: 'ready', detail: 'verified', release: 'unmerged', master: 'merged'})
    const blocked = f.context.candidates[1]
    f.scans.set(blocked.key, {key: blocked.key, commit, targetCommit, summary: 'Existing commit', state: failure.state,
      detail: 'not verified', release: 'unmerged', master: failure.master})
    await assert.rejects(f.board.handle({id, action: 'archiveLegacy'}), /逐仓核验未通过/)
    assert.equal(f.context.archived, false)
    assert.equal(f.cards()[id]?.legacySnapshot, undefined)
    assert.equal(f.archiveCalls(), 0)
    assert.equal(f.sends.length, 0)
  }
})

test('rejects reports copied across sessions or with an unrelated latest turn', () => {
  const base = {orcaSessionId: 'chat-1', kind: 'chat', state: 'done', entries: [
    {kind: 'message', role: 'user', text: 'FH-DELIVERY unique'},
    {kind: 'message', role: 'assistant', text: '```fh-delivery\n{"token":"unique","finishedAt":1700000000000}\n```'}
  ]}
  assert.ok(readReport(base, 'chat-1', 'unique'))
  assert.equal(readReport(base, 'chat-2', 'unique'), null)
  assert.equal(readReport({...base, entries: [...base.entries, {kind: 'message', role: 'user', text: 'next'}]}, 'chat-1', 'unique'), null)
  assert.equal(readReport({...base, state: 'working'}, 'chat-1', 'unique'), null)
})

test('native Windows and Mac scopes enforce the recorded platform and workspace pin', () => {
  const branch = 'feature/example'
  const f = {workspaceIds: ['w'], workspacePins: [{workspaceId: 'w', projectId: 'p', path: 'path', branch}], branchRefs: []} as unknown as FeatureGroup
  const snapshot = {localPlatform: 'win32', projects: [{id: 'p', kind: 'git', name: 'project'}],
    workspaces: {w: {id: 'w', kind: 'worktree', path: 'path', projectId: 'p', branch}}} as unknown as DashboardSnapshot
  assert.equal(deliveryScope(f, snapshot).candidates[0].machine, 'windows')
  assert.equal(deliveryScope(f, {...snapshot, localPlatform: 'darwin'}).candidates[0].machine, 'mac')
  assert.equal(deliveryScope({...f, developmentLocation: 'mac'}, snapshot).complete, false)
  assert.equal(deliveryScope(f, {...snapshot, workspaces: {w: {...snapshot.workspaces.w, branch: 'feature/other'}}}).complete, false)
})
