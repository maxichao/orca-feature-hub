// Unit and integration tests for worker handlers, local branch scanning, safe checkout,
// unified auto-grouping, store backward compatibility, focus mode, and batch creation.
import { execFileSync } from 'node:child_process'
import { doesNotMatch } from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as relayPanel from './panel'
import { assert, describe, hostError, mockHost, mount, mountWorker, test } from 'orca/testing'
import {
  buildCliEnv,
  buildCrossRepoPrompt,
  collectFeatureContext,
  collectOrcaConversations,
  collectRepoGitContext,
  createOrcaCliExecutor,
  MAX_CHAT_CLI_PROMPT_CHARS,
  parseOrcaWorktreePsJson,
  resolveOrcaCli,
  resolveOrcaCliInvocation,
  resolveSafeCliCwd,
  writeCrossRepoContextFile,
  type ContextRepoTarget,
  type OrcaCliExecFileOptions
} from './context'
import {
  collectGitStatuses,
  collectLocalBranches,
  getWorkspaceGitStatus,
  parseAheadBehind,
  parseLocalBranches,
  parsePorcelainDirtyCount,
  safeCheckoutBranch
} from './git'
import type { FeatureHubStoredState } from './protocol'
import {
  deriveWorktreeName,
  discoverAutoGroups,
  isMainlineBranch,
  normalizeBranchGroupKey,
  normalizeStoredState,
  STORAGE_KEY
} from './store'
import * as main from './worker'
import {
  buildWorktreeCliSelectors,
  capChatCliPrompt,
  launchAgentWithSurface,
  parseOrcaAgentLaunchJson,
  setOrcaCliExecutor
} from './worker'

function assertStrictJson(value: unknown, path = '$'): void {
  assert.notEqual(value, undefined, `unexpected undefined at ${path}`)
  if (value === null) return
  const t = typeof value
  if (t === 'string' || t === 'boolean') return
  if (t === 'number') {
    assert.ok(Number.isFinite(value), `non-finite number at ${path}`)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertStrictJson(item, `${path}[${idx}]`))
    return
  }
  if (t === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assert.notEqual(v, undefined, `unexpected undefined property ${path}.${k}`)
      assertStrictJson(v, `${path}.${k}`)
    }
    return
  }
  assert.fail(`non-JSON value type "${t}" at ${path}`)
}

type MockProject = {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden: boolean
}

type MockWorkspace = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project: string
  projectId: string
  path: string
  branch: string | null
  hostId: string | null
  status?: {
    state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
    unread: boolean
    terminalCount: number
    lastActivityAt: number | null
  }
}

function runGitSync(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function initTempGitRepo(baseDir: string, folderName: string, defaultBranch = 'release'): string {
  const repoDir = join(baseDir, folderName)
  execFileSync('git', ['init', '-b', defaultBranch, repoDir], {
    encoding: 'utf8',
    windowsHide: true
  })
  runGitSync(repoDir, ['config', 'user.name', 'Test User'])
  runGitSync(repoDir, ['config', 'user.email', 'test@example.com'])
  writeFileSync(join(repoDir, 'README.md'), `# ${folderName}\n`, 'utf8')
  runGitSync(repoDir, ['add', 'README.md'])
  runGitSync(repoDir, ['commit', '-m', 'init'])
  return repoDir
}

function createFixtureProjects(): MockProject[] {
  return [
    { id: 'p-order', name: 'order-service', kind: 'git', hostId: 'local', path: '/fake/order', hidden: false },
    { id: 'p-pay', name: 'payment-service', kind: 'git', hostId: 'local', path: '/fake/pay', hidden: false },
    { id: 'p-user', name: 'user-service', kind: 'git', hostId: 'local', path: '/fake/user', hidden: true },
    { id: 'p-web', name: 'user-web', kind: 'git', hostId: 'local', path: '/fake/web', hidden: false },
    { id: 'p-bots', name: 'Bots', kind: 'folder', hostId: 'local', path: '/fake/bots', hidden: false }
  ]
}

function createFixtureWorkspaces(): MockWorkspace[] {
  return [
    {
      id: 'ws-order-sync',
      kind: 'worktree',
      name: 'order-sync',
      project: 'order-service',
      projectId: 'p-order',
      path: '/fake/wt/order-sync',
      branch: 'feature_alice_order-sync',
      hostId: 'local',
      status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1700000001000 }
    },
    {
      id: 'ws-pay-sync',
      kind: 'worktree',
      name: 'order-sync',
      project: 'payment-service',
      projectId: 'p-pay',
      path: '/fake/wt/pay-sync',
      branch: 'feature/order-sync',
      hostId: 'local',
      status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: 1700000002000 }
    },
    {
      id: 'ws-web-coupon',
      kind: 'worktree',
      name: 'coupon',
      project: 'user-web',
      projectId: 'p-web',
      path: '/fake/wt/web-coupon',
      branch: 'feat/coupon-v2',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'ws-order-main',
      kind: 'worktree',
      name: 'main',
      project: 'order-service',
      projectId: 'p-order',
      path: '/fake/order',
      branch: 'main',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'ws-bots-folder',
      kind: 'folder',
      name: 'Bots',
      project: 'Bots',
      projectId: 'p-bots',
      path: '/fake/bots',
      branch: null,
      hostId: 'local'
    }
  ]
}

test('persisted workspace pin checks live HEAD and never launches into a different branch', async () => {
  const root = mkdtempSync(join(tmpdir(),'feature-hub-picker-'))
  const path = initTempGitRepo(root,'picker','main')
  const project = {id:'p-picker',name:'Picker',kind:'git' as const,path,hostId:'local'}
  const ws = {id:'ws-picker',name:'Picker',kind:'worktree' as const,path,projectId:project.id,project:project.name,hostId:'local',branch:'main'}
  const calls: string[] = []
  const host = mockHost({results:{
    'project.list':()=>({projects:[project],truncated:false}),
    'workspace.list':()=>({workspaces:[ws],truncated:false}),
    'workspace.readContext':()=>null,
    'agents.list':()=>({agents:[]}),
    'statusBar.update':()=>({ok:true}),
    'workspace.open':({workspaceId}: {workspaceId: string})=>{calls.push(workspaceId);return {opened:true}}
  }})
  let worker = await mountWorker(main,{host})
  try {
    runGitSync(path,['branch','release'])
    const pin = {workspaceId:ws.id,projectId:project.id,path,branch:'main'}
    const created = await worker.request('feature.create',{name:'Picker fixture',workspaceIds:[ws.id],workspacePins:[pin]})
    const featureId = created.feature.id
    assert.ok(created.snapshot.projectBranches?.[project.id].includes('release'))
    await worker.deactivate()
    worker = await mountWorker(main,{host})
    const snapshot = await worker.request('hub.snapshot',{})
    assert.deepEqual(snapshot.features[0].workspacePins,[pin])
    assert.equal((await worker.request('workspace.open',{featureId,workspaceId:ws.id})).opened,true)
    runGitSync(path,['switch','release'])
    writeFileSync(join(path,'README.md'),'uncommitted fixture','utf8')
    await assert.rejects(worker.request('agent.launch',{featureId,workspaceId:ws.id,agent:'codex',surface:'terminal'}),/分支冲突/)
    assert.deepEqual(calls,[ws.id])
    assert.equal(runGitSync(path,['branch','--show-current']),'release')
    assert.equal(readFileSync(join(path,'README.md'),'utf8'),'uncommitted fixture')
    const cleared = await worker.request('feature.update',{id:featureId,workspaceIds:[],workspacePins:[]})
    assert.deepEqual(cleared.feature.workspacePins,[])
  } finally {
    await worker.deactivate()
    rmSync(root,{recursive:true,force:true})
  }
})

describe('git helpers', () => {
  test('parses porcelain dirty count, ahead/behind, and local branch refs accurately', () => {
    assert.equal(parsePorcelainDirtyCount(''), 0)
    assert.equal(parsePorcelainDirtyCount(' M src/a.ts\n?? src/b.ts\r\nA  src/c.ts\n'), 3)

    // `git rev-list --left-right --count @{u}...HEAD` outputs `<behind>\t<ahead>`
    assert.deepEqual(parseAheadBehind('2\t5\n'), { ahead: 5, behind: 2 })
    assert.deepEqual(parseAheadBehind('0 0'), { ahead: 0, behind: 0 })
    assert.equal(parseAheadBehind(''), null)
    assert.equal(parseAheadBehind('not-a-number'), null)

    const parsedBranches = parseLocalBranches(
      'release\t1700000100\nfeature_alice_国际支付优化\t1700000900\r\nrefs/heads/feat/coupon\t1700000500\n'
    )
    assert.deepEqual(parsedBranches, [
      { branch: 'release', lastCommitAt: 1700000100000 },
      { branch: 'feature_alice_国际支付优化', lastCommitAt: 1700000900000 },
      { branch: 'feat/coupon', lastCommitAt: 1700000500000 }
    ])
  })

  test('returns null for missing paths and degrades gracefully when no upstream or git fails', async () => {
    const missing = await getWorkspaceGitStatus('/does/not/exist', {
      pathExists: () => false,
      execGit: async () => {
        throw new Error('should not execute git')
      }
    })
    assert.equal(missing, null)

    const noUpstream = await getWorkspaceGitStatus('/repo/ok', {
      pathExists: () => true,
      execGit: async (args) => {
        if (args[0] === 'status') return { stdout: ' M index.ts\n?? notes.md\n', stderr: '' }
        throw new Error('fatal: no upstream configured')
      }
    })
    assert.deepEqual(noUpstream, { dirtyCount: 2, ahead: null, behind: null, error: null })

    const gitError = await getWorkspaceGitStatus('/repo/broken', {
      pathExists: () => true,
      execGit: async () => {
        throw new Error('not a git repository')
      }
    })
    assert.deepEqual(gitError, {
      dirtyCount: 0,
      ahead: null,
      behind: null,
      error: 'not a git repository'
    })
  })

  test('collectGitStatuses and collectLocalBranches skip remote hosts, cap concurrency, and isolate errors', async () => {
    let active = 0
    let maxActive = 0
    const statuses = await collectGitStatuses(
      [
        { id: 'w1', path: '/r1', hostId: 'local' },
        { id: 'w2', path: '/r2', hostId: 'local' },
        { id: 'w3', path: '/r3', hostId: 'local' },
        { id: 'w4', path: '/r4', hostId: 'ssh:prod' }
      ],
      {
        concurrency: 2,
        pathExists: () => true,
        execGit: async (args, cwd) => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await new Promise((r) => setTimeout(r, 10))
          active -= 1
          if (cwd === '/r2') throw new Error('timeout')
          if (args[0] === 'status') return { stdout: cwd === '/r1' ? ' M a.ts\n' : '', stderr: '' }
          return { stdout: '1\t3\n', stderr: '' }
        }
      }
    )

    assert.ok(maxActive <= 2, `expected concurrency <= 2, got ${maxActive}`)
    assert.deepEqual(statuses.w1, { dirtyCount: 1, ahead: 3, behind: 1, error: null })
    assert.equal(statuses.w2?.error, 'timeout')
    assert.deepEqual(statuses.w3, { dirtyCount: 0, ahead: 3, behind: 1, error: null })
    assert.equal(statuses.w4, null)

    const branches = await collectLocalBranches(
      [
        { id: 'p1', path: '/r1', hostId: 'local' },
        { id: 'p2', path: '/r2', hostId: 'local' },
        { id: 'p3', path: '/r3', hostId: 'ssh:remote' }
      ],
      {
        concurrency: 2,
        pathExists: () => true,
        execGit: async (args, cwd) => {
          assert.equal(args[0], 'for-each-ref')
          if (cwd === '/r2') throw new Error('corrupt repo')
          return { stdout: 'release\t1700000100\nfeature_alice_国际支付优化\t1700000200\n', stderr: '' }
        }
      }
    )
    assert.equal(branches.p1.length, 2)
    assert.equal(branches.p1[1].branch, 'feature_alice_国际支付优化')
    assert.deepEqual(branches.p2, [])
    assert.deepEqual(branches.p3, [])
  })

  test('safeCheckoutBranch refuses dirty repos and missing branches, and checks out clean local branches', async () => {
    const calls: string[][] = []

    const dirtyRes = await safeCheckoutBranch('/repo/api', 'feature_alice_国际支付优化', {
      pathExists: () => true,
      execGit: async (args) => {
        calls.push([...args])
        if (args[0] === 'status') return { stdout: ' M src/a.ts\n?? temp.txt\n', stderr: '' }
        return { stdout: '', stderr: '' }
      }
    })
    assert.equal(dirtyRes.ok, false)
    if (!dirtyRes.ok) {
      assert.equal(dirtyRes.reason, 'dirty')
      assert.equal(dirtyRes.dirtyCount, 2)
      assert.match(dirtyRes.message, /2 个未提交改动/)
    }
    assert.equal(calls.some((c) => c[0] === 'checkout'), false)

    const missingBranchRes = await safeCheckoutBranch('/repo/api', 'feature/missing', {
      pathExists: () => true,
      execGit: async (args) => {
        if (args[0] === 'status') return { stdout: '', stderr: '' }
        if (args[0] === 'show-ref') throw new Error('not found')
        return { stdout: '', stderr: '' }
      }
    })
    assert.equal(missingBranchRes.ok, false)
    if (!missingBranchRes.ok) {
      assert.equal(missingBranchRes.reason, 'branch_not_found')
    }

    const flagInjectionRes = await safeCheckoutBranch('/repo/api', '--force', {
      pathExists: () => true,
      execGit: async () => {
        throw new Error('should not execute git')
      }
    })
    assert.equal(flagInjectionRes.ok, false)

    const cleanCalls: string[][] = []
    const cleanRes = await safeCheckoutBranch('/repo/api', 'feature_alice_国际支付优化', {
      pathExists: () => true,
      execGit: async (args) => {
        cleanCalls.push([...args])
        return { stdout: '', stderr: '' }
      }
    })
    assert.deepEqual(cleanRes, { ok: true })
    assert.deepEqual(cleanCalls, [
      ['status', '--porcelain'],
      ['show-ref', '--verify', '--quiet', 'refs/heads/feature_alice_国际支付优化'],
      ['checkout', 'feature_alice_国际支付优化']
    ])
  })
})

describe('store and auto-grouping', () => {
  test('normalizes branch keys, derives worktree names, and filters mainline branches', () => {
    assert.equal(isMainlineBranch('main'), true)
    assert.equal(isMainlineBranch('master'), true)
    assert.equal(isMainlineBranch('release'), true)
    assert.equal(isMainlineBranch('refs/heads/release'), true)
    assert.equal(isMainlineBranch('prd'), true)
    assert.equal(isMainlineBranch('prod'), true)
    assert.equal(isMainlineBranch('dev'), true)
    assert.equal(isMainlineBranch('develop'), true)
    assert.equal(isMainlineBranch('HEAD'), true)
    assert.equal(isMainlineBranch('origin/main'), true)
    assert.equal(isMainlineBranch('feature/order-sync'), false)
    assert.equal(isMainlineBranch('feature_alice_国际支付优化'), false)

    // <type>_<username>_<slug> (any ASCII username, ASCII & Chinese slugs)
    assert.equal(normalizeBranchGroupKey('feature_alice_payment-v2'), 'payment-v2')
    assert.equal(normalizeBranchGroupKey('feature_bob_payment-v2'), 'payment-v2')
    assert.equal(normalizeBranchGroupKey('feature_alice.smith_payment-v2'), 'payment-v2')
    assert.equal(normalizeBranchGroupKey('feature_dev-1_payment-v2'), 'payment-v2')
    assert.equal(normalizeBranchGroupKey('feat_alice_checkout'), 'checkout')
    assert.equal(normalizeBranchGroupKey('fix_bob_login-bug'), 'login-bug')
    assert.equal(normalizeBranchGroupKey('bugfix_alice_cart-total'), 'cart-total')
    assert.equal(normalizeBranchGroupKey('hotfix_bob_auth-timeout'), 'auth-timeout')
    assert.equal(normalizeBranchGroupKey('feature_zhangsan_国际支付优化'), '国际支付优化')
    assert.equal(normalizeBranchGroupKey('feature_alice_国际支付优化'), '国际支付优化')
    assert.equal(normalizeBranchGroupKey('refs/heads/feature_alice_国际支付优化'), '国际支付优化')
    assert.equal(normalizeBranchGroupKey('origin/feature_bob_payment-v2'), 'payment-v2')
    assert.equal(normalizeBranchGroupKey('FEATURE_ALICE_Payment-V2'), 'payment-v2')

    // <type>/<slug>, <type>/<username>/<slug>, <type>/<username>_<slug>, <username>/<slug>
    assert.equal(normalizeBranchGroupKey('feature/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('feat/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('fix/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('bugfix/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('hotfix/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('feature/alice/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('feature/alice_order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('feature/alice_国际支付优化'), '国际支付优化')
    assert.equal(normalizeBranchGroupKey('alice/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('bob/order-sync'), 'order-sync')
    assert.equal(normalizeBranchGroupKey('alice/feature/order-sync'), 'order-sync')

    // <type>_<slug> without username segment and edge cases
    assert.equal(normalizeBranchGroupKey('feature_checkout'), 'checkout')
    assert.equal(normalizeBranchGroupKey('feat_checkout'), 'checkout')
    assert.equal(normalizeBranchGroupKey('fix_checkout'), 'checkout')
    assert.equal(normalizeBranchGroupKey('feature_国际支付优化'), '国际支付优化')
    assert.equal(normalizeBranchGroupKey('feature_国际支付_优化'), '国际支付_优化')
    assert.equal(normalizeBranchGroupKey('feature_2026_promo'), '2026_promo')
    // Single-pass username stripping: preserves multi-part slugs after username
    assert.equal(normalizeBranchGroupKey('feature_alice_checkout_flow'), 'checkout_flow')
    assert.equal(normalizeBranchGroupKey('feature/alice/checkout/v2'), 'checkout/v2')
    // `feature_checkout_flow` matches the same `<type>_<ascii>_<rest>` shape and stays non-empty & consistent
    assert.equal(normalizeBranchGroupKey('feature_checkout_flow'), 'flow')
    // Plain exact-match branches (no type prefix, no slash) are preserved as-is
    assert.equal(normalizeBranchGroupKey('checkout_flow'), 'checkout_flow')
    assert.equal(normalizeBranchGroupKey('payment-v2'), 'payment-v2')
    // Empty/degenerate remainders fall back safely without returning empty string
    assert.equal(normalizeBranchGroupKey('feature/'), 'feature/')
    assert.equal(normalizeBranchGroupKey('feature_alice_'), 'alice_')

    assert.equal(deriveWorktreeName('feature_alice_国际支付优化'), 'feature_alice_国际支付优化-wt')
    assert.equal(deriveWorktreeName('feature/order-sync'), 'feature-order-sync-wt')
  })

  test('groups checked-out worktrees + un-checked-out local branches across teammates, detects existing feature matches, and ranks by repo count + recency', () => {
    const groups = discoverAutoGroups(
      [
        {
          id: 'ws-billing',
          kind: 'worktree',
          projectId: 'p-billing',
          projectName: 'billing-service',
          branch: 'feature_alice_国际支付优化',
          path: '/repos/billing',
          lastActivityAt: 1700001000000
        },
        {
          id: 'ws-old-1',
          kind: 'worktree',
          projectId: 'p-old-1',
          projectName: 'old-svc-1',
          branch: 'feature/old-multi',
          path: '/repos/old-1',
          lastActivityAt: 1700000100000
        },
        {
          id: 'ws-old-2',
          kind: 'worktree',
          projectId: 'p-old-2',
          projectName: 'old-svc-2',
          branch: 'feat/old-multi',
          path: '/repos/old-2',
          lastActivityAt: 1700000200000
        },
        {
          id: 'ws-existing',
          kind: 'worktree',
          projectId: 'p-order',
          projectName: 'order-service',
          branch: 'feature/pay-v2',
          path: '/repos/order',
          lastActivityAt: 1700000500000
        }
      ],
      [
        {
          id: 'f-pay',
          name: '支付重构',
          status: 'in-progress',
          notes: '',
          mrLinks: [],
          workspaceIds: ['ws-existing'],
          branchRefs: [{ projectId: 'p-already', branch: 'feature/already-tracked' }],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      [
        {
          projectId: 'p-billing',
          projectName: 'billing-service',
          repoPath: '/repos/billing',
          branch: 'feature_alice_国际支付优化',
          lastCommitAt: 1700001000000,
          checkedOut: true,
          workspaceId: 'ws-billing'
        },
        {
          projectId: 'p-gateway',
          projectName: 'gateway-api',
          repoPath: '/repos/gateway-api',
          branch: 'feature_bob_国际支付优化',
          lastCommitAt: 1700002000000,
          checkedOut: false,
          workspaceId: null
        },
        {
          projectId: 'p-pay-extra',
          projectName: 'payment-gateway',
          repoPath: '/repos/pay-gw',
          branch: 'feature_bob_pay-v2',
          lastCommitAt: 1700003000000,
          checkedOut: false,
          workspaceId: null
        },
        {
          projectId: 'p-already',
          projectName: 'already-svc',
          repoPath: '/repos/already',
          branch: 'feature/already-tracked',
          lastCommitAt: 1700004000000,
          checkedOut: false,
          workspaceId: null
        },
        {
          projectId: 'p-gateway',
          projectName: 'gateway-api',
          repoPath: '/repos/gateway-api',
          branch: 'release',
          lastCommitAt: 1700005000000,
          checkedOut: false,
          workspaceId: null
        }
      ]
    )

    assert.equal(groups.length, 3)

    // 1st: 国际支付优化 (2 repos across alice & bob: 1 checked-out worktree + 1 un-checked-out local branch)
    assert.equal(groups[0].key, '国际支付优化')
    assert.equal(groups[0].repoCount, 2)
    assert.deepEqual(groups[0].workspaceIds, ['ws-billing'])
    assert.deepEqual(groups[0].branchRefs, [
      { projectId: 'p-gateway', branch: 'feature_bob_国际支付优化' }
    ])
    assert.equal(groups[0].matchedFeatureId, null)

    // 2nd: old-multi (2 repos, older timestamp)
    assert.equal(groups[1].key, 'old-multi')
    assert.equal(groups[1].repoCount, 2)

    // 3rd: pay-v2 (1 repo un-checked-out local branch, matches existing feature f-pay!)
    assert.equal(groups[2].key, 'pay-v2')
    assert.equal(groups[2].repoCount, 1)
    assert.equal(groups[2].matchedFeatureId, 'f-pay')
    assert.equal(groups[2].matchedFeatureName, '支付重构')
    assert.deepEqual(groups[2].branchRefs, [
      { projectId: 'p-pay-extra', branch: 'feature_bob_pay-v2' }
    ])
  })

  test('loads V1 persisted state cleanly without data loss and normalizes malformed data', () => {
    const v1State = {
      version: 1,
      features: [
        {
          id: 'feat-v1',
          name: 'V1旧需求',
          status: 'testing',
          notes: '兼容测试',
          mrLinks: [{ id: 'm1', label: 'MR 1', url: 'https://example.com/mr/1' }],
          workspaceIds: ['ws-1', 'ws-2'],
          createdAt: 1700000000000,
          updatedAt: 1700000005000
        }
      ],
      focus: null
    }
    const loaded = normalizeStoredState(v1State)
    assert.equal(loaded.version, 1)
    assert.equal(loaded.features.length, 1)
    assert.equal(loaded.features[0].id, 'feat-v1')
    assert.deepEqual(loaded.features[0].workspaceIds, ['ws-1', 'ws-2'])
    assert.deepEqual(loaded.features[0].branchRefs, [])
    assert.equal(loaded.features[0].crossAgent, null)
    assert.equal(loaded.features[0].mrLinks.length, 1)

    // V0.2.0 persisted crossAgent without surface/sessionId defaults safely to terminal
    const v020State = normalizeStoredState({
      version: 1,
      focus: null,
      features: [
        {
          id: 'feat-v020',
          name: 'V020旧跨仓会话',
          status: 'in-progress',
          notes: '',
          mrLinks: [],
          workspaceIds: ['ws-1'],
          branchRefs: [],
          crossAgent: {
            workspaceId: 'ws-1',
            terminalId: 'term-legacy',
            agent: 'antigravity',
            launchedAt: 1700000001000,
            hostWorkspaceName: 'order-service · feature/a'
          },
          createdAt: 1700000000000,
          updatedAt: 1700000001000
        }
      ]
    })
    assert.equal(v020State.features[0].crossAgent?.surface, 'terminal')
    assert.equal(v020State.features[0].crossAgent?.sessionId, null)
    assert.equal(v020State.features[0].crossAgent?.terminalId, 'term-legacy')
    assertStrictJson(v020State)

    const malformed = normalizeStoredState({
      version: 99,
      features: [
        {
          id: 'f1',
          name: 'Valid',
          status: 'bogus',
          workspaceIds: ['w1', 'w1', 123],
          branchRefs: [
            { projectId: 'p1', branch: 'refs/heads/feat/a' },
            { projectId: 'p1', branch: 'feat/a' },
            { projectId: '', branch: 'bad' }
          ]
        },
        { id: '', name: 'Missing id' },
        null
      ],
      focus: { featureId: 'f1', snapshot: { p1: { hostId: 'local', hidden: true }, bad: { hidden: 'yes' } } }
    })
    assert.equal(malformed.version, 1)
    assert.equal(malformed.features.length, 1)
    assert.equal(malformed.features[0].status, 'in-progress')
    assert.deepEqual(malformed.features[0].workspaceIds, ['w1'])
    assert.deepEqual(malformed.features[0].branchRefs, [{ projectId: 'p1', branch: 'feat/a' }])
    assert.deepEqual(malformed.focus, {
      featureId: 'f1',
      snapshot: { p1: { hostId: 'local', hidden: true } }
    })
  })
})

describe('worker integration', () => {
  test('removal verifies live identities, protects shared and busy trees and retries partial failure', async () => {
    const workspaces = createFixtureWorkspaces().slice(0, 2)
    const projects = createFixtureProjects()
    const workspaceIds = workspaces.map(ws => ws.id)
    const host = mockHost({
      results: {
        'project.list': () => ({ projects, truncated: false }),
        'workspace.list': () => ({ workspaces, truncated: false }),
        'workspace.readContext': () => null,
        'agents.list': () => ({ agents: [] }),
        'statusBar.update': () => ({ ok: true })
      }
    })
    const worker = await mountWorker(main, { host })
    const calls: string[] = []
    let activity: Record<string, unknown> = {}
    let generation = 1
    let deleteBranches = false
    let fail = true
    const ok = (result: unknown) => JSON.stringify({ ok: true, result })
    setOrcaCliExecutor(async args => {
      if (args[0] === 'status') return ok({ runtime: { capabilities: ['worktree.remove-branch-policy.v1'] } })
      if (args[1] === 'ps') return ok({
        truncated: false,
        worktrees: workspaces.map(ws => ({
          path: ws.path, hostId: ws.hostId, identity: { key: 'wt2:local:' + ws.id + generation },
          isActive: false, status: 'inactive', agents: [], terminalVerdict: 'none',
          liveTerminalCount: 0, hasAttachedPty: false, unverifiableTerminalCount: 0,
          ...activity
        }))
      })
      if (args[1] === 'list') return ok({ worktrees: [
        ...projects.map(p => ({ ...p, repoId: p.id, isMainWorktree: true })),
        ...workspaces.map(ws => ({
          ...ws, repoId: ws.projectId, isMainWorktree: false, isBare: false,
          identity: { key: 'wt2:local:' + ws.id + generation, executionHostId: 'local' }
        }))
      ] })
      assert.deepEqual(args, ['worktree', 'rm', '--worktree', args[3],
        ...(deleteBranches ? ['--delete-branch'] : []), '--environment', 'local', '--json'])
      calls.push(args[3])
      if (fail && calls.length === 2) throw new Error('dirty')
      if (deleteBranches) {
        return args[3].includes('order-sync')
          ? ok({ branchDeleted: true, branchDeleteOutcome: 'deleted' })
          : ok({ branchDeleted: false, branchDeleteOutcome: 'skipped' })
      }
      return ok(fail ? { branchDeleted: false, branchDeleteOutcome: 'preserved' } : {})
    })
    try {
      const { feature } = await worker.request('feature.create', { name: '清理', workspaceIds })
      const id = feature.id
      const prepare = () => worker.request('feature.prepareRemoval', { id, workspaceIds })
      const remove = (removalToken: string) => worker.request('feature.delete', { id, removalToken })
      await assert.rejects(prepare, /正在执行任务或等待授权/)
      workspaces[0].status!.state = 'active'
      activity = {
        status: 'active', liveTerminalCount: 1, hasAttachedPty: true,
        terminalVerdict: 'live', preview: '~/repo $ ', lastOutputAt: 1
      }
      await assert.rejects(prepare, /order-sync 有 1 个在线终端.*关闭对应终端/)
      for (const ws of workspaces) {
        ws.status = { state: 'inactive', terminalCount: 0, unread: false, lastActivityAt: null }
      }
      await assert.rejects(prepare, /在线终端/)
      activity = { unverifiableTerminalCount: 1 }
      await assert.rejects(prepare, /无法确认工作树空闲/)
      activity = { agents: [{ state: 'working' }], status: 'working' }
      await assert.rejects(prepare, /正在执行任务/)
      activity = {}
      const beforeActivity = await prepare()
      activity = { hasAttachedPty: true }
      assert.ok((await remove(beforeActivity.token)).failure?.includes('无法确认工作树空闲'))
      assert.deepEqual(calls, [])
      activity = {}
      const original = workspaces[0].path
      workspaces[0].path = projects[0].path
      await assert.rejects(prepare)
      workspaces[0].path = original
      const other = await worker.request('feature.create', { name: '共享', workspaceIds })
      await assert.rejects(prepare)
      await worker.request('feature.delete', { id: other.feature.id })
      await assert.rejects(() => worker.request('feature.prepareRemoval', { id, workspaceIds: [workspaceIds[0]] }))
      const stale = await prepare()
      generation++
      assert.equal((await remove(stale.token)).deleted, false)
      assert.deepEqual(calls, [])
      const plan = await prepare()
      const partial = await remove(plan.token)
      assert.deepEqual(partial, JSON.parse(JSON.stringify(partial)))
      assert.ok(partial.failure?.includes('dirty'))
      assert.ok(partial.branchResults?.[0].includes('已保留'))
      assert.deepEqual(partial.snapshot.features[0].workspaceIds, [workspaceIds[1]])
      await worker.emit('workspace.removed', {
        workspaceId: workspaceIds[0], kind: 'worktree', path: original
      })
      assert.equal((await remove(plan.token)).deleted, false)
      assert.deepEqual(calls, ['identity:wt2:local:ws-order-sync2', 'identity:wt2:local:ws-pay-sync2'])
      fail = false
      const retry = await worker.request('feature.prepareRemoval', { id, workspaceIds: [workspaceIds[1]] })
      const completed = await remove(retry.token)
      assert.deepEqual(completed, JSON.parse(JSON.stringify(completed)))
      assert.equal(completed.deleted, true)
      assert.equal(calls.length, 3)
      assert.ok(completed.branchResults?.[0].includes('状态未知'))

      const next = await worker.request('feature.create', { name: '合并验证', workspaceIds })
      const nextId = next.feature.id
      const planBranches = () => worker.request('feature.prepareRemoval', { id: nextId, workspaceIds })
      const removeBranches = (removalToken: string) =>
        worker.request('feature.delete', { id: nextId, removalToken, deleteBranches: true })
      deleteBranches = true
      const switched = await planBranches()
      const originalBranch = workspaces[1].branch
      workspaces[1].branch = 'feature/different'
      assert.equal((await removeBranches(switched.token)).deleted, false)
      workspaces[1].branch = originalBranch
      const expired = await planBranches()
      const confirmed = await planBranches()
      assert.ok(confirmed.targets[1].includes('payment-service · feature/order-sync'))
      assert.equal((await removeBranches(expired.token)).deleted, false)
      assert.equal(calls.length, 3)
      const current = await planBranches()
      const mixed = await removeBranches(current.token)
      assert.deepEqual(mixed, JSON.parse(JSON.stringify(mixed)))
      assert.equal(mixed.deleted, true)
      assert.deepEqual(mixed.branchResults, [
        'order-service · feature_alice_order-sync：已删除',
        'payment-service · feature/order-sync：已保留（Orca 跳过删除）'
      ])
      assert.equal((await removeBranches(current.token)).deleted, false)
      assert.equal(calls.length, 5)
    } finally {
      setOrcaCliExecutor(null)
      await worker.deactivate()
    }
  })

  test('supports feature CRUD, MR links, attach/detach, auto-group apply, and persistence', async () => {
    const projects = createFixtureProjects()
    const workspaces = createFixtureWorkspaces()
    const host = mockHost({
      results: {
        'project.list': () => ({ projects, truncated: false }),
        'workspace.list': () => ({ workspaces, truncated: false }),
        'workspace.readContext': () => null,
        'agents.list': () => ({ agents: [] }),
        'statusBar.update': () => ({ ok: true })
      }
    })

    const worker = await mountWorker(main, { host })

    // Create feature
    const created = await worker.request('feature.create', {
      name: '订单中心改造',
      notes: '首期改造'
    })
    assert.equal(created.feature.name, '订单中心改造')
    assert.equal(created.feature.status, 'in-progress')
    assert.deepEqual(created.feature.branchRefs, [])

    // Update feature
    const updated = await worker.request('feature.update', {
      id: created.feature.id,
      name: '订单中心二期',
      status: 'testing',
      notes: '提测中'
    })
    assert.equal(updated.feature.name, '订单中心二期')
    assert.equal(updated.feature.status, 'testing')

    // Attach & detach workspace and branchRef
    const attached = await worker.request('feature.attachWorkspaces', {
      featureId: created.feature.id,
      workspaceIds: ['ws-order-sync', 'ws-order-sync'],
      branchRefs: [{ projectId: 'p-pay', branch: 'feature_alice_checkout' }]
    })
    assert.deepEqual(attached.feature.workspaceIds, ['ws-order-sync'])
    assert.deepEqual(attached.feature.branchRefs, [
      { projectId: 'p-pay', branch: 'feature_alice_checkout' }
    ])

    const detachedBranch = await worker.request('feature.detachBranchRef', {
      featureId: created.feature.id,
      projectId: 'p-pay',
      branch: 'feature_alice_checkout'
    })
    assert.deepEqual(detachedBranch.feature.branchRefs, [])

    // Add valid MR link and reject invalid protocol
    const withLink = await worker.request('feature.addMrLink', {
      featureId: created.feature.id,
      label: 'order-service !42',
      url: 'https://git.example.com/team/order-service/-/merge_requests/42'
    })
    assert.equal(withLink.feature.mrLinks.length, 1)

    await assert.rejects(
      () =>
        worker.request('feature.addMrLink', {
          featureId: created.feature.id,
          label: 'bad',
          url: 'javascript:alert(1)'
        }),
      /http/
    )

    // Remove MR link
    const withoutLink = await worker.request('feature.removeMrLink', {
      featureId: created.feature.id,
      linkId: withLink.feature.mrLinks[0].id
    })
    assert.equal(withoutLink.feature.mrLinks.length, 0)

    // Detach workspace
    const detached = await worker.request('feature.detachWorkspace', {
      featureId: created.feature.id,
      workspaceId: 'ws-order-sync'
    })
    assert.deepEqual(detached.feature.workspaceIds, [])

    // Apply auto-group into new feature
    const snapshot = await worker.request('hub.snapshot', { refreshGit: false })
    assert.equal(snapshot.localPlatform, process.platform)
    assert.equal(snapshot.autoGroups[0].key, 'order-sync')
    assert.equal(snapshot.autoGroups[0].workspaceIds.length, 2)

    const grouped = await worker.request('feature.applyAutoGroup', {
      name: '自动需求-order-sync',
      workspaceIds: snapshot.autoGroups[0].workspaceIds
    })
    assert.equal(grouped.feature.workspaceIds.length, 2)
    assert.equal(
      grouped.snapshot.autoGroups.some((g) => g.key === 'order-sync'),
      false
    )

    // Delete feature
    const del = await worker.request('feature.delete', { id: created.feature.id })
    assert.deepEqual(del, JSON.parse(JSON.stringify(del)))
    assert.equal(del.deleted, true)

    // Verify persistence in storage:own
    const stored = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
    assert.equal(stored.version, 1)
    assert.equal(stored.features.length, 1)
    assert.equal(stored.features[0].id, grouped.feature.id)
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('scans real local git repos, groups checked-out + un-checked-out branches, performs safe checkout, and creates isolated worktree', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'feature-hub-v12-'))
    try {
      const billingDir = initTempGitRepo(tempRoot, 'billing-service', 'release')
      runGitSync(billingDir, ['checkout', '-b', 'feature_alice_国际支付优化'])

      const gatewayDir = initTempGitRepo(tempRoot, 'gateway-api', 'release')
      runGitSync(gatewayDir, ['branch', 'feature_bob_国际支付优化'])
      // Main dir stays on `release` while feature branch exists locally un-checked-out.

      const projects: MockProject[] = [
        { id: 'p-billing', name: 'billing-service', kind: 'git', hostId: 'local', path: billingDir, hidden: false },
        { id: 'p-gateway', name: 'gateway-api', kind: 'git', hostId: 'local', path: gatewayDir, hidden: false },
        { id: 'p-other', name: 'user-web', kind: 'git', hostId: 'local', path: join(tempRoot, 'missing-dir'), hidden: false }
      ]

      const workspaces: MockWorkspace[] = [
        {
          id: 'ws-billing-main',
          kind: 'worktree',
          name: 'feature_alice_国际支付优化',
          project: 'billing-service',
          projectId: 'p-billing',
          path: billingDir,
          branch: 'feature_alice_国际支付优化',
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1700001000000 }
        },
        {
          id: 'ws-gateway-main',
          kind: 'worktree',
          name: 'release',
          project: 'gateway-api',
          projectId: 'p-gateway',
          path: gatewayDir,
          branch: 'release',
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
        }
      ]

      const openedWorkspaces: string[] = []
      const createdWorkspaces: unknown[] = []

      const host = mockHost({
        results: {
          'project.list': () => ({ projects, truncated: false }),
          'workspace.list': () => ({ workspaces, truncated: false }),
          'workspace.readContext': () => null,
          'agents.list': () => ({ agents: [] }),
          'statusBar.update': () => ({ ok: true }),
          'workspace.open': (params: { workspaceId: string }) => {
            openedWorkspaces.push(params.workspaceId)
            return { opened: true }
          },
          'workspace.create': (params: {
            projectId: string
            hostId?: string
            name?: string
            baseBranch?: string
            open?: boolean
          }) => {
            createdWorkspaces.push(params)
            const wsId = 'ws-gateway-isolated'
            workspaces.push({
              id: wsId,
              kind: 'worktree',
              name: params.name ?? 'wt',
              project: 'gateway-api',
              projectId: params.projectId,
              path: join(tempRoot, 'wt-gateway'),
              branch: params.name ?? 'wt',
              hostId: 'local'
            })
            return { workspaceId: wsId }
          }
        }
      })

      const worker = await mountWorker(main, { host })

      // 1. Snapshot scans local git branches, filters out `release`, and cross-references active worktrees.
      const snap = await worker.request('hub.snapshot', { refreshGit: true })
      assert.equal(snap.localBranches.some((b) => b.branch === 'release'), false)
      const billingBranch = snap.localBranches.find(
        (b) => b.projectId === 'p-billing' && b.branch === 'feature_alice_国际支付优化'
      )
      const gatewayBranch = snap.localBranches.find(
        (b) => b.projectId === 'p-gateway' && b.branch === 'feature_bob_国际支付优化'
      )
      assert.ok(billingBranch)
      assert.equal(billingBranch.checkedOut, true)
      assert.equal(billingBranch.workspaceId, 'ws-billing-main')

      assert.ok(gatewayBranch)
      assert.equal(gatewayBranch.checkedOut, false)
      assert.equal(gatewayBranch.workspaceId, null)
      assert.equal(gatewayBranch.mainWorkspaceId, 'ws-gateway-main')
      assert.ok(typeof gatewayBranch.lastCommitAt === 'number' && gatewayBranch.lastCommitAt > 0)

      // 2. Auto-group combines checked-out worktree + un-checked-out local branch across teammates into ONE suggestion.
      assert.equal(snap.autoGroups.length, 1)
      const group = snap.autoGroups[0]
      assert.equal(group.key, '国际支付优化')
      assert.equal(group.repoCount, 2)
      assert.deepEqual(group.workspaceIds, ['ws-billing-main'])
      assert.deepEqual(group.branchRefs, [
        { projectId: 'p-gateway', branch: 'feature_bob_国际支付优化' }
      ])

      // 3. Apply auto-group persists both workspaceIds and branchRefs.
      const applied = await worker.request('feature.applyAutoGroup', {
        name: '国际支付优化',
        workspaceIds: group.workspaceIds,
        branchRefs: group.branchRefs
      })
      assert.deepEqual(applied.feature.workspaceIds, ['ws-billing-main'])
      assert.deepEqual(applied.feature.branchRefs, [
        { projectId: 'p-gateway', branch: 'feature_bob_国际支付优化' }
      ])
      assert.equal(applied.snapshot.autoGroups.length, 0)

      // 4. Safe checkout refuses when main repo directory has uncommitted changes.
      const dirtyFile = join(gatewayDir, 'dirty.txt')
      writeFileSync(dirtyFile, 'uncommitted work\n', 'utf8')
      const dirtyCheckout = await worker.request('branch.checkout', {
        projectId: 'p-gateway',
        branch: 'feature_bob_国际支付优化'
      })
      assert.equal(dirtyCheckout.ok, false)
      assert.equal(dirtyCheckout.dirtyCount, 1)
      assert.match(dirtyCheckout.message, /1 个未提交改动/)
      assert.equal(runGitSync(gatewayDir, ['branch', '--show-current']), 'release')
      assert.deepEqual(openedWorkspaces, [])

      // 5. After cleaning dirty file, safe checkout switches branch and calls workspace.open.
      unlinkSync(dirtyFile)
      const cleanCheckout = await worker.request('branch.checkout', {
        projectId: 'p-gateway',
        branch: 'feature_bob_国际支付优化'
      })
      assert.equal(cleanCheckout.ok, true)
      assert.equal(cleanCheckout.openedWorkspaceId, 'ws-gateway-main')
      assert.equal(runGitSync(gatewayDir, ['branch', '--show-current']), 'feature_bob_国际支付优化')
      assert.deepEqual(openedWorkspaces, ['ws-gateway-main'])

      // 6. Create isolated worktree from un-checked-out local branch attaches new workspaceId.
      const wtRes = await worker.request('branch.createWorktree', {
        featureId: applied.feature.id,
        projectId: 'p-gateway',
        branch: 'feature_bob_国际支付优化'
      })
      assert.equal(wtRes.workspaceId, 'ws-gateway-isolated')
      assert.deepEqual(createdWorkspaces, [
        {
          projectId: 'p-gateway',
          hostId: 'local',
          name: 'feature_bob_国际支付优化-wt',
          baseBranch: 'feature_bob_国际支付优化',
          open: true
        }
      ])
      assert.ok(wtRes.feature.workspaceIds.includes('ws-gateway-isolated'))
      assert.deepEqual(worker.refusals, [])

      await worker.deactivate()
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  test('legacy blank-notes takeover and archive use the panel, worker, and isolated two-repository Git', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'feature-hub-legacy-archive-'))
    let view: Awaited<ReturnType<typeof mount>> | undefined
    let worker: Awaited<ReturnType<typeof mountWorker>> | undefined
    try {
      const projects: MockProject[] = []
      const workspaces: MockWorkspace[] = []
      const baseTips: string[] = []
      const masterTips: string[] = []
      for (const key of ['orders', 'payments']) {
        const remote = join(tempRoot, key + '.git')
        const path = join(tempRoot, key)
        execFileSync('git', ['init', '--bare', remote], {windowsHide: true})
        execFileSync('git', ['init', '-b', 'master', path], {windowsHide: true})
        runGitSync(path, ['config', 'user.name', 'Isolated Panel Test'])
        runGitSync(path, ['config', 'user.email', 'panel-test@example.invalid'])
        runGitSync(path, ['config', 'commit.gpgsign', 'false'])
        runGitSync(path, ['remote', 'add', 'origin', remote])
        writeFileSync(join(path, 'README.md'), key + ' approved base\n', 'utf8')
        runGitSync(path, ['add', 'README.md'])
        runGitSync(path, ['commit', '-m', 'approved base'])
        const base = runGitSync(path, ['rev-parse', 'HEAD'])
        baseTips.push(base)
        runGitSync(path, ['push', 'origin', `HEAD:refs/heads/master`, `HEAD:refs/heads/release`])
        const branch = 'feature/legacy-refund-approval'
        runGitSync(path, ['checkout', '-b', branch])
        writeFileSync(join(path, 'README.md'), key + ' already approved delivery\n', 'utf8')
        runGitSync(path, ['commit', '-am', 'approved delivery commit'])
        runGitSync(path, ['push', '-u', 'origin', branch])
        const commit = runGitSync(path, ['rev-parse', 'HEAD'])
        runGitSync(path, ['checkout', '-b', 'master-advance'])
        writeFileSync(join(path, 'post-delivery.txt'), 'later approved master update\n', 'utf8')
        runGitSync(path, ['add', 'post-delivery.txt'])
        runGitSync(path, ['commit', '-m', 'later master commit'])
        runGitSync(path, ['push', 'origin', `HEAD:refs/heads/master`])
        const masterTip = runGitSync(path, ['rev-parse', 'HEAD'])
        runGitSync(path, ['checkout', branch])
        assert.equal(runGitSync(remote, ['merge-base', '--is-ancestor', commit, 'refs/heads/master']), '')
        assert.equal(runGitSync(remote, ['rev-parse', 'refs/heads/release']), base)
        masterTips.push(masterTip)
        projects.push({id: `p-${key}`, name: key, kind: 'git', hostId: 'local', path, hidden: false})
        workspaces.push({id: `ws-${key}`, kind: 'worktree', name: key, project: key, projectId: `p-${key}`, path, branch,
          hostId: 'local', status: {state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null}})
      }
      const results = {
        'project.list': () => ({projects, truncated: false}),
        'workspace.list': () => ({workspaces, truncated: false}),
        'workspace.readContext': () => null,
        'agents.list': () => ({agents: []}),
        'statusBar.update': () => ({ok: true})
      }
      let host = mockHost({results})
      worker = await mountWorker(main, {host})
      const takeoverFeature = (await worker.request('feature.create', {name: '退票改签审批优化接管复现', notes: '   ', workspaceIds: ['ws-orders', 'ws-payments']})).feature
      const paymentRemote = join(tempRoot, 'payments.git')
      runGitSync(paymentRemote, ['update-ref', 'refs/heads/master', baseTips[1]])
      runGitSync(paymentRemote, ['update-ref', '-d', 'refs/heads/release'])
      await assert.rejects(worker.request('delivery.action', {id: takeoverFeature.id, action: 'takeover', confirmation: '接管'}), /远端 release\/master 未知/)
      runGitSync(paymentRemote, ['update-ref', 'refs/heads/release', baseTips[1]])
      const branches = () => ['orders', 'payments'].flatMap(key => [key, key + '.git'].map(dir =>
        runGitSync(join(tempRoot, dir), ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])))
      const refsBeforeTakeover = branches()
      view = await mount(relayPanel, {host})
      await view.press({text: '交付看板'})
      await view.press({text: '拆分与派工'})
      assert.ok(view.find({text: '接管已有需求'}))
      await view.press({text: '上线与归档'})
      assert.ok(view.find({text: '接管已有需求'}))
      await assert.rejects(worker.request('delivery.action', {id: takeoverFeature.id, action: 'archiveLegacy'}), /逐仓核验未通过/)
      assert.equal((host.data().storage.featureHubDeliveryV1 as Record<string, unknown> | undefined)?.[takeoverFeature.id], undefined)
      await view.type({label: '确认接管请输入 接管'}, '接管', {replace: true})
      await view.press({text: '接管已有需求'})
      const adopted = host.data().storage.featureHubDeliveryV1 as Record<string, {version: number; projects: {task: string; acceptance: string}[]; takeover?: {fingerprint: string}; dispatch: Record<string, unknown>}>
      assert.equal(adopted[takeoverFeature.id]?.version, 1)
      assert.equal(adopted[takeoverFeature.id]?.projects.length, 2)
      assert.ok(adopted[takeoverFeature.id]?.projects.every(project => !project.task && !project.acceptance))
      assert.match(adopted[takeoverFeature.id]?.takeover?.fingerprint ?? '', /^takeover:/)
      assert.deepEqual(adopted[takeoverFeature.id]?.dispatch ?? {}, {})
      assert.equal((await worker.request('hub.snapshot', {})).features.find(item => item.id === takeoverFeature.id)?.status, 'in-progress')
      const fingerprint = adopted[takeoverFeature.id]?.takeover?.fingerprint
      await worker.request('delivery.action', {id: takeoverFeature.id, action: 'takeover', confirmation: '接管'})
      assert.equal((host.data().storage.featureHubDeliveryV1 as typeof adopted)[takeoverFeature.id]?.takeover?.fingerprint, fingerprint)
      assert.deepEqual(branches(), refsBeforeTakeover)
      const splitFeature = (await worker.request('feature.create', {name: '空账本接管', notes: '', workspaceIds: ['ws-orders', 'ws-payments']})).feature
      const storage = host.data().storage
      await view.unmount()
      view = undefined
      await worker.deactivate()
      host = mockHost({results, storage: {...storage, featureHubDeliveryV1: {
        ...storage.featureHubDeliveryV1 as typeof adopted,
        [splitFeature.id]: {version: 0, projects: [], autoArchive: true, autoRelease: false, dispatch: {}, evidence: {}}
      }}})
      worker = await mountWorker(main, {host})
      assert.equal(((await worker.request('delivery.action', {id: takeoverFeature.id, action: 'view'})).card?.takeover?.fingerprint), fingerprint)
      view = await mount(relayPanel, {host})
      await view.type({label: '搜索需求或仓库'}, splitFeature.name, {replace: true})
      await view.press({text: '交付看板'})
      await view.press({text: '拆分与派工'})
      assert.equal((host.data().storage.featureHubDeliveryV1 as typeof adopted)[splitFeature.id].version, 0)
      await view.type({label: '确认接管请输入 接管'}, '接管', {replace: true})
      await view.press({text: '接管已有需求'})
      const split = await worker.request('delivery.action', {id: splitFeature.id, action: 'view'})
      assert.equal(split.card?.takeover?.fingerprint, fingerprint)
      assert.ok(split.card?.projects.every(project => !project.task && !project.acceptance))
      assert.equal(split.card?.accepted, undefined)
      assert.deepEqual(split.card?.dispatch, {})
      assert.deepEqual(branches(), refsBeforeTakeover)
      await view.unmount()
      view = undefined
      runGitSync(paymentRemote, ['update-ref', 'refs/heads/master', masterTips[1]])
      const feature = (await worker.request('feature.create', {name: '退票改签审批优化', notes: '', workspaceIds: ['ws-orders', 'ws-payments']})).feature
      assert.equal((await worker.request('hub.snapshot', {})).features.find(item => item.id === feature.id)?.status, 'in-progress')
      view = await mount(relayPanel, {host})
      await view.type({label: '搜索需求或仓库'}, feature.name, {replace: true})
      await view.press({text: '交付看板'})
      await view.press({text: '上线与归档'})
      assert.equal((host.data().storage.featureHubDeliveryV1 as Record<string, unknown>)[feature.id], undefined)
      await view.press({text: '重新核验全部 master 并归档'})
      assert.equal(view.find({text: feature.name}), null)
      assert.ok(view.find({type: 'Callout', text: /列表已刷新/}))
      await view.select({label: '需求状态分组'}, 'archived')
      assert.ok(view.find({text: feature.name}))
      const after = await worker.request('hub.snapshot', {})
      assert.equal(after.features.find(item => item.id === feature.id)?.status, 'archived')
      const stored = host.data().storage.featureHubDeliveryV1 as Record<string, {version: number; projects: unknown[]; legacySnapshot?: {projects: unknown[]; proof: {commit: string}[]}; accepted?: unknown}>
      assert.equal(stored[feature.id].version, 0)
      assert.equal(stored[feature.id].projects.length, 0)
      assert.equal(stored[feature.id].accepted, undefined)
      assert.equal(stored[feature.id].legacySnapshot?.projects.length, 2)
      assert.equal(stored[feature.id].legacySnapshot?.proof.length, 2)
      assert.deepEqual(stored[feature.id].legacySnapshot?.proof.map(row => row.targetCommit), masterTips)
      await assert.rejects(worker.request('delivery.action', {id: feature.id, action: 'archiveLegacy'}), /归档交付不能修改/)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await view?.unmount()
      await worker?.deactivate()
      rmSync(tempRoot, {recursive: true, force: true})
    }
  })

  test('focus mode: includes projects from both workspaceIds and branchRefs, switches preserving snapshot, never hides folder projects', async () => {
    const projects = createFixtureProjects()
    const workspaces = createFixtureWorkspaces()
    const setHiddenCalls: { projectId: string; hostId?: string; hidden: boolean }[] = []

    const host = mockHost({
      storage: {
        [STORAGE_KEY]: {
          version: 1,
          focus: null,
          features: [
            {
              id: 'feat-a',
              name: '需求A-订单支付',
              status: 'in-progress',
              notes: '',
              mrLinks: [],
              workspaceIds: ['ws-order-sync'],
              branchRefs: [{ projectId: 'p-pay', branch: 'feature_alice_order-sync' }],
              createdAt: 1,
              updatedAt: 1
            },
            {
              id: 'feat-b',
              name: '需求B-纯本地分支',
              status: 'in-progress',
              notes: '',
              mrLinks: [],
              workspaceIds: [],
              branchRefs: [{ projectId: 'p-web', branch: 'feat/coupon-local' }],
              createdAt: 2,
              updatedAt: 2
            },
            {
              id: 'feat-empty',
              name: '空需求',
              status: 'in-progress',
              notes: '',
              mrLinks: [],
              workspaceIds: [],
              branchRefs: [],
              createdAt: 3,
              updatedAt: 3
            }
          ]
        }
      },
      results: {
        'project.list': () => ({ projects, truncated: false }),
        'workspace.list': () => ({ workspaces, truncated: false }),
        'workspace.readContext': () => null,
        'agents.list': () => ({ agents: [] }),
        'statusBar.update': () => ({ ok: true }),
        'project.setHidden': (params: { projectId: string; hostId?: string; hidden: boolean }) => {
          setHiddenCalls.push(params)
          const p = projects.find((item) => item.id === params.projectId)
          if (p) p.hidden = params.hidden
          return { hostId: params.hostId ?? 'local', hidden: params.hidden }
        }
      }
    })

    const worker = await mountWorker(main, { host })

    // Cannot focus an empty feature
    await assert.rejects(() => worker.request('focus.enter', { featureId: 'feat-empty' }))

    // 1. Enter Focus on Feature A (p-order from workspaceIds + p-pay from branchRefs)
    const enterA = await worker.request('focus.enter', { featureId: 'feat-a' })
    assert.equal(enterA.focus?.featureId, 'feat-a')
    assert.equal(enterA.focus?.hiddenCount, 2) // p-user + p-web hidden

    // Verify folder project (Bots) was NEVER touched
    assert.equal(
      setHiddenCalls.some((c) => c.projectId === 'p-bots'),
      false
    )
    assert.equal(projects.find((p) => p.id === 'p-bots')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-order')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-pay')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-user')?.hidden, true)
    assert.equal(projects.find((p) => p.id === 'p-web')?.hidden, true)

    // Verify original snapshot recorded p-user as originally hidden: true and p-web as hidden: false
    const storedAfterA = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
    assert.equal(storedAfterA.focus?.snapshot['p-user'].hidden, true)
    assert.equal(storedAfterA.focus?.snapshot['p-web'].hidden, false)
    assert.equal('p-bots' in (storedAfterA.focus?.snapshot ?? {}), false)

    // Verify status bar updated visible: true
    const statusCallsAfterA = host.callsOf('statusBar.update') as { visible?: boolean; text?: string }[]
    const lastStatusA = statusCallsAfterA[statusCallsAfterA.length - 1]
    assert.equal(lastStatusA.visible, true)
    assert.match(lastStatusA.text ?? '', /需求A-订单支付/)

    // 2. Switch Focus directly from Feature A to Feature B (branchRefs-only: p-web)
    const enterB = await worker.request('focus.enter', { featureId: 'feat-b' })
    assert.equal(enterB.focus?.featureId, 'feat-b')
    assert.equal(projects.find((p) => p.id === 'p-web')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-order')?.hidden, true)
    assert.equal(projects.find((p) => p.id === 'p-pay')?.hidden, true)
    assert.equal(projects.find((p) => p.id === 'p-user')?.hidden, true)
    assert.equal(
      setHiddenCalls.some((c) => c.projectId === 'p-bots'),
      false
    )

    // Crucial: original pre-focus snapshot MUST be preserved
    const storedAfterB = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
    assert.equal(storedAfterB.focus?.featureId, 'feat-b')
    assert.equal(storedAfterB.focus?.snapshot['p-order'].hidden, false)
    assert.equal(storedAfterB.focus?.snapshot['p-pay'].hidden, false)
    assert.equal(storedAfterB.focus?.snapshot['p-web'].hidden, false)
    assert.equal(storedAfterB.focus?.snapshot['p-user'].hidden, true)

    // 3. Exit Focus Mode -> restores exact original hidden flags
    const exited = await worker.request('focus.exit')
    assert.equal(exited.restoredCount, 4)
    assert.equal(exited.snapshot.focus, null)
    assert.equal(projects.find((p) => p.id === 'p-order')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-pay')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-web')?.hidden, false)
    assert.equal(projects.find((p) => p.id === 'p-user')?.hidden, true)
    assert.equal(projects.find((p) => p.id === 'p-bots')?.hidden, false)

    const statusCallsAfterExit = host.callsOf('statusBar.update') as { visible?: boolean }[]
    assert.equal(statusCallsAfterExit[statusCallsAfterExit.length - 1].visible, false)
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('Bot handoff sends full context and reopens the persisted PM chat', async () => {
    const host = mockHost({
      results: {
        'project.list': () => ({ projects: createFixtureProjects(), truncated: false }),
        'workspace.list': () => ({ workspaces: createFixtureWorkspaces(), truncated: false }),
        'workspace.readContext': () => null,
        'agents.list': () => ({ agents: [] }),
        'statusBar.update': () => ({ ok: true })
      }
    })
    const worker = await mountWorker(main, { host })
    const calls: string[][] = []
    const bots = [{ id: 'pm', name: 'PM', paused: false, specialty: '规划', agent: 'codex' }]
    let polls = 0
    setOrcaCliExecutor(async args => {
      calls.push([...args])
      if (args[1] === 'list') return JSON.stringify({ result: { bots } })
      if (args[1] === 'chats' && args[2] !== 'open') {
        const chats = [{ title: '需求 API', id: 'old', lastActivityAt: 1 }]
        if (++polls > 1) chats.push({ title: '  fh:   需求 api  ', id: 'new', lastActivityAt: Date.now() })
        return JSON.stringify({ result: { chats } })
      }
      return '{"ok":true}'
    })
    try {
      assert.deepEqual(await worker.request('bot.list'), bots)
      assert.deepEqual(await worker.request('bot.list'), bots)
      const { feature } = await worker.request('feature.create', {
        name: '需求 API', workspaceIds: ['ws-order-sync'], branchRefs: [{ projectId: 'p-pay', branch: 'topic' }]
      })
      const featureId = feature.id
      const prompt = '完整说明'.repeat(5000)
      const res = await worker.request('feature.launchCrossAgent', {
        featureId, surface: 'bot', botName: 'PM', agent: 'codex', includeGit: false,
        includeConversations: false, userPrompt: prompt
      })
      assert.equal(res.crossAgent.chatId, 'new')
      const markdown = readFileSync(res.contextFilePath!, 'utf8')
      unlinkSync(res.contextFilePath!)
      assert.ok(markdown.includes(prompt))
      assert.match(markdown, /workspaceId.*ws-order-sync.*--worktree/)
      assert.match(markdown, /请勿直接读写主目录文件.*git show <branch>:<path>/)
      await worker.request('feature.focusCrossAgent', { featureId })
      const poll = ['bot', 'chats', '--bot', 'PM', '--json']
      const open = ['bot', 'chats', 'open', 'new', '--bot', 'PM', '--focus', '--json']
      assert.deepEqual(calls, [
        ['bot', 'list', '--json'],
        ['orchestration', 'send', '--from', 'FH', '--to', 'bot:PM',
          '--chat', 'new', '--type', 'handoff', '--subject', '需求 API', '--body-file', res.contextFilePath, '--json'],
        poll, poll, open, open
      ])
    } finally {
      setOrcaCliExecutor(null)
      await worker.deactivate()
    }
  })

  test('paired handoffs preserve evidence across restarts without retrying or guessing from titles', async () => {
    const host = mockHost({ results: {
      'project.list': () => ({ projects: [], truncated: false }),
      'workspace.list': () => ({ workspaces: [], truncated: false }),
      'agents.list': () => ({ agents: [] }), 'statusBar.update': () => ({ ok: true })
    } })
    const env: NodeJS.ProcessEnv = {}
    const module = { default: (api: Parameters<typeof main.activateWorker>[0]) => main.activateWorker(api, windowsSync, env) }
    let worker = await mountWorker(module, { host })
    const remote = { id: 'win-pm', name: 'PM', paused: false, server: { on: 'pilot' } }
    const calls: string[][] = []
    let reachable = true
    let installationId = 'installation'
    const requestId = '12345678-abcd-4000-8000-123456789abc'
    const delivered = { server: 'pilot', message: { id: 'msg_abc', to: 'bot:win-pm' } }
    let receipt: Record<string, unknown> = { requestId, state: 'absent' }
    let output: unknown = null
    const chats = [{ id: 'old', title: 'FH: Requirement' }]
    setOrcaCliExecutor(async args => {
      calls.push([...args])
      if (args[0] === 'environment') return JSON.stringify({ result: { environments: [{ id: 'win', name: 'pilot', installationId }] } })
      if (args[1] === 'list') return JSON.stringify({ result: { bots: [
        { id: 'mac-pm', name: 'PM' }, ...(reachable ? [remote] : [])
      ] } })
      if (args[1] === 'chats') return JSON.stringify({ ok: true, result: { chats } })
      if (args[1] === 'request-show') return JSON.stringify({ ok: true, result: receipt })
      if (output instanceof Error) throw output
      return typeof output === 'string' ? output : JSON.stringify(output)
    })
    const input = { hostId: 'win', botId: 'win-pm', botName: 'PM', surface: 'bot' as const,
      agent: 'codex', userPrompt: 'Only this text', targetWorkspaceId: '/private/local', includeConversations: true }
    const create = async () => {
      const { feature } = await worker.request('feature.create', { name: 'Requirement', workspaceIds: [] })
      return { ...input, featureId: feature.id }
    }
    const error = (code: string, data: object) => Object.assign(Error('private error'), {
      code: 1, stderr: 'private command', stdout: JSON.stringify({ ok: false, error: { code, message: 'private body', data } })
    })
    try {
      const first = await create()
      reachable = false
      await assert.rejects(worker.request('feature.launchCrossAgent', first))
      reachable = true
      remote.paused = true
      await assert.rejects(worker.request('feature.launchCrossAgent', first))
      remote.paused = false
      await assert.rejects(worker.request('feature.launchCrossAgent', { ...first, botId: 'mac-pm' }))
      await assert.rejects(worker.request('feature.launchCrossAgent', first), /未发出/)
      assert.equal(calls.filter(a => a[1] === 'send').length, 0)
      env.ORCA_AGENT_SESSION_ID = 'fixture-private-caller'
      output = error('runtime_timeout', { orchestrationRequestId: requestId, recovery: { disposition: 'outcome_unknown' } })
      const [result] = await Promise.all([
        worker.request('feature.launchCrossAgent', first),
        assert.rejects(worker.request('feature.launchCrossAgent', first))
      ])
      assert.equal(result.crossAgent.handoff?.state, 'unknown')
      assert.equal(result.crossAgent.handoff?.requestId, requestId)
      assert.equal(result.crossAgent.handoff?.code, 'runtime_timeout')
      assert.equal(result.crossAgent.chatId, null)
      assert.equal(result.contextFilePath, null)
      assert.deepEqual(calls.filter(a => a[1] === 'send'), [['orchestration', 'send', '--on', 'win', '--to', 'bot:win-pm',
        '--chat', 'new', '--type', 'handoff', '--subject', 'Requirement', '--body', 'Only this text', '--full', '--json']])
      await worker.deactivate()
      worker = await mountWorker(module, { host })
      const key = { featureId: first.featureId }
      const verify = () => worker.request('feature.verifyHandoff', key)
      const before = JSON.stringify(host.data().storage)
      doesNotMatch(before, /private|Only this text/)
      await assert.rejects(worker.request('feature.launchCrossAgent', first))
      await assert.rejects(worker.request('feature.clearCrossAgent', key))
      await assert.rejects(worker.request('feature.focusCrossAgent', key))
      env.ORCA_AGENT_SESSION_ID = 'other'
      assert.match((await verify()).message, /身份/)
      env.ORCA_AGENT_SESSION_ID = 'fixture-private-caller'
      installationId = 'other'
      assert.match((await verify()).message, /安装/)
      installationId = 'installation'
      assert.equal(calls.filter(a => a[1] === 'request-show').length, 0)
      assert.equal((await verify()).state, 'unknown')
      assert.deepEqual(calls.at(-2), ['orchestration', 'request-show', '--request', requestId, '--environment', 'local', '--json'])
      assert.deepEqual(calls.at(-1), ['bot', 'chats', '--bot', 'win-pm', '--environment', 'win', '--json'])
      chats.push({ id: 'new', title: 'FH: Requirement' })
      receipt = { requestId, state: 'pending', method: 'orchestration.send' }
      assert.equal((await verify()).state, 'unknown')
      receipt = { ...receipt, state: 'completed', receipt: { ...delivered, server: 'other' } }
      assert.equal((await verify()).state, 'unknown')
      receipt.receipt = { ...delivered, message: { id: 'msg_abc', to: 'bot:other' } }
      assert.equal((await verify()).state, 'unknown')
      receipt.receipt = delivered
      receipt.method = 'orchestration.reply'
      assert.equal((await verify()).state, 'unknown')
      receipt.method = 'orchestration.send'
      receipt.requestId = 'different'
      assert.equal((await verify()).state, 'unknown')
      receipt.requestId = requestId
      assert.equal((await verify()).state, 'delivered')
      assert.equal(JSON.stringify(host.data().storage), before)
      assert.equal(calls.filter(a => a[1] === 'send').length, 1)
      assert.ok(!calls.some(a => a.includes('open') || a.includes('--retry-request')))

      for (const [response, state] of [
        [error('invalid_argument', { effectsApplied: false }), 'rejected'],
        [error('runtime_unavailable', { recovery: { disposition: 'not_sent' } }), 'rejected'],
        [error('delivery_in_progress', { effectsApplied: false }), 'unknown'],
        [error('not a code: private', { orchestrationRequestId: 'private body' }), 'unknown'],
        [error('runtime_timeout', { requestSent: false }), 'rejected'],
        [Object.assign(Error('private'), { killed: true }), 'unknown'],
        ['private non-json', 'unknown'], [{ ok: true }, 'unknown'],
        [{ ok: true, result: { messageId: 'msg_abc' } }, 'accepted'],
        [{ ok: true, result: { ...delivered, warnings: [{ code: 'recipient_delivery_held' }] } }, 'accepted'],
        [{ ok: true, result: delivered }, 'delivered']
      ] as const) {
        output = response
        const command = await create()
        const launched = await worker.request('feature.launchCrossAgent', command)
        assert.equal(launched.crossAgent.handoff?.state, state)
        doesNotMatch(JSON.stringify(launched.crossAgent), /private|Only this text/)
        if (state === 'rejected') await worker.request('feature.clearCrossAgent', { featureId: command.featureId })
      }
    } finally {
      setOrcaCliExecutor(null)
      await worker.deactivate()
    }
  })

  test('Windows relay sends once to local Hermes and verifies a pinned PM receipt across restarts', async () => {
    const home = '11111111-1111-4111-8111-111111111111'
    const chat = '22222222-2222-4222-8222-222222222222'
    const requestId = '33333333-3333-4333-8333-333333333333'
    const id = JSON.stringify(['windows','win','card'])
    const binding = { surface: 'bot', botName: 'PM-win', botId: 'pm', hostId: 'win', hostWorkspaceName: 'pilot',
      pendingChat: { subject: '需求分析', existingIds: [] }, launchedAt: 1, chatId: null }
    const now = Date.now()
    const mirror: import('./windows-model').WindowsMirror = { hostId: 'win', installationId: 'install', updatedAt: now, inventoryAt: now, cardsAt: now,
      projects: [], workspaces: [], cards: [{ id: 'card', name: '需求分析', notes: 'private notes', status: 'testing', workspaceIds: [], branchRefs: [] }] }
    const cipher = async (mode: 'open' | 'seal', raw: string) => mode === 'open' ?
      Buffer.from(raw,'base64').toString() : Buffer.from(raw).toString('base64')
    const encrypted = await cipher('seal', JSON.stringify({ [id]: binding }))
    const initial = {
      windowsChatBindingsV1: encrypted,
      windowsMirrorV1: await cipher('seal', JSON.stringify(mirror))
    }
    let collectedMirror = mirror
    let mirrorSync: ReturnType<typeof windowsSync>
    const module = { default: (api: Parameters<typeof main.activateWorker>[0]) => main.activateWorker(api,
      (storage, command) => {
        mirrorSync = windowsSync(storage, command, async () => ({ ...collectedMirror, updatedAt: Date.now() }), cipher)
        return mirrorSync
      }, {}, cipher, { environmentId: 'win', installationId: 'install', sshAlias: 'pilot' }) }
    for (const scenario of ['panel','accepted','timeout','wrongHome','refused','malformed','mac','project','first','firstTimeout','firstRefused','firstStale','firstUnsafe']) {
      const freshScenario = scenario.startsWith('first')
      const sample = {...mirror, projects:[{id:'one',name:scenario === 'firstUnsafe' ? '../orders' : 'demo.innerservice-open'},{id:'two',name:'demo.carapi'}],
        cards:[{...mirror.cards[0],branchRefs:[{projectId:'one',branch:'main'},{projectId:'two',branch:'main'}]}]}
      collectedMirror = freshScenario ? sample : mirror
      const fixture = freshScenario ? {windowsMirrorV1:await cipher('seal',JSON.stringify(sample))} : initial
      const host = mockHost({ storage: { ...fixture }, results: {
        'project.list': () => ({ projects: [], truncated: false }), 'workspace.list': () => ({ workspaces: [], truncated: false }),
        'agents.list': () => ({ agents: [] }), 'statusBar.update': () => ({ ok: true })
      } })
      const calls: string[][] = []
      let installationId = 'install'
      let duplicate = false
      let conflict = false
      let ack = ''
      let ticket = ''
      let remoteId = 'msg_wrong'
      const key = { featureId: id }
      const sent = () => calls.filter(args => args[1] === 'send')
      setOrcaCliExecutor(async args => {
        calls.push([...args])
        const json = (result: object) => JSON.stringify({ ok: true, result })
        if (args[0] === 'environment') return json({ environments: [{ id: 'win', name: 'pilot', installationId }] })
        if (args[1] === 'list') return json({ bots: [
          { id: 'hermes', name: 'Hermes' }, ...(duplicate ? [{ id: 'other', name: 'Hermes' }] : []),
          { id: 'pm', name: 'PM-win', server: { on: 'pilot' } }
        ] })
        if (args[1] === 'show') return json({ kind: 'chat', orcaSessionId: home })
        if (args[1] === 'chats' && args.includes('local')) return json({ bot: 'Hermes', chats: [
          { id: home, home: true, homeOf: 'owner', closed: false }
        ] })
        if (args[1] === 'chats') return json({ bot: 'PM-win', chats: [
          { id: requestId, home: true }, ...(conflict || ack ? [{ id: chat, title: conflict ? 'FH: 需求分析' : 'renamed', home: false }] : [])
        ] })
        if (args[1] === 'read') return json({ entries: [{ kind: 'message', role: 'assistant', text: ack }] })
        if (args[1] === 'inbox') return json({ messages: [
          { id: remoteId, to: 'orca_session_id:' + chat, type: 'handoff', subject: 'FH-' + ticket }
        ] })
        if (args[1] === 'send') {
          if (scenario === 'timeout' || scenario === 'firstTimeout') throw Object.assign(Error('private raw'), { killed: true })
          if (scenario === 'refused' || scenario === 'firstRefused') throw Object.assign(Error('private raw'), { stdout: '{"ok":false,"error":{"data":{"effectsApplied":false}}}' })
          if (scenario === 'malformed') return 'bad output'
          return json({ status: 'accepted', receipt: { orcaSessionId: scenario === 'wrongHome' ? chat : home, requestId, delivery: 'admitted_queued' } })
        }
        throw Error('unexpected command')
      })
      let worker = await mountWorker(module, { host })
      const inspect = () => worker.request('feature.verifyHandoff', key)
      try {
        if (freshScenario) {
          let confirmation: {featureId:string; token:string; task:string; confirmed:boolean} | undefined
          const view = await mount(relayPanel,{host:mockHost({requests:{
            'hub.snapshot': input => worker.request('hub.snapshot',input),
            'bot.list': () => worker.request('bot.list'),
            'feature.launchCrossAgent': input => worker.request('feature.launchCrossAgent',input),
            'feature.confirmRelay': input => { confirmation = input; return worker.request('feature.confirmRelay',input) }
          }})})
          try {
            await view.press({text:'▸ Windows 同步需求（1）'})
            await view.press({text:'预览 Windows 交接'})
            await view.press({text:'交给 Bot'})
            if (scenario === 'firstUnsafe') {
              assert.equal(view.find({text:'首次交接预览'}),null)
              assert.equal(sent().length,0)
              continue
            }
            assert.ok(view.find({text:'首次交接预览'}))
            assert.ok(view.find({text:/demo\.innerservice-open.*one[\s\S]*demo\.carapi.*two/}))
            assert.equal(sent().length,0)
            const confirm = {text:'确认交给本机 Hermes'}
            assert.equal(view.find(confirm)?.disabled,true)
            await view.type({label:'任务说明'},'分析异常原因')
            await view.toggle({label:'我授权本机 Hermes 向上述目标交接此范围'})
            if (scenario === 'firstStale') installationId = 'changed'
            await view.press(confirm)
            if (scenario === 'firstStale') {
              assert.equal(sent().length,0)
              assert.equal((await worker.request('hub.snapshot',{})).windowsBindings?.[id],undefined)
            } else {
              assert.ok(confirmation)
              await assert.rejects(worker.request('feature.confirmRelay',confirmation!))
              assert.equal(sent().length,1)
              assert.ok(sent()[0].includes('orca_session_id:'+home))
              assert.ok(!sent()[0].join(' ').includes('private notes'))
              const snapshot = await worker.request('hub.snapshot',{})
              assert.equal(snapshot.windowsBindings?.[id]?.botId,'pm')
              assert.equal(snapshot.relayStates?.[id],scenario === 'first' ? 'accepted' : scenario === 'firstTimeout' ? 'unknown' : 'rejected')
              if (scenario === 'first') {
                const payload = JSON.parse(sent()[0][sent()[0].indexOf('--text')+1].split('\n').pop()!)
                ticket = payload.ticket
                remoteId = 'msg_confirmed'
                ack = 'FH_ACK ' + ticket + ' ' + remoteId
                await worker.deactivate()
                worker = await mountWorker(module,{host})
                assert.equal((await inspect()).state,'delivered')
              }
              await assert.rejects(worker.request('feature.launchCrossAgent',{featureId:id,surface:'bot',agent:'codex',hostId:'win',botId:'pm',botName:'PM-win'}))
              assert.equal(sent().length,1)
            }
          } finally {await view.unmount()}
          continue
        }
        if (scenario === 'panel') {
          const submissions: Array<{ token: string; task: string; confirmed: boolean; featureId: string }> = []
          const view = await mount(relayPanel, { host: mockHost({ requests: {
            'hub.snapshot': input => worker.request('hub.snapshot', input),
            'feature.verifyHandoff': input => worker.request('feature.verifyHandoff', input),
            'feature.confirmRelay': input => {
              submissions.push(input)
              return worker.request('feature.confirmRelay', input)
            }
          } }) })
          const confirm = { text: '确认交给本机 Hermes' }
          const check = { label: '我已核实旧交接未送达' }
          const clock = Date.now
          try {
            await view.press({ text: '▸ Windows 同步需求（1）' })
            await view.press({ text: '只读核验交接' })
            await view.press({ text: '确认未送达，重新交接' })
            await view.type({ label: '任务说明' }, '分析异常原因', { replace: true })
            const failures = {
              expired: '三分钟核验有效期已过，请重新只读核验',
              superseded: '核验凭证已更新或不匹配，请重新只读核验',
              restart: '预览已使用或工作进程已重启，请重新只读核验',
              conflict: '目标出现同名会话或相关收件记录，无法排除已送达。请人工核对，勿重复发送'
            }
            for (const [reason, message] of Object.entries(failures)) {
              await view.toggle(check)
              if (reason === 'expired') Date.now = () => clock() + 181000
              if (reason === 'superseded') await inspect()
              if (reason === 'restart') {
                await worker.deactivate()
                worker = await mountWorker(module, { host })
              }
              conflict = reason === 'conflict'
              await view.press(confirm)
              Date.now = clock
              assert.ok(view.find({ text: message }), reason)
              assert.equal(sent().length, 0)
              assert.equal(host.data().storage.windowsRelayV1, undefined)
              assert.equal(view.find(confirm)?.disabled, true)
              if (conflict) await view.press({ text: '重新只读核验' })
              conflict = false
              await view.press({ text: '重新只读核验' })
              assert.equal(view.find(confirm)?.disabled, true)
            }
            await mirrorSync!.refresh()
            await view.press({ label: '刷新状态' })
            await view.toggle(check)
            await view.press(confirm)
            assert.equal(sent().length, 1)
            assert.ok(view.find({ text: 'Hermes 已受理，PM-win 送达待核验' }))
            assert.equal(view.find(confirm), null)
            assert.equal(submissions.length, 5)
            assert.equal(new Set(submissions.map(s => s.token)).size, 5)
            for (const input of submissions) {
              assert.ok(input.confirmed === true && input.task === '分析异常原因' && input.featureId === id)
              await assert.rejects(worker.request('feature.confirmRelay', input))
            }
            assert.equal(sent().length, 1)
          } finally {
            Date.now = clock
            await view.unmount()
          }
          continue
        }
        const first = await inspect()
        assert.ok(first.preview)
        ticket = first.preview!.ticket
        const input = { ...key, confirmed: true, token: first.preview!.token, task: '分析异常原因' }
        await assert.rejects(worker.request('feature.confirmRelay', { ...input, confirmed: false }))
        for (const task of ['', '   ', '测'.repeat(241), ' '.repeat(240) + '测', '/tmp/sensitive', 'token=xyz', '转发至其他机器人', 'bad\n--on other', '日志记录']) {
          await assert.rejects(worker.request('feature.confirmRelay', { ...input, task }))
        }
        assert.equal(sent().length, 0)
        if (scenario === 'mac') {
          await worker.request('feature.update', { id, developmentLocation: 'mac', installation: 'install' })
          await assert.rejects(worker.request('feature.confirmRelay', input))
          assert.equal(sent().length, 0)
          continue
        }
        if (scenario === 'project') {
          await worker.request('feature.update', { id, developmentLocation: 'windows', installation: 'install' })
          await assert.rejects(worker.request('feature.confirmRelay', input))
          assert.equal(sent().length, 0)
          continue
        }
        duplicate = true
        await assert.rejects(inspect())
        duplicate = false
        installationId = 'replaced'
        await assert.rejects(inspect())
        installationId = 'install'
        conflict = true
        await assert.rejects(worker.request('feature.confirmRelay', input))
        assert.equal(sent().length, 0)
        conflict = false
        const next = await inspect()
        input.token = next.preview!.token
        ticket = next.preview!.ticket
        const [result] = await Promise.all([
          worker.request('feature.confirmRelay', input),
          assert.rejects(worker.request('feature.confirmRelay', input))
        ])
        assert.equal(result.state, scenario === 'accepted' ? 'accepted' : scenario === 'refused' ? 'rejected' : 'unknown')
        assert.equal(sent().length, 1)
        const command = sent()[0]
        assert.deepEqual(command.slice(0,4), ['agent','send','orca_session_id:' + home,'--text'])
        assert.deepEqual(command.slice(5), ['--environment','local','--json'])
        assert.ok(command[4].includes('--on win --to bot:pm') && command[4].includes('分析异常原因'))
        doesNotMatch(command[4], /private|--from|--retry-request|--now/)
        const stored = host.data().storage
        assert.equal(stored.windowsChatBindingsV1, encrypted)
        doesNotMatch(JSON.stringify(stored), /分析异常原因|private|FH_ACK/)
        const records = JSON.parse(await cipher('open', String(stored.windowsRelayV1)))
        assert.equal(records[id].ticket, ticket)
        doesNotMatch(JSON.stringify(records), /分析异常原因|private/)
        await worker.deactivate()
        worker = await mountWorker(module, { host })
        await assert.rejects(worker.request('feature.confirmRelay', input))
        await assert.rejects(worker.request('feature.clearCrossAgent', key))
        assert.equal((await inspect()).preview, undefined)
        if (scenario === 'accepted') {
          ack = 'FH_ACK ' + ticket + ' msg_right'
          assert.equal((await inspect()).state, 'accepted')
          remoteId = 'msg_right'
          assert.equal((await inspect()).state, 'delivered')
          const verified = JSON.parse(await cipher('open', String(host.data().storage.windowsRelayV1)))
          assert.equal(verified[id].chatId, chat)
          assert.equal(verified[id].messageId, remoteId)
          assert.equal(verified[id].requestId, requestId)
          await worker.deactivate()
          worker = await mountWorker(module, { host })
          ack = ''
          const restored = await worker.request('hub.snapshot', {})
          assert.equal(restored.relayStates?.[id], 'delivered')
          assert.equal((await inspect()).state, 'delivered')
          await assert.rejects(worker.request('feature.confirmRelay', input))
        }
        assert.equal(sent().length, 1)
        assert.ok(!calls.some(args => args.includes('--from') || args.includes('--retry-request') || args.includes('open')))
      } finally {
        setOrcaCliExecutor(null)
        await worker.deactivate()
      }
    }
  })

  test('legacy paired pending chat stays locked even with one new matching title', async () => {
    const host = mockHost({ storage: { [STORAGE_KEY]: { version: 1, focus: null, features: [{
      id: 'legacy', name: 'Requirement', workspaceIds: [], crossAgent: {
        surface: 'bot', hostId: 'win', botId: 'win-pm', botName: 'PM', hostWorkspaceName: 'pilot',
        agent: 'codex', workspaceId: '', terminalId: null, launchedAt: 1, chatId: null,
        pendingChat: { subject: 'Requirement', existingIds: [] }
      }
    }] } }, results: {
      'project.list': () => ({ projects: [], truncated: false }), 'workspace.list': () => ({ workspaces: [], truncated: false }),
      'agents.list': () => ({ agents: [] }), 'statusBar.update': () => ({ ok: true })
    } })
    const calls: string[][] = []
    setOrcaCliExecutor(async args => {
      calls.push([...args])
      return JSON.stringify({ result: { bots: [{ id: 'win-pm', name: 'PM', server: { on: 'win' } }],
        environments: [{ id: 'win', name: 'pilot', installationId: 'test' }], chats: [{ id: 'new', title: 'FH: Requirement' }] } })
    })
    const worker = await mountWorker(main, { host })
    try {
      const key = { featureId: 'legacy' }
      assert.equal((await worker.request('feature.verifyHandoff', key)).state, 'unknown')
      await assert.rejects(worker.request('feature.focusCrossAgent', key))
      await assert.rejects(worker.request('feature.clearCrossAgent', key))
      await assert.rejects(worker.request('feature.launchCrossAgent', { ...key, agent: 'codex', surface: 'bot', botName: 'PM' }))
      assert.ok(!calls.some(a => a.includes('open') || a[0] === 'orchestration'))
    } finally { setOrcaCliExecutor(null); await worker.deactivate() }
  })

  test('batch cross-repo worktree creation handles partial failures and attaches succeeded workspaces', async () => {
    const projects = createFixtureProjects()
    const workspaces = createFixtureWorkspaces()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let started = 0
    const host = mockHost({
      results: {
        'project.list': () => ({ projects, truncated: false }),
        'workspace.list': () => ({ workspaces, truncated: false }),
        'workspace.readContext': () => null,
        'agents.list': () => ({ agents: [] }),
        'statusBar.update': () => ({ ok: true }),
        'workspace.create': (params: { projectId: string; name?: string; baseBranch?: string }) => {
          if (params.projectId === 'p-pay') {
            throw hostError('action_failed', 'branch already exists')
          }
          const wsId = `ws-new-${params.projectId}`
          workspaces.push({
            id: wsId,
            kind: 'worktree',
            name: params.name ?? 'new',
            project: projects.find((p) => p.id === params.projectId)?.name ?? params.projectId,
            projectId: params.projectId,
            path: `/fake/wt/${wsId}`,
            branch: params.name ?? 'new',
            hostId: 'local'
          })
          return { workspaceId: wsId }
        }
      }
    })

    // Delay before entering mockHost, which drains outstanding host calls on request.
    const worker = await mountWorker({
      ...main,
      default(api: Parameters<typeof main.default>[0]) {
        const call = (async (method: string, ...args: unknown[]) => {
          if (method === 'workspace.create') {
            started++
            await gate
          }
          return Reflect.apply(api.host.call, api.host, [method, ...args])
        }) as typeof api.host.call
        main.default({ ...api, host: { ...api.host, call } })
      }
    }, { host })

    const batchRes = await worker.request('feature.batchCreateWorktrees', {
      featureName: '跨仓大促需求',
      branchName: 'feature/promo-2026',
      baseBranch: 'release',
      projectIds: ['p-order', 'p-pay', 'p-web']
    })

    assert.equal(batchRes.feature.name, '跨仓大促需求')
    assert.equal(batchRes.results.length, 3)
    assert.ok(batchRes.jobId)
    assert.ok(batchRes.results.every(r => r.status === 'creating'))
    const featureId = batchRes.feature.id
    const retry = { featureId, branchName: 'feature/promo-2026', projectIds: ['p-order'] }
    const duplicate = await worker.request('feature.batchCreateWorktrees', retry)
    assert.match(duplicate.results[0].error ?? '', /正在创建/)
    assert.equal(started, 2)
    await Promise.all([
      worker.request('feature.update', { id: featureId, notes: '保留修改' }),
      worker.request('feature.addMrLink', { featureId, label: 'MR', url: 'https://example.org/1' })
    ])
    release()
    async function waitForJob(jobId: string) {
      for (let n = 0; n < 100; n++) {
        const snapshot = await worker.request('hub.snapshot', {})
        const job = snapshot.batchJobs?.find(j => j.jobId === jobId)
        if (job && job.results.every(r => r.status !== 'creating')) return job.results
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error('Job did not finish')
    }
    const results = await waitForJob(batchRes.jobId!)
    assert.deepEqual(results.map(r => r.status), ['success', 'failed', 'success'])
    assert.match(results[1].error ?? '', /branch already exists/)
    const reuse = await worker.request('feature.batchCreateWorktrees', retry)
    assert.match((await waitForJob(reuse.jobId!))[0].error ?? '', /已复用/)
    assert.equal(host.callsOf('workspace.create').length, 3)
    const stored = (host.data().storage[STORAGE_KEY] as FeatureHubStoredState).features[0]
    assert.deepEqual(stored.workspaceIds.sort(), ['ws-new-p-order', 'ws-new-p-web'])
    assert.equal(stored.notes, '保留修改')
    assert.equal(stored.mrLinks.length, 1)
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('forwards workspace.open & agent.launch (chat and terminal surfaces) and reacts to workspace/agent events', async () => {
    const projects = createFixtureProjects()
    const workspaces = createFixtureWorkspaces()
    const cliCalls: { args: string[]; timeoutMs: number }[] = []
    const focusedTerminals: string[] = []
    const openedWorkspaces: string[] = []

    setOrcaCliExecutor(async (args, timeoutMs) => {
      cliCalls.push({ args: [...args], timeoutMs })
      return JSON.stringify({
        ok: true,
        result: {
          launch: {
            outcome: { kind: 'structured', handle: 'chat-handle-1' },
            sessionId: 'sess-chat-101'
          }
        }
      })
    })

    try {
      const host = mockHost({
        storage: {
          [STORAGE_KEY]: {
            version: 1,
            focus: null,
            features: [
              {
                id: 'feat-1',
                name: '订单联调',
                status: 'in-progress',
                notes: '',
                mrLinks: [],
                workspaceIds: ['ws-order-sync', 'ws-pay-sync'],
                createdAt: 1,
                updatedAt: 1
              }
            ]
          }
        },
        results: {
          'project.list': () => ({ projects, truncated: false }),
          'workspace.list': () => ({ workspaces, truncated: false }),
          'workspace.readContext': () => null,
          'agents.list': () => ({ agents: [] }),
          'statusBar.update': () => ({ ok: true }),
          'workspace.open': (params: { workspaceId: string }) => {
            openedWorkspaces.push(params.workspaceId)
            return { opened: true }
          },
          'terminal.focus': (params: { terminalId: string }) => {
            focusedTerminals.push(params.terminalId)
            return { focused: true }
          },
          'agent.launch': () => ({ terminalId: 'term-99' })
        }
      })

      const worker = await mountWorker(main, { host })

      const openRes = await worker.request('workspace.open', { workspaceId: 'ws-order-sync' })
      assert.deepEqual(openRes, { opened: true })
      assertStrictJson(openRes)

      // 1. Per-repo agent.launch defaults to 'chat' surface via Orca CLI
      const chatRes = await worker.request('agent.launch', {
        workspaceId: 'ws-order-sync',
        agent: 'antigravity',
        prompt: '检查订单接口'
      })
      assertStrictJson(chatRes)
      assert.equal(chatRes.surface, 'chat')
      assert.equal(chatRes.terminalId, null)
      assert.equal(chatRes.sessionId, 'sess-chat-101')
      assert.equal(chatRes.fellBackToTerminal, false)
      assert.equal(cliCalls.length, 1)
      assert.deepEqual(cliCalls[0].args, [
        'agent',
        'launch',
        '--agent',
        'antigravity',
        '--worktree',
        'path:/fake/wt/order-sync',
        '--surface',
        'chat',
        '--prompt',
        '检查订单接口',
        '--focus',
        '--json'
      ])
      assert.equal(cliCalls[0].timeoutMs, 15000)
      assert.equal(host.callsOf('agent.launch').length, 0)
      assert.deepEqual(openedWorkspaces, ['ws-order-sync', 'ws-order-sync'])

      // 2. Per-repo agent.launch with surface: 'terminal' uses native Host API + terminal.focus
      const termRes = await worker.request('agent.launch', {
        workspaceId: 'ws-order-sync',
        agent: 'claude',
        prompt: '修复支付回调',
        surface: 'terminal'
      })
      assertStrictJson(termRes)
      assert.equal(termRes.surface, 'terminal')
      assert.equal(termRes.terminalId, 'term-99')
      assert.equal(termRes.sessionId, null)
      assert.equal(termRes.fellBackToTerminal, false)
      assert.deepEqual(host.callsOf('agent.launch'), [
        { workspaceId: 'ws-order-sync', agent: 'claude', prompt: '修复支付回调' }
      ])
      assert.deepEqual(focusedTerminals, ['term-99'])

      // Agent status event triggers hub.updated push
      const postsBefore = worker.posts.length
      for (let n = 0; n < 5; n++) await worker.emit('agent.status.changed', {
        workspaceId: 'ws-order-sync',
        workspaceListId: 'ws-order-sync',
        paneKey: 'pane-1',
        state: 'working',
        receivedAt: Date.now()
      })
      assert.equal(worker.posts.length, postsBefore)
      await new Promise(resolve => setTimeout(resolve, 450))
      assert.equal(worker.posts.length, postsBefore + 1)
      assert.equal(worker.posts[worker.posts.length - 1].event, 'hub.updated')

      // Workspace removed event prunes workspaceId from feature & broadcasts update
      await worker.emit('workspace.removed', {
        workspaceId: 'ws-pay-sync',
        workspaceListId: 'ws-pay-sync',
        kind: 'worktree',
        path: '/fake/wt/pay-sync'
      })
      const stored = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
      assert.deepEqual(stored.features[0].workspaceIds, ['ws-order-sync'])
      assert.deepEqual(worker.refusals, [])

      await worker.deactivate()
    } finally {
      setOrcaCliExecutor(null)
    }
  })

  test('cross-repo context: collects real multi-repo git context (checked-out + un-checked-out), parses Orca CLI conversations with fallback, truncates prompt, and writes temp snapshot', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'feature-hub-v02-ctx-'))
    try {
      // Repo 1: checked out on feature branch with 2 commits ahead of release + 1 dirty file
      const orderDir = initTempGitRepo(tempRoot, 'order-service', 'release')
      runGitSync(orderDir, ['checkout', '-b', 'feature/cross-ctx'])
      writeFileSync(join(orderDir, 'order.ts'), 'export const orderVersion = 1\n', 'utf8')
      runGitSync(orderDir, ['add', 'order.ts'])
      runGitSync(orderDir, ['commit', '-m', 'feat: add order endpoint'])
      writeFileSync(join(orderDir, 'order.ts'), 'export const orderVersion = 2\n', 'utf8')
      runGitSync(orderDir, ['add', 'order.ts'])
      runGitSync(orderDir, ['commit', '-m', 'fix: handle idempotency'])
      writeFileSync(join(orderDir, 'draft.txt'), 'wip local change\n', 'utf8')

      // Repo 2: main dir stays on main, feature branch exists locally un-checked-out with 1 commit
      const payDir = initTempGitRepo(tempRoot, 'payment-service', 'main')
      runGitSync(payDir, ['checkout', '-b', 'feature/cross-ctx'])
      writeFileSync(join(payDir, 'pay.ts'), 'export const payReady = true\n', 'utf8')
      runGitSync(payDir, ['add', 'pay.ts'])
      runGitSync(payDir, ['commit', '-m', 'feat: add payment callback'])
      runGitSync(payDir, ['checkout', 'main'])
      // Dirty file on main should NOT be attributed to un-checked-out feature branch
      writeFileSync(join(payDir, 'unrelated.txt'), 'main dirty\n', 'utf8')

      const targets: ContextRepoTarget[] = [
        {
          key: 'ws:ws-order',
          projectId: 'p-order',
          projectName: 'order-service',
          workspaceId: 'ws-order',
          path: orderDir,
          branch: 'feature/cross-ctx',
          checkedOut: true,
          hostId: 'local'
        },
        {
          key: 'ref:p-pay::feature/cross-ctx',
          projectId: 'p-pay',
          projectName: 'payment-service',
          workspaceId: null,
          path: payDir,
          branch: 'feature/cross-ctx',
          checkedOut: false,
          hostId: 'local'
        }
      ]

      const longPrompt = '请帮忙排查订单回调幂等逻辑 '.repeat(30)
      const longReply = '已确认需要增加唯一事务键并补充单元测试 '.repeat(35)
      const mockWorktreePsJson = JSON.stringify({
        ok: true,
        result: {
          worktrees: [
            {
              worktreeId: 'ws-order',
              path: orderDir.replace(/\\/g, '/'),
              branch: 'refs/heads/feature/cross-ctx',
              agents: [
                {
                  agentType: 'antigravity',
                  conversationName: '订单幂等排查',
                  prompt: longPrompt,
                  lastAssistantMessage: longReply,
                  state: 'done',
                  updatedAt: 1700000004000
                },
                {
                  agentType: 'codex',
                  taskTitle: '早期设计讨论',
                  prompt: '确认接口字段',
                  lastAssistantMessage: '已对齐 JSON 字段名',
                  state: 'done',
                  updatedAt: 1700000002000
                },
                {
                  agentType: 'claude',
                  conversationName: '空对话应忽略',
                  prompt: '   ',
                  lastAssistantMessage: '',
                  updatedAt: 1700000005000
                },
                {
                  agentType: 'cursor',
                  conversationName: '第三次讨论',
                  prompt: '检查超时配置',
                  lastAssistantMessage: '默认 3s 合理',
                  updatedAt: 1700000003000
                },
                {
                  agentType: 'codex',
                  conversationName: '最旧对话超过3条上限',
                  prompt: '最旧问题',
                  lastAssistantMessage: '最旧回答',
                  updatedAt: 1700000001000
                }
              ]
            },
            {
              worktreeId: 'ws-pay-main',
              path: payDir,
              branch: 'refs/heads/main',
              agents: [
                {
                  agentType: 'antigravity',
                  conversationName: '主干无关对话',
                  prompt: '不应该混入未检出特性分支',
                  lastAssistantMessage: '主干回复',
                  updatedAt: 1700000009000
                }
              ]
            }
          ]
        }
      })

      const feature = {
        id: 'feat/cross-1',
        name: '订单支付联调',
        status: 'in-progress' as const,
        notes: '先合支付回调再合订单服务',
        mrLinks: [
          {
            id: 'mr-1',
            label: 'order-service !88',
            url: 'https://git.example.com/team/order-service/-/merge_requests/88'
          }
        ],
        workspaceIds: ['ws-order'],
        branchRefs: [{ projectId: 'p-pay', branch: 'feature/cross-ctx' }],
        crossAgent: null,
        createdAt: 1700000000000,
        updatedAt: 1700000000000
      }

      const summary = await collectFeatureContext(feature, targets, {
        execOrcaCli: async () => mockWorktreePsJson
      })

      assert.equal(summary.repoCount, 2)
      assert.equal(summary.commitCount, 3)
      assert.equal(summary.dirtyRepoCount, 1)
      assert.equal(summary.conversationCount, 3)

      const orderCtx = summary.repos[0]
      assert.equal(orderCtx.git?.baseRef, 'release')
      assert.equal(orderCtx.git?.commits.length, 2)
      assert.ok(orderCtx.git?.diffStat.some((l) => l.includes('order.ts')))
      assert.ok(orderCtx.git?.uncommittedFiles.some((l) => l.includes('draft.txt')))
      assert.equal(orderCtx.conversations.length, 3)
      assert.equal(orderCtx.conversations[0].title, '订单幂等排查')
      assert.ok(orderCtx.conversations[0].prompt.length <= 240)
      assert.ok(orderCtx.conversations[0].lastAssistantMessage.length <= 420)
      assert.equal(
        orderCtx.conversations.some((c) => c.title === '最旧对话超过3条上限'),
        false
      )

      const payCtx = summary.repos[1]
      assert.equal(payCtx.git?.baseRef, 'main')
      assert.equal(payCtx.git?.commits.length, 1)
      assert.ok(payCtx.git?.diffStat.some((l) => l.includes('pay.ts')))
      assert.deepEqual(payCtx.git?.uncommittedFiles, [])
      assert.equal(payCtx.conversations.length, 0)

      // Graceful fallback when Orca CLI fails or returns non-JSON
      const failedConvs = await collectOrcaConversations(targets, {
        execOrcaCli: async () => {
          throw new Error('spawn orca ENOENT')
        }
      })
      assert.deepEqual(failedConvs.get('ws:ws-order'), [])
      assert.deepEqual(parseOrcaWorktreePsJson('not valid json {{'), [])

      // Single repo missing path degrades cleanly
      const missingGit = await collectRepoGitContext({
        key: 'missing',
        projectId: 'p-x',
        projectName: 'missing-svc',
        workspaceId: null,
        path: join(tempRoot, 'does-not-exist'),
        branch: 'feat/x',
        checkedOut: false,
        hostId: 'local'
      })
      assert.ok(missingGit.error)

      // Temp snapshot write + prompt truncation preserves userPrompt and references contextFilePath
      const builtFull = buildCrossRepoPrompt(summary, {
        userPrompt: '请继续补充边界单测并对齐两仓 DTO'
      })
      assert.match(builtFull.fullMarkdown, /订单支付联调/)
      assert.match(builtFull.fullMarkdown, /order-service/)
      assert.match(builtFull.fullMarkdown, /payment-service/)
      assert.match(builtFull.fullMarkdown, /订单幂等排查/)
      assert.match(builtFull.fullMarkdown, /请继续补充边界单测并对齐两仓 DTO/)

      const writtenPath = await writeCrossRepoContextFile(feature.id, builtFull.fullMarkdown, {
        baseDir: join(tempRoot, 'snapshots')
      })
      assert.ok(writtenPath)
      assert.equal(readFileSync(writtenPath, 'utf8'), builtFull.fullMarkdown)

      const truncated = buildCrossRepoPrompt(summary, {
        userPrompt: '请优先检查支付回调幂等性',
        contextFilePath: writtenPath,
        maxInlineChars: 700
      })
      assert.equal(truncated.truncated, true)
      assert.ok(truncated.inlinePrompt.length <= 700)
      assert.ok(truncated.inlinePrompt.includes(writtenPath))
      assert.ok(truncated.inlinePrompt.includes('请优先检查支付回调幂等性'))
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  test('launchAgentWithSurface: handles chat structured launch, terminal fallback, chat refusal, prompt capping, and JSON parsing', async () => {
    const opened: string[] = []
    const focused: string[] = []
    const hostCalls: unknown[] = []
    const fakeHost = {
      has: (method: string) => method === 'terminal.focus',
      call: (async (method: string, params?: Record<string, unknown>) => {
        hostCalls.push({ method, params })
        if (method === 'workspace.open') {
          opened.push(String(params?.workspaceId ?? ''))
          return { opened: true }
        }
        if (method === 'terminal.focus') {
          focused.push(String(params?.terminalId ?? ''))
          return { focused: true }
        }
        if (method === 'agent.launch') {
          return { terminalId: 'term-native-1' }
        }
        throw new Error(`unexpected host method ${method}`)
      }) as Parameters<typeof launchAgentWithSurface>[1]['host']['call']
    }

    // 1. Prompt cap keeps argv safely under 4500 chars
    const hugePrompt = 'A'.repeat(6000)
    const capped = capChatCliPrompt(hugePrompt)
    assert.ok(capped && capped.length <= MAX_CHAT_CLI_PROMPT_CHARS && capped.length < 4500)

    // 2. Chat mode with structured outcome records surface='chat', sessionId, terminalId=null
    let capturedArgs: string[] = []
    const structuredRes = await launchAgentWithSurface(
      {
        workspaceId: 'ws-1',
        workspacePath: '/repos/order',
        agent: 'codex',
        prompt: hugePrompt,
        surface: 'chat',
        focus: true
      },
      {
        host: fakeHost,
        execOrcaCli: async (args) => {
          capturedArgs = [...args]
          return JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: { kind: 'structured', handle: 'handle-chat-9' },
                orcaSessionId: 'orca_session_id:chat-9'
              }
            }
          })
        }
      }
    )
    assertStrictJson(structuredRes)
    assert.equal(structuredRes.surface, 'chat')
    assert.equal(structuredRes.terminalId, null)
    assert.equal(structuredRes.sessionId, 'orca_session_id:chat-9')
    assert.equal(structuredRes.fellBackToTerminal, false)
    assert.equal(capturedArgs[0], 'agent')
    assert.equal(capturedArgs[1], 'launch')
    assert.ok(capturedArgs.includes('--surface'))
    assert.equal(capturedArgs[capturedArgs.indexOf('--surface') + 1], 'chat')
    assert.equal(capturedArgs[capturedArgs.indexOf('--worktree') + 1], 'path:/repos/order')
    assert.ok(capturedArgs.includes('--focus'))
    assert.ok(capturedArgs.includes('--json'))
    const promptArg = capturedArgs[capturedArgs.indexOf('--prompt') + 1]
    assert.ok(promptArg.length < 4500)
    assert.deepEqual(opened, ['ws-1'])

    // 3. Chat mode falling back to terminal records surface='terminal', terminalId, and helpful note
    const fallbackRes = await launchAgentWithSurface(
      {
        workspaceId: 'ws-2',
        agent: 'cursor',
        surface: 'chat',
        focus: true
      },
      {
        host: fakeHost,
        execOrcaCli: async () =>
          JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: { kind: 'terminal', handle: 'term-fb-12' },
                receipt: { detail: 'chat unavailable on ssh host' }
              }
            }
          })
      }
    )
    assertStrictJson(fallbackRes)
    assert.equal(fallbackRes.surface, 'terminal')
    assert.equal(fallbackRes.terminalId, 'term-fb-12')
    assert.equal(fallbackRes.fellBackToTerminal, true)
    assert.match(fallbackRes.message, /CLI \(终端\) 模式/)
    assert.match(fallbackRes.message, /chat unavailable on ssh host/)
    assert.deepEqual(focused, ['term-fb-12'])

    // 4. Explicit refusal on non-zero CLI exit with JSON stdout gives clear Chinese guidance
    await assert.rejects(
      () =>
        launchAgentWithSurface(
          {
            workspaceId: 'ws-3',
            agent: 'cursor',
            surface: 'chat',
            focus: true
          },
          {
            host: fakeHost,
            execOrcaCli: async () => {
              const err = new Error('Command failed') as Error & { stdout?: string }
              err.stdout = JSON.stringify({
                ok: false,
                error: {
                  code: 'surface_unsupported',
                  message: 'Agent "cursor" cannot open as a chat on this host'
                }
              })
              throw err
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /不支持聊天 \(Chat\) 模式/)
        assert.match(err.message, /CLI \(终端\) 模式/)
        return true
      }
    )

    // 5. Explicit refusal returned with exit code 0 (`ok: false`) also gives clear Chinese guidance
    await assert.rejects(
      () =>
        launchAgentWithSurface(
          {
            workspaceId: 'ws-3',
            agent: 'codex',
            surface: 'chat',
            focus: false
          },
          {
            host: fakeHost,
            execOrcaCli: async () =>
              JSON.stringify({
                ok: false,
                error: {
                  code: 'action_failed',
                  message: 'Chat surface is not supported for this agent'
                }
              })
          }
        ),
      /不支持聊天 \(Chat\) 模式.*CLI \(终端\) 模式/
    )

    // 6. Parser handles malformed strings safely
    assert.equal(parseOrcaAgentLaunchJson('not json at all'), null)
  })

  test('buildWorktreeCliSelectors normalizes Orca workspace IDs, orders path fallback, and deduplicates cleanly', () => {
    // wt2: identity format -> identity:<id>, then path:<workspacePath> fallback
    assert.deepEqual(
      buildWorktreeCliSelectors('wt2:local:order-sync-01', 'D:/project/order-service'),
      ['identity:wt2:local:order-sync-01', 'path:D:/project/order-service']
    )
    assert.deepEqual(buildWorktreeCliSelectors('wt2:local:order-sync-01', null), [
      'identity:wt2:local:order-sync-01'
    ])

    // worktree:<repo>::<path> -> strip redundant worktree: prefix -> id:<repo>::<path>
    assert.deepEqual(
      buildWorktreeCliSelectors('worktree:repo-1::/Users/alice/order-service', '/Users/alice/order-service'),
      ['id:repo-1::/Users/alice/order-service', 'path:/Users/alice/order-service']
    )
    assert.deepEqual(
      buildWorktreeCliSelectors('worktree:repo-1::D:/project/order-service'),
      ['id:repo-1::D:/project/order-service']
    )

    // <repo>::<path> -> id:<repo>::<path>, then path:<workspacePath>
    assert.deepEqual(
      buildWorktreeCliSelectors('repo-1::/Users/alice/order-service', '/Users/alice/order-service'),
      ['id:repo-1::/Users/alice/order-service', 'path:/Users/alice/order-service']
    )

    // folder:<id> -> keep as-is, then path:<workspacePath>
    assert.deepEqual(buildWorktreeCliSelectors('folder:abc', '/Users/alice/notes'), [
      'folder:abc',
      'path:/Users/alice/notes'
    ])
    assert.deepEqual(buildWorktreeCliSelectors('folder:abc', null), ['folder:abc'])

    // Opaque UUID/id + workspacePath -> path:<workspacePath> FIRST, id:<uuid> fallback
    assert.deepEqual(buildWorktreeCliSelectors('abc-123', '/Users/alice/order-service'), [
      'path:/Users/alice/order-service',
      'id:abc-123'
    ])
    assert.deepEqual(buildWorktreeCliSelectors('abc-123', null), ['id:abc-123'])
    assert.deepEqual(buildWorktreeCliSelectors('abc-123', '   '), ['id:abc-123'])

    // Already-prefixed selectors keep their prefix and deduplicate identical path selectors
    assert.deepEqual(
      buildWorktreeCliSelectors('identity:wt2:local:xyz', 'D:/project/order-service'),
      ['identity:wt2:local:xyz', 'path:D:/project/order-service']
    )
    assert.deepEqual(buildWorktreeCliSelectors('id:repo-1::/repos/a', '/repos/a'), [
      'id:repo-1::/repos/a',
      'path:/repos/a'
    ])
    assert.deepEqual(
      buildWorktreeCliSelectors('path:/Users/alice/order-service', '/Users/alice/order-service'),
      ['path:/Users/alice/order-service']
    )
  })

  test('launchAgentWithSurface retries with path fallback on selector_not_found and preserves detailed error messages on failure', async () => {
    const opened: string[] = []
    const logs: string[] = []
    const fakeHost = {
      has: () => true,
      call: (async (method: string, params?: Record<string, unknown>) => {
        if (method === 'workspace.open') {
          opened.push(String(params?.workspaceId ?? ''))
          return { opened: true }
        }
        throw new Error(`unexpected host method ${method}`)
      }) as Parameters<typeof launchAgentWithSurface>[1]['host']['call']
    }

    // 1. Non-zero CLI error with JSON selector_not_found falls back to path:<workspacePath> and succeeds
    const attemptedSelectors1: string[] = []
    const retryOnThrowRes = await launchAgentWithSurface(
      {
        workspaceId: 'wt2:local:order-sync-01',
        workspacePath: 'D:/project/order-service',
        agent: 'codex',
        surface: 'chat',
        focus: true
      },
      {
        host: fakeHost,
        log: (msg) => logs.push(msg),
        execOrcaCli: async (args) => {
          const selector = args[args.indexOf('--worktree') + 1]
          attemptedSelectors1.push(selector)
          if (attemptedSelectors1.length === 1) {
            const err = new Error('Command failed') as Error & { stdout?: string }
            err.stdout = JSON.stringify({
              ok: false,
              error: {
                code: 'selector_not_found',
                message: 'No worktree matched identity:wt2:local:order-sync-01'
              }
            })
            throw err
          }
          return JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: { kind: 'structured', handle: 'chat-retry-ok' },
                orcaSessionId: 'orca_session_id:retry-ok'
              }
            }
          })
        }
      }
    )
    assertStrictJson(retryOnThrowRes)
    assert.deepEqual(attemptedSelectors1, [
      'identity:wt2:local:order-sync-01',
      'path:D:/project/order-service'
    ])
    assert.equal(retryOnThrowRes.surface, 'chat')
    assert.equal(retryOnThrowRes.sessionId, 'orca_session_id:retry-ok')
    assert.deepEqual(opened, ['wt2:local:order-sync-01'])
    assert.ok(logs.some((l) => l.includes('selector_not_found')))

    // 2. Exit-0 JSON `{ ok: false, error: { code: 'selector_not_found' } }` also retries next candidate
    const attemptedSelectors2: string[] = []
    const retryOnJsonRes = await launchAgentWithSurface(
      {
        workspaceId: 'worktree:repo-1::/Users/alice/order-service',
        workspacePath: '/Users/alice/order-service',
        agent: 'claude',
        surface: 'chat',
        focus: false
      },
      {
        host: fakeHost,
        execOrcaCli: async (args) => {
          const selector = args[args.indexOf('--worktree') + 1]
          attemptedSelectors2.push(selector)
          if (attemptedSelectors2.length === 1) {
            return JSON.stringify({
              ok: false,
              error: {
                code: 'selector_not_found',
                message: 'No worktree matched id:repo-1::/Users/alice/order-service'
              }
            })
          }
          return JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: { kind: 'structured', handle: 'chat-retry-json' },
                sessionId: 'sess-retry-json'
              }
            }
          })
        }
      }
    )
    assert.deepEqual(attemptedSelectors2, [
      'id:repo-1::/Users/alice/order-service',
      'path:/Users/alice/order-service'
    ])
    assert.equal(retryOnJsonRes.surface, 'chat')
    assert.equal(retryOnJsonRes.sessionId, 'sess-retry-json')

    // 3. When all candidate selectors fail, error preserves exact error.message (and code)
    const attemptedSelectors3: string[] = []
    await assert.rejects(
      () =>
        launchAgentWithSurface(
          {
            workspaceId: 'wt2:local:missing-ws',
            workspacePath: 'D:/project/missing-service',
            agent: 'antigravity',
            surface: 'chat',
            focus: false
          },
          {
            host: fakeHost,
            execOrcaCli: async (args) => {
              const selector = args[args.indexOf('--worktree') + 1]
              attemptedSelectors3.push(selector)
              const err = new Error('exit 1') as Error & { stderr?: string }
              err.stderr = JSON.stringify({
                ok: false,
                error: {
                  code: 'selector_not_found',
                  message: `Workspace selector "${selector}" did not match any worktree`
                }
              })
              throw err
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /以聊天 \(Chat\) 模式启动 antigravity 失败/)
        assert.match(
          err.message,
          /Workspace selector "path:D:\/project\/missing-service" did not match any worktree/
        )
        assert.match(err.message, /selector_not_found/)
        return true
      }
    )
    assert.deepEqual(attemptedSelectors3, [
      'identity:wt2:local:missing-ws',
      'path:D:/project/missing-service'
    ])

    // 4. Non-selector_not_found errors do NOT retry and preserve exact error.message
    let nonRetryCalls = 0
    await assert.rejects(
      () =>
        launchAgentWithSurface(
          {
            workspaceId: 'wt2:local:order-sync-01',
            workspacePath: 'D:/project/order-service',
            agent: 'codex',
            surface: 'chat',
            focus: false
          },
          {
            host: fakeHost,
            execOrcaCli: async () => {
              nonRetryCalls += 1
              return JSON.stringify({
                ok: false,
                error: {
                  code: 'daemon_unavailable',
                  message: 'Orca daemon IPC socket is not listening'
                }
              })
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /Orca daemon IPC socket is not listening/)
        assert.match(err.message, /daemon_unavailable/)
        return true
      }
    )
    assert.equal(nonRetryCalls, 1)

    // 5. Panel `agent.launch` handler looks up workspacePath for local wt2: workspaces and falls back to path: on selector_not_found
    const panelAttemptedSelectors: string[] = []
    setOrcaCliExecutor(async (args) => {
      const selector = args[args.indexOf('--worktree') + 1]
      panelAttemptedSelectors.push(selector)
      if (panelAttemptedSelectors.length === 1) {
        const err = new Error('exit 1') as Error & { stdout?: string }
        err.stdout = JSON.stringify({
          ok: false,
          error: {
            code: 'selector_not_found',
            message: 'identity selector not found'
          }
        })
        throw err
      }
      return JSON.stringify({
        ok: true,
        result: {
          launch: {
            outcome: { kind: 'structured', handle: 'chat-panel-fallback' },
            orcaSessionId: 'orca_session_id:panel-fallback'
          }
        }
      })
    })
    try {
      const panelHost = mockHost({
        results: {
          'project.list': () => ({ projects: [], truncated: false }),
          'workspace.list': () => ({
            workspaces: [
              {
                id: 'wt2:local:panel-order-1',
                kind: 'worktree',
                name: 'order-sync',
                project: 'order-service',
                projectId: 'p-order',
                path: 'D:/project/order-service',
                branch: 'feature/order-sync',
                hostId: 'local'
              }
            ],
            truncated: false
          }),
          'workspace.readContext': () => null,
          'agents.list': () => ({ agents: [] }),
          'statusBar.update': () => ({ ok: true }),
          'workspace.open': () => ({ opened: true })
        }
      })
      const worker = await mountWorker(main, { host: panelHost })
      const panelRes = await worker.request('agent.launch', {
        workspaceId: 'wt2:local:panel-order-1',
        agent: 'codex',
        surface: 'chat'
      })
      assertStrictJson(panelRes)
      assert.equal(panelRes.surface, 'chat')
      assert.equal(panelRes.sessionId, 'orca_session_id:panel-fallback')
      assert.deepEqual(panelAttemptedSelectors, [
        'identity:wt2:local:panel-order-1',
        'path:D:/project/order-service'
      ])
      await worker.deactivate()
    } finally {
      setOrcaCliExecutor(null)
    }
  })

  test('worker cross-agent handlers: previewContext, launchCrossAgent (chat & terminal), focusCrossAgent (chat, live terminal & fallback), and clearCrossAgent', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'feature-hub-v02-worker-'))
    const cliCalls: { args: string[]; timeoutMs: number }[] = []
    let chatCliMode: 'structured' | 'fallback-terminal' | 'refuse' = 'structured'

    setOrcaCliExecutor(async (args, timeoutMs) => {
      cliCalls.push({ args: [...args], timeoutMs })
      if (args[0] === 'worktree') {
        return JSON.stringify({ ok: true, result: { worktrees: [] } })
      }
      if (chatCliMode === 'refuse') {
        const err = new Error('exit 1') as Error & { stdout?: string }
        err.stdout = JSON.stringify({
          ok: false,
          error: {
            code: 'chat_unsupported',
            message: 'Agent does not support chat surface here'
          }
        })
        throw err
      }
      if (chatCliMode === 'fallback-terminal') {
        return JSON.stringify({
          ok: true,
          result: {
            launch: {
              outcome: { kind: 'terminal', handle: 'term-fallback-88' },
              receipt: { detail: 'host fell back to terminal' }
            }
          }
        })
      }
      return JSON.stringify({
        ok: true,
        result: {
          launch: {
            outcome: { kind: 'structured', handle: 'chat-handle-77' },
            sessionId: 'sess-cross-77'
          }
        }
      })
    })

    try {
      const orderDir = initTempGitRepo(tempRoot, 'order-service', 'release')
      runGitSync(orderDir, ['checkout', '-b', 'feature/pay-link'])
      writeFileSync(join(orderDir, 'a.ts'), 'export const a = 1\n', 'utf8')
      runGitSync(orderDir, ['add', 'a.ts'])
      runGitSync(orderDir, ['commit', '-m', 'feat: order logic'])

      const payDir = initTempGitRepo(tempRoot, 'payment-service', 'release')
      runGitSync(payDir, ['branch', 'feature/pay-link'])

      const projects: MockProject[] = [
        { id: 'p-order', name: 'order-service', kind: 'git', hostId: 'local', path: orderDir, hidden: false },
        { id: 'p-pay', name: 'payment-service', kind: 'git', hostId: 'local', path: payDir, hidden: false }
      ]
      const workspaces: MockWorkspace[] = [
        {
          id: 'ws-order-1',
          kind: 'worktree',
          name: 'feature/pay-link',
          project: 'order-service',
          projectId: 'p-order',
          path: orderDir,
          branch: 'feature/pay-link',
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
        },
        {
          id: 'ws-pay-main',
          kind: 'worktree',
          name: 'release',
          project: 'payment-service',
          projectId: 'p-pay',
          path: payDir,
          branch: 'release',
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
        }
      ]

      let focusTerminalBehavior: 'ok' | 'false' | 'throw' = 'ok'
      const focusedTerminals: string[] = []
      const openedWorkspaces: string[] = []
      const launchedAgents: { workspaceId: string; agent: string; prompt?: string }[] = []

      const host = mockHost({
        storage: {
          [STORAGE_KEY]: {
            version: 1,
            focus: null,
            features: [
              {
                id: 'feat-cross',
                name: '订单支付联动',
                status: 'in-progress',
                notes: '两仓联动改造',
                mrLinks: [],
                workspaceIds: ['ws-order-1'],
                branchRefs: [{ projectId: 'p-pay', branch: 'feature/pay-link' }],
                createdAt: 1700000000000,
                updatedAt: 1700000000000
              }
            ]
          }
        },
        results: {
          'project.list': () => ({ projects, truncated: false }),
          'workspace.list': () => ({ workspaces, truncated: false }),
          'workspace.readContext': () => null,
          'agents.list': () => ({ agents: [] }),
          'statusBar.update': () => ({ ok: true }),
          'agent.launch': (params: { workspaceId: string; agent: string; prompt?: string }) => {
            launchedAgents.push(params)
            return { terminalId: 'term-cross-77' }
          },
          'terminal.focus': (params: { terminalId: string }) => {
            focusedTerminals.push(params.terminalId)
            if (focusTerminalBehavior === 'throw') {
              throw hostError('action_failed', 'terminal closed')
            }
            return { focused: focusTerminalBehavior === 'ok' }
          },
          'workspace.open': (params: { workspaceId: string }) => {
            openedWorkspaces.push(params.workspaceId)
            return { opened: true }
          }
        }
      })

      const worker = await mountWorker(main, { host })

      // 1. Preview context returns counts, default target, available targets, markdown, and temp path
      const preview = await worker.request('feature.previewContext', { featureId: 'feat-cross' })
      assertStrictJson(preview)
      assert.equal(preview.featureId, 'feat-cross')
      assert.equal(preview.repoCount, 2)
      assert.equal(preview.commitCount, 1)
      assert.equal(preview.dirtyRepoCount, 0)
      assert.equal(preview.conversationCount, 0)
      assert.equal(preview.defaultTargetWorkspaceId, 'ws-order-1')
      assert.equal(preview.availableTargets.length, 2)
      assert.match(preview.previewMarkdown, /订单支付联动/)
      assert.match(preview.previewMarkdown, /order-service/)
      assert.match(preview.previewMarkdown, /payment-service/)
      assert.ok(preview.contextFilePath)

      // 2. Launch cross-repo agent in default 'chat' mode via Orca CLI
      const launchedChat = await worker.request('feature.launchCrossAgent', {
        featureId: 'feat-cross',
        agent: 'antigravity',
        surface: 'chat',
        userPrompt: '继续推进支付回调对接'
      })
      assertStrictJson(launchedChat)
      assert.equal(launchedChat.crossAgent.workspaceId, 'ws-order-1')
      assert.equal(launchedChat.crossAgent.surface, 'chat')
      assert.equal(launchedChat.crossAgent.sessionId, 'sess-cross-77')
      assert.equal(launchedChat.crossAgent.terminalId, null)
      assert.equal(launchedChat.crossAgent.agent, 'antigravity')
      assert.equal(launchedChat.fellBackToTerminal, false)
      assert.ok(launchedChat.contextFilePath)
      assert.equal(launchedAgents.length, 0)

      const launchCliCall = cliCalls.find((c) => c.args[0] === 'agent' && c.args[1] === 'launch')
      assert.ok(launchCliCall)
      assert.equal(launchCliCall.args[2], '--agent')
      assert.equal(launchCliCall.args[3], 'antigravity')
      assert.equal(launchCliCall.args[4], '--worktree')
      assert.equal(launchCliCall.args[5], `path:${orderDir}`)
      assert.equal(launchCliCall.args[6], '--surface')
      assert.equal(launchCliCall.args[7], 'chat')
      assert.equal(launchCliCall.args[8], '--prompt')
      assert.match(launchCliCall.args[9], /订单支付联动/)
      assert.match(launchCliCall.args[9], /继续推进支付回调对接/)
      assert.ok(launchCliCall.args[9].length < 4500)
      assert.equal(launchCliCall.args[10], '--focus')
      assert.equal(launchCliCall.args[11], '--json')
      assert.deepEqual(openedWorkspaces, ['ws-order-1'])

      // Verify persisted chat crossAgent in storage:own
      const storedAfterChat = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
      assert.equal(storedAfterChat.features[0].crossAgent?.surface, 'chat')
      assert.equal(storedAfterChat.features[0].crossAgent?.sessionId, 'sess-cross-77')
      assert.equal(storedAfterChat.features[0].crossAgent?.terminalId, null)

      // 3. focusCrossAgent for chat session opens workspace cleanly without terminal.focus
      const focusedChat = await worker.request('feature.focusCrossAgent', {
        featureId: 'feat-cross'
      })
      assertStrictJson(focusedChat)
      assert.deepEqual(focusedChat, {
        ok: true,
        focusedTerminal: false,
        fellBackToWorkspace: false,
        message: '已切换到跨仓聊天所在工作区'
      })
      assert.deepEqual(focusedTerminals, [])
      assert.deepEqual(openedWorkspaces, ['ws-order-1', 'ws-order-1'])

      // 4. Chat mode refusal propagates clear Chinese error message
      chatCliMode = 'refuse'
      await assert.rejects(
        () =>
          worker.request('feature.launchCrossAgent', {
            featureId: 'feat-cross',
            agent: 'cursor',
            surface: 'chat'
          }),
        /不支持聊天 \(Chat\) 模式.*CLI \(终端\) 模式/
      )

      // 5. Launch cross-repo agent in 'terminal' mode uses native Host API + terminal.focus
      openedWorkspaces.length = 0
      const launchedTerm = await worker.request('feature.launchCrossAgent', {
        featureId: 'feat-cross',
        agent: 'antigravity',
        surface: 'terminal',
        userPrompt: '继续推进支付回调对接'
      })
      assertStrictJson(launchedTerm)
      assert.equal(launchedTerm.crossAgent.workspaceId, 'ws-order-1')
      assert.equal(launchedTerm.crossAgent.terminalId, 'term-cross-77')
      assert.equal(launchedTerm.crossAgent.surface, 'terminal')
      assert.equal(launchedTerm.crossAgent.sessionId, null)
      assert.equal(launchedTerm.crossAgent.agent, 'antigravity')
      assert.equal(launchedTerm.fellBackToTerminal, false)
      assert.ok(launchedTerm.contextFilePath)
      assert.equal(launchedAgents.length, 1)
      assert.equal(launchedAgents[0].workspaceId, 'ws-order-1')
      assert.equal(launchedAgents[0].agent, 'antigravity')
      assert.match(launchedAgents[0].prompt ?? '', /订单支付联动/)
      assert.match(launchedAgents[0].prompt ?? '', /继续推进支付回调对接/)
      assert.deepEqual(focusedTerminals, ['term-cross-77'])
      assert.deepEqual(openedWorkspaces, [])

      // Verify persisted terminal crossAgent in storage:own
      const storedAfterTerm = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
      assert.equal(storedAfterTerm.features[0].crossAgent?.terminalId, 'term-cross-77')
      assert.equal(storedAfterTerm.features[0].crossAgent?.surface, 'terminal')
      assert.equal(storedAfterTerm.features[0].crossAgent?.sessionId, null)

      // 6. focusCrossAgent focuses live terminal directly
      const focusedLive = await worker.request('feature.focusCrossAgent', {
        featureId: 'feat-cross'
      })
      assertStrictJson(focusedLive)
      assert.equal(focusedLive.ok, true)
      assert.equal(focusedLive.focusedTerminal, true)
      assert.equal(focusedLive.fellBackToWorkspace, false)

      // 7. focusCrossAgent falls back to workspace.open when terminal.focus returns false
      focusTerminalBehavior = 'false'
      const focusedFallbackFalse = await worker.request('feature.focusCrossAgent', {
        featureId: 'feat-cross'
      })
      assertStrictJson(focusedFallbackFalse)
      assert.equal(focusedFallbackFalse.ok, true)
      assert.equal(focusedFallbackFalse.focusedTerminal, false)
      assert.equal(focusedFallbackFalse.fellBackToWorkspace, true)
      assert.deepEqual(openedWorkspaces, ['ws-order-1'])

      // 8. focusCrossAgent falls back to workspace.open when terminal.focus throws
      focusTerminalBehavior = 'throw'
      const focusedFallbackThrow = await worker.request('feature.focusCrossAgent', {
        featureId: 'feat-cross'
      })
      assertStrictJson(focusedFallbackThrow)
      assert.equal(focusedFallbackThrow.ok, true)
      assert.equal(focusedFallbackThrow.focusedTerminal, false)
      assert.equal(focusedFallbackThrow.fellBackToWorkspace, true)
      assert.deepEqual(openedWorkspaces, ['ws-order-1', 'ws-order-1'])

      // 9. clearCrossAgent resets crossAgent to null and persists
      const cleared = await worker.request('feature.clearCrossAgent', { featureId: 'feat-cross' })
      assertStrictJson(cleared)
      assert.equal(cleared.feature.crossAgent, null)
      const storedAfterClear = host.data().storage[STORAGE_KEY] as FeatureHubStoredState
      assert.equal(storedAfterClear.features[0].crossAgent, null)

      await assert.rejects(() =>
        worker.request('feature.focusCrossAgent', { featureId: 'feat-cross' })
      )

      assert.deepEqual(worker.refusals, [])
      await worker.deactivate()
    } finally {
      setOrcaCliExecutor(null)
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })
})

describe('orca CLI resolution and child env', () => {
  test('buildCliEnv clones env and strips ELECTRON_RUN_AS_NODE without mutating source', () => {
    const sourceEnv: NodeJS.ProcessEnv = {
      PATH: 'C:\\Windows\\System32',
      ELECTRON_RUN_AS_NODE: '1',
      electron_run_as_node: '1',
      ORCA_TEST_FLAG: 'keep-me'
    }

    const cleaned = buildCliEnv(sourceEnv)
    assert.equal('ELECTRON_RUN_AS_NODE' in cleaned, false)
    assert.equal('electron_run_as_node' in cleaned, false)
    assert.equal(cleaned.ELECTRON_RUN_AS_NODE, undefined)
    assert.equal(cleaned.PATH, 'C:\\Windows\\System32')
    assert.equal(cleaned.ORCA_TEST_FLAG, 'keep-me')
    // Original object remains untouched
    assert.equal(sourceEnv.ELECTRON_RUN_AS_NODE, '1')
  })

  test('resolveOrcaCli resolves Windows resources\\bin\\orca.exe across cwd, execPath, LOCALAPPDATA, PATH, and ORCA_CLI_COMMAND', () => {
    const appRoot = 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca'
    const expectedBin = `${appRoot}\\resources\\bin\\orca.exe`

    // 1. Windows cwd is Electron app root containing Orca.exe + resources\bin\orca.exe
    const existingInCwd = new Set([
      `${appRoot}\\Orca.exe`,
      `${appRoot}\\orca.exe`,
      expectedBin
    ])
    assert.equal(
      resolveOrcaCli({
        platform: 'win32',
        cwd: appRoot,
        execPath: 'C:\\Other\\node.exe',
        env: { PATH: appRoot },
        existsSync: (p) => existingInCwd.has(p)
      }),
      expectedBin
    )

    // 2. Falls back to execPath dirname resources\bin\orca.exe when cwd does not have it
    const execAppRoot = 'D:\\Apps\\Orca'
    const execBin = `${execAppRoot}\\resources\\bin\\orca.exe`
    assert.equal(
      resolveOrcaCli({
        platform: 'win32',
        cwd: 'D:\\worktree\\repo',
        execPath: `${execAppRoot}\\Orca.exe`,
        env: { PATH: '' },
        existsSync: (p) => p === execBin
      }),
      execBin
    )

    // 3. Falls back to LOCALAPPDATA\Programs\orca\resources\bin\orca.exe
    assert.equal(
      resolveOrcaCli({
        platform: 'win32',
        cwd: 'D:\\worktree\\repo',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', PATH: '' },
        existsSync: (p) => p === expectedBin
      }),
      expectedBin
    )

    // 4. Scans PATH and skips any app root whose Orca.exe sits next to resources\bin\orca.exe
    const pathAppRoot = 'E:\\Portable\\Orca'
    const pathAppRootNestedBin = `${pathAppRoot}\\resources\\bin\\orca.exe`
    const standaloneBin = 'E:\\Tools\\bin\\orca.exe'
    const pathFiles = new Set([
      `${pathAppRoot}\\orca.exe`,
      pathAppRootNestedBin,
      standaloneBin
    ])
    assert.equal(
      resolveOrcaCli({
        platform: 'win32',
        cwd: 'D:\\worktree\\repo',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: { PATH: `${pathAppRoot};E:\\Tools\\bin` },
        existsSync: (p) => pathFiles.has(p)
      }),
      standaloneBin
    )

    // 4b. When PATH only has the app root (no standalone bin), still picks nested resources\bin\orca.exe (never app-root Orca.exe)
    assert.equal(
      resolveOrcaCli({
        platform: 'win32',
        cwd: 'D:\\worktree\\repo',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: { PATH: `${pathAppRoot};C:\\Windows\\System32` },
        existsSync: (p) => p === `${pathAppRoot}\\orca.exe` || p === pathAppRootNestedBin
      }),
      pathAppRootNestedBin
    )

    // 5. ORCA_CLI_COMMAND takes priority (both path with spaces on disk and multi-token command)
    const spacedBin = 'C:\\Program Files\\Orca CLI\\orca.exe'
    assert.deepEqual(
      resolveOrcaCliInvocation({
        platform: 'win32',
        cwd: appRoot,
        env: { ORCA_CLI_COMMAND: spacedBin },
        existsSync: (p) => p === spacedBin || p === expectedBin
      }),
      { command: spacedBin, prefixArgs: [] }
    )
    assert.deepEqual(
      resolveOrcaCliInvocation({
        platform: 'win32',
        cwd: appRoot,
        env: { ORCA_CLI_COMMAND: 'node "C:\\tools\\fake orca.js" --mode test' },
        existsSync: () => false
      }),
      { command: 'node', prefixArgs: ['C:\\tools\\fake orca.js', '--mode', 'test'] }
    )

    // 6. Falls back to bare 'orca' if nothing exists
    assert.equal(
      resolveOrcaCli({
        platform: 'win32',
        cwd: 'D:\\worktree\\repo',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: { PATH: 'C:\\Windows\\System32' },
        existsSync: () => false
      }),
      'orca'
    )
  })

  test('resolveOrcaCli resolves macOS and Linux candidate paths cleanly', () => {
    // macOS precedence: ORCA_CLI_COMMAND > /Applications/... > /usr/local/bin/orca > /opt/homebrew/bin/orca > 'orca'
    assert.equal(
      resolveOrcaCli({
        platform: 'darwin',
        env: {},
        existsSync: (p) => p === '/Applications/Orca.app/Contents/Resources/bin/orca'
      }),
      '/Applications/Orca.app/Contents/Resources/bin/orca'
    )
    assert.equal(
      resolveOrcaCli({
        platform: 'darwin',
        env: {},
        existsSync: (p) => p === '/usr/local/bin/orca' || p === '/opt/homebrew/bin/orca'
      }),
      '/usr/local/bin/orca'
    )
    assert.equal(
      resolveOrcaCli({
        platform: 'darwin',
        env: {},
        existsSync: (p) => p === '/opt/homebrew/bin/orca'
      }),
      '/opt/homebrew/bin/orca'
    )
    assert.equal(
      resolveOrcaCli({
        platform: 'darwin',
        env: {},
        existsSync: () => false
      }),
      'orca'
    )

    // Linux precedence: ORCA_CLI_COMMAND > dirname(execPath)/resources/bin/orca > 'orca'
    assert.equal(
      resolveOrcaCli({
        platform: 'linux',
        execPath: '/opt/orca/orca-desktop',
        env: {},
        existsSync: (p) => p === '/opt/orca/resources/bin/orca'
      }),
      '/opt/orca/resources/bin/orca'
    )
    assert.equal(
      resolveOrcaCli({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: { ORCA_CLI_COMMAND: '/custom/bin/orca' },
        existsSync: () => false
      }),
      '/custom/bin/orca'
    )
    assert.equal(
      resolveOrcaCli({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {},
        existsSync: () => false
      }),
      'orca'
    )
  })

  test('worktree ps and agent launch --surface chat both pass resolved CLI path, safe cwd, and cleaned env without ELECTRON_RUN_AS_NODE', async () => {
    const appRoot = 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca'
    const expectedBin = `${appRoot}\\resources\\bin\\orca.exe`
    const fakeTmpDir = 'C:\\Users\\demo\\AppData\\Local\\Temp'
    const localRepoDir = 'D:\\worktree\\order-service'

    const existingPaths = new Set([
      `${appRoot}\\Orca.exe`,
      expectedBin,
      localRepoDir
    ])

    const spawned: {
      file: string
      args: string[]
      options: OrcaCliExecFileOptions
    }[] = []

    const execOrcaCli = createOrcaCliExecutor({
      platform: 'win32',
      cwd: appRoot,
      execPath: `${appRoot}\\Orca.exe`,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
        PATH: `${appRoot};C:\\Windows\\System32`,
        CUSTOM_TOKEN: 'ok'
      },
      existsSync: (p) => existingPaths.has(p),
      tmpdir: () => fakeTmpDir,
      execFileImpl: (file, args, options, callback) => {
        spawned.push({ file, args: [...args], options })
        if (args[0] === 'worktree' && args[1] === 'ps') {
          callback(
            null,
            JSON.stringify({
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'ws-win-1',
                    path: localRepoDir,
                    branch: 'feature/win-fix',
                    agents: [
                      {
                        agentType: 'antigravity',
                        conversationName: 'Windows CLI 修复',
                        prompt: '排查模块未找到错误',
                        lastAssistantMessage: '已定位到 Orca.exe 与 ELECTRON_RUN_AS_NODE',
                        updatedAt: 1700001000000
                      }
                    ]
                  }
                ]
              }
            }),
            ''
          )
          return
        }
        callback(
          null,
          JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: { kind: 'structured', handle: 'chat-win-1' },
                orcaSessionId: 'orca_session_id:win-1'
              }
            }
          }),
          ''
        )
      }
    })

    // 1. worktree ps conversation collection
    const targets: ContextRepoTarget[] = [
      {
        key: 'ws:ws-win-1',
        projectId: 'p-order',
        projectName: 'order-service',
        workspaceId: 'ws-win-1',
        path: localRepoDir,
        branch: 'feature/win-fix',
        checkedOut: true,
        hostId: 'local'
      }
    ]
    const convMap = await collectOrcaConversations(targets, { execOrcaCli })
    assert.equal(convMap.get('ws:ws-win-1')?.length, 1)

    // 2. agent launch --surface chat with no workspacePath (falls back to safe tmpdir, NOT Electron appRoot)
    const fakeHost = {
      has: () => true,
      call: (async () => ({ opened: true })) as Parameters<typeof launchAgentWithSurface>[1]['host']['call']
    }
    const chatResNoCwd = await launchAgentWithSurface(
      {
        workspaceId: 'ws-win-1',
        workspacePath: null,
        agent: 'antigravity',
        surface: 'chat',
        focus: true
      },
      { host: fakeHost, execOrcaCli }
    )
    assert.equal(chatResNoCwd.surface, 'chat')
    assert.equal(chatResNoCwd.sessionId, 'orca_session_id:win-1')

    // 3. agent launch --surface chat with local existing workspacePath uses that workspacePath as cwd
    await launchAgentWithSurface(
      {
        workspaceId: 'ws-win-1',
        workspacePath: localRepoDir,
        agent: 'antigravity',
        surface: 'chat',
        focus: false
      },
      { host: fakeHost, execOrcaCli }
    )

    // 4. resolveSafeCliCwd refuses Electron appRoot even if passed explicitly
    assert.equal(
      resolveSafeCliCwd(appRoot, {
        platform: 'win32',
        existsSync: (p) => existingPaths.has(p),
        tmpdir: () => fakeTmpDir
      }),
      fakeTmpDir
    )

    assert.equal(spawned.length, 3)

    // Verify worktree ps call
    assert.equal(spawned[0].file, expectedBin)
    assert.equal(spawned[0].args[0], 'worktree')
    assert.equal(spawned[0].args[1], 'ps')
    assert.equal(spawned[0].options.cwd, fakeTmpDir)
    assert.notEqual(spawned[0].options.cwd, appRoot)
    assert.equal('ELECTRON_RUN_AS_NODE' in spawned[0].options.env, false)
    assert.equal(spawned[0].options.env.CUSTOM_TOKEN, 'ok')

    // Verify agent launch --surface chat (without workspacePath)
    assert.equal(spawned[1].file, expectedBin)
    assert.equal(spawned[1].args[0], 'agent')
    assert.equal(spawned[1].args[1], 'launch')
    assert.equal(spawned[1].args[spawned[1].args.indexOf('--surface') + 1], 'chat')
    assert.equal(spawned[1].options.cwd, fakeTmpDir)
    assert.notEqual(spawned[1].options.cwd, appRoot)
    assert.equal('ELECTRON_RUN_AS_NODE' in spawned[1].options.env, false)
    assert.equal(spawned[1].options.env.CUSTOM_TOKEN, 'ok')

    // Verify agent launch --surface chat (with existing local workspacePath)
    assert.equal(spawned[2].file, expectedBin)
    assert.equal(spawned[2].options.cwd, localRepoDir)
    assert.equal('ELECTRON_RUN_AS_NODE' in spawned[2].options.env, false)
  })
})

test('Mac policy survives restart, rejects stale routes before sending, and hands local context to PM-mac',async () => {
  const host = mockHost({results:{
    'project.list': () => ({projects:createFixtureProjects(),truncated:false}),
    'workspace.list': () => ({workspaces:createFixtureWorkspaces(),truncated:false}),
    'agents.list': () => ({agents:[]}), 'statusBar.update': () => ({ok:true})
  }})
  let worker = await mountWorker(main,{host})
  let sends = 0
  setOrcaCliExecutor(async args => {
    assert.ok(!args.includes('--on') && !args.includes('--environment'))
    if (args[1] === 'send') {
      sends++
      assert.ok(args.includes('bot:mac'))
      const path = args[args.indexOf('--body-file')+1]
      const body = readFileSync(path,'utf8')
      assert.match(body,/只可使用本机 Worker/)
      assert.match(body,/order-sync/)
      assert.ok(!body.includes('sensitive-shared-notes'))
      unlinkSync(path)
    }
    return JSON.stringify({result:{bots:[{id:'mac',name:'PM-mac'}], chats:[]}})
  })
  try {
    const {feature} = await worker.request('feature.create',{name:'Private',notes:'sensitive-shared-notes',workspaceIds:['ws-order-sync']})
    await worker.request('project.macRule',{host:null,project:'p-order',enabled:true})
    await worker.deactivate()
    worker = await mountWorker(main,{host})
    const snapshot = await worker.request('hub.snapshot',{})
    assert.equal(snapshot.macRules?.[0].project,'p-order')
    const input = {featureId:feature.id,surface:'bot' as const,botName:'PM-mac',botId:'mac',agent:'codex',includeGit:false,includeConversations:false}
    await assert.rejects(worker.request('feature.launchCrossAgent',{...input,hostId:'win'}))
    await assert.rejects(worker.request('feature.launchCrossAgent',{...input,targetWorkspaceId:'ws-pay-sync'}))
    await assert.rejects(worker.request('agent.launch',{featureId:feature.id, workspaceId:'ws-pay-sync',agent:'codex'}))
    assert.equal(sends,0)
    const result = await worker.request('feature.launchCrossAgent',input)
    assert.equal(result.crossAgent.workspaceId,'ws-order-sync')
    assert.equal(sends,1)
    await worker.request('project.macRule',{host:null,project:'p-order',enabled:false})
    assert.equal((await worker.request('hub.snapshot',{})).macRules?.length,0)
  } finally {setOrcaCliExecutor(null); await worker.deactivate()}
})

import { windowsSync } from './windows-sync'
import { featureProjects, projectDelivery, requirementDelivery } from './mac-policy'
test('switching machines retains bindings and sends only the selected Windows inventory to the pinned PM', async () => {
  const mirror = {hostId:'win',installationId:'installation',updatedAt:1,projects:[{id:'target',name:'Windows API'}],workspaces:[],cards:[]}
  const host = mockHost({storage:{windowsMirrorV1:JSON.stringify(mirror)},results:{
    'project.list': () => ({projects:createFixtureProjects(),truncated:false}),
    'workspace.list': () => ({workspaces:createFixtureWorkspaces(),truncated:false}),
    'agents.list': () => ({agents:[]}), 'statusBar.update': () => ({ok:true})
  }})
  const module = {default:(api:Parameters<typeof main.activateWorker>[0]) => main.activateWorker(api,(storage,command,collect) => windowsSync(storage,command,collect,async (_,text) => text), { ORCA_TERMINAL_HANDLE: 'term_fixture' })}
  const worker = await mountWorker(module,{host})
  const sends: string[][] = []
  let reachable = true
  setOrcaCliExecutor(async args => {
    if (args[1] === 'send') sends.push([...args])
    return JSON.stringify({result:{bots: reachable ? [{id:'remote',name:'PM-win',server:{on:'win'}}] : [],
      environments:[{id:'win',name:'win',installationId:'installation'}], chats:[]}})
  })
  try {
    const {feature} = await worker.request('feature.create',{name:'Secret feature title',notes:'Secret notes',workspaceIds:['ws-order-sync','ws-pay-sync']})
    await worker.request('project.macRule',{host:null,project:'p-pay',enabled:true})
    const change = {host:null,project:'p-order',enabled:false,machine:'windows' as const}
    await worker.request('project.macRule',change)
    const input = {featureId:feature.id,projectKey:JSON.stringify([null,'p-order']),agent:'codex',surface:'bot' as const,hostId:'win',botId:'remote',botName:'PM-win',userPrompt:'Secret transcript'}
    await assert.rejects(worker.request('feature.launchCrossAgent',input))
    await worker.request('project.macRule',{...change,remoteHost:'win',remoteInstallation:'installation',remoteProject:'target'})
    await worker.request('project.macRule',{...change,enabled:true,machine:'mac'})
    await assert.rejects(worker.request('feature.launchCrossAgent',input))
    const snapshot = await worker.request('project.macRule',change)
    const plan = projectDelivery(featureProjects(feature,snapshot).find(t => t.key === input.projectKey)!,snapshot).plan
    const preview = JSON.stringify(plan)
    await assert.rejects(worker.request('feature.launchCrossAgent',{...input,scopePreview:preview,botName:'PM-mac'}))
    reachable = false
    await assert.rejects(worker.request('feature.launchCrossAgent',{...input,scopePreview:preview}))
    assert.equal(sends.length,0)
    reachable = true
    await worker.request('feature.launchCrossAgent',{...input,scopePreview:preview})
    assert.equal(sends.length,1)
    assert.ok(sends[0].includes('Windows API [target]'))
    assert.ok(!sends[0].join(' ').match(/Secret|p-pay|order-sync|fake|body-file/))
    await assert.rejects(worker.request('feature.focusCrossAgent',{featureId:feature.id,projectKey:JSON.stringify([null,'p-pay'])}))
  } finally {setOrcaCliExecutor(null); await worker.deactivate()}
})

test('feature-level location survives restart, covers later projects, isolates shared projects and pins PM',async () => {
  const mirror = {hostId:'win',installationId:'install',updatedAt:1,projects:[{id:'w',name:'Public service'}],workspaces:[],cards:[{
    id:'synced',name:'Readonly',status:'testing',notes:'',workspaceIds:[],branchRefs:[{projectId:'w',branch:'main'}]}]}
  const host = mockHost({storage:{windowsMirrorV1:JSON.stringify(mirror)},results:{
    'project.list':() => ({projects:createFixtureProjects(),truncated:false}),
    'workspace.list':() => ({workspaces:createFixtureWorkspaces(),truncated:false}),
    'agents.list':() => ({agents:[]}), 'statusBar.update':() => ({ok:true})
  }})
  const module = {default:(api:Parameters<typeof main.activateWorker>[0]) => main.activateWorker(api,
    (storage,command,collect) => windowsSync(storage,command,collect,async (_,text) => text), { ORCA_TERMINAL_HANDLE: 'term_fixture' })}
  let worker = await mountWorker(module,{host})
  const sends:string[][] = []
  setOrcaCliExecutor(async args => {
    if (args[1] === 'send') sends.push([...args])
    return JSON.stringify({result:{bots:[{id:'remote',name:'PM-win',server:{on:'win'}}],environments:[{id:'win',name:'win',installationId:'install'}],chats:[]}})
  })
  try {
    const a = (await worker.request('feature.create',{name:'Secret',developmentLocation:'mac'})).feature
    const b = (await worker.request('feature.create',{name:'Private brief',developmentLocation:'windows',workspaceIds:['ws-order-sync']})).feature
    await worker.request('feature.attachWorkspaces',{featureId:a.id,workspaceIds:['ws-order-sync','ws-pay-sync']})
    await worker.deactivate()
    worker = await mountWorker(module,{host})
    const preview = await worker.request('feature.previewContext',{featureId:a.id,includeGit:false,includeConversations:false})
    assert.equal(preview.repoCount,2)
    const cmd = {surface:'bot' as const,agent:'codex',hostId:'win',botName:'PM-win',botId:'remote',userPrompt:'Secret transcript'}
    await assert.rejects(worker.request('feature.launchCrossAgent',{...cmd,featureId:a.id}))
    await assert.rejects(worker.request('feature.launchCrossAgent',{...cmd,featureId:b.id}))
    const mapped = await worker.request('feature.update',{id:b.id,locationMappings:[{host:null,project:'p-order',knownWorkspaces:[],remoteHost:'win',remoteInstallation:'install',remoteProject:'w'}]})
    const delivery = requirementDelivery(mapped.feature,mapped.snapshot)
    assert.ok(delivery.plan)
    assert.equal(sends.length,0)
    await worker.request('feature.launchCrossAgent',{...cmd,featureId:b.id,scopePreview:JSON.stringify(delivery.plan)})
    assert.equal(sends.length,1)
    assert.ok(sends[0].includes('Public service [w]'))
    assert.ok(!sends[0].join(' ').match(/Secret|Private|fake|order-sync|body-file/))
    await worker.request('feature.update',{id:b.id,developmentLocation:'mac'})
    await assert.rejects(worker.request('feature.focusCrossAgent',{featureId:b.id}))
    const cardId = JSON.stringify(['windows','win','synced'])
    await worker.request('feature.update',{id:cardId,developmentLocation:'mac',installation:'install'})
    await assert.rejects(worker.request('feature.update',{id:cardId,name:'Changed',developmentLocation:'windows',installation:'install'}))
    const restored = await worker.request('hub.snapshot',{})
    assert.equal(restored.windows?.localLocations?.synced.developmentLocation,'mac')
    assert.equal(restored.windows?.cards[0].name,'Readonly')
    assert.deepEqual(restored.macRules,[])
  } finally {setOrcaCliExecutor(null);await worker.deactivate()}
})
