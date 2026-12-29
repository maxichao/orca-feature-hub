import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { deliveryGit } from './delivery-git'
import { windowsDeliveryRequest } from './delivery-windows'

function git(path: string, ...args: string[]) {
  return execFileSync('git', args, {cwd: path, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim()
}

test('Windows paired Git adapter executes encoded arguments and confines cleanup to its own scratch directory',
  {skip: process.platform !== 'win32'}, () => {
    const run = (input: Parameters<typeof windowsDeliveryRequest>[0]) => execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', windowsDeliveryRequest(input)],
      {windowsHide: true, encoding: 'utf8', stdio: ['ignore','pipe','pipe']}).trim()
    const location = run({op: 'temp'})
    try {
      git(location, 'init')
      const expected = 'argument with spaces and \\"quotes" and a trailing slash\\'
      run({op: 'git', path: location, args: ['config', '--local', 'featurehub.quotation', expected]})
      assert.equal(run({op: 'git', path: location, args: ['config', '--get', 'featurehub.quotation']}), expected)
      assert.throws(() => run({op: 'cleanup', path: join(location, 'not-owned')}))
    } finally { run({op: 'cleanup', path: location}) }
})

test('real Git previews conflicts without branch writes, verifies exact commits, retries and keeps production separate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'feature hub delivery test '))
  try {
    git(root, 'init', '--bare', 'remote.git')
    git(root, 'init', '-b', 'main', 'local')
    const path = join(root, 'local')
    const remote = join(root, 'remote.git')
    git(path, 'config', '--local', 'user.name', 'Isolated Test')
    git(path, 'config', '--local', 'user.email', 'test@example.invalid')
    git(path, 'config', '--local', 'commit.gpgsign', 'false')
    git(path, 'remote', 'add', 'origin', remote)
    await writeFile(join(path, 'code.txt'), 'base\n')
    git(path, 'add', 'code.txt')
    git(path, 'commit', '-m', 'base')
    const base = git(path, 'rev-parse', 'HEAD')
    git(path, 'push', 'origin', 'HEAD:refs/heads/release', 'HEAD:refs/heads/master')
    git(path, 'checkout', '-b', 'feature/example')
    await writeFile(join(path, 'code.txt'), 'feature\n')
    git(path, 'commit', '-am', 'feature')
    const commit = git(path, 'rev-parse', 'HEAD')
    const location = {path, key: 'project', branch: 'feature/example', commit}
    const engine = deliveryGit()
    const plan = await engine.preview(location, 'release')
    assert.equal(plan.targetCommit, base)
    assert.equal(git(remote, 'rev-parse', 'refs/heads/release'), base)
    assert.equal(await engine.production(location), null)

    git(path, 'checkout', '-b', 'diverge', base)
    await writeFile(join(path, 'code.txt'), 'other\n')
    git(path, 'commit', '-am', 'concurrent conflicting change')
    git(path, 'push', 'origin', 'HEAD:refs/heads/release')
    const conflict = git(remote, 'rev-parse', 'refs/heads/release')
    git(path, 'checkout', 'feature/example')
    await assert.rejects(engine.preview(location, 'release'), /冲突/)
    assert.equal((await engine.merge(location, 'release', plan, async () => true)).state, 'blocked')
    assert.equal(git(remote, 'rev-parse', 'refs/heads/release'), conflict)

    // Change the isolated environment to resolve the conflict and retry without reusing a stale preview.
    git(path, 'push', '--force-with-lease=refs/heads/release:' + conflict, 'origin', `${base}:refs/heads/release`)
    await writeFile(join(path, 'untracked.txt'), 'dirty\n')
    await assert.rejects(engine.preview(location, 'release'), /未提交/)
    await rm(join(path, 'untracked.txt'))
    const retry = await engine.preview(location, 'release')
    assert.equal((await engine.merge(location, 'release', retry, async () => false)).state, 'blocked')
    assert.equal((await engine.merge(location, 'release', retry, async () => true)).state, 'merged')
    git(remote, 'merge-base', '--is-ancestor', commit, 'refs/heads/release')
    const current = await engine.preview(location, 'release')
    assert.equal((await engine.merge(location, 'release', current, async () => true)).state, 'already')
    assert.equal(git(remote, 'rev-parse', 'refs/heads/master'), base)
    assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), 'feature/example')
    assert.equal(git(path, 'worktree', 'list', '--porcelain').split('worktree ').length, 2)
    assert.equal((await engine.merge(location, 'master', await engine.preview(location, 'master'), async () => true)).state, 'merged')
    assert.equal((await engine.production(location))?.commit, commit)
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('isolated two-repository legacy scan reports release/master containment and blocks unreadable remotes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'feature hub delivery scan '))
  const engine = deliveryGit()
  const repos: {path: string; remote: string; commit: string; key: string}[] = []
  try {
    for (const key of ['payments', 'orders']) {
      const remote = join(root, key + '.git')
      const path = join(root, key)
      git(root, 'init', '--bare', remote)
      git(root, 'init', '-b', 'main', path)
      git(path, 'config', '--local', 'user.name', 'Isolated Scan')
      git(path, 'config', '--local', 'user.email', 'scan@example.invalid')
      git(path, 'config', '--local', 'commit.gpgsign', 'false')
      git(path, 'remote', 'add', 'origin', remote)
      await writeFile(join(path, 'README.md'), key + ' base\n')
      git(path, 'add', 'README.md')
      git(path, 'commit', '-m', key + ' base')
      const base = git(path, 'rev-parse', 'HEAD')
      git(path, 'push', 'origin', `HEAD:refs/heads/release`, `HEAD:refs/heads/master`)
      git(path, 'checkout', '-b', 'feature/legacy-scan')
      await writeFile(join(path, 'README.md'), key + ' feature\n')
      git(path, 'commit', '-am', key + ' approved delivery')
      const commit = git(path, 'rev-parse', 'HEAD')
      if (key === 'payments') git(path, 'push', 'origin', `HEAD:refs/heads/master`)
      repos.push({path, remote, commit, key})
      const inspected = await engine.inspect(path, 'feature/legacy-scan')
      assert.equal(inspected.commit, commit)
      assert.equal(inspected.branch, 'feature/legacy-scan')
      assert.equal(inspected.dirty, false)
      assert.equal(await engine.containment({path, key, branch: 'feature/legacy-scan', commit}, 'release'), 'unmerged')
      assert.equal(await engine.containment({path, key, branch: 'feature/legacy-scan', commit}, 'master'), key === 'payments' ? 'merged' : 'unmerged')
      assert.equal((await engine.production({path, key, branch: 'feature/legacy-scan', commit}))?.commit,
        key === 'payments' ? commit : undefined)
      assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), 'feature/legacy-scan')
      assert.equal(git(remote, 'rev-parse', 'refs/heads/release'), base)
    }
    const broken = repos[0]
    git(broken.path, 'remote', 'set-url', 'origin', join(root, 'missing.git'))
    assert.equal(await engine.containment({path: broken.path, key: broken.key, branch: 'feature/legacy-scan', commit: broken.commit}, 'master'), 'unknown')
    await assert.rejects(engine.production({path: broken.path, key: broken.key, branch: 'feature/legacy-scan', commit: broken.commit}))
  } finally { await rm(root, {recursive: true, force: true}) }
})
