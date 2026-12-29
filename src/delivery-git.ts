import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shaPattern, type MergePlan, type MergeResult, type MergeTarget, type ProductionProof } from './delivery'

export type DeliveryGitCommand = (path: string, args: string[]) => Promise<string>
type TempTree = { parent: string; worktree: string; clean(): Promise<void> }
type Git = DeliveryGitCommand

const git: Git = (path, args) => new Promise((resolve, reject) => {
  execFile('git', ['--no-replace-objects', ...args], {
    cwd: path, timeout: 90000, windowsHide: true, maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()))
})

type Location = { path: string; key: string; branch: string; commit: string }
const remoteName = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/

async function localTempTree(): Promise<TempTree> {
  const parent = await mkdtemp(join(tmpdir(), 'orca-feature-delivery-'))
  return {parent, worktree: join(parent, 'merge'), clean: () => rm(parent, {recursive: true, force: true})}
}

export function deliveryGit(run: Git = git, tempTree: () => Promise<TempTree> = localTempTree) {
  async function inspect(path: string, expectedBranch: string) {
    if (!path || !expectedBranch || expectedBranch.startsWith('-')) throw Error('工作区或分支无效')
    const branch = await run(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    const commit = await run(path, ['rev-parse', '--verify', 'HEAD'])
    const dirty = await run(path, ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all'])
    const summary = await run(path, ['show', '-s', '--format=%s', commit])
    return {branch, commit, dirty: !!dirty, summary}
  }

  async function containment(location: Location, target: MergeTarget) {
    try {
      const {url} = await route(location)
      const targetCommit = await fetchTip(location, url, target)
      return await contains(location.path, location.commit, targetCommit) ? 'merged' as const : 'unmerged' as const
    } catch { return 'unknown' as const }
  }

  async function verifiedHead(location: Location, clean: boolean) {
    if (!shaPattern.test(location.commit) || !location.branch || location.branch.startsWith('-')) return false
    const cwd = location.path
    const branch = await run(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (branch !== location.branch || await run(cwd, ['rev-parse', '--verify', 'HEAD']) !== location.commit) return false
    if (!clean) return true
    return !(await run(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all']))
  }

  async function route(location: Location) {
    // Use the feature branch's configured upstream remote, or the only configured remote.
    const remotes = (await run(location.path, ['remote'])).split(/\r?\n/).filter(Boolean)
    const upstream = await run(location.path, ['config', '--get', `branch.${location.branch}.remote`]).catch(() => '')
    const remote = upstream || (remotes.length === 1 ? remotes[0] : '')
    if (!remoteName.test(remote) || !remotes.includes(remote)) throw Error('无法唯一核实 Git 远端')
    const [fetch, push] = await Promise.all([
      run(location.path, ['remote', 'get-url', '--all', remote]),
      run(location.path, ['remote', 'get-url', '--push', '--all', remote])
    ])
    if (!fetch || fetch.includes('\n') || fetch !== push || fetch.startsWith('-')) throw Error('拉取与推送远端不一致')
    return { remote, url: fetch }
  }

  function ref(target: MergeTarget) {
    if (target !== 'master' && target !== 'release') throw Error('不支持的目标分支')
    return `refs/heads/${target}`
  }

  async function tip(path: string, url: string, target: MergeTarget) {
    const expected = ref(target)
    const result = await run(path, ['ls-remote', '--refs', '--exit-code', '--', url, expected])
    const [commit, name] = result.split('\t')
    if (!shaPattern.test(commit) || name !== expected) throw Error('无法核实远端目标分支')
    return commit
  }

  async function fetchTip(location: Location, url: string, target: MergeTarget) {
    const commit = await tip(location.path, url, target)
    await run(location.path, ['fetch', '--no-write-fetch-head', '--no-tags', '--no-prune', '--no-recurse-submodules', '--refmap=', '--', url, ref(target)])
    if (await tip(location.path, url, target) !== commit) throw Error('远端分支在核对期间变化，请重试')
    await run(location.path, ['cat-file', '-e', commit + '^{commit}'])
    return commit
  }

  async function contains(path: string, commit: string, target: string) {
    try { await run(path, ['merge-base', '--is-ancestor', commit, target]); return true } catch { return false }
  }

  async function preview(location: Location, target: MergeTarget): Promise<MergePlan> {
    if (!await verifiedHead(location, true)) throw Error('工作树有未提交改动、分支已换或验收提交已变化')
    const { remote, url } = await route(location)
    const targetCommit = await fetchTip(location, url, target)
    if (!await contains(location.path, location.commit, targetCommit)) {
      try { await run(location.path, ['merge-tree', '--write-tree', targetCommit, location.commit]) }
      catch { throw Error('预演未通过：存在合并冲突或 Git 无法验证合并') }
    }
    return { key: location.key, commit: location.commit, targetCommit, remote, url }
  }

  async function merge(location: Location, target: MergeTarget, plan: MergePlan, current: () => Promise<boolean>): Promise<MergeResult> {
    const result = (state: MergeResult['state'], detail: string): MergeResult => ({ key: location.key, state, detail })
    let temporary: TempTree | undefined
    try {
      const fresh = await preview(location, target)
      if (fresh.targetCommit !== plan.targetCommit || fresh.commit !== plan.commit || fresh.remote !== plan.remote ||
          fresh.url !== plan.url || fresh.key !== plan.key || !await current()) return result('blocked', '范围或远端已变更，请重新预演')
      if (await contains(location.path, plan.commit, plan.targetCommit)) return result('already', '目标已包含验收提交')
      temporary = await tempTree()
      const {worktree} = temporary
      await run(location.path, ['worktree', 'add', '--detach', worktree, plan.targetCommit])
      await run(worktree, ['-c', 'rerere.enabled=false', 'merge', '--no-edit', '--no-ff', plan.commit])
      const [merged, first, second] = (await run(worktree, ['show', '-s', '--format=%H %P', 'HEAD'])).split(' ')
      if (!shaPattern.test(merged) || first !== plan.targetCommit || second !== plan.commit ||
          !await verifiedHead(location, true) || !await current() ||
          await tip(location.path, plan.url, target) !== plan.targetCommit) return result('blocked', '写入前核对失败，未推送')
      // The verified first parent guarantees a fast-forward from the leased tip.
      // The explicit lease also catches a concurrent remote rollback after ls-remote.
      try {
        await run(worktree, ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no',
          `--force-with-lease=${ref(target)}:${plan.targetCommit}`, '--', plan.url, `${merged}:${ref(target)}`])
      } catch {
        if (await tip(location.path, plan.url, target).catch(() => '') !== merged) return result('blocked', '推送失败或结果未确认；重试前会重新核对远端')
      }
      return result('merged', '已推送 ' + target)
    } catch {
      return result('blocked', '合入未完成，请核对远端、冲突或 Git 提交检查后重新预演')
    } finally {
      if (temporary) {
        await run(location.path, ['worktree', 'remove', '--force', temporary.worktree]).catch(() => undefined)
        await temporary.clean().catch(() => undefined)
      }
    }
  }

  async function production(location: Location): Promise<ProductionProof | null> {
    const { url } = await route(location)
    const targetCommit = await fetchTip(location, url, 'master')
    return await contains(location.path, location.commit, targetCommit)
      ? {key: location.key, commit: location.commit, targetCommit, checkedAt: Date.now()} : null
  }

  return { verifiedHead, inspect, containment, preview, merge, production }
}
