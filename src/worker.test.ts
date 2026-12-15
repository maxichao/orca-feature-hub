// Unit and integration tests for worker handlers, local branch scanning, safe checkout,
// unified auto-grouping, store backward compatibility, focus mode, and batch creation.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, hostError, mockHost, mountWorker, test } from 'orca/testing'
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
    assert.equal(loaded.features[0].mrLinks.length, 1)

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

  test('batch cross-repo worktree creation handles partial failures and attaches succeeded workspaces', async () => {
    const projects = createFixtureProjects()
    const workspaces = createFixtureWorkspaces()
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

    const worker = await mountWorker(main, { host })

    const batchRes = await worker.request('feature.batchCreateWorktrees', {
      featureName: '跨仓大促需求',
      branchName: 'feature/promo-2026',
      baseBranch: 'release',
      projectIds: ['p-order', 'p-pay', 'p-web']
    })

    assert.equal(batchRes.feature.name, '跨仓大促需求')
    assert.equal(batchRes.results.length, 3)
    assert.equal(batchRes.results[0].ok, true)
    assert.equal(batchRes.results[0].workspaceId, 'ws-new-p-order')
    assert.equal(batchRes.results[1].ok, false)
    assert.match(batchRes.results[1].error ?? '', /branch already exists/)
    assert.equal(batchRes.results[2].ok, true)
    assert.equal(batchRes.results[2].workspaceId, 'ws-new-p-web')

    assert.deepEqual(batchRes.feature.workspaceIds, ['ws-new-p-order', 'ws-new-p-web'])
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('forwards workspace.open & agent.launch and reacts to workspace/agent events', async () => {
    const projects = createFixtureProjects()
    const workspaces = createFixtureWorkspaces()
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
        'workspace.open': () => ({ opened: true }),
        'agent.launch': () => ({ terminalId: 'term-99' })
      }
    })

    const worker = await mountWorker(main, { host })

    assert.deepEqual(await worker.request('workspace.open', { workspaceId: 'ws-order-sync' }), {
      opened: true
    })
    assert.deepEqual(
      await worker.request('agent.launch', {
        workspaceId: 'ws-order-sync',
        agent: 'antigravity',
        prompt: '检查订单接口'
      }),
      { terminalId: 'term-99' }
    )
    assert.deepEqual(host.callsOf('agent.launch'), [
      { workspaceId: 'ws-order-sync', agent: 'antigravity', prompt: '检查订单接口' }
    ])

    // Agent status event triggers hub.updated push
    const postsBefore = worker.posts.length
    await worker.emit('agent.status.changed', {
      workspaceId: 'ws-order-sync',
      workspaceListId: 'ws-order-sync',
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.ok(worker.posts.length > postsBefore)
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
  })
})
