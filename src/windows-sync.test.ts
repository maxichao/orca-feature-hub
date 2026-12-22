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
  const collect = (cmd:typeof command, prev?:Awaited<ReturnType<typeof collectWindows>>) => collectWindows(cmd,{environmentId:'win',installationId:'install',sshAlias:'example-host'},prev,read)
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
