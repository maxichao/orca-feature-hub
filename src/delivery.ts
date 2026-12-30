export type DeliveryProject = {
  key: string
  name: string
  projectId: string
  workspaceId: string
  branch: string
  machine: 'mac' | 'windows'
  hostId?: string
  installationId?: string
  task: string
  acceptance: string
  revision: number
}

export type DeliveryMessage = {
  token: string
  bot: string
  hostId?: string
  installationId?: string
  startedAt: number
  state: 'queued' | 'pending' | 'sent' | 'rejected'
  chatId?: string
  requestId?: string
  settled?: boolean
}

export type Evidence = { commit: string; summary: string; count: number; checkedAt: number }
export type MergeTarget = 'release' | 'master'
export type MergePlan = { key: string; commit: string; targetCommit: string; remote: string; url: string }
export type MergeResult = { key: string; state: 'merged' | 'already' | 'blocked'; detail: string }
export type ProductionProof = { key: string; commit: string; targetCommit: string; checkedAt: number }

export type DeliveryCard = {
  version: number
  projects: DeliveryProject[]
  autoRelease: boolean
  autoArchive: boolean
  dispatch: Record<string, DeliveryMessage>
  evidence: Record<string, Evidence>
  integration?: DeliveryMessage
  proposal?: DeliveryMessage
  integrationPassed?: string
  integrationEvidence?: { at: number; projects: {key: string; summary: string}[] }
  accepted?: { fingerprint: string; at: number }
  results?: { target: MergeTarget; fingerprint: string; rows: MergeResult[] }
  snapshot?: { at: number; version: number; projects: DeliveryProject[]; evidence: Record<string, Evidence>; integration: DeliveryMessage; integrationEvidence: NonNullable<DeliveryCard['integrationEvidence']>; acceptedAt: number; proof: ProductionProof[] }
  /** Read-only archive of a legacy feature whose existing commits are already on every remote master. */
  legacySnapshot?: { at: number; projects: DeliveryCandidate[]; proof: ProductionProof[] }
  archivePending?: boolean
  /** Read-only adoption of an already reviewed feature branch. No dispatch or test evidence is fabricated. */
  takeover?: { fingerprint: string; at: number; commits: [string, string][] | Record<string, string> }
}

export type DeliveryDraft = Pick<DeliveryProject, 'key' | 'task' | 'acceptance'>
export type DeliveryCandidate = Omit<DeliveryProject, 'task' | 'acceptance' | 'revision'>
export type DeliveryView = {
  card?: DeliveryCard
  candidates: DeliveryCandidate[]
  takeover?: DeliveryTakeoverScan[]
  problem?: string
  suggestion?: DeliveryDraft[]
  plan?: { token: string; target: MergeTarget; rows: MergePlan[]; expires: number }
  production?: ProductionProof[]
}

export type DeliveryTakeoverRow = DeliveryDraft & { commit: string }
export type RemoteContainment = 'merged' | 'unmerged' | 'unknown'
export type DeliveryTakeoverScan = { key: string; commit?: string; targetCommit?: string; summary?: string; state: 'ready' | 'dirty' | 'drift' | 'unknown'; detail: string; release: RemoteContainment; master: RemoteContainment }

export type DeliveryAction = { id: string } & (
  | { action: 'view' | 'refresh' | 'suggest' | 'dispatch' | 'integrate' | 'openIntegration' | 'accept' | 'archive' | 'archiveLegacy' | 'reopen' | 'scan' }
  | { action: 'takeover'; confirmation: string; rows?: DeliveryTakeoverRow[]; expectedCommits?: [string, string][] }
  | { action: 'scope'; expected: number; rows: DeliveryDraft[] }
  | { action: 'recheck'; key: string }
  | { action: 'policy'; autoRelease: boolean; autoArchive: boolean }
  | { action: 'preview'; target: MergeTarget }
  | { action: 'merge'; token: string; confirmation: string }
)

export const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
export const evidenceLifetime = 7 * 24 * 60 * 60 * 1000
export function dispatchKey(project: Pick<DeliveryProject, 'key' | 'revision'>) {
  return JSON.stringify([project.key, project.revision])
}

export function updateScope(current: DeliveryCard | undefined, expected: number, rows: DeliveryDraft[], candidates: DeliveryCandidate[]): DeliveryCard {
  if ((current?.version ?? 0) !== expected || current?.snapshot) throw Error('范围已变化，请刷新后重新确认')
  if (!Array.isArray(rows) || !rows.length || rows.length > 32) throw Error('请选择 1 至 32 个仓库')
  const next = expected + 1
  const used = new Set<string>()
  const projects = rows.map(row => {
    const project = candidates.find(x => x.key === row?.key)
    const task = bounded(row?.task, 1200)
    const acceptance = bounded(row?.acceptance, 1200)
    if (!project || !task || !acceptance || used.has(project.projectId)) throw Error('每仓选择唯一已绑定工作区，并填写分工和验收标准')
    used.add(project.projectId)
    const old = current?.projects.find(x => x.key === row.key)
    const previous = current?.projects.find(x => x.projectId === project.projectId)
    const outstanding = previous && current?.dispatch[dispatchKey(previous)]
    if (previous && (previous.key !== project.key || previous.task !== task || previous.acceptance !== acceptance) &&
        outstanding && !outstanding.settled && ['pending','sent'].includes(outstanding.state)) {
      throw Error('该仓已有未完结或待核对的派工，先刷新交付进度再改范围')
    }
    return { ...project, task, acceptance, revision: old?.task === task && old.acceptance === acceptance ? old.revision : next }
  }).sort((a, b) => a.key.localeCompare(b.key))
  if (current && JSON.stringify(current.projects) === JSON.stringify(projects)) return current
  return {
    version: next, projects, autoRelease: false, autoArchive: current?.autoArchive ?? true,
    dispatch: {...current?.dispatch},
    evidence: {...current?.evidence}
  }
}

function bounded(value: unknown, max: number) {
  return typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : ''
}

export function missingDispatch(card: DeliveryCard) {
  return card.projects.filter(project => {
    const state = card.dispatch[dispatchKey(project)]?.state
    return !state || state === 'rejected' || state === 'queued'
  })
}

export function evidenceFingerprint(card: DeliveryCard, now: number) {
  if (!card.projects.length) return ''
  const rows = card.projects.map(p => {
    const key = dispatchKey(p)
    const message = card.dispatch[key]
    const e = card.evidence[key]
    return message?.state === 'sent' && e && shaPattern.test(e.commit) && e.count > 0 &&
      e.checkedAt >= message.startedAt && e.checkedAt <= now && now - e.checkedAt <= evidenceLifetime
      ? [key, message.token, e.commit, e.summary, e.count] : null
  })
  return rows.every(Boolean) ? JSON.stringify([card.version, ...rows]) : ''
}

export function acceptedFingerprint(card: DeliveryCard, now: number) {
  const evidence = evidenceFingerprint(card, now)
  if (evidence && card.integrationPassed === evidence && card.accepted?.fingerprint === evidence) return evidence
  return card.takeover && card.takeover.at <= now && card.takeover.fingerprint === takeoverFingerprint(takeoverCommits(card))
    ? card.takeover.fingerprint : ''
}

export function takeoverCommits(card: DeliveryCard): [string, string][] {
  const commits = card.takeover?.commits
  return Array.isArray(commits) ? commits : Object.entries(commits ?? {})
}

export function takeoverFingerprint(commits: [string, string][]) {
  return 'takeover:' + JSON.stringify([...commits].sort())
}

type RecordValue = Record<string, unknown>
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value)

export function containsDeliveryRequest(raw: unknown, chat: string, token: string) {
  return record(raw) && raw.orcaSessionId === chat && raw.kind === 'chat' && Array.isArray(raw.entries) &&
    raw.entries.some(entry => record(entry) && entry.kind === 'message' && entry.role === 'user' &&
      typeof entry.text === 'string' && entry.text.split(/\r?\n/).includes('FH-DELIVERY ' + token))
}

// A report is only accepted from the final assistant turn of the exact dedicated chat.
export function readReport(raw: unknown, chat: string, token: string): { data: RecordValue; at: number } | null {
  if (!record(raw) || raw.orcaSessionId !== chat || raw.kind !== 'chat' || raw.state !== 'done' || !Array.isArray(raw.entries)) return null
  const entries = [...raw.entries].reverse()
  const lastUser = entries.findIndex(e => record(e) && e.kind === 'message' && e.role === 'user')
  const user = entries[lastUser]
  if (!record(user) || typeof user.text !== 'string' || !user.text.split(/\r?\n/).includes('FH-DELIVERY ' + token)) return null
  const reply = entries.slice(0, lastUser).find(e => record(e) && e.kind === 'message' && e.role === 'assistant')
  if (!record(reply) || typeof reply.text !== 'string' || reply.text.length > 24000) return null
  const matches = [...reply.text.matchAll(/(?:^|\n)```fh-delivery\r?\n([^]*?)\r?\n```(?=\r?$|\r?\n)/g)]
  if (matches.length !== 1) return null
  try {
    const data: unknown = JSON.parse(matches[0][1])
    if (!record(data) || data.token !== token) return null
    const time = reply.timestamp ?? reply.at ?? data.finishedAt
    const at = typeof time === 'string' && !/^\d+$/.test(time) ? Date.parse(time) : Number(time)
    return Number.isSafeInteger(at) ? { data, at } : null
  } catch { return null }
}

export function testEvidence(report: { data: RecordValue; at: number }, project: DeliveryProject): Evidence | null {
  const { data, at } = report
  const summary = bounded(data.summary, 2000)
  if (data.kind !== 'self-test' || data.key !== project.key || data.branch !== project.branch || data.result !== 'passed' ||
    typeof data.commit !== 'string' || !shaPattern.test(data.commit) || !summary || typeof data.total !== 'number' ||
    !Number.isSafeInteger(data.total) || data.total < 1 || data.passed !== data.total) return null
  return { commit: data.commit, summary, count: data.total, checkedAt: at }
}

export function validIntegration(report: { data: RecordValue; at: number }, card: DeliveryCard) {
  const { data } = report
  if (data.kind !== 'integration' || data.result !== 'passed' || data.version !== card.version || !Array.isArray(data.projects) ||
    data.projects.length !== card.projects.length) return null
  const projects: unknown[] = data.projects
  const verified = card.projects.map(p => projects.filter((row): row is RecordValue => record(row) && row.key === p.key && row.result === 'passed' &&
    row.commit === card.evidence[dispatchKey(p)]?.commit && !!bounded(row.summary, 2000)))
  return verified.every(rows => rows.length === 1) ? {at: report.at, projects: verified.map(([row]) => ({key: String(row.key), summary: String(row.summary)}))} : null
}

export function parseSuggestion(report: { data: RecordValue; at: number }, candidates: DeliveryCandidate[]): DeliveryDraft[] | undefined {
  if (report.data.kind !== 'scope' || !Array.isArray(report.data.projects)) return
  const items: unknown[] = report.data.projects
  if (!items.length || items.length > candidates.length) return
  const rows = items.flatMap(row => record(row) && typeof row.key === 'string' && candidates.some(p => p.key === row.key) &&
    bounded(row.task, 1200) && bounded(row.acceptance, 1200) ? [{key: row.key, task: String(row.task), acceptance: String(row.acceptance)}] : [])
  return rows.length === items.length && new Set(rows.map(r => r.key)).size === rows.length ? rows : undefined
}
