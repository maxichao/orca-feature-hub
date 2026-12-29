import { assert, test } from 'orca/testing'
import { mkdtempSync, chmodSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectWindows, loadWindowsSource, windowsSync } from './windows-sync'
import { mirrorFeatures, remoteBody } from './windows-model'
import { createFeature, normalizeStoredState, updateFeature } from './store'

test('paired mirror isolates identities, coalesces reads and restores failed sources',async () => {
  let hostId = 'win', phase = 0, runs = 0
  const storage = new Map()
  const api = {get: async (k:string) => storage.get(k), set: async (k:string,v:unknown) => { storage.set(k,v) }}
  const command = async (args:string[]) => {
    if (args[0] === 'environment') {
      runs++
      return {environments:[{id:hostId,name:'example-host',hostPlatform:'win32',installationId:'install',endpoints:[]}]}
    }
    assert.ok(args.includes('win'))
    if (args[0] === 'repo') return {repos:[{id:'same',displayName:'Duplicate'},{id:'empty',displayName:'Duplicate'}]}
    if (args[1] === 'ps') return {installationId:'install',truncated:phase === 2,worktrees:[
      {worktreeId:'raw',workspaceKind:'git',displayName:'Duplicate',repoId:'same',branch:'topic'}]}
    return {worktrees:[{id:'raw',identity:{key:'stable'}}]}
  }
  const read = async () => {
    if (phase === 1) throw Error()
    return [{id:'same',name:'Duplicate',status:'testing',notes:'note'+phase,workspaceIds:['identity:stable'],branchRefs:[{projectId:'same',branch:'topic'}]}]
  }
  const collect = (cmd: Parameters<typeof collectWindows>[0], prev?:Awaited<ReturnType<typeof collectWindows>>) => collectWindows(cmd,{environmentId:'win',installationId:'install',sshAlias:'example-host'},prev,read)
  const sync = windowsSync(api,command,collect,async (_,s) => s)
  await Promise.all([sync.refresh(),sync.refresh()])
  assert.equal(runs,1)
  assert.equal(sync.mirror!.projects.length,2)
  const card = mirrorFeatures(sync.mirror)[0]
  assert.notEqual(card.id,'same')
  assert.deepEqual(card.workspaceIds,[])
  assert.match(remoteBody(card,sync.mirror,'task'),/identity:stable/)
  const {state,feature} = createFeature(normalizeStoredState(null),{name:'Duplicate',remoteRefs:card.remoteRefs})
  const changed = updateFeature(state,{id:feature.id,notes:'local'})
  assert.deepEqual(normalizeStoredState(changed.state).features[0].remoteRefs,card.remoteRefs)
  phase = 1
  await sync.refresh()
  assert.match(sync.error,/SSH/)
  assert.equal(sync.mirror!.cards[0].notes,'note0')
  phase = 2
  await sync.refresh()
  assert.match(sync.error,/清单/)
  assert.equal(sync.mirror!.workspaces.length,1)
  assert.equal(sync.mirror!.cards[0].notes,'note2')
  hostId = 'replacement'
  await sync.refresh()
  assert.match(sync.error,/身份/)
  hostId = 'win'
  phase = 3
  await sync.refresh()
  assert.equal(sync.error,'')
  const restarted = windowsSync(api,command,collect,async (_,s) => s)
  await restarted.ready
  assert.equal(restarted.mirror!.cards[0].notes,'note3')
})

test('Windows sync requires explicit owner-only configuration and an SSH alias', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-config-'))
  const path = join(dir, 'config.json')
  try {
    assert.equal(loadWindowsSource(path), null)
    const source = {environmentId:'example', installationId:'install', sshAlias:'workstation'}
    writeFileSync(path,JSON.stringify(source),{mode:0o600})
    if (process.platform === 'darwin') assert.deepEqual(loadWindowsSource(path),source)
    chmodSync(path,0o644)
    assert.equal(loadWindowsSource(path),null)
    chmodSync(path,0o600)
    writeFileSync(path,JSON.stringify({...source,sshAlias:'-oProxyCommand=invalid'}))
    assert.equal(loadWindowsSource(path),null)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

import { projectScope, remotePlan } from './mac-policy'
import type { DashboardSnapshot } from './protocol'
test('mixed mirror uses explicit same-name mapping and only exports the remote inventory projection',() => {
  const windows = {hostId:'win',installationId:'installed',updatedAt:1,projects:[{id:'private',name:'Secret'},{id:'public',name:'Allowed'}],
    workspaces:[{id:'secret-wt',projectId:'private',branch:'topic',name:'Secret workspace'}],cards:[{
      id:'feature',name:'Secret title',notes:'Secret shared summary',status:'testing' as const,workspaceIds:['secret-wt'],branchRefs:[{projectId:'public',branch:'main'}]}]}
  const feature = mirrorFeatures(windows)[0]
  const s = {windows,projects:[{id:'repo',name:'Duplicate',path:'/Mac/private'},{id:'other',name:'Duplicate',path:'/Mac/other'}],
    workspaces:{wt:{id:'wt',projectId:'repo',path:'/Mac/private/wt',branch:'topic'}},
    macRules:[{host:'win',project:'private',repo:'repo',path:'/Mac/private',workspace:'wt',installation:'installed',knownWorkspaces:['secret-wt']}]}
  const snapshot = s as unknown as DashboardSnapshot
  assert.deepEqual(projectScope(feature,snapshot).ids,['wt'])
  assert.deepEqual(remotePlan(feature,snapshot),{subject:'Windows 项目交接',host:'win',body:'Allowed [public]'})
  s.workspaces.wt.branch = 'wrong'
  assert.match(projectScope(feature,snapshot).problem!,/分支/)
  s.windows.installationId = 'reinstalled'
  assert.equal(remotePlan(feature,snapshot),null)
})

import { featureProjects, projectDelivery, requirementDelivery } from './mac-policy'
test('Windows destination is pinned by project and installation, and exports only that tab',() => {
  const mirror = {hostId:'win',installationId:'install',updatedAt:0,projects:[{id:'w',name:'Allowed'},{id:'private',name:'Secret'}],workspaces:[],cards:[]}
  const snapshot = {windows:mirror,projects:[{id:'mac',name:'Local'}],workspaces:{},
    macRules:[{host:null,project:'mac',machine:'windows',remoteHost:'win',remoteInstallation:'install',remoteProject:'w',knownWorkspaces:[]}]}
  const s = snapshot as unknown as DashboardSnapshot
  const f = createFeature(normalizeStoredState(null),{name:'Secret title',notes:'Private history',branchRefs:[{projectId:'mac',branch:'secret-path'}],remoteRefs:[{hostId:'win',kind:'project',id:'private'}]}).feature
  const tabs = featureProjects(f,s)
  assert.equal(tabs.length,2)
  const plan = projectDelivery(tabs[0],s).plan!
  assert.equal(plan.host,'win')
  assert.equal(plan.body,'Allowed [w]')
  assert.ok(!JSON.stringify(plan).match(/Secret|Private|secret-path/))
  mirror.installationId = 'replacement'
  assert.equal(projectDelivery(tabs[0],s).plan,null)
})

test('saving a demand never overrides legacy mixed and Mac-only project rules',() => {
  const snapshot = {macRules:[{host:'w',installation:'i',project:'secret',knownWorkspaces:[]}],projects:[],workspaces:{},
    windows:{hostId:'w',installationId:'i',projects:[{id:'secret',name:'Private'},{id:'ok',name:'Allowed'}],workspaces:[],cards:[]}} as unknown as DashboardSnapshot
  const {state,feature} = createFeature(normalizeStoredState(null),{name:'Old',remoteRefs:[
    {hostId:'w',kind:'project',id:'secret'}, {hostId:'w',kind:'project',id:'ok'}]})
  const unchanged = updateFeature(state,{id:feature.id,name:'Renamed'}).feature
  assert.equal(unchanged.developmentLocation,undefined)
  assert.deepEqual(featureProjects(unchanged,snapshot).map(p => p.machine),['mac','windows'])
  const changed = updateFeature(state,{id:feature.id,developmentLocation:'windows'}).feature
  const delivery = requirementDelivery(changed,snapshot)
  assert.match(delivery.problem,/不同的项目位置/)
  assert.equal(delivery.plan,null)
  assert.equal(snapshot.macRules![0].project,'secret')
})
