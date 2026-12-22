import { mirrorFeatures, remoteBody, selectedLines, type RemoteSelection } from './windows-model'
// Components sidebar panel for 跨项目需求管家 (local.feature-hub).
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Code,
  EmptyState,
  Heading,
  IconButton,
  Input,
  plugin,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  shell,
  Skeleton,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  update,
  type CheckboxProps,
  type PanelContext,
  type Tone
} from 'orca'
import { jsx } from 'orca/jsx-runtime'
import type {
  AgentState,
  AgentSurface,
  BotInfo,
  AutoGroupCandidate,
  BatchCreateRepoResult,
  DashboardSnapshot,
  FeatureBranchRef,
  FeatureContextPreview,
  FeatureGroup,
  FeatureStatus,
  LocalBranchSnapshot,
  ProjectSnapshot,
  WorkspaceSnapshot
} from './protocol'

type CardInlineView =
  | { kind: 'edit-feature'; featureId: string }
  | { kind: 'batch-create'; featureId: string }
  | { kind: 'attach-workspace'; featureId: string }
  | {
      kind: 'launch-agent'
      featureId: string
      workspaceId: string
      projectName: string
      branch: string
    }
  | { kind: 'add-mr'; featureId: string }

type GlobalActiveView = { kind: 'none' } | { kind: 'auto-group' } | { kind: 'create-feature' }

type ActiveView = GlobalActiveView | CardInlineView

type FeedbackState = {
  tone: Tone
  title: string
  details?: string[]
} | null

const STATUS_OPTIONS: readonly { value: FeatureStatus; label: string }[] = [
  { value: 'in-progress', label: '进行中' },
  { value: 'testing', label: '测试中' },
  { value: 'merging', label: '待合并' },
  { value: 'archived', label: '已归档' }
]

const ACTIVE_STATUS_OPTIONS: readonly { value: FeatureStatus; label: string }[] = [
  { value: 'in-progress', label: '进行中' },
  { value: 'testing', label: '测试中' },
  { value: 'merging', label: '待合并' }
]

const AGENT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'antigravity', label: 'Antigravity' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'cursor', label: 'Cursor' }
]

const SURFACE_OPTIONS: readonly { value: AgentSurface; label: string }[] = [
  { value: 'chat', label: '聊天 (Chat)' },
  { value: 'terminal', label: 'CLI (终端)' }
]

const MAX_VISIBLE_PROJECTS = 15

// --- Keyed Atoms (survive hot reload) ---
const snapshotAtom = atom<DashboardSnapshot | null>('hub.snapshot', null)
const loadingAtom = atom<boolean>('hub.loading', true)
const busyAtom = atom<boolean>('hub.busy', false)
const searchAtom = atom<string>('hub.search', '')
const tabAtom = atom<'active' | 'archived'>('hub.tab', 'active', { persist: 'plugin' })
const activeViewAtom = atom<ActiveView>('hub.activeView', { kind: 'none' }, { persist: 'plugin' })
const feedbackAtom = atom<FeedbackState>('hub.feedback', null)
const removalAtom = atom<{ token: string; targets: string[]; deleteBranches?: boolean } | null>('hub.removal', null)
const confirmDeleteAtom = atom<string | null>('hub.confirmDelete', null)

// Form atoms
const formNameAtom = atom<string>('form.name', '')
const formStatusAtom = atom<FeatureStatus>('form.status', 'in-progress')
const formWindowsRefs = atom<RemoteSelection[]>('form.windowsRefs', [])
const windowsSearch = atom('form.windowsSearch', '')
const formNotesAtom = atom<string>('form.notes', '')
const formWithBatchAtom = atom<boolean>('form.withBatch', false)
const formBranchAtom = atom<string>('form.branch', '')
const formBaseBranchAtom = atom<string>('form.baseBranch', '')
const formProjectSearchAtom = atom<string>('form.projectSearch', '')
const formSelectedProjectsAtom = atom<string[]>('form.selectedProjects', [])
const formShowAllProjectsAtom = atom<boolean>('form.showAllProjects', false)

const formAttachSearchAtom = atom<string>('form.attachSearch', '')
const formSelectedWorkspacesAtom = atom<string[]>('form.selectedWorkspaces', [])
const formSelectedBranchRefsAtom = atom<string[]>('form.selectedBranchRefs', [])

const formAgentAtom = atom<string>('form.agent', 'antigravity', { persist: 'plugin' })
let botRequestSeq = 0
const botsAtom = atom<BotInfo[] | null>('cross.bots', null)
const botNameAtom = atom('cross.botName', '')
const formSurfaceAtom = atom<AgentSurface>('form.surface', 'chat', { persist: 'plugin' })
const formPromptAtom = atom<string>('form.prompt', '')

const formMrLabelAtom = atom<string>('form.mrLabel', '')
const formMrUrlAtom = atom<string>('form.mrUrl', '')

const autoGroupTargetMapAtom = atom<Record<string, string>>('form.autoGroupTargets', {})

// Cross-repo context agent drawer atoms
const crossAgentDrawerFeatureIdAtom = atom<string | null>('hub.crossAgentDrawerFeatureId', null, {
  persist: 'plugin'
})
const crossPreviewAtom = atom<FeatureContextPreview | null>('cross.preview', null)
const crossPreviewLoadingAtom = atom<boolean>('cross.previewLoading', false)
const crossPreviewErrorAtom = atom<string | null>('cross.previewError', null)
const crossIncludeGitAtom = atom<boolean>('cross.includeGit', true)
const crossIncludeConversationsAtom = atom<boolean>('cross.includeConversations', true)
const crossShowPreviewAtom = atom<boolean>('cross.showPreview', false)
const crossUserPromptAtom = atom<string>('cross.userPrompt', '')

let crossPreviewRequestSeq = 0

// --- Helpers ---
function branchKey(projectId: string, branch: string): string {
  return `${projectId}::${branch}`
}

function parseBranchKey(key: string): FeatureBranchRef | null {
  const idx = key.indexOf('::')
  if (idx <= 0) return null
  const projectId = key.slice(0, idx)
  const branch = key.slice(idx + 2)
  if (!projectId || !branch) return null
  return { projectId, branch }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function formatCommitDate(timestampMs: number | null | undefined): string | null {
  if (!timestampMs || !Number.isFinite(timestampMs)) return null
  const d = new Date(timestampMs)
  if (Number.isNaN(d.getTime())) return null
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

function statusMeta(status: FeatureStatus): { label: string; tone: Tone } {
  switch (status) {
    case 'in-progress':
      return { label: '进行中', tone: 'accent' }
    case 'testing':
      return { label: '测试中', tone: 'warning' }
    case 'merging':
      return { label: '待合并', tone: 'success' }
    case 'archived':
      return { label: '已归档', tone: 'neutral' }
  }
}

function agentStateMeta(state: AgentState): { label: string; tone: Tone } {
  switch (state) {
    case 'working':
      return { label: '运行中', tone: 'accent' }
    case 'permission':
      return { label: '待确认', tone: 'warning' }
    case 'done':
      return { label: '已完成', tone: 'success' }
    case 'active':
      return { label: '活跃', tone: 'neutral' }
    case 'inactive':
      return { label: '空闲', tone: 'neutral' }
  }
}

function readSelectedSurface(): AgentSurface {
  return read(formSurfaceAtom) === 'terminal' ? 'terminal' : 'chat'
}

function surfaceBadgeMeta(surface: AgentSurface | undefined): { label: string; tone: Tone } {
  return surface === 'chat'
    ? { label: '聊天', tone: 'accent' }
    : { label: 'CLI', tone: 'neutral' }
}

function matchesSearch(
  feature: FeatureGroup,
  query: string,
  workspaces: Record<string, WorkspaceSnapshot>,
  projectById: ReadonlyMap<string, ProjectSnapshot>
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (feature.name.toLowerCase().includes(q)) return true
  if (feature.notes.toLowerCase().includes(q)) return true
  for (const link of feature.mrLinks) {
    if (link.label.toLowerCase().includes(q) || link.url.toLowerCase().includes(q)) {
      return true
    }
  }
  for (const wsId of feature.workspaceIds) {
    const ws = workspaces[wsId]
    if (!ws) continue
    if (ws.projectName.toLowerCase().includes(q)) return true
    if (ws.branch && ws.branch.toLowerCase().includes(q)) return true
    if (ws.name.toLowerCase().includes(q)) return true
  }
  for (const ref of feature.branchRefs ?? []) {
    if (ref.branch.toLowerCase().includes(q)) return true
    const project = projectById.get(ref.projectId)
    if (project && project.name.toLowerCase().includes(q)) return true
  }
  return false
}

function resetForms(): void {
  set(formNameAtom, '')
  set(formStatusAtom, 'in-progress')
  set(formNotesAtom, '')
  set(formWindowsRefs, [])
  set(windowsSearch, '')
  set(formWithBatchAtom, false)
  set(formBranchAtom, '')
  set(formBaseBranchAtom, '')
  set(formProjectSearchAtom, '')
  set(formSelectedProjectsAtom, [])
  set(formShowAllProjectsAtom, false)
  set(formAttachSearchAtom, '')
  set(formSelectedWorkspacesAtom, [])
  set(formSelectedBranchRefsAtom, [])
  set(formPromptAtom, '')
  set(formMrLabelAtom, '')
  set(formMrUrlAtom, '')
}

function closeCrossAgentDrawer(): void {
  crossPreviewRequestSeq += 1
  set(crossAgentDrawerFeatureIdAtom, null)
  set(crossPreviewAtom, null)
  set(crossPreviewLoadingAtom, false)
  set(crossPreviewErrorAtom, null)
  set(crossShowPreviewAtom, false)
  set(crossUserPromptAtom, '')
}

function closeActiveView(): void {
  set(activeViewAtom, { kind: 'none' })
  resetForms()
}

function showError(title: string, error: unknown): void {
  set(feedbackAtom, {
    tone: 'danger',
    title,
    details: [errorMessage(error)]
  })
}

async function runAction<T>(fn: () => Promise<T>): Promise<T | undefined> {
  set(busyAtom, true)
  try {
    return await fn()
  } catch (error) {
    showError('操作失败', error)
    return undefined
  } finally {
    set(busyAtom, false)
  }
}

async function refreshSnapshot(refreshGit: boolean): Promise<void> {
  set(busyAtom, true)
  try {
    const next = await plugin.request('hub.snapshot', { refreshGit, syncWindows: true })
    set(snapshotAtom, next)
    set(loadingAtom, false)
  } catch (error) {
    set(loadingAtom, false)
    showError('刷新状态失败', error)
  } finally {
    set(busyAtom, false)
  }
}

// --- Actions ---
function openCreateFeatureView(): void {
  closeCrossAgentDrawer()
  resetForms()
  set(feedbackAtom, null)
  set(activeViewAtom, { kind: 'create-feature' })
}

function openEditFeatureView(feature: FeatureGroup): void {
  const current = read(activeViewAtom)
  if (current.kind === 'edit-feature' && current.featureId === feature.id) {
    closeActiveView()
    return
  }
  closeCrossAgentDrawer()
  resetForms()
  set(formNameAtom, feature.name)
  set(formStatusAtom, feature.status)
  set(formNotesAtom, feature.notes)
  set(formWindowsRefs, feature.remoteRefs || [])
  set(feedbackAtom, null)
  set(activeViewAtom, { kind: 'edit-feature', featureId: feature.id })
}

function openBatchCreateView(featureId: string): void {
  const current = read(activeViewAtom)
  if (current.kind === 'batch-create' && current.featureId === featureId) {
    closeActiveView()
    return
  }
  closeCrossAgentDrawer()
  resetForms()
  set(feedbackAtom, null)
  set(activeViewAtom, { kind: 'batch-create', featureId })
}

function openAttachWorkspaceView(featureId: string): void {
  const current = read(activeViewAtom)
  if (current.kind === 'attach-workspace' && current.featureId === featureId) {
    closeActiveView()
    return
  }
  closeCrossAgentDrawer()
  resetForms()
  set(feedbackAtom, null)
  set(activeViewAtom, { kind: 'attach-workspace', featureId })
}

function openLaunchAgentView(featureId: string, ws: WorkspaceSnapshot): void {
  const current = read(activeViewAtom)
  if (
    current.kind === 'launch-agent' &&
    current.featureId === featureId &&
    current.workspaceId === ws.id
  ) {
    closeActiveView()
    return
  }
  closeCrossAgentDrawer()
  set(formPromptAtom, '')
  set(feedbackAtom, null)
  set(activeViewAtom, {
    kind: 'launch-agent',
    featureId,
    workspaceId: ws.id,
    projectName: ws.projectName,
    branch: ws.branch || ws.name
  })
}

function openAddMrView(featureId: string): void {
  const current = read(activeViewAtom)
  if (current.kind === 'add-mr' && current.featureId === featureId) {
    closeActiveView()
    return
  }
  closeCrossAgentDrawer()
  set(formMrLabelAtom, '')
  set(formMrUrlAtom, '')
  set(feedbackAtom, null)
  set(activeViewAtom, { kind: 'add-mr', featureId })
}

function toggleAutoGroupView(): void {
  const current = read(activeViewAtom)
  if (current.kind === 'auto-group') {
    set(activeViewAtom, { kind: 'none' })
  } else {
    closeCrossAgentDrawer()
    set(feedbackAtom, null)
    set(activeViewAtom, { kind: 'auto-group' })
  }
}

async function loadCrossAgentPreview(
  featureId: string,
  options?: { includeGit?: boolean; includeConversations?: boolean }
): Promise<void> {
  const seq = (crossPreviewRequestSeq += 1)
  const includeGit = options?.includeGit ?? read(crossIncludeGitAtom)
  const includeConversations = options?.includeConversations ?? read(crossIncludeConversationsAtom)

  set(crossPreviewLoadingAtom, true)
  set(crossPreviewErrorAtom, null)
  try {
    const preview = await plugin.request('feature.previewContext', {
      featureId,
      includeGit,
      includeConversations
    })
    if (seq !== crossPreviewRequestSeq || read(crossAgentDrawerFeatureIdAtom) !== featureId) {
      return
    }
    set(crossPreviewAtom, preview)
    set(crossPreviewLoadingAtom, false)
  } catch (error) {
    if (seq !== crossPreviewRequestSeq || read(crossAgentDrawerFeatureIdAtom) !== featureId) {
      return
    }
    set(crossPreviewErrorAtom, errorMessage(error))
    set(crossPreviewLoadingAtom, false)
  }
}

function toggleCrossAgentDrawer(featureId: string): void {
  if (read(crossAgentDrawerFeatureIdAtom) === featureId) {
    closeCrossAgentDrawer()
    return
  }
  closeActiveView()
  set(feedbackAtom, null)
  set(crossIncludeGitAtom, true)
  set(crossIncludeConversationsAtom, true)
  set(crossShowPreviewAtom, false)
  set(crossUserPromptAtom, '')
  set(crossPreviewAtom, null)
  set(crossPreviewErrorAtom, null)
  set(crossAgentDrawerFeatureIdAtom, featureId)
  void loadBots(featureId)
  if (!targetWindows(featureId)) void loadCrossAgentPreview(featureId, { includeGit: true, includeConversations: true })
}

function handleToggleCrossContextOption(
  featureId: string,
  which: 'git' | 'conversations',
  checked: boolean
): void {
  if (which === 'git') {
    set(crossIncludeGitAtom, checked)
  } else {
    set(crossIncludeConversationsAtom, checked)
  }
  void loadCrossAgentPreview(featureId, {
    includeGit: which === 'git' ? checked : read(crossIncludeGitAtom),
    includeConversations:
      which === 'conversations' ? checked : read(crossIncludeConversationsAtom)
  })
}

function botKey(bot: BotInfo): string {
  return JSON.stringify([bot.hostId || null, bot.id])
}

async function handleLaunchCrossAgentSubmit(featureId: string): Promise<void> {
  const bot = read(botsAtom)?.find(b => botKey(b) === read(botNameAtom))
  if (!bot) return
  const snapshot = read(snapshotAtom)
  const feature = [...(snapshot?.features || []), ...mirrorFeatures(snapshot?.windows)].find(f => f.id === featureId)
  const userPrompt = bot.hostId && feature && targetWindows(featureId) ? remoteBody(feature, snapshot?.windows, read(crossUserPromptAtom)) : read(crossUserPromptAtom).trim()
  const includeGit = read(crossIncludeGitAtom)
  const includeConversations = read(crossIncludeConversationsAtom)

  const res = await runAction(() =>
    plugin.request('feature.launchCrossAgent', {
      featureId,
      surface: 'bot',
      botName: bot.name,
      botId: bot.id,
      ...(bot.hostId ? { hostId: bot.hostId } : {}),
      agent: bot.agent,
      ...(userPrompt ? { userPrompt } : {}),
      includeGit,
      includeConversations
    })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    closeCrossAgentDrawer()
    set(feedbackAtom, {
      tone: res.crossAgent.chatId ? 'success' : 'warning',
      title: res.message || `已交给 Bot · ${bot.name}`
    })
  }
}

async function handleFocusCrossAgent(featureId: string): Promise<void> {
  const res = await runAction(() => plugin.request('feature.focusCrossAgent', { featureId }))
  if (res) {
    set(feedbackAtom, {
      tone: res.fellBackToWorkspace ? 'warning' : 'success',
      title: res.message
    })
  }
}

async function handleClearCrossAgent(featureId: string): Promise<void> {
  const res = await runAction(() => plugin.request('feature.clearCrossAgent', { featureId }))
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: 'neutral',
      title: `已解绑「${res.feature.name}」的跨仓会话`
    })
  }
}

function toggleProjectSelection(projectId: string, checked: boolean): void {
  update(formSelectedProjectsAtom, (prev) => {
    if (checked) {
      return prev.includes(projectId) ? prev : [...prev, projectId]
    }
    return prev.filter((id) => id !== projectId)
  })
}

function toggleWorkspaceSelection(workspaceId: string, checked: boolean): void {
  update(formSelectedWorkspacesAtom, (prev) => {
    if (checked) {
      return prev.includes(workspaceId) ? prev : [...prev, workspaceId]
    }
    return prev.filter((id) => id !== workspaceId)
  })
}

function toggleBranchRefSelection(key: string, checked: boolean): void {
  update(formSelectedBranchRefsAtom, (prev) => {
    if (checked) {
      return prev.includes(key) ? prev : [...prev, key]
    }
    return prev.filter((id) => id !== key)
  })
}

function formatBatchFeedback(
  featureName: string,
  results: readonly BatchCreateRepoResult[]
): FeedbackState {
  if (results.some(r => r.status === 'creating')) {
    return { tone: 'success', title: `「${featureName}」已提交后台创建，请在需求卡片查看进度` }
  }
  if (results.every(r => r.status === 'skipped')) {
    return { tone: 'warning', title: '已跳过重复创建', details: results.map(r => `${r.projectName} · ${r.error}`) }
  }
  const okItems = results.filter((r) => r.ok)
  const failItems = results.filter((r) => !r.ok)
  const details: string[] = []
  if (okItems.length > 0) {
    details.push(`成功 (${okItems.length}): ${okItems.map((r) => r.projectName).join('、')}`)
  }
  for (const failed of failItems) {
    details.push(`失败 · ${failed.projectName}: ${failed.error || '未知错误'}`)
  }
  return {
    tone: failItems.length === 0 ? 'success' : okItems.length > 0 ? 'warning' : 'danger',
    title:
      failItems.length === 0
        ? `已在「${featureName}」成功创建 ${okItems.length} 个工作区`
        : `「${featureName}」批量建分支完成：成功 ${okItems.length}，失败 ${failItems.length}`,
    details
  }
}

async function handleCreateFeatureSubmit(): Promise<void> {
  const name = read(formNameAtom).trim()
  const status = read(formStatusAtom)
  const notes = read(formNotesAtom).trim()
  const withBatch = read(formWithBatchAtom)

  if (!name) {
    set(feedbackAtom, { tone: 'warning', title: '请输入需求名称' })
    return
  }

  if (!withBatch) {
    const res = await runAction(() =>
      plugin.request('feature.create', { name, status, notes, ...(read(formWindowsRefs).length ? {remoteRefs: read(formWindowsRefs)} : {}) })
    )
    if (res) {
      set(snapshotAtom, res.snapshot)
      closeActiveView()
      set(feedbackAtom, { tone: 'success', title: `已创建需求「${res.feature.name}」` })
    }
    return
  }

  const branchName = read(formBranchAtom).trim()
  const baseBranch = read(formBaseBranchAtom).trim()
  const projectIds = read(formSelectedProjectsAtom)
  if (!branchName) {
    set(feedbackAtom, { tone: 'warning', title: '请输入分支名称' })
    return
  }
  if (projectIds.length === 0) {
    set(feedbackAtom, { tone: 'warning', title: '请至少选择一个 Git 仓库' })
    return
  }

  const res = await runAction(async () => {
    const created = await plugin.request('feature.create', { name, status, notes, ...(read(formWindowsRefs).length ? {remoteRefs: read(formWindowsRefs)} : {}) })
    return plugin.request('feature.batchCreateWorktrees', {
      featureId: created.feature.id,
      branchName,
      ...(baseBranch ? { baseBranch } : {}),
      projectIds
    })
  })
  if (res) {
    set(snapshotAtom, res.snapshot)
    closeActiveView()
    set(feedbackAtom, formatBatchFeedback(res.feature.name, res.results))
  }
}

async function handleEditFeatureSubmit(featureId: string): Promise<void> {
  const name = read(formNameAtom).trim()
  const status = read(formStatusAtom)
  const notes = read(formNotesAtom).trim()
  if (!name) {
    set(feedbackAtom, { tone: 'warning', title: '需求名称不能为空' })
    return
  }
  const res = await runAction(() =>
    plugin.request('feature.update', { id: featureId, name, status, notes, ...(read(formWindowsRefs).length || read(snapshotAtom)?.features.find(f => f.id === featureId)?.remoteRefs ? { remoteRefs: read(formWindowsRefs) } : {}) })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    closeActiveView()
    set(feedbackAtom, { tone: 'success', title: `已更新需求「${res.feature.name}」` })
  }
}

async function handleBatchCreateSubmit(featureId: string): Promise<void> {
  const branchName = read(formBranchAtom).trim()
  const baseBranch = read(formBaseBranchAtom).trim()
  const projectIds = read(formSelectedProjectsAtom)
  if (!branchName) {
    set(feedbackAtom, { tone: 'warning', title: '请输入分支名称' })
    return
  }
  if (projectIds.length === 0) {
    set(feedbackAtom, { tone: 'warning', title: '请至少选择一个 Git 仓库' })
    return
  }
  const res = await runAction(() =>
    plugin.request('feature.batchCreateWorktrees', {
      featureId,
      branchName,
      ...(baseBranch ? { baseBranch } : {}),
      projectIds
    })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    closeActiveView()
    set(feedbackAtom, formatBatchFeedback(res.feature.name, res.results))
  }
}

async function handleAttachWorkspacesSubmit(featureId: string): Promise<void> {
  const workspaceIds = read(formSelectedWorkspacesAtom)
  const branchRefs = read(formSelectedBranchRefsAtom)
    .map(parseBranchKey)
    .filter((ref): ref is FeatureBranchRef => ref !== null)
  const totalCount = workspaceIds.length + branchRefs.length
  if (totalCount === 0) {
    set(feedbackAtom, { tone: 'warning', title: '请至少选择一个工作区或本地分支' })
    return
  }
  const res = await runAction(() =>
    plugin.request('feature.attachWorkspaces', {
      featureId,
      ...(workspaceIds.length > 0 ? { workspaceIds } : {}),
      ...(branchRefs.length > 0 ? { branchRefs } : {})
    })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    closeActiveView()
    set(feedbackAtom, {
      tone: 'success',
      title: `已关联 ${totalCount} 项到「${res.feature.name}」`
    })
  }
}

async function handleDetachWorkspace(
  featureId: string,
  workspaceId: string,
  matchingBranchRef?: FeatureBranchRef
): Promise<void> {
  const res = await runAction(async () => {
    let last = await plugin.request('feature.detachWorkspace', { featureId, workspaceId })
    if (matchingBranchRef) {
      last = await plugin.request('feature.detachBranchRef', {
        featureId,
        projectId: matchingBranchRef.projectId,
        branch: matchingBranchRef.branch
      })
    }
    return last
  })
  if (res) {
    set(snapshotAtom, res.snapshot)
  }
}

async function handleDetachBranchRef(
  featureId: string,
  ref: FeatureBranchRef
): Promise<void> {
  const res = await runAction(() =>
    plugin.request('feature.detachBranchRef', {
      featureId,
      projectId: ref.projectId,
      branch: ref.branch
    })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
  }
}

async function handleCheckoutBranch(projectId: string, branch: string): Promise<void> {
  const res = await runAction(() =>
    plugin.request('branch.checkout', { projectId, branch })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: res.ok ? 'success' : res.dirtyCount ? 'warning' : 'danger',
      title: res.message
    })
  }
}

async function handleCreateWorktreeFromBranch(
  featureId: string,
  projectId: string,
  branch: string
): Promise<void> {
  const res = await runAction(() =>
    plugin.request('branch.createWorktree', { featureId, projectId, branch })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: 'success',
      title: `已基于分支「${branch}」创建独立 Worktree 并打开`
    })
  }
}

async function handleLaunchAgentSubmit(workspaceId: string, projectName: string): Promise<void> {
  const agent = read(formAgentAtom) || 'antigravity'
  const surface = readSelectedSurface()
  const prompt = read(formPromptAtom).trim()
  const res = await runAction(() =>
    plugin.request('agent.launch', {
      workspaceId,
      agent,
      surface,
      ...(prompt ? { prompt } : {})
    })
  )
  if (res) {
    closeActiveView()
    set(feedbackAtom, {
      tone: res.fellBackToTerminal ? 'warning' : 'success',
      title: res.message || `已在 ${projectName} 拉起 ${agent}`
    })
  }
}

async function handleAddMrSubmit(featureId: string): Promise<void> {
  const label = read(formMrLabelAtom).trim()
  const url = read(formMrUrlAtom).trim()
  if (!url) {
    set(feedbackAtom, { tone: 'warning', title: '请输入 MR / PR 链接地址' })
    return
  }
  const res = await runAction(() =>
    plugin.request('feature.addMrLink', {
      featureId,
      label: label || url,
      url
    })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    closeActiveView()
    set(feedbackAtom, { tone: 'success', title: '已添加 MR 链接' })
  }
}

async function handleRemoveMrLink(featureId: string, linkId: string): Promise<void> {
  const res = await runAction(() =>
    plugin.request('feature.removeMrLink', { featureId, linkId })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
  }
}

async function handleOpenMrLink(url: string): Promise<void> {
  try {
    await shell.openExternal(url)
  } catch (error) {
    showError('无法打开外部链接', error)
  }
}

async function handleArchiveToggle(feature: FeatureGroup): Promise<void> {
  const nextStatus: FeatureStatus = feature.status === 'archived' ? 'in-progress' : 'archived'
  const res = await runAction(() =>
    plugin.request('feature.update', { id: feature.id, status: nextStatus })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: 'neutral',
      title: nextStatus === 'archived' ? `已归档「${feature.name}」` : `已恢复「${feature.name}」`
    })
  }
}

async function handleDeleteFeature(featureId: string): Promise<void> {
  if (read(busyAtom) || read(confirmDeleteAtom) !== featureId) return
  const removal = read(removalAtom)
  const res = await runAction(() => plugin.request('feature.delete', {
    id: featureId,
    ...(removal ? { removalToken: removal.token } : {}),
    ...(removal?.deleteBranches ? { deleteBranches: true } : {})
  }))
  set(removalAtom, null)
  set(confirmDeleteAtom, null)
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: res.failure ? 'danger' : 'neutral',
      title: res.failure ?? (removal ? '已删除需求及关联 Worktree' : '已删除需求'),
      details: res.branchResults ?? []
    })
  }
}

async function handleJumpWorkspace(workspaceId: string): Promise<void> {
  await runAction(() => plugin.request('workspace.open', { workspaceId }))
}

async function handleEnterFocus(featureId: string): Promise<void> {
  const res = await runAction(() => plugin.request('focus.enter', { featureId }))
  if (res) {
    set(snapshotAtom, res.snapshot)
    if (res.focus) {
      set(feedbackAtom, {
        tone: 'accent',
        title: `已专注「${res.focus.featureName}」，隐藏 ${res.focus.hiddenCount} 个无关仓`
      })
    }
  }
}

async function handleExitFocus(): Promise<void> {
  const res = await runAction(() => plugin.request('focus.exit'))
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: 'success',
      title: `已退出专注模式，恢复 ${res.restoredCount} 个仓库显示状态`
    })
  }
}

async function handleApplyAutoGroup(
  candidate: AutoGroupCandidate,
  targetFeatureId?: string
): Promise<void> {
  const branchRefs = candidate.branchRefs ?? []
  const totalCount = candidate.repoCount || candidate.workspaceIds.length + branchRefs.length
  const res = await runAction(() =>
    plugin.request('feature.applyAutoGroup', {
      name: candidate.suggestedName,
      workspaceIds: candidate.workspaceIds,
      ...(branchRefs.length > 0 ? { branchRefs } : {}),
      ...(targetFeatureId ? { targetFeatureId } : {})
    })
  )
  if (res) {
    set(snapshotAtom, res.snapshot)
    set(feedbackAtom, {
      tone: 'success',
      title: targetFeatureId
        ? `已将 ${totalCount} 个仓库并入「${res.feature.name}」`
        : `已自动创建需求「${res.feature.name}」（${totalCount} 仓）`
    })
  }
}

// --- Sub-views ---

const expandedLists = atom<Record<string, boolean>>('hub.expandedWorkspaceLists', {})

function listGroup(identity: string[], title: string, count: number, content: () => ReturnType<typeof jsx>) {
  const key = JSON.stringify(identity)
  const collapsed = !read(expandedLists)[key]
  return <Stack gap="xs">
    <Row wrap><Button size="xs" variant="ghost"
      onPress={() => update(expandedLists, previous => ({ ...previous, [key]: !previous[key] }))}>
      {(collapsed ? '▸ ' : '▾ ') + title + '（' + count + '）'}
    </Button></Row>
    {collapsed ? null : content()}
  </Stack>
}

function renderProjectPicker(projects: readonly ProjectSnapshot[], busy: boolean, scope: string) {
  const gitProjects = projects
    .filter((p) => p.kind === 'git')
    .sort((a, b) => a.name.localeCompare(b.name))
  const filterText = read(formProjectSearchAtom).trim().toLowerCase()
  const selected = read(formSelectedProjectsAtom)
  const selectedSet = new Set(selected)
  const showAll = read(formShowAllProjectsAtom)

  const filtered = filterText
    ? gitProjects.filter(
        (p) => p.name.toLowerCase().includes(filterText) || p.path.toLowerCase().includes(filterText)
      )
    : gitProjects

  const visibleProjects = showAll ? filtered : filtered.slice(0, MAX_VISIBLE_PROJECTS)
  const hiddenMoreCount = filtered.length - visibleProjects.length

  return listGroup(['git-picker',scope], '可选 Git 仓库', filtered.length, () => (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs" wrap>
        <Text size="xs" weight="medium">
          选择 Git 仓库（已选 {selected.length} / {gitProjects.length}）
        </Text>
        {selected.length > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onPress={() => set(formSelectedProjectsAtom, [])}
          >
            清空已选
          </Button>
        ) : null}
      </Row>
      <Input
        label="筛选 Git 仓库"
        labelHidden
        type="search"
        placeholder="输入关键字筛选仓库..."
        value={read(formProjectSearchAtom)}
        disabled={busy}
        onChange={(v) => set(formProjectSearchAtom, v)}
      />
      {filtered.length === 0 ? (
        <Text size="xs" muted>
          没有匹配的 Git 仓库
        </Text>
      ) : (
        <Box border radius="sm" padding="xs" gap="xs" maxHeight={200} scroll="y" background="card">
          {visibleProjects.map((project) => (
            <Checkbox
              key={project.id}
              label={project.name}
              description={project.hostId && project.hostId !== 'local' ? project.hostId : undefined}
              checked={selectedSet.has(project.id)}
              disabled={busy}
              onChange={(checked) => toggleProjectSelection(project.id, checked)}
            />
          ))}
        </Box>
      )}
      {hiddenMoreCount > 0 ? (
        <Button
          size="xs"
          variant="ghost"
          onPress={() => set(formShowAllProjectsAtom, true)}
        >
          展开其余 {hiddenMoreCount} 个仓库
        </Button>
      ) : null}
    </Stack>
  ))
}

function targetWindows(id: string) {
  const snapshot = read(snapshotAtom)
  const source = mirrorFeatures(snapshot?.windows).find(f => f.id === id)
  return source ? snapshot?.windows?.hostId : snapshot?.features.find(f => f.id === id)?.remoteRefs?.[0]?.hostId
}

function renderWindowsPicker(snapshot: DashboardSnapshot, busy: boolean, scope: string) {
  const mirror = snapshot.windows
  if (!mirror) return null
  const selected = read(formWindowsRefs)
  const search = read(windowsSearch).trim().toLowerCase()
  const options = [...mirror.projects.map(item => ({item, kind: 'project' as const})),
    ...mirror.workspaces.map(item => ({item,kind: 'workspace' as const}))]
  const visible = options.filter(({item}) => [item.name,item.branch,mirror.projects.find(p => p.id === item.projectId)?.name]
    .some(s => s?.toLowerCase().includes(search)))
  return listGroup(['windows-picker',mirror.hostId,scope], 'Windows 项目和工作区', visible.length, () => <Stack gap="xs"><Input label="搜索 Windows 项目或工作区" value={read(windowsSearch)} onChange={v => set(windowsSearch,v)} />
    {selected.length ? listGroup(['windows-selected',mirror.hostId,scope], '已选 Windows 关联', selected.length, () => <Stack gap="xs">{selected.map((ref,i) => <Button key={JSON.stringify(ref)} size="xs" disabled={busy} onPress={() => set(formWindowsRefs,selected.filter((_,j) => i !== j))}>
      {selectedLines([ref],mirror)[0] + ' ×'}</Button>)}</Stack>) : null}
    <Select label="添加 Windows 关联" value="choose" disabled={busy} options={[{value:'choose',label:'选择项目或工作区'},...visible.map(({item,kind}) => ({
      value: JSON.stringify([kind,item.id]), label: selectedLines([{hostId:mirror.hostId,kind,id:item.id}],mirror)[0]
    }))]} onChange={v => {
      const opt = visible.find(({item,kind}) => JSON.stringify([kind,item.id]) === v)
      if (opt && !selected.some(r => r.hostId === mirror.hostId && r.kind === opt.kind && r.id === opt.item.id)) {
        set(formWindowsRefs,[...selected,{hostId:mirror.hostId,kind:opt.kind,id:opt.item.id}])
      }
    }} /></Stack>)
}

function renderGlobalActiveView(view: ActiveView, snapshot: DashboardSnapshot, busy: boolean) {
  if (view.kind === 'none') return null

  if (view.kind === 'auto-group') {
    const activeFeatures = snapshot.features.filter((f) => f.status !== 'archived')
    const targetMap = read(autoGroupTargetMapAtom)
    const featureOptions = activeFeatures.map((f) => ({ value: f.id, label: f.name }))

    return (
      <Box border="accent" radius="md" padding="sm" gap="sm" background="card">
        <Row justify="between" align="center" gap="xs" wrap>
          <Heading level={3}>按分支自动归组（{snapshot.autoGroups.length}）</Heading>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            关闭
          </Button>
        </Row>
        {snapshot.autoGroups.length === 0 ? (
          <Text size="xs" muted>
            当前没有可归组的未分配特性分支或工作区（主干分支已自动过滤）。
          </Text>
        ) : (
          <Stack gap="xs">
            {snapshot.autoGroups.map((candidate) => {
              const localBranches = candidate.localBranches ?? []
              const repoCount = candidate.repoCount || candidate.workspaces.length + localBranches.length
              const selectedTarget =
                targetMap[candidate.key] ||
                candidate.matchedFeatureId ||
                featureOptions[0]?.value ||
                ''
              const hasMatch = Boolean(candidate.matchedFeatureId && candidate.matchedFeatureName)

              return (
                <Box key={candidate.key} border radius="sm" padding="xs" gap="xs">
                  <Row justify="between" align="center" gap="xs" wrap>
                    <Row gap="xs" align="center" wrap>
                      <Text size="xs" weight="semibold" truncate>
                        {candidate.suggestedName}
                      </Text>
                      <Badge tone={repoCount >= 2 ? 'accent' : 'neutral'}>{`${repoCount} 仓`}</Badge>
                      {localBranches.length > 0 ? (
                        <Badge tone="neutral">{`${localBranches.length} 未检出`}</Badge>
                      ) : null}
                      {hasMatch ? (
                        <Badge tone="success">{`匹配：${candidate.matchedFeatureName}`}</Badge>
                      ) : null}
                    </Row>
                  </Row>
                  <Row gap="xs" align="center" wrap>
                    <Code>{candidate.branchDisplay}</Code>
                  </Row>
                  {candidate.workspaces.length > 0 ? (
                    listGroup(['auto-group',candidate.key], '工作区', candidate.workspaces.length, () =>
                      <Text size="xs" muted>{candidate.workspaces.map(w => w.projectName).join('、')}</Text>)
                  ) : null}
                  {localBranches.length > 0 ? (
                    <Text size="xs" muted>
                      {`本地分支（未检出）：${localBranches.map((b) => b.projectName).join('、')}`}
                    </Text>
                  ) : null}
                  <Row gap="xs" align="center" wrap>
                    {hasMatch ? (
                      <Row gap="xs" align="center" wrap>
                        <Button
                          size="xs"
                          tone="accent"
                          icon="check"
                          disabled={busy}
                          onPress={() =>
                            handleApplyAutoGroup(candidate, candidate.matchedFeatureId!)
                          }
                        >
                          合并到已有需求
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          icon="add"
                          disabled={busy}
                          onPress={() => handleApplyAutoGroup(candidate)}
                        >
                          新建需求
                        </Button>
                      </Row>
                    ) : (
                      <Button
                        size="xs"
                        tone="accent"
                        icon="add"
                        disabled={busy}
                        onPress={() => handleApplyAutoGroup(candidate)}
                      >
                        一键建需求
                      </Button>
                    )}
                    {featureOptions.length > 0 && !hasMatch ? (
                      <Row gap="xs" align="center" wrap>
                        <Select
                          label={`将 ${candidate.suggestedName} 并入需求`}
                          labelHidden
                          value={selectedTarget}
                          options={featureOptions}
                          disabled={busy}
                          onChange={(value) =>
                            update(autoGroupTargetMapAtom, (prev) => ({
                              ...prev,
                              [candidate.key]: value
                            }))
                          }
                        />
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy || !selectedTarget}
                          onPress={() => handleApplyAutoGroup(candidate, selectedTarget)}
                        >
                          并入已有
                        </Button>
                      </Row>
                    ) : null}
                  </Row>
                </Box>
              )
            })}
          </Stack>
        )}
      </Box>
    )
  }

  if (view.kind === 'create-feature') {
    const withBatch = read(formWithBatchAtom)
    return (
      <Box border="accent" radius="md" padding="sm" gap="sm" background="card">
        <Row justify="between" align="center" gap="xs" wrap>
          <Heading level={3}>新建需求</Heading>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            取消
          </Button>
        </Row>
        <Input
          label="需求名称"
          placeholder="例如：订单支付改造"
          value={read(formNameAtom)}
          disabled={busy}
          onChange={(v) => set(formNameAtom, v)}
        />
        <Select
          label="状态"
          value={read(formStatusAtom)}
          options={ACTIVE_STATUS_OPTIONS}
          disabled={busy}
          onChange={(v) => set(formStatusAtom, v as FeatureStatus)}
        />
        <Textarea
          label="需求备注"
          placeholder="记录需求背景、联调说明或上线 checklist..."
          rows={2}
          value={read(formNotesAtom)}
          disabled={busy}
          onChange={(v) => set(formNotesAtom, v)}
        />
        {renderWindowsPicker(snapshot,busy,'create')}
        <Switch
          label="同时批量跨仓建分支"
          checked={withBatch}
          disabled={busy}
          onChange={(checked) => set(formWithBatchAtom, checked)}
        />
        {withBatch ? (
          <Stack gap="xs">
            <Input
              label="新分支 / Worktree 名称"
              placeholder="例如：feature/order-pay"
              value={read(formBranchAtom)}
              disabled={busy}
              onChange={(v) => set(formBranchAtom, v)}
            />
            <Input
              label="基础分支（可选）"
              placeholder="留空则使用仓库默认分支"
              value={read(formBaseBranchAtom)}
              disabled={busy}
              onChange={(v) => set(formBaseBranchAtom, v)}
            />
            {renderProjectPicker(snapshot.projects, busy, 'create')}
          </Stack>
        ) : null}
        <Row justify="end" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={busy} onPress={closeActiveView}>
            取消
          </Button>
          <Button
            size="xs"
            tone="accent"
            icon="check"
            disabled={busy}
            onPress={handleCreateFeatureSubmit}
          >
            {withBatch ? '创建并批量建分支' : '创建需求'}
          </Button>
        </Row>
      </Box>
    )
  }

  return null
}

function renderCardInlineView(
  feature: FeatureGroup,
  view: ActiveView,
  snapshot: DashboardSnapshot,
  busy: boolean
) {
  if (
    view.kind === 'none' ||
    view.kind === 'auto-group' ||
    view.kind === 'create-feature' ||
    view.featureId !== feature.id
  ) {
    return null
  }

  if (view.kind === 'edit-feature') {
    return (
      <Box border="accent" radius="sm" padding="xs" gap="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" weight="semibold">
            编辑需求 · {feature.name}
          </Text>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            取消
          </Button>
        </Row>
        <Input
          label="需求名称"
          value={read(formNameAtom)}
          disabled={busy}
          onChange={(v) => set(formNameAtom, v)}
        />
        <Select
          label="需求状态"
          value={read(formStatusAtom)}
          options={STATUS_OPTIONS}
          disabled={busy}
          onChange={(v) => set(formStatusAtom, v as FeatureStatus)}
        />
        <Textarea
          label="需求备注"
          rows={3}
          value={read(formNotesAtom)}
          disabled={busy}
          onChange={(v) => set(formNotesAtom, v)}
        />
        {renderWindowsPicker(snapshot,busy,feature.id)}
        <Row justify="end" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={busy} onPress={closeActiveView}>
            取消
          </Button>
          <Button
            size="xs"
            tone="accent"
            icon="check"
            disabled={busy}
            onPress={() => handleEditFeatureSubmit(view.featureId)}
          >
            保存修改
          </Button>
        </Row>
      </Box>
    )
  }

  if (view.kind === 'batch-create') {
    return (
      <Box border="accent" radius="sm" padding="xs" gap="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" weight="semibold">
            批量建分支 · {feature.name}
          </Text>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            取消
          </Button>
        </Row>
        <Input
          label="新分支 / Worktree 名称"
          placeholder="例如：feature/order-pay"
          value={read(formBranchAtom)}
          disabled={busy}
          onChange={(v) => set(formBranchAtom, v)}
        />
        <Input
          label="基础分支（可选）"
          placeholder="例如：main 或 release"
          value={read(formBaseBranchAtom)}
          disabled={busy}
          onChange={(v) => set(formBaseBranchAtom, v)}
        />
        {renderProjectPicker(snapshot.projects, busy, feature.id)}
        <Row justify="end" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={busy} onPress={closeActiveView}>
            取消
          </Button>
          <Button
            size="xs"
            tone="accent"
            icon="branch"
            disabled={busy}
            onPress={() => handleBatchCreateSubmit(view.featureId)}
          >
            开始批量创建
          </Button>
        </Row>
      </Box>
    )
  }

  if (view.kind === 'attach-workspace') {
    const attachedWsSet = new Set(feature.workspaceIds)
    const attachedBranchSet = new Set(
      (feature.branchRefs ?? []).map((ref) => branchKey(ref.projectId, ref.branch))
    )
    const query = read(formAttachSearchAtom).trim().toLowerCase()
    const selectedWorkspaces = read(formSelectedWorkspacesAtom)
    const selectedWsSet = new Set(selectedWorkspaces)
    const selectedBranches = read(formSelectedBranchRefsAtom)
    const selectedBranchSet = new Set(selectedBranches)

    const wsCandidates = Object.values(snapshot.workspaces)
      .filter((ws) => ws.kind === 'worktree' && !attachedWsSet.has(ws.id))
      .filter((ws) => {
        if (!query) return true
        return (
          ws.projectName.toLowerCase().includes(query) ||
          (ws.branch ?? '').toLowerCase().includes(query) ||
          ws.name.toLowerCase().includes(query)
        )
      })
      .sort((a, b) => a.projectName.localeCompare(b.projectName))
      .slice(0, 25)

    const branchCandidates = (snapshot.localBranches ?? [])
      .filter((lb) => !lb.checkedOut && !attachedBranchSet.has(branchKey(lb.projectId, lb.branch)))
      .filter((lb) => {
        if (!query) return true
        return (
          lb.projectName.toLowerCase().includes(query) ||
          lb.branch.toLowerCase().includes(query)
        )
      })
      .slice(0, 25)

    const totalSelected = selectedWorkspaces.length + selectedBranches.length

    return (
      <Box border="accent" radius="sm" padding="xs" gap="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" weight="semibold">
            关联仓 / 分支 · {feature.name}
          </Text>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            取消
          </Button>
        </Row>
        <Input
          label="筛选工作区或本地分支"
          labelHidden
          type="search"
          placeholder="输入仓库名或分支名筛选..."
          value={read(formAttachSearchAtom)}
          disabled={busy}
          onChange={(v) => set(formAttachSearchAtom, v)}
        />
        {wsCandidates.length === 0 && branchCandidates.length === 0 ? (
          <Text size="xs" muted>
            没有可关联的 Worktree 工作区或未检出本地分支
          </Text>
        ) : (
          <Stack gap="xs">
            {wsCandidates.length > 0 ? (
              listGroup(['attach',feature.id,'worktrees'], '已检出 Worktree', wsCandidates.length, () => (
                <Box border radius="sm" padding="xs" gap="xs" maxHeight={150} scroll="y" background="card">
                  {wsCandidates.map((ws) => (
                    <Checkbox
                      key={ws.id}
                      label={`${ws.projectName} · ${ws.branch || ws.name}`}
                      checked={selectedWsSet.has(ws.id)}
                      disabled={busy}
                      onChange={(checked) => toggleWorkspaceSelection(ws.id, checked)}
                    />
                  ))}
                </Box>
              ))
            ) : null}
            {branchCandidates.length > 0 ? (
              listGroup(['attach',feature.id,'branches'], '未检出本地分支', branchCandidates.length, () => (
                <Box border radius="sm" padding="xs" gap="xs" maxHeight={150} scroll="y" background="card">
                  {branchCandidates.map((lb) => {
                    const key = branchKey(lb.projectId, lb.branch)
                    return (
                      <Checkbox
                        key={key}
                        label={`${lb.projectName} · ${lb.branch}`}
                        description="本地分支 · 未检出"
                        checked={selectedBranchSet.has(key)}
                        disabled={busy}
                        onChange={(checked) => toggleBranchRefSelection(key, checked)}
                      />
                    )
                  })}
                </Box>
              ))
            ) : null}
          </Stack>
        )}
        <Row justify="end" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={busy} onPress={closeActiveView}>
            取消
          </Button>
          <Button
            size="xs"
            tone="accent"
            icon="check"
            disabled={busy}
            onPress={() => handleAttachWorkspacesSubmit(view.featureId)}
          >
            {`确认关联（${totalSelected}）`}
          </Button>
        </Row>
      </Box>
    )
  }

  if (view.kind === 'launch-agent') {
    return (
      <Box border="accent" radius="sm" padding="xs" gap="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" weight="semibold">
            拉起智能体 · {view.projectName}
          </Text>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            取消
          </Button>
        </Row>
        <Row gap="xs" align="center" wrap>
          <Text size="xs" muted>
            目标工作区：{view.projectName}
          </Text>
          <Code>{view.branch}</Code>
        </Row>
        <Select
          label="选择智能体"
          value={read(formAgentAtom)}
          options={AGENT_OPTIONS}
          disabled={busy}
          onChange={(v) => set(formAgentAtom, v)}
        />
        <RadioGroup
          label="启动方式"
          orientation="horizontal"
          value={readSelectedSurface()}
          options={SURFACE_OPTIONS}
          disabled={busy}
          onChange={(v) => set(formSurfaceAtom, v === 'terminal' ? 'terminal' : 'chat')}
        />
        <Textarea
          label="初始提示词（可选）"
          placeholder="输入交给智能体的任务说明，留空则直接打开会话..."
          rows={3}
          value={read(formPromptAtom)}
          disabled={busy}
          onChange={(v) => set(formPromptAtom, v)}
        />
        <Row justify="end" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={busy} onPress={closeActiveView}>
            取消
          </Button>
          <Button
            size="xs"
            tone="accent"
            icon="bot"
            disabled={busy}
            onPress={() => handleLaunchAgentSubmit(view.workspaceId, view.projectName)}
          >
            立即拉起
          </Button>
        </Row>
      </Box>
    )
  }

  if (view.kind === 'add-mr') {
    return (
      <Box border="accent" radius="sm" padding="xs" gap="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" weight="semibold">
            添加 MR 链接 · {feature.name}
          </Text>
          <Button size="xs" variant="ghost" icon="close" onPress={closeActiveView}>
            取消
          </Button>
        </Row>
        <Input
          label="标题（可选）"
          placeholder="例如：order-service !128"
          value={read(formMrLabelAtom)}
          disabled={busy}
          onChange={(v) => set(formMrLabelAtom, v)}
        />
        <Input
          label="MR / PR 链接"
          placeholder="https://git.example.com/team/order-service/-/merge_requests/42"
          value={read(formMrUrlAtom)}
          disabled={busy}
          onChange={(v) => set(formMrUrlAtom, v)}
        />
        <Row justify="end" gap="xs" wrap>
          <Button size="xs" variant="ghost" disabled={busy} onPress={closeActiveView}>
            取消
          </Button>
          <Button
            size="xs"
            tone="accent"
            icon="link"
            disabled={busy}
            onPress={() => handleAddMrSubmit(view.featureId)}
          >
            添加链接
          </Button>
        </Row>
      </Box>
    )
  }

  return null
}

function renderWorkspaceRow(
  featureId: string,
  rowKey: string,
  workspaceId: string,
  ws: WorkspaceSnapshot | undefined,
  activeView: ActiveView,
  busy: boolean,
  options: { detachBranchRefOnly?: FeatureBranchRef; matchingBranchRef?: FeatureBranchRef } = {}
) {
  if (!ws) {
    return (
      <Box key={rowKey} border radius="sm" padding="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Box grow minWidth={0}>
            <Text size="xs" muted truncate>
              已离线或移除的工作区 ({workspaceId})
            </Text>
          </Box>
          <IconButton
            icon="close"
            size="xs"
            variant="ghost"
            label={`移除工作区 ${workspaceId}`}
            disabled={busy}
            onPress={() => handleDetachWorkspace(featureId, workspaceId)}
          />
        </Row>
      </Box>
    )
  }

  const agentMeta = agentStateMeta(ws.agent.state)
  const git = ws.git
  const isLaunchAgentOpen =
    activeView.kind === 'launch-agent' &&
    activeView.featureId === featureId &&
    activeView.workspaceId === ws.id

  return (
    <Box
      key={rowKey}
      border={ws.isFocused ? 'accent' : true}
      radius="sm"
      padding="xs"
      gap="xs"
      background="muted"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Box grow minWidth={0}>
          <Text size="xs" weight="semibold" truncate>
            {ws.projectName}
          </Text>
        </Box>
        <Row gap="xs" align="center" wrap>
          {ws.isFocused ? <Badge tone="accent">当前</Badge> : null}
          <IconButton
            icon="close"
            size="xs"
            variant="ghost"
            label={`从需求移除 ${ws.projectName}`}
            disabled={busy}
            onPress={() =>
              options.detachBranchRefOnly
                ? handleDetachBranchRef(featureId, options.detachBranchRefOnly)
                : handleDetachWorkspace(featureId, ws.id, options.matchingBranchRef)
            }
          />
        </Row>
      </Row>
      <Row gap="xs" align="center" wrap>
        <Code>{ws.branch || ws.name}</Code>
      </Row>
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={agentMeta.tone}>
            {ws.agent.activeAgentName
              ? `${ws.agent.activeAgentName}:${agentMeta.label}`
              : agentMeta.label}
          </Badge>
          {git ? (
            git.error ? (
              <Badge tone="danger">Git异常</Badge>
            ) : (
              <Row gap="xs" align="center" wrap>
                <Badge tone={git.dirtyCount > 0 ? 'warning' : 'success'}>
                  {git.dirtyCount > 0 ? `改动 ${git.dirtyCount}` : '干净'}
                </Badge>
                {git.ahead !== null && git.ahead > 0 ? (
                  <Badge tone="accent">{`↑${git.ahead}`}</Badge>
                ) : null}
                {git.behind !== null && git.behind > 0 ? (
                  <Badge tone="warning">{`↓${git.behind}`}</Badge>
                ) : null}
              </Row>
            )
          ) : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          <Button
            size="xs"
            variant="outline"
            icon="next"
            disabled={busy}
            onPress={() => handleJumpWorkspace(ws.id)}
          >
            跳转
          </Button>
          <Button
            size="xs"
            variant={isLaunchAgentOpen ? 'outline' : 'ghost'}
            tone={isLaunchAgentOpen ? 'accent' : undefined}
            icon="bot"
            disabled={busy}
            onPress={() => openLaunchAgentView(featureId, ws)}
          >
            智能体
          </Button>
        </Row>
      </Row>
    </Box>
  )
}

function renderLocalBranchRow(
  featureId: string,
  ref: FeatureBranchRef,
  localBranch: LocalBranchSnapshot | undefined,
  project: ProjectSnapshot | undefined,
  busy: boolean
) {
  const key = branchKey(ref.projectId, ref.branch)
  const projectName = localBranch?.projectName || project?.name || ref.projectId
  const commitDate = formatCommitDate(localBranch?.lastCommitAt)

  return (
    <Box key={`ref:${key}`} border radius="sm" padding="xs" gap="xs" background="muted">
      <Row justify="between" align="center" gap="xs" wrap>
        <Box grow minWidth={0}>
          <Text size="xs" weight="semibold" truncate>
            {projectName}
          </Text>
        </Box>
        <IconButton
          icon="close"
          size="xs"
          variant="ghost"
          label={`从需求移除 ${projectName} ${ref.branch}`}
          disabled={busy}
          onPress={() => handleDetachBranchRef(featureId, ref)}
        />
      </Row>
      <Row gap="xs" align="center" wrap>
        <Code>{ref.branch}</Code>
      </Row>
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">本地分支 · 未检出</Badge>
          {commitDate ? (
            <Text size="xs" muted>
              提交 {commitDate}
            </Text>
          ) : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          <Button
            size="xs"
            variant="outline"
            icon="branch"
            disabled={busy}
            onPress={() => handleCheckoutBranch(ref.projectId, ref.branch)}
          >
            切分支
          </Button>
          <Button
            size="xs"
            variant="ghost"
            icon="add"
            disabled={busy}
            onPress={() => handleCreateWorktreeFromBranch(featureId, ref.projectId, ref.branch)}
          >
            建 Worktree
          </Button>
        </Row>
      </Row>
    </Box>
  )
}

async function loadBots(featureId: string): Promise<void> {
  const seq = ++botRequestSeq
  set(botsAtom, null)
  set(botNameAtom, '')
  const hostId = targetWindows(featureId)
  const bots = (await plugin.request('bot.list').catch(() => [])).filter(b => !b.paused && (!hostId || b.hostId === hostId))
  if (seq !== botRequestSeq || read(crossAgentDrawerFeatureIdAtom) !== featureId) return
  set(botsAtom, bots)
  const local = bots.filter(b => !b.hostId)
  const preferred = (hostId ? bots.find(b => b.name === 'PM-win') : undefined) ?? local.find(b => b.name === 'PM-mac') ?? local.find(b => b.name === 'PM') ?? local[0]
  set(botNameAtom, preferred ? botKey(preferred) : '')
}

function renderCrossAgentDrawer(feature: FeatureGroup, busy: boolean) {
  const bots = read(botsAtom)
  const remote = bots?.find(b => botKey(b) === read(botNameAtom) && b.hostId)
  const preview = read(crossPreviewAtom)
  const matchingPreview = preview && preview.featureId === feature.id ? preview : null
  const previewLoading = read(crossPreviewLoadingAtom)
  const previewError = read(crossPreviewErrorAtom)
  const includeGit = read(crossIncludeGitAtom)
  const includeConversations = read(crossIncludeConversationsAtom)
  const showPreview = read(crossShowPreviewAtom)

  return (
    <Box border="accent" radius="sm" padding="xs" gap="xs" background="muted">
      <Row justify="between" align="center" gap="xs" wrap>
        <Text size="xs" weight="semibold">
          跨仓上下文智能体
        </Text>
        <Button
          size="xs"
          variant="ghost"
          icon={showPreview ? 'collapse' : 'expand'}
          disabled={busy || !!remote || previewLoading || !matchingPreview}
          onPress={() => update(crossShowPreviewAtom, (v) => !v)}
        >
          {showPreview ? '收起上下文' : '预览上下文'}
        </Button>
      </Row>

      {bots === null ? (
        <Spinner label="正在加载 Bot…" />
      ) : bots.length ? (
        <Select
          label="目标 Bot"
          value={read(botNameAtom)}
          options={bots.map(b => ({ value: botKey(b), label: `${b.hostName || '本机'} · ${b.name}` }))}
          disabled={busy}
          onChange={v => set(botNameAtom, v)}
        />
      ) : (
        <Text size="xs" tone="warning">
          暂无可用 Bot，请先在 Orca 中创建或启用 Bot（如 PM），再重新打开此抽屉。
        </Text>
      )}

      {remote ? (
        <Box border padding="xs"><Text tone="warning">仅将以下标题和任务说明发送至 {remote.hostName}。请核对敏感内容。</Text><Code block>{feature.name + '\n' + remoteBody(feature, read(snapshotAtom)?.windows, read(crossUserPromptAtom))}</Code></Box>
      ) : previewLoading ? (
        <Spinner label="正在汇总各仓 Git 与对话上下文..." />
      ) : previewError ? (
        <Row justify="between" align="center" gap="xs" wrap>
          <Text size="xs" tone="danger">
            上下文采集失败：{previewError}
          </Text>
          <Button
            size="xs"
            variant="ghost"
            icon="refresh"
            disabled={busy}
            onPress={() => void loadCrossAgentPreview(feature.id)}
          >
            重试
          </Button>
        </Row>
      ) : matchingPreview ? (
        <Row gap="xs" align="center" wrap>
          <Badge tone="accent">{`${matchingPreview.repoCount} 仓`}</Badge>
          <Badge tone="neutral">{`${matchingPreview.commitCount} 条提交`}</Badge>
          {matchingPreview.dirtyRepoCount > 0 ? (
            <Badge tone="warning">{`${matchingPreview.dirtyRepoCount} 仓有改动`}</Badge>
          ) : null}
          <Badge tone="neutral">{`${matchingPreview.conversationCount} 条历史对话`}</Badge>
        </Row>
      ) : null}

      {!remote && <Stack gap="xs">
        <Checkbox
          label="带入各仓 Git 提交与改动"
          checked={includeGit}
          disabled={busy}
          onChange={(checked) => handleToggleCrossContextOption(feature.id, 'git', checked)}
        />
        <Checkbox
          label="带入各仓历史对话摘要"
          checked={includeConversations}
          disabled={busy}
          onChange={(checked) =>
            handleToggleCrossContextOption(feature.id, 'conversations', checked)
          }
        />
      </Stack>}

      {!remote && showPreview && matchingPreview ? (
        <Box border radius="sm" padding="xs" maxHeight={200} scroll="y" background="card">
          <Code block>{matchingPreview.previewMarkdown}</Code>
        </Box>
      ) : null}

      <Textarea
        label="本次任务说明（可选）"
        placeholder="例如：基于上面两个仓的改动，继续联调或补充边界处理..."
        rows={2}
        value={read(crossUserPromptAtom)}
        disabled={busy}
        onChange={(v) => set(crossUserPromptAtom, v)}
      />

      <Row justify="end" gap="xs" wrap>
        <Button size="xs" variant="ghost" disabled={busy} onPress={closeCrossAgentDrawer}>
          取消
        </Button>
        <Button
          size="xs"
          tone="accent"
          icon="bot"
          disabled={busy || (!remote && previewLoading) || !read(botNameAtom)}
          onPress={() => handleLaunchCrossAgentSubmit(feature.id)}
        >
          交给 Bot
        </Button>
      </Row>
    </Box>
  )
}

function renderFeatureCard(
  feature: FeatureGroup,
  snapshot: DashboardSnapshot,
  projectById: ReadonlyMap<string, ProjectSnapshot>,
  localBranchByKey: ReadonlyMap<string, LocalBranchSnapshot>,
  worktreeByProjectBranch: ReadonlyMap<string, WorkspaceSnapshot>,
  activeView: ActiveView,
  busy: boolean
) {
  const isFocused = snapshot.focus?.featureId === feature.id
  const meta = statusMeta(feature.status)
  const confirmingDelete = read(confirmDeleteAtom) === feature.id
  const removal = confirmingDelete ? read(removalAtom) : null
  const linked = confirmingDelete ? feature.workspaceIds.map(id => snapshot.workspaces[id])
    .filter(ws => ws?.kind === 'worktree') : []
  const isCrossDrawerOpen = read(crossAgentDrawerFeatureIdAtom) === feature.id
  const isBatchOpen = activeView.kind === 'batch-create' && activeView.featureId === feature.id
  const isAttachOpen = activeView.kind === 'attach-workspace' && activeView.featureId === feature.id
  const isAddMrOpen = activeView.kind === 'add-mr' && activeView.featureId === feature.id
  const isEditOpen = activeView.kind === 'edit-feature' && activeView.featureId === feature.id

  const branchRefs = feature.branchRefs ?? []
  const branchRefByKey = new Map<string, FeatureBranchRef>()
  for (const ref of branchRefs) {
    branchRefByKey.set(branchKey(ref.projectId, ref.branch), ref)
  }

  const renderedWorkspaceIds = new Set<string>(feature.workspaceIds)
  const extraBranchRows: {
    ref: FeatureBranchRef
    matchedWs: WorkspaceSnapshot | undefined
  }[] = []

  let unCheckedOutCount = 0
  for (const ref of branchRefs) {
    const key = branchKey(ref.projectId, ref.branch)
    const matchedWs = worktreeByProjectBranch.get(key)
    if (matchedWs && renderedWorkspaceIds.has(matchedWs.id)) {
      continue
    }
    if (!matchedWs) {
      unCheckedOutCount += 1
    }
    extraBranchRows.push({ ref, matchedWs })
  }

  const totalItemCount = feature.workspaceIds.length + extraBranchRows.length

  return (
    <Box
      key={feature.id}
      border={isFocused ? 'accent' : true}
      radius="md"
      padding="sm"
      gap="xs"
      background="card"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Box grow minWidth={0}>
          <Text weight="semibold" truncate>
            {feature.name}
          </Text>
        </Box>
        <Row gap="xs" align="center" wrap>
          {feature.status !== 'archived' ? (
            isFocused ? (
              <Button
                size="xs"
                variant="outline"
                tone="accent"
                icon="close"
                disabled={busy}
                onPress={handleExitFocus}
              >
                退出专注
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                icon="filter"
                disabled={busy || totalItemCount === 0}
                onPress={() => handleEnterFocus(feature.id)}
              >
                专注
              </Button>
            )
          ) : null}
        </Row>
      </Row>

      <Row gap="xs" align="center" wrap>
        <Badge tone={meta.tone}>{meta.label}</Badge>
        <Badge>{totalItemCount} 仓</Badge>
        {unCheckedOutCount > 0 ? <Badge tone="neutral">{unCheckedOutCount} 未检出</Badge> : null}
        {isFocused ? <Badge tone="accent">专注中</Badge> : null}
      </Row>

      {feature.notes ? (
        <Text size="xs" muted>
          {feature.notes}
        </Text>
      ) : null}

      {feature.mrLinks.length > 0 ? (
        <Row gap="xs" align="center" wrap>
          {feature.mrLinks.map((link) => (
            <Row key={link.id} gap="none" align="center" wrap>
              <Button
                size="xs"
                variant="ghost"
                tone="accent"
                icon="open-external"
                onPress={() => handleOpenMrLink(link.url)}
              >
                {link.label}
              </Button>
              <IconButton
                icon="close"
                size="xs"
                variant="ghost"
                label={`删除链接 ${link.label}`}
                disabled={busy}
                onPress={() => handleRemoveMrLink(feature.id, link.id)}
              />
            </Row>
          ))}
        </Row>
      ) : null}

      {listGroup(['local-card',feature.id], '关联工作区和分支', totalItemCount, () => <Stack gap="xs">
        {totalItemCount === 0 ? (
          <Text size="xs" muted>
            暂未关联仓库工作区或分支，点击下方「关联仓」或「批量建分支」添加。
          </Text>
        ) : (
          <Stack gap="xs">
            {feature.workspaceIds.map((wsId) => {
              const ws = snapshot.workspaces[wsId]
              const matchingRef =
                ws?.projectId && ws.branch
                  ? branchRefByKey.get(branchKey(ws.projectId, ws.branch))
                  : undefined
              return renderWorkspaceRow(feature.id, `ws:${wsId}`, wsId, ws, activeView, busy, {
                matchingBranchRef: matchingRef
              })
            })}
            {extraBranchRows.map(({ ref, matchedWs }) => {
              const key = branchKey(ref.projectId, ref.branch)
              if (matchedWs) {
                return renderWorkspaceRow(
                  feature.id,
                  `ref-ws:${key}`,
                  matchedWs.id,
                  matchedWs,
                  activeView,
                  busy,
                  { detachBranchRefOnly: ref }
                )
              }
              return renderLocalBranchRow(
                feature.id,
                ref,
                localBranchByKey.get(key),
                projectById.get(ref.projectId),
                busy
              )
            })}
          </Stack>
        )}
      </Stack>)}

      {(snapshot.batchJobs ?? []).filter(job => job.featureId === feature.id).map(job => (
        <Box key={job.jobId} border radius="sm" padding="xs" gap="xs">
          <Text size="xs" weight="semibold">
            {job.branchName} · {job.results.filter(r => r.status !== 'creating').length}/{job.results.length}
          </Text>
          {listGroup(['batch',feature.id,job.jobId], '工作区创建结果', job.results.length, () => <Stack gap="xs">{job.results.map(r => (
            <Text key={r.projectId} size="xs" tone={r.status === 'failed' ? 'danger' : 'neutral'}>
              {`${r.projectName} · ${r.status === 'creating' ? '创建中' : r.status === 'skipped' ? '跳过' : r.ok ? '成功' : '失败'}${r.error ? ' · ' + r.error : ''}`}
            </Text>
          ))}</Stack>)}
        </Box>
      ))}

      {feature.crossAgent ? (
        <Box border="accent" radius="sm" padding="xs" background="muted">
          <Row justify="between" align="center" gap="xs" wrap>
            <Row gap="xs" align="center" wrap>
              <Button
                size="xs"
                variant="outline"
                tone="accent"
                icon="agent"
                disabled={busy}
                onPress={() => handleFocusCrossAgent(feature.id)}
              >
                切回跨仓会话
              </Button>
              <Badge tone="accent">{feature.crossAgent.agent}</Badge>
              {feature.crossAgent.surface === 'bot' ? (
                <Badge tone="accent">{`Bot · ${feature.crossAgent.hostId ? feature.crossAgent.hostWorkspaceName + ' · ' : ''}${feature.crossAgent.botName}`}</Badge>
              ) : <Badge tone={surfaceBadgeMeta(feature.crossAgent.surface).tone}>
                {surfaceBadgeMeta(feature.crossAgent.surface).label}
              </Badge>}
              <RelativeTime at={feature.crossAgent.launchedAt} format="short" muted />
            </Row>
            <IconButton
              icon="close"
              size="xs"
              variant="ghost"
              label={`解绑跨仓会话 ${feature.name}`}
              disabled={busy}
              onPress={() => handleClearCrossAgent(feature.id)}
            />
          </Row>
        </Box>
      ) : null}

      <Separator />

      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" wrap>
          {feature.status !== 'archived' ? (
            <Row gap="xs" wrap>
              <Button
                size="xs"
                variant={isCrossDrawerOpen ? 'outline' : 'ghost'}
                tone={isCrossDrawerOpen ? 'accent' : undefined}
                icon="bot"
                disabled={busy || totalItemCount === 0}
                onPress={() => toggleCrossAgentDrawer(feature.id)}
              >
                跨仓智能体
              </Button>
              <Button
                size="xs"
                variant={isBatchOpen ? 'outline' : 'ghost'}
                tone={isBatchOpen ? 'accent' : undefined}
                icon="branch"
                disabled={busy}
                onPress={() => openBatchCreateView(feature.id)}
              >
                批量建分支
              </Button>
              <Button
                size="xs"
                variant={isAttachOpen ? 'outline' : 'ghost'}
                tone={isAttachOpen ? 'accent' : undefined}
                icon="add"
                disabled={busy}
                onPress={() => openAttachWorkspaceView(feature.id)}
              >
                关联仓
              </Button>
              <Button
                size="xs"
                variant={isAddMrOpen ? 'outline' : 'ghost'}
                tone={isAddMrOpen ? 'accent' : undefined}
                icon="link"
                disabled={busy}
                onPress={() => openAddMrView(feature.id)}
              >
                MR
              </Button>
            </Row>
          ) : null}
          <Button
            size="xs"
            variant={isEditOpen ? 'outline' : 'ghost'}
            tone={isEditOpen ? 'accent' : undefined}
            icon="edit"
            disabled={busy}
            onPress={() => openEditFeatureView(feature)}
          >
            编辑
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onPress={() => handleArchiveToggle(feature)}
          >
            {feature.status === 'archived' ? '取消归档' : '归档'}
          </Button>
        </Row>

        {confirmingDelete && (linked.length > 0 || removal) ? (
          jsx(Checkbox, {
            label: '一并删除关联 Worktree',
            description: '仅限直接关联的工作树',
            checked: Boolean(removal),
            disabled: busy,
            onChange: async checked => {
              set(removalAtom, null)
              if (!checked) return
              const plan = await runAction(() => plugin.request('feature.prepareRemoval', {
                id: feature.id, workspaceIds: linked.map(ws => ws.id)
              }))
              if (plan) set(removalAtom, plan)
              else set(confirmDeleteAtom, null)
            }
          } satisfies CheckboxProps)
        ) : null}
        {confirmingDelete && (linked.length || removal) ? listGroup(['removal',feature.id], '待确认工作区',
          removal?.targets.length ?? linked.length, () => <Text size="xs">{
            (removal?.targets ?? linked.map(ws => ws.projectName + ' · ' + ws.branch + ' · ' + ws.path)).join('\n')
          }</Text>) : null}
        {removal ? jsx(Checkbox, {
          label: '同时删除对应的本地分支',
          description: '仅删除 Orca 能确认已合并的本地分支，其他分支保留。',
          checked: removal.deleteBranches === true,
          disabled: busy,
          onChange: checked => set(removalAtom, { ...removal, deleteBranches: checked })
        } satisfies CheckboxProps) : null}
        {confirmingDelete ? (
          <Row gap="xs" wrap>
            <Button
              size="xs"
              tone="danger"
              disabled={busy}
              onPress={() => handleDeleteFeature(feature.id)}
            >
              确认删除
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onPress={() => {
                set(removalAtom, null)
                set(confirmDeleteAtom, null)
              }}
            >
              取消
            </Button>
          </Row>
        ) : (
          <IconButton
            icon="delete"
            size="xs"
            variant="ghost"
            tone="danger"
            label={`删除需求 ${feature.name}`}
            disabled={busy}
            onPress={() => {
              set(removalAtom, null)
              set(confirmDeleteAtom, feature.id)
            }}
          />
        )}
      </Row>

      {isCrossDrawerOpen
        ? renderCrossAgentDrawer(feature, busy)
        : renderCardInlineView(feature, activeView, snapshot, busy)}
    </Box>
  )
}

function renderFeatureList(
  features: readonly FeatureGroup[],
  snapshot: DashboardSnapshot,
  projectById: ReadonlyMap<string, ProjectSnapshot>,
  localBranchByKey: ReadonlyMap<string, LocalBranchSnapshot>,
  worktreeByProjectBranch: ReadonlyMap<string, WorkspaceSnapshot>,
  tab: 'active' | 'archived',
  activeView: ActiveView,
  busy: boolean
) {
  if (features.length === 0) {
    const hasSearch = read(searchAtom).trim().length > 0
    return (
      <EmptyState
        icon="layers"
        title={
          hasSearch
            ? '没有匹配的需求'
            : tab === 'active'
              ? '还没有进行中的需求'
              : '暂无已归档需求'
        }
        description={
          hasSearch
            ? '尝试换个关键词搜索需求名、仓库或分支。'
            : tab === 'active'
              ? '你可以新建需求、批量跨仓建分支，或通过「自动归组」一键聚合现有分支。'
              : '归档后的需求会保存在这里，随时可以恢复。'
        }
      >
        {!hasSearch && tab === 'active' ? (
          <Row gap="xs" wrap>
            <Button size="xs" tone="accent" icon="add" onPress={openCreateFeatureView}>
              新建需求
            </Button>
            {snapshot.autoGroups.length > 0 ? (
              <Button size="xs" variant="outline" icon="branch" onPress={toggleAutoGroupView}>
                按分支自动归组 ({snapshot.autoGroups.length})
              </Button>
            ) : null}
          </Row>
        ) : null}
      </EmptyState>
    )
  }

  return (
    <Stack gap="sm">
      {features.map((feature) =>
        renderFeatureCard(
          feature,
          snapshot,
          projectById,
          localBranchByKey,
          worktreeByProjectBranch,
          activeView,
          busy
        )
      )}
    </Stack>
  )
}

// --- Panel Lifecycle ---
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('hub.updated', (next) => {
      set(snapshotAtom, next)
      set(loadingAtom, false)
    })
  )
  void refreshSnapshot(true)
  const initialCrossDrawerId = read(crossAgentDrawerFeatureIdAtom)
  if (initialCrossDrawerId) {
    void loadBots(initialCrossDrawerId)
    if (!targetWindows(initialCrossDrawerId)) void loadCrossAgentPreview(initialCrossDrawerId)
  }
}

export default function Panel() {
  const snapshot = read(snapshotAtom)
  const loading = read(loadingAtom)
  const busy = read(busyAtom)
  const search = read(searchAtom)
  const currentTab = read(tabAtom)
  const activeView = read(activeViewAtom)
  const feedback = read(feedbackAtom)

  const autoGroupCount = snapshot?.autoGroups.length ?? 0

  const projectById = new Map<string, ProjectSnapshot>()
  const localBranchByKey = new Map<string, LocalBranchSnapshot>()
  const worktreeByProjectBranch = new Map<string, WorkspaceSnapshot>()

  if (snapshot) {
    for (const p of snapshot.projects) {
      projectById.set(p.id, p)
    }
    for (const lb of snapshot.localBranches ?? []) {
      localBranchByKey.set(lb.key, lb)
    }
    for (const ws of Object.values(snapshot.workspaces)) {
      if (ws.kind === 'worktree' && ws.projectId && ws.branch) {
        const key = branchKey(ws.projectId, ws.branch)
        if (!worktreeByProjectBranch.has(key)) {
          worktreeByProjectBranch.set(key, ws)
        }
      }
    }
  }

  const allActiveFeatures = (snapshot?.features ?? []).filter((f) => f.status !== 'archived')
  const allArchivedFeatures = (snapshot?.features ?? []).filter((f) => f.status === 'archived')

  const filteredActive = snapshot
    ? allActiveFeatures.filter((f) => matchesSearch(f, search, snapshot.workspaces, projectById))
    : []
  const filteredArchived = snapshot
    ? allArchivedFeatures.filter((f) => matchesSearch(f, search, snapshot.workspaces, projectById))
    : []

  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs" wrap>
          <Heading level={2}>跨项目需求管家</Heading>
          <IconButton
            icon="refresh"
            size="xs"
            variant="ghost"
            label="刷新状态"
            disabled={busy}
            onPress={() => refreshSnapshot(true)}
          />
        </Row>
        <Row gap="xs" align="center" wrap>
          <Button
            size="xs"
            tone="accent"
            icon="add"
            disabled={busy}
            onPress={openCreateFeatureView}
          >
            新建
          </Button>
          <Button
            size="xs"
            variant="outline"
            icon="branch"
            disabled={busy}
            onPress={toggleAutoGroupView}
          >
            {autoGroupCount > 0 ? `自动归组 (${autoGroupCount})` : '自动归组'}
          </Button>
        </Row>
      </Stack>

      {snapshot?.focus ? (
        <Callout
          tone="accent"
          icon="filter"
          title={`当前专注：${snapshot.focus.featureName}（已隐藏 ${snapshot.focus.hiddenCount} 个无关仓）`}
        >
          <Row justify="between" align="center" gap="xs" wrap>
            <Text size="xs">
              左侧栏仅展示当前需求关联仓（共 {snapshot.focus.totalGitProjects} 个 Git 仓）
            </Text>
            <Button
              size="xs"
              variant="outline"
              tone="accent"
              icon="close"
              disabled={busy}
              onPress={handleExitFocus}
            >
              恢复
            </Button>
          </Row>
        </Callout>
      ) : null}

      {feedback ? (
        <Callout tone={feedback.tone} title={feedback.title}>
          <Stack gap="xs">
            {feedback.details?.map((line, index) => (
              <Text key={index} size="xs">
                {line}
              </Text>
            ))}
            <Row justify="end">
              <Button
                size="xs"
                variant="ghost"
                onPress={() => set(feedbackAtom, null)}
              >
                关闭提示
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {snapshot?.windowsError ? <Text tone="warning">{'Windows · ' + snapshot.windowsError + '（保留上次成功数据）'}</Text> : null}
      {snapshot?.windows ? <Box border padding="xs" gap="xs">
        <Text weight="semibold">{`Windows · ${snapshot.windows.cards.length} 需求 · ${snapshot.windows.projects.length} 项目 · ${snapshot.windows.workspaces.length} 工作区`}</Text>
        <Text size="xs">{['清单', snapshot.windows.inventoryAt ? new Date(snapshot.windows.inventoryAt).toLocaleString() : '尚未同步', '需求', snapshot.windows.cardsAt ? new Date(snapshot.windows.cardsAt).toLocaleString() : '尚未同步'].join(' · ')}</Text>
        {listGroup(['windows',snapshot.windows.hostId], 'Windows 同步需求', snapshot.windows.cards.length, () => <Stack gap="xs">{mirrorFeatures(snapshot.windows).filter(f => !search || [f.name,f.notes,...selectedLines(f.remoteRefs || [],snapshot.windows)].join(' ').toLowerCase().includes(search.toLowerCase())).map(f =>
          <Box key={f.id} border padding="xs"><Text weight="semibold">{f.name + ' · ' + statusMeta(f.status).label}</Text>
            {f.notes ? <Text size="xs">{f.notes}</Text> : null}
            {listGroup(['windows-card',f.id], 'Windows 关联项目、工作区和分支',
              (f.remoteRefs?.length || 0) + (f.windowsBranches?.length || 0), () => <Text size="xs">{
                [...selectedLines(f.remoteRefs || [],snapshot.windows), ...(f.windowsBranches || []).map(b =>
                  (snapshot.windows?.projects.find(p => p.id === b.projectId)?.name || b.projectId) + ' · ' + b.branch)].join('\n') || '暂无关联'
              }</Text>)}
            {snapshot.windowsBindings?.[f.id] ? <Button size="xs" onPress={() => handleFocusCrossAgent(f.id)}>切回 Windows 会话</Button> :
              <Button size="xs" onPress={() => toggleCrossAgentDrawer(f.id)}>预览 Windows 交接</Button>}
            {read(crossAgentDrawerFeatureIdAtom) === f.id ? renderCrossAgentDrawer(f,busy) : null}
          </Box>)}</Stack>)}
      </Box> : null}
      {snapshot ? renderGlobalActiveView(activeView, snapshot, busy) : null}

      <Input
        label="搜索需求或仓库"
        labelHidden
        type="search"
        placeholder="搜索需求名、备注、仓库名或分支..."
        value={search}
        onChange={(v) => set(searchAtom, v)}
      />

      {loading && !snapshot ? (
        <Skeleton shape="block" lines={5} label="正在加载跨项目需求..." />
      ) : snapshot ? (
        <Tabs
          label="需求状态分组"
          value={currentTab}
          onChange={(value) => set(tabAtom, value === 'archived' ? 'archived' : 'active')}
        >
          <Tab value="active" label={`进行中 (${allActiveFeatures.length})`}>
            {renderFeatureList(
              filteredActive,
              snapshot,
              projectById,
              localBranchByKey,
              worktreeByProjectBranch,
              'active',
              activeView,
              busy
            )}
          </Tab>
          <Tab value="archived" label={`已归档 (${allArchivedFeatures.length})`}>
            {renderFeatureList(
              filteredArchived,
              snapshot,
              projectById,
              localBranchByKey,
              worktreeByProjectBranch,
              'archived',
              activeView,
              busy
            )}
          </Tab>
        </Tabs>
      ) : (
        <EmptyState
          icon="warning"
          title="暂时无法加载需求数据"
          description="请点击刷新重试。"
        >
          <Button size="xs" icon="refresh" onPress={() => refreshSnapshot(true)}>
            重新加载
          </Button>
        </EmptyState>
      )}
    </Stack>
  )
}
