// The Windows catalog is read-only. Its identifiers never enter the Mac workspace/Git APIs.
import { mirrorCipher } from './windows-cache'
import { execFile } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { StorageApi } from 'orca/host'

const run = promisify(execFile)
export type WindowsSource = { environmentId: string; installationId: string; sshAlias: string }

export function loadWindowsSource(path = join(homedir(), '.config', 'orca-feature-hub', 'windows-sync.json')): WindowsSource | null {
  if (process.platform !== 'darwin') return null
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) return null
    const source = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof source?.environmentId !== 'string' || !source.environmentId ||
      typeof source.installationId !== 'string' || !source.installationId ||
      typeof source.sshAlias !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(source.sshAlias)) return null
    return {environmentId: source.environmentId, installationId: source.installationId, sshAlias: source.sshAlias}
  } catch { return null }
}
const key = 'windowsMirrorV1'
type Row = Record<string, any>
import type { WindowsMirror } from './windows-model'
type Command = (args: string[], timeout: number) => Promise<Row>
const required = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) throw Error('Windows 数据字段不完整')
  return value
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.some(x => !x || typeof x !== 'object')) throw Error('Windows 数据不完整')
  return value
}
function unique<T extends {id: string}>(items: T[]): T[] {
  if (new Set(items.map(x => x.id)).size !== items.length) throw Error('Windows 身份重复')
  return items
}

const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$file = Join-Path $env:APPDATA 'Orca/plugins-data/local.feature-hub/storage.json'
$state = (Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json).featureHubState
if ($state.version -ne 1 -or $state.features -isnot [array]) { throw 'schema' }
$cards = @(foreach ($f in $state.features) {
  [ordered]@{id=$f.id;name=$f.name;status=$f.status;notes=$f.notes;workspaceIds=$f.workspaceIds;branchRefs=@($f.branchRefs | Select-Object projectId,branch);workspacePins=@($f.workspacePins | Where-Object { $_ -and $f.workspaceIds -contains $_.workspaceId } | Select-Object workspaceId,projectId,branch)}
})
ConvertTo-Json -InputObject $cards -Depth 5 -Compress
`
async function readCards(endpoints: Row[], alias: string) {
  const options = { timeout: 12000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' as const }
  const ssh = ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
    '-o','UseKeychain=yes','-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','ConnectTimeout=5']
  const config = await run('/usr/bin/ssh', [...ssh, '-G', alias], options)
  const host = /^hostname (.+)$/m.exec(config.stdout)?.[1]?.trim().toLowerCase()
  if (!host || !endpoints.some(e => { try { return new URL(e.endpoint).hostname.toLowerCase() === host } catch { return false } })) throw Error('SSH 与配对主机不一致')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const output = await run('/usr/bin/ssh', [...ssh, alias, 'powershell -NoProfile -NonInteractive -EncodedCommand ' + encoded], options)
  return JSON.parse(output.stdout.replace(/^\uFEFF/, ''))
}

export async function collectWindows(command: Command, source: WindowsSource, previous?: WindowsMirror, cardsReader = readCards): Promise<WindowsMirror> {
  const envs = rows((await command(['environment','list'], 5000)).environments)
    .filter(e => e.id === source.environmentId && e.hostPlatform === 'win32')
  if (envs.length !== 1) throw Error('Windows 配对身份不可用')
  const env = envs[0], hostId = required(env.id), installationId = required(env.installationId)
  if (installationId !== source.installationId) throw Error('Windows 安装身份已变化')
  if (previous && (previous.hostId !== hostId || previous.installationId !== installationId)) throw Error('Windows 配对身份已变化')
  const route = ['--environment', hostId]
  const results = await Promise.allSettled([
    command(['repo','list',...route], 12000), command(['worktree','ps','--limit','10000',...route], 12000),
    command(['worktree','list','--limit','10000',...route], 12000), cardsReader(rows(env.endpoints), source.sshAlias)
  ])
  const [repo, ps, list, cardData] = results.map(r => r.status === 'fulfilled' ? r.value : undefined)
  const now = Date.now()
  const next: WindowsMirror = previous ? {...previous} : {
    hostId, installationId, updatedAt: 0, projects: [], workspaces: [], cards: []
  }
  const failed: string[] = []
  if (ps && ps.installationId !== installationId) throw Error('Windows 主机身份已变化')
  try {
    if (!repo || !ps || !list || [repo, ps, list].some(r => r.truncated || r.hostScope?.omittedHostIds?.length)) throw Error()
    const projects = unique(rows(repo.repos).map(r => ({ id: required(r.id), name: required(r.displayName) })))
    const identities = new Map(rows(list.worktrees).map(r => [required(r.id), 'identity:' + required(r.identity?.key)]))
    const workspaces = unique(rows(ps.worktrees).map(r => ({
      id: r.workspaceKind === 'git' ? required(identities.get(r.worktreeId)) : required(r.worktreeId),
      name: required(r.displayName || r.repo), projectId: required(r.repoId), branch: String(r.branch || '')
    })))
    Object.assign(next, {projects, workspaces, inventoryAt: now})
  } catch { failed.push('项目与工作区清单') }
  try {
    const cards = unique(rows(cardData).map(r => {
      if (!['in-progress','testing','merging','archived'].includes(r.status) || !Array.isArray(r.workspaceIds) || typeof r.notes !== 'string') throw Error('需求字段不完整')
      return { id: required(r.id), name: required(r.name), status: r.status, notes: r.notes,
        workspaceIds: r.workspaceIds.map(required), branchRefs: rows(r.branchRefs).map(b => ({projectId: required(b.projectId), branch: required(b.branch)})),
        ...(Array.isArray(r.workspacePins) && r.workspacePins.length ? {workspacePins:rows(r.workspacePins).map(p => ({
          workspaceId:required(p.workspaceId),projectId:required(p.projectId),branch:required(p.branch)
        }))} : {}) }
    }))
    Object.assign(next, {cards, cardsAt: now})
  } catch { failed.push('SSH 需求卡') }
  if (failed.length === 2) throw Error('读取失败：' + failed.join('、'))
  next.updatedAt = now
  if (failed.length) next.warning = '读取失败：' + failed.join('、')
  else delete next.warning
  return next
}

export function windowsSync(storage: Pick<StorageApi,'get'|'set'>, command: Command, collect: (command: Command, previous?: WindowsMirror) => Promise<WindowsMirror>, cipher = mirrorCipher) {
  let pending: Promise<void> | undefined
  let mirror: WindowsMirror | undefined
  let error = ''
  let locked = false
  async function restore() {
    const raw = await storage.get(key)
    if (!raw) return
    if (typeof raw !== 'string') throw Error('缓存格式异常')
    mirror = JSON.parse(await cipher('open',raw))
  }
  const ready = restore().catch(() => { locked = true; error = '无法解锁已有缓存' })
  async function refresh() {
    await ready
    if (!pending) pending = (async () => {
      try {
        if (locked) { await restore(); locked = false }
        const next = await collect(command, mirror)
        await storage.set(key, await cipher('seal', JSON.stringify(next)))
        mirror = next
        error = next.warning || ''
      } catch (e) { error = e instanceof Error && /^(读取失败|清单不完整|需求字段|同步缓存|Windows)/.test(e.message) ? e.message : '同步失败，请检查配对连接与 SSH' }
    })().finally(() => { pending = undefined })
    return pending
  }
  return { ready, refresh, get mirror() { return mirror }, get error() { return error } }
}
