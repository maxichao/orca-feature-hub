// Worker process for 跨项目需求管家 (local.feature-hub).
// Coordinates persistent feature state, local Git branch scanning, safe branch checkout,
// live Git & agent status, batch worktree creation, sidebar focus mode, status bar updates,
// and Orca workspace/agent event subscriptions.
import type { Disposable, HostErrorCode, OrcaWorkerApi } from 'orca/worker'
import {
  buildCrossRepoPrompt,
  collectFeatureContext,
  writeCrossRepoContextFile,
  type ContextRepoTarget
} from './context'
import {
  collectGitStatuses,
  collectLocalBranches,
  isLocalHost,
  safeCheckoutBranch,
  type ScannedLocalBranch
} from './git'
import type {
  AgentState,
  AgentSummary,
  BatchCreateRepoResult,
  CrossAgentTargetOption,
  DashboardSnapshot,
  FeatureCrossAgent,
  FeatureGroup,
  FeatureHubStoredState,
  FocusProjectSnapshot,
  FocusSummary,
  GitRepoStatus,
  LocalBranchSnapshot,
  ProjectSnapshot,
  WorkspaceSnapshot
} from './protocol'
import {
  addMrLinkToFeature,
  attachItemsToFeature,
  branchRefKey,
  createFeature,
  deleteFeature,
  deriveWorktreeName,
  detachBranchRefFromFeature,
  detachWorkspaceFromFeature,
  discoverAutoGroups,
  isMainlineBranch,
  loadState,
  removeMrLinkFromFeature,
  removeWorkspaceFromAllFeatures,
  saveState,
  setFeatureCrossAgent,
  updateFeature
} from './store'

const STATUS_BAR_ID = 'focus-status'
const GIT_CACHE_TTL_MS = 5000
const BRANCH_CACHE_TTL_MS = 5000

const activeDisposables: Disposable[] = []

function workerError(code: HostErrorCode, message: string): Error & { code: HostErrorCode } {
  const err = new Error(message) as Error & { code: HostErrorCode }
  err.code = code
  return err
}

function normalizeHostKey(hostId: string | null | undefined): string {
  return hostId && hostId.length > 0 ? hostId : 'local'
}

function normalizePathForCompare(p: string): string {
  const normalized = p.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function normalizeBranchName(branch: string | null | undefined): string | null {
  if (!branch) return null
  const cleaned = branch.trim().replace(/^refs\/heads\//i, '')
  return cleaned.length > 0 ? cleaned : null
}

function normalizeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function defaultAgentSummary(): AgentSummary {
  return {
    state: 'inactive',
    unread: false,
    terminalCount: 0,
    lastActivityAt: null,
    activeAgentName: null,
    activeAgentTitle: null
  }
}

function findMainWorkspaceId(
  project: Pick<ProjectSnapshot, 'id' | 'path'>,
  workspaces: readonly Pick<WorkspaceSnapshot, 'id' | 'kind' | 'projectId' | 'path'>[]
): string | null {
  if (!project.path) return null
  const targetPath = normalizePathForCompare(project.path)
  for (const ws of workspaces) {
    if (ws.kind !== 'worktree') continue
    if (ws.projectId !== project.id) continue
    if (normalizePathForCompare(ws.path) === targetPath) {
      return ws.id
    }
  }
  return null
}

export default function activate(orca: OrcaWorkerApi): void {
  const disposables: Disposable[] = []
  const gitCache = new Map<string, { status: GitRepoStatus | null; checkedAt: number }>()
  const branchCache = new Map<string, { branches: ScannedLocalBranch[]; checkedAt: number }>()
  let inFlightRefresh: Promise<DashboardSnapshot> | null = null

  async function fetchProjects(): Promise<ProjectSnapshot[]> {
    const res = await orca.host.call('project.list')
    return (res.projects ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      hostId: p.hostId ?? null,
      path: p.path,
      hidden: Boolean(p.hidden)
    }))
  }

  async function fetchFocusedWorkspaceId(): Promise<string | null> {
    try {
      const ctx = await orca.host.call('workspace.readContext')
      return ctx?.workspaceId ?? null
    } catch {
      return null
    }
  }

  async function enrichActiveAgents(
    workspaces: Record<string, WorkspaceSnapshot>,
    targetIds: readonly string[]
  ): Promise<void> {
    if (!orca.host.has('agents.list') || orca.api.minor < 10) {
      return
    }
    const candidates = targetIds.filter((id) => {
      const ws = workspaces[id]
      return ws && (ws.agent.state === 'working' || ws.agent.state === 'permission')
    })
    if (candidates.length === 0) return

    await Promise.all(
      candidates.map(async (workspaceId) => {
        try {
          const res = await orca.host.call('agents.list', { workspaceId })
          const agents = res.agents ?? []
          const active =
            agents.find((a) => a.state === 'blocked' || a.state === 'waiting') ??
            agents.find((a) => a.state === 'working') ??
            agents[0]
          if (active) {
            const ws = workspaces[workspaceId]
            if (ws) {
              ws.agent.activeAgentName = active.agent ?? null
              ws.agent.activeAgentTitle = active.title ?? null
            }
          }
        } catch {
          // Graceful degradation: keep status from workspace.list
        }
      })
    )
  }

  async function syncStatusBar(snapshot: DashboardSnapshot): Promise<void> {
    if (!orca.host.has('statusBar.update')) {
      return
    }
    try {
      if (!snapshot.focus) {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ID,
          visible: false
        })
        return
      }
      const feature = snapshot.features.find((f) => f.id === snapshot.focus?.featureId)
      const wsIds = new Set<string>(feature?.workspaceIds ?? [])
      const branchByKey = new Map<string, LocalBranchSnapshot>()
      for (const lb of snapshot.localBranches) {
        branchByKey.set(lb.key, lb)
      }

      let extraUncheckedCount = 0
      for (const ref of feature?.branchRefs ?? []) {
        const matched = branchByKey.get(branchRefKey(ref.projectId, ref.branch))
        if (matched?.checkedOut && matched.workspaceId) {
          wsIds.add(matched.workspaceId)
        } else {
          extraUncheckedCount += 1
        }
      }

      let activeCount = 0
      for (const id of wsIds) {
        const ws = snapshot.workspaces[id]
        if (ws && (ws.agent.state === 'working' || ws.agent.state === 'permission')) {
          activeCount += 1
        }
      }
      const totalCount = wsIds.size + extraUncheckedCount
      const countText = activeCount > 0 ? `${totalCount}仓 · ${activeCount}运行` : `${totalCount}仓`
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        visible: true,
        icon: 'filter',
        tone: 'accent',
        text: `专注: ${snapshot.focus.featureName} (${countText})`,
        tooltip: `跨项目需求管家 · 当前专注「${snapshot.focus.featureName}」，已隐藏 ${snapshot.focus.hiddenCount} 个无关仓`
      })
    } catch {
      // Status bar is desktop-only; ignore errors on unsupported clients.
    }
  }

  async function buildSnapshot(
    options: { refreshGit?: boolean; stateOverride?: FeatureHubStoredState } = {}
  ): Promise<DashboardSnapshot> {
    const refreshGit = options.refreshGit ?? false
    const [state, projects, wsRes, focusedWorkspaceId] = await Promise.all([
      options.stateOverride ? Promise.resolve(options.stateOverride) : loadState(orca.storage),
      fetchProjects(),
      orca.host.call('workspace.list', { includeStatus: true }),
      fetchFocusedWorkspaceId()
    ])

    const projectById = new Map<string, ProjectSnapshot>()
    for (const project of projects) {
      projectById.set(project.id, project)
    }

    const workspaces: Record<string, WorkspaceSnapshot> = {}
    const workspaceList: WorkspaceSnapshot[] = []
    const worktreeByProjectBranch = new Map<string, WorkspaceSnapshot>()

    for (const raw of wsRes.workspaces ?? []) {
      const project = raw.projectId ? projectById.get(raw.projectId) : undefined
      const projectName = raw.project || project?.name || raw.name
      const agentState: AgentState = raw.status?.state ?? 'inactive'
      const agent: AgentSummary = raw.status
        ? {
            state: agentState,
            unread: Boolean(raw.status.unread),
            terminalCount: raw.status.terminalCount ?? 0,
            lastActivityAt: raw.status.lastActivityAt ?? null,
            activeAgentName: null,
            activeAgentTitle: null
          }
        : defaultAgentSummary()

      const normalizedBranch = normalizeBranchName(raw.branch)
      const ws: WorkspaceSnapshot = {
        id: raw.id,
        kind: raw.kind,
        name: raw.name,
        projectId: raw.projectId ?? null,
        projectName,
        path: raw.path,
        branch: normalizedBranch,
        hostId: raw.hostId ?? project?.hostId ?? null,
        git: null,
        agent,
        isFocused: focusedWorkspaceId !== null && raw.id === focusedWorkspaceId
      }
      workspaces[ws.id] = ws
      workspaceList.push(ws)

      if (ws.kind === 'worktree' && ws.projectId && ws.branch) {
        const key = branchRefKey(ws.projectId, ws.branch)
        if (!worktreeByProjectBranch.has(key)) {
          worktreeByProjectBranch.set(key, ws)
        }
      }
    }

    // Track workspaces referenced directly by workspaceIds OR indirectly via checked-out branchRefs.
    const assignedActiveIds = new Set<string>()
    for (const feature of state.features) {
      if (feature.status === 'archived') continue
      for (const wsId of feature.workspaceIds) {
        assignedActiveIds.add(wsId)
      }
      for (const ref of feature.branchRefs ?? []) {
        const matched = worktreeByProjectBranch.get(branchRefKey(ref.projectId, ref.branch))
        if (matched) {
          assignedActiveIds.add(matched.id)
        }
      }
    }

    // Scan local git branches across all local git projects with caching and bounded concurrency.
    const now = Date.now()
    const branchScanTargets: { id: string; path: string; hostId: string | null }[] = []
    const scannedByProject = new Map<string, ScannedLocalBranch[]>()

    for (const project of projects) {
      if (project.kind !== 'git') continue
      if (!isLocalHost(project.hostId)) continue
      const cached = branchCache.get(project.id)
      if (!refreshGit && cached && now - cached.checkedAt < BRANCH_CACHE_TTL_MS) {
        scannedByProject.set(project.id, cached.branches)
      } else {
        branchScanTargets.push({ id: project.id, path: project.path, hostId: project.hostId })
      }
    }

    const gitTargets: { id: string; path: string; hostId: string | null }[] = []
    for (const wsId of assignedActiveIds) {
      const ws = workspaces[wsId]
      if (!ws || ws.kind !== 'worktree') continue
      const cached = gitCache.get(ws.id)
      if (!refreshGit && cached && now - cached.checkedAt < GIT_CACHE_TTL_MS) {
        ws.git = cached.status
      } else {
        gitTargets.push({ id: ws.id, path: ws.path, hostId: ws.hostId })
      }
    }

    const [freshGit, freshBranches] = await Promise.all([
      gitTargets.length > 0 ? collectGitStatuses(gitTargets) : Promise.resolve({}),
      branchScanTargets.length > 0 ? collectLocalBranches(branchScanTargets) : Promise.resolve({})
    ])

    const checkedAt = Date.now()
    for (const [id, status] of Object.entries(freshGit)) {
      gitCache.set(id, { status, checkedAt })
      if (workspaces[id]) {
        workspaces[id].git = status
      }
    }
    for (const [projectId, branches] of Object.entries(freshBranches)) {
      branchCache.set(projectId, { branches, checkedAt })
      scannedByProject.set(projectId, branches)
    }

    await enrichActiveAgents(workspaces, [...assignedActiveIds])

    // Cross-reference scanned local branches with active worktrees and main repo worktrees.
    const mainWorkspaceByProject = new Map<string, string | null>()
    for (const project of projects) {
      if (project.kind === 'git') {
        mainWorkspaceByProject.set(project.id, findMainWorkspaceId(project, workspaceList))
      }
    }

    const localBranches: LocalBranchSnapshot[] = []
    for (const project of projects) {
      if (project.kind !== 'git') continue
      const scanned = scannedByProject.get(project.id) ?? []
      const mainWorkspaceId = mainWorkspaceByProject.get(project.id) ?? null
      for (const item of scanned) {
        if (isMainlineBranch(item.branch)) continue
        const key = branchRefKey(project.id, item.branch)
        const matchedWs = worktreeByProjectBranch.get(key)
        localBranches.push({
          key,
          projectId: project.id,
          projectName: project.name,
          hostId: project.hostId,
          repoPath: project.path,
          branch: item.branch,
          lastCommitAt: item.lastCommitAt,
          checkedOut: Boolean(matchedWs),
          workspaceId: matchedWs ? matchedWs.id : null,
          mainWorkspaceId
        })
      }
    }

    localBranches.sort((a, b) => {
      const aTime = a.lastCommitAt ?? -1
      const bTime = b.lastCommitAt ?? -1
      if (aTime !== bTime) return bTime - aTime
      return a.projectName.localeCompare(b.projectName) || a.branch.localeCompare(b.branch)
    })

    const autoGroups = discoverAutoGroups(
      workspaceList.map((ws) => ({
        id: ws.id,
        kind: ws.kind,
        projectId: ws.projectId,
        projectName: ws.projectName,
        branch: ws.branch,
        path: ws.path,
        lastActivityAt: ws.agent.lastActivityAt
      })),
      state.features,
      localBranches.map((lb) => ({
        projectId: lb.projectId,
        projectName: lb.projectName,
        repoPath: lb.repoPath,
        branch: lb.branch,
        lastCommitAt: lb.lastCommitAt,
        checkedOut: lb.checkedOut,
        workspaceId: lb.workspaceId
      }))
    )

    const unassignedWorkspaces = workspaceList
      .filter((ws) => ws.kind === 'worktree' && !assignedActiveIds.has(ws.id))
      .sort((a, b) => a.projectName.localeCompare(b.projectName))

    let focus: FocusSummary | null = null
    if (state.focus) {
      const focusedFeature = state.features.find((f) => f.id === state.focus?.featureId)
      if (focusedFeature) {
        const gitProjects = projects.filter((p) => p.kind === 'git')
        const hiddenCount = gitProjects.filter((p) => p.hidden).length
        focus = {
          featureId: focusedFeature.id,
          featureName: focusedFeature.name,
          hiddenCount,
          totalGitProjects: gitProjects.length
        }
      }
    }

    return {
      features: state.features,
      workspaces,
      unassignedWorkspaces,
      localBranches,
      projects,
      autoGroups,
      focus,
      focusedWorkspaceId,
      updatedAt: Date.now()
    }
  }

  async function publishSnapshot(
    options: { refreshGit?: boolean; stateOverride?: FeatureHubStoredState } = {}
  ): Promise<DashboardSnapshot> {
    const snapshot = await buildSnapshot(options)
    await syncStatusBar(snapshot)
    orca.panels.post('hub.updated', snapshot)
    return snapshot
  }

  async function exitFocusOnState(
    state: FeatureHubStoredState
  ): Promise<{ state: FeatureHubStoredState; restoredCount: number }> {
    if (!state.focus) {
      return { state, restoredCount: 0 }
    }
    const entries = Object.entries(state.focus.snapshot)
    let restoredCount = 0
    for (const [projectId, entry] of entries) {
      const params: { projectId: string; hostId?: string; hidden: boolean } = {
        projectId,
        hidden: entry.hidden
      }
      if (typeof entry.hostId === 'string' && entry.hostId.length > 0) {
        params.hostId = entry.hostId
      }
      try {
        await orca.host.call('project.setHidden', params)
        restoredCount += 1
      } catch (error) {
        orca.log(`focus.exit: failed to restore project ${projectId}: ${normalizeErrorMessage(error)}`)
      }
    }
    const nextState: FeatureHubStoredState = {
      ...state,
      focus: null
    }
    return { state: nextState, restoredCount }
  }

  async function resolveFeatureContextTargets(feature: FeatureGroup): Promise<{
    targets: ContextRepoTarget[]
    checkedOutTargets: CrossAgentTargetOption[]
    fallbackTargets: CrossAgentTargetOption[]
    availableTargets: CrossAgentTargetOption[]
    defaultTargetWorkspaceId: string | null
    wsById: Map<string, WorkspaceSnapshot>
  }> {
    const [projects, wsRes, focusedWorkspaceId] = await Promise.all([
      fetchProjects(),
      orca.host.call('workspace.list', { includeStatus: false }),
      fetchFocusedWorkspaceId()
    ])

    const projectById = new Map<string, ProjectSnapshot>()
    for (const project of projects) {
      projectById.set(project.id, project)
    }

    const wsById = new Map<string, WorkspaceSnapshot>()
    const workspaceList: WorkspaceSnapshot[] = []
    const worktreeByProjectBranch = new Map<string, WorkspaceSnapshot>()

    for (const raw of wsRes.workspaces ?? []) {
      const project = raw.projectId ? projectById.get(raw.projectId) : undefined
      const projectName = raw.project || project?.name || raw.name
      const normalizedBranch = normalizeBranchName(raw.branch)
      const ws: WorkspaceSnapshot = {
        id: raw.id,
        kind: raw.kind,
        name: raw.name,
        projectId: raw.projectId ?? null,
        projectName,
        path: raw.path,
        branch: normalizedBranch,
        hostId: raw.hostId ?? project?.hostId ?? null,
        git: null,
        agent: defaultAgentSummary(),
        isFocused: focusedWorkspaceId !== null && raw.id === focusedWorkspaceId
      }
      wsById.set(ws.id, ws)
      workspaceList.push(ws)
      if (ws.kind === 'worktree' && ws.projectId && ws.branch) {
        const key = branchRefKey(ws.projectId, ws.branch)
        if (!worktreeByProjectBranch.has(key)) {
          worktreeByProjectBranch.set(key, ws)
        }
      }
    }

    const targets: ContextRepoTarget[] = []
    const checkedOutTargets: CrossAgentTargetOption[] = []
    const fallbackTargets: CrossAgentTargetOption[] = []
    const seenWorkspaceIds = new Set<string>()
    const seenTargetOptionIds = new Set<string>()
    const seenBranchKeys = new Set<string>()

    const addCheckedOutWorkspace = (ws: WorkspaceSnapshot): void => {
      if (seenWorkspaceIds.has(ws.id)) return
      seenWorkspaceIds.add(ws.id)
      const branch = ws.branch || ws.name
      if (ws.projectId && ws.branch) {
        seenBranchKeys.add(branchRefKey(ws.projectId, ws.branch))
      }
      targets.push({
        key: `ws:${ws.id}`,
        projectId: ws.projectId,
        projectName: ws.projectName,
        workspaceId: ws.id,
        path: ws.path,
        branch,
        checkedOut: true,
        hostId: ws.hostId
      })
      if (!seenTargetOptionIds.has(ws.id)) {
        seenTargetOptionIds.add(ws.id)
        checkedOutTargets.push({
          workspaceId: ws.id,
          label: `${ws.projectName} · ${branch}`,
          projectName: ws.projectName,
          branch: ws.branch
        })
      }
    }

    for (const wsId of feature.workspaceIds) {
      const ws = wsById.get(wsId)
      if (ws) {
        addCheckedOutWorkspace(ws)
      }
    }

    for (const ref of feature.branchRefs ?? []) {
      const bKey = branchRefKey(ref.projectId, ref.branch)
      if (seenBranchKeys.has(bKey)) continue

      const matchedWs = worktreeByProjectBranch.get(bKey)
      if (matchedWs) {
        addCheckedOutWorkspace(matchedWs)
        continue
      }

      const project = projectById.get(ref.projectId)
      if (!project) continue
      seenBranchKeys.add(bKey)
      targets.push({
        key: `ref:${bKey}`,
        projectId: project.id,
        projectName: project.name,
        workspaceId: null,
        path: project.path,
        branch: ref.branch,
        checkedOut: false,
        hostId: project.hostId
      })

      const mainWsId =
        findMainWorkspaceId(project, workspaceList) ??
        workspaceList.find((w) => w.kind === 'worktree' && w.projectId === project.id)?.id ??
        null
      if (mainWsId && !seenTargetOptionIds.has(mainWsId)) {
        const mainWs = wsById.get(mainWsId)
        if (mainWs) {
          seenTargetOptionIds.add(mainWsId)
          fallbackTargets.push({
            workspaceId: mainWs.id,
            label: `${project.name}（主工作区 · ${mainWs.branch || mainWs.name}）`,
            projectName: project.name,
            branch: mainWs.branch
          })
        }
      }
    }

    const availableTargets = [...checkedOutTargets, ...fallbackTargets]
    const focusedCheckedOut =
      focusedWorkspaceId && checkedOutTargets.some((t) => t.workspaceId === focusedWorkspaceId)
        ? focusedWorkspaceId
        : null
    const defaultTargetWorkspaceId =
      focusedCheckedOut ??
      checkedOutTargets[0]?.workspaceId ??
      fallbackTargets[0]?.workspaceId ??
      null

    return {
      targets,
      checkedOutTargets,
      fallbackTargets,
      availableTargets,
      defaultTargetWorkspaceId,
      wsById
    }
  }

  // --- Request Handlers ---

  disposables.push(
    orca.panels.handle('hub.snapshot', async (input) => {
      const snapshot = await buildSnapshot({ refreshGit: Boolean(input?.refreshGit) })
      await syncStatusBar(snapshot)
      return snapshot
    })
  )

  disposables.push(
    orca.panels.handle('feature.create', async (input) => {
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = createFeature(current, input))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: true, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.update', async (input) => {
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = updateFeature(current, input))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      // If archiving the currently focused feature, exit focus mode cleanly.
      if (feature.status === 'archived' && nextState.focus?.featureId === feature.id) {
        ;({ state: nextState } = await exitFocusOnState(nextState))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.delete', async (input) => {
      let current = await loadState(orca.storage)
      if (current.focus?.featureId === input.id) {
        ;({ state: current } = await exitFocusOnState(current))
      }
      const { state: nextState, deleted } = deleteFeature(current, input.id)
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { deleted, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.attachWorkspaces', async (input) => {
      const workspaceIds = input.workspaceIds ?? []
      const branchRefs = input.branchRefs ?? []
      if (workspaceIds.length === 0 && branchRefs.length === 0) {
        throw workerError('invalid_params', '请选择至少一个工作区或本地分支')
      }
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = attachItemsToFeature(current, input.featureId, {
          workspaceIds,
          branchRefs
        }))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: true, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.detachWorkspace', async (input) => {
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = detachWorkspaceFromFeature(
          current,
          input.featureId,
          input.workspaceId
        ))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.detachBranchRef', async (input) => {
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = detachBranchRefFromFeature(current, input.featureId, {
          projectId: input.projectId,
          branch: input.branch
        }))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.addMrLink', async (input) => {
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = addMrLinkToFeature(
          current,
          input.featureId,
          input.label,
          input.url
        ))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.removeMrLink', async (input) => {
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        ;({ state: nextState, feature } = removeMrLinkFromFeature(
          current,
          input.featureId,
          input.linkId
        ))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.applyAutoGroup', async (input) => {
      const workspaceIds = Array.isArray(input.workspaceIds) ? input.workspaceIds : []
      const branchRefs = Array.isArray(input.branchRefs) ? input.branchRefs : []
      if (workspaceIds.length === 0 && branchRefs.length === 0) {
        throw workerError('invalid_params', '请选择至少一个工作区或本地分支')
      }
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature
      try {
        if (input.targetFeatureId) {
          ;({ state: nextState, feature } = attachItemsToFeature(current, input.targetFeatureId, {
            workspaceIds,
            branchRefs
          }))
        } else {
          ;({ state: nextState, feature } = createFeature(current, {
            name: input.name,
            workspaceIds,
            branchRefs
          }))
        }
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: true, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('branch.checkout', async (input) => {
      const projectId = input.projectId?.trim()
      const branch = normalizeBranchName(input.branch)
      if (!projectId || !branch) {
        throw workerError('invalid_params', 'projectId 和 branch 均不能为空')
      }

      const [projects, wsRes] = await Promise.all([
        fetchProjects(),
        orca.host.call('workspace.list', { includeStatus: false })
      ])
      const project = projects.find((p) => p.id === projectId)
      if (!project) {
        throw workerError('invalid_params', `未找到仓库: ${projectId}`)
      }
      if (project.kind !== 'git') {
        throw workerError('invalid_params', '非 Git 仓库，不支持切换分支')
      }
      if (!isLocalHost(project.hostId)) {
        throw workerError('action_failed', '仅支持对本地仓库执行直接切分支，请使用「建 Worktree」')
      }

      const checkoutResult = await safeCheckoutBranch(project.path, branch)
      if (!checkoutResult.ok) {
        const snapshot = await buildSnapshot({ refreshGit: false })
        return {
          ok: false,
          ...(checkoutResult.dirtyCount !== undefined ? { dirtyCount: checkoutResult.dirtyCount } : {}),
          openedWorkspaceId: null,
          message: checkoutResult.message,
          snapshot
        }
      }

      const rawWorkspaces = (wsRes.workspaces ?? []).map((w) => ({
        id: w.id,
        kind: w.kind,
        projectId: w.projectId ?? null,
        path: w.path
      }))
      const mainWorkspaceId = findMainWorkspaceId(project, rawWorkspaces)

      // Invalidate caches for this repository so refreshed snapshot reflects the new checkout.
      branchCache.delete(project.id)
      if (mainWorkspaceId) {
        gitCache.delete(mainWorkspaceId)
      }

      let openedWorkspaceId: string | null = null
      if (mainWorkspaceId) {
        try {
          await orca.host.call('workspace.open', { workspaceId: mainWorkspaceId })
          openedWorkspaceId = mainWorkspaceId
        } catch (error) {
          orca.log(`branch.checkout: workspace.open failed for ${mainWorkspaceId}: ${normalizeErrorMessage(error)}`)
        }
      }

      const snapshot = await publishSnapshot({ refreshGit: true })
      return {
        ok: true,
        openedWorkspaceId,
        message: openedWorkspaceId
          ? `已切换 ${project.name} 到 ${branch} 并打开工作区`
          : `已切换 ${project.name} 到 ${branch}`,
        snapshot
      }
    })
  )

  disposables.push(
    orca.panels.handle('branch.createWorktree', async (input) => {
      const featureId = input.featureId?.trim()
      const projectId = input.projectId?.trim()
      const branch = normalizeBranchName(input.branch)
      if (!featureId || !projectId || !branch) {
        throw workerError('invalid_params', 'featureId、projectId 和 branch 均不能为空')
      }

      const current = await loadState(orca.storage)
      if (!current.features.some((f) => f.id === featureId)) {
        throw workerError('invalid_params', `未找到需求: ${featureId}`)
      }

      const projects = await fetchProjects()
      const project = projects.find((p) => p.id === projectId)
      if (!project) {
        throw workerError('invalid_params', `未找到仓库: ${projectId}`)
      }
      if (project.kind !== 'git') {
        throw workerError('invalid_params', '非 Git 仓库，不支持创建 Worktree')
      }

      const derivedWorktreeName = input.name?.trim() || deriveWorktreeName(branch)
      const createParams: {
        projectId: string
        hostId?: string
        name: string
        baseBranch: string
        open: boolean
      } = {
        projectId: project.id,
        name: derivedWorktreeName,
        baseBranch: branch,
        open: true
      }
      if (project.hostId && project.hostId.length > 0) {
        createParams.hostId = project.hostId
      }

      const created = await orca.host.call('workspace.create', createParams)
      const { state: nextState, feature } = attachItemsToFeature(current, featureId, {
        workspaceIds: [created.workspaceId]
      })
      await saveState(orca.storage, nextState)
      branchCache.delete(project.id)
      const snapshot = await publishSnapshot({ refreshGit: true, stateOverride: nextState })
      return { workspaceId: created.workspaceId, feature, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('workspace.open', async (input) => {
      if (!input.workspaceId?.trim()) {
        throw workerError('invalid_params', 'workspaceId 不能为空')
      }
      const res = await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
      return { opened: Boolean(res.opened) }
    })
  )

  disposables.push(
    orca.panels.handle('agent.launch', async (input) => {
      if (!input.workspaceId?.trim() || !input.agent?.trim()) {
        throw workerError('invalid_params', 'workspaceId 和 agent 均不能为空')
      }
      const params: { workspaceId: string; agent: string; prompt?: string } = {
        workspaceId: input.workspaceId,
        agent: input.agent.trim()
      }
      if (input.prompt && input.prompt.trim().length > 0) {
        params.prompt = input.prompt.trim()
      }
      const res = await orca.host.call('agent.launch', params)
      return { terminalId: res.terminalId }
    })
  )

  disposables.push(
    orca.panels.handle('feature.batchCreateWorktrees', async (input) => {
      const branchName = input.branchName?.trim()
      if (!branchName) {
        throw workerError('invalid_params', '分支名称不能为空')
      }
      const uniqueProjectIds = [...new Set((input.projectIds ?? []).filter((id) => id.trim().length > 0))]
      if (uniqueProjectIds.length === 0) {
        throw workerError('invalid_params', '请至少选择一个 Git 仓库')
      }

      let state = await loadState(orca.storage)
      let targetFeature = input.featureId
        ? state.features.find((f) => f.id === input.featureId)
        : undefined
      if (input.featureId && !targetFeature) {
        throw workerError('invalid_params', `未找到需求: ${input.featureId}`)
      }

      const projects = await fetchProjects()
      const projectMap = new Map(projects.map((p) => [p.id, p]))
      const baseBranch = input.baseBranch?.trim() || undefined

      const results: BatchCreateRepoResult[] = []
      const createdWorkspaceIds: string[] = []

      for (const projectId of uniqueProjectIds) {
        const project = projectMap.get(projectId)
        if (!project) {
          results.push({
            projectId,
            projectName: projectId,
            ok: false,
            error: '仓库不存在'
          })
          continue
        }
        if (project.kind !== 'git') {
          results.push({
            projectId,
            projectName: project.name,
            ok: false,
            error: '非 Git 仓库，不支持创建分支工作区'
          })
          continue
        }

        const createParams: {
          projectId: string
          hostId?: string
          name: string
          baseBranch?: string
        } = {
          projectId: project.id,
          name: branchName
        }
        if (project.hostId && project.hostId.length > 0) {
          createParams.hostId = project.hostId
        }
        if (baseBranch) {
          createParams.baseBranch = baseBranch
        }

        try {
          const created = await orca.host.call('workspace.create', createParams)
          createdWorkspaceIds.push(created.workspaceId)
          branchCache.delete(project.id)
          results.push({
            projectId: project.id,
            projectName: project.name,
            ok: true,
            workspaceId: created.workspaceId
          })
        } catch (error) {
          results.push({
            projectId: project.id,
            projectName: project.name,
            ok: false,
            error: normalizeErrorMessage(error)
          })
        }
      }

      if (!targetFeature) {
        const featureName = input.featureName?.trim() || branchName
        ;({ state, feature: targetFeature } = createFeature(state, {
          name: featureName,
          workspaceIds: createdWorkspaceIds
        }))
      } else if (createdWorkspaceIds.length > 0) {
        ;({ state, feature: targetFeature } = attachItemsToFeature(state, targetFeature.id, {
          workspaceIds: createdWorkspaceIds
        }))
      }

      await saveState(orca.storage, state)
      const snapshot = await publishSnapshot({ refreshGit: true, stateOverride: state })
      return { feature: targetFeature, results, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('focus.enter', async (input) => {
      const current = await loadState(orca.storage)
      const feature = current.features.find((f) => f.id === input.featureId)
      if (!feature) {
        throw workerError('invalid_params', `未找到需求: ${input.featureId}`)
      }

      const [projects, wsRes] = await Promise.all([
        fetchProjects(),
        orca.host.call('workspace.list', { includeStatus: false })
      ])
      const wsMap = new Map((wsRes.workspaces ?? []).map((w) => [w.id, w]))
      const projectMap = new Map(projects.map((p) => [p.id, p]))

      const targetProjectIds = new Set<string>()
      const targetHosts = new Set<string>()

      for (const wsId of feature.workspaceIds) {
        const ws = wsMap.get(wsId)
        if (!ws?.projectId) continue
        const project = projectMap.get(ws.projectId)
        if (!project || project.kind !== 'git') continue
        targetProjectIds.add(project.id)
        targetHosts.add(normalizeHostKey(project.hostId))
      }

      for (const ref of feature.branchRefs ?? []) {
        const project = projectMap.get(ref.projectId)
        if (!project || project.kind !== 'git') continue
        targetProjectIds.add(project.id)
        targetHosts.add(normalizeHostKey(project.hostId))
      }

      if (targetProjectIds.size === 0) {
        throw workerError('action_failed', '该需求暂未关联任何 Git 仓库，无法开启专注模式')
      }

      // Preserve the original pre-focus snapshot when switching between features.
      const snapshotRecord: Record<string, FocusProjectSnapshot> = current.focus
        ? { ...current.focus.snapshot }
        : {}

      for (const project of projects) {
        if (project.kind !== 'git') continue
        if (!targetHosts.has(normalizeHostKey(project.hostId))) continue
        if (!(project.id in snapshotRecord)) {
          snapshotRecord[project.id] = {
            hostId: project.hostId ?? null,
            hidden: Boolean(project.hidden)
          }
        }
      }

      // If switching from another host that is no longer targeted, restore its original hidden state.
      if (current.focus) {
        for (const [projectId, entry] of Object.entries(snapshotRecord)) {
          if (!targetHosts.has(normalizeHostKey(entry.hostId))) {
            const params: { projectId: string; hostId?: string; hidden: boolean } = {
              projectId,
              hidden: entry.hidden
            }
            if (typeof entry.hostId === 'string' && entry.hostId.length > 0) {
              params.hostId = entry.hostId
            }
            await orca.host.call('project.setHidden', params)
          }
        }
      }

      // Hide unrelated git projects and unhide target git projects on matching hosts;
      // NEVER touch kind === 'folder' projects.
      for (const project of projects) {
        if (project.kind !== 'git') continue
        if (!targetHosts.has(normalizeHostKey(project.hostId))) continue
        const desiredHidden = !targetProjectIds.has(project.id)
        const params: { projectId: string; hostId?: string; hidden: boolean } = {
          projectId: project.id,
          hidden: desiredHidden
        }
        if (project.hostId && project.hostId.length > 0) {
          params.hostId = project.hostId
        }
        await orca.host.call('project.setHidden', params)
      }

      const nextState: FeatureHubStoredState = {
        ...current,
        focus: {
          featureId: feature.id,
          snapshot: snapshotRecord
        }
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { focus: snapshot.focus, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('focus.exit', async () => {
      const current = await loadState(orca.storage)
      const { state: nextState, restoredCount } = await exitFocusOnState(current)
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { restoredCount, snapshot }
    })
  )

  disposables.push(
    orca.panels.handle('feature.previewContext', async (input) => {
      const featureId = input.featureId?.trim()
      if (!featureId) {
        throw workerError('invalid_params', 'featureId 不能为空')
      }
      const current = await loadState(orca.storage)
      const feature = current.features.find((f) => f.id === featureId)
      if (!feature) {
        throw workerError('invalid_params', `未找到需求: ${featureId}`)
      }

      const includeGit = input.includeGit ?? true
      const includeConversations = input.includeConversations ?? true
      const { targets, availableTargets, defaultTargetWorkspaceId } =
        await resolveFeatureContextTargets(feature)

      const summary = await collectFeatureContext(feature, targets, {
        includeGit,
        includeConversations
      })
      const initialBuilt = buildCrossRepoPrompt(summary, {
        includeGit,
        includeConversations
      })
      const contextFilePath = await writeCrossRepoContextFile(feature.id, initialBuilt.fullMarkdown)

      return {
        featureId: feature.id,
        repoCount: summary.repoCount,
        commitCount: summary.commitCount,
        dirtyRepoCount: summary.dirtyRepoCount,
        conversationCount: summary.conversationCount,
        defaultTargetWorkspaceId,
        availableTargets,
        previewMarkdown: initialBuilt.fullMarkdown,
        contextFilePath
      }
    })
  )

  disposables.push(
    orca.panels.handle('feature.launchCrossAgent', async (input) => {
      const featureId = input.featureId?.trim()
      const agent = input.agent?.trim()
      if (!featureId || !agent) {
        throw workerError('invalid_params', 'featureId 和 agent 均不能为空')
      }

      const current = await loadState(orca.storage)
      const feature = current.features.find((f) => f.id === featureId)
      if (!feature) {
        throw workerError('invalid_params', `未找到需求: ${featureId}`)
      }

      const includeGit = input.includeGit ?? true
      const includeConversations = input.includeConversations ?? true
      const userPrompt = input.userPrompt?.trim() || undefined

      const { targets, checkedOutTargets, fallbackTargets, wsById } =
        await resolveFeatureContextTargets(feature)

      const requestedTargetId = input.targetWorkspaceId?.trim() || null
      const targetWorkspaceId =
        requestedTargetId ??
        checkedOutTargets[0]?.workspaceId ??
        fallbackTargets[0]?.workspaceId ??
        null

      if (!targetWorkspaceId) {
        throw workerError('invalid_params', '该需求下暂无可用的宿主工作区，请先关联或检出至少一个仓库')
      }
      const targetWs = wsById.get(targetWorkspaceId)
      if (!targetWs) {
        throw workerError('invalid_params', `目标宿主工作区不存在或已离线: ${targetWorkspaceId}`)
      }

      const summary = await collectFeatureContext(feature, targets, {
        includeGit,
        includeConversations
      })
      const initialBuilt = buildCrossRepoPrompt(summary, {
        userPrompt,
        includeGit,
        includeConversations
      })
      const contextFilePath = await writeCrossRepoContextFile(feature.id, initialBuilt.fullMarkdown)
      const finalBuilt = buildCrossRepoPrompt(summary, {
        userPrompt,
        contextFilePath,
        includeGit,
        includeConversations
      })

      const launched = await orca.host.call('agent.launch', {
        workspaceId: targetWorkspaceId,
        agent,
        prompt: finalBuilt.inlinePrompt
      })

      const crossAgent: FeatureCrossAgent = {
        workspaceId: targetWorkspaceId,
        terminalId: launched.terminalId ?? null,
        agent,
        launchedAt: Date.now(),
        hostWorkspaceName: targetWs.branch
          ? `${targetWs.projectName} · ${targetWs.branch}`
          : targetWs.projectName,
        contextFilePath
      }

      const { state: nextState, feature: updatedFeature } = setFeatureCrossAgent(
        current,
        feature.id,
        crossAgent
      )
      await saveState(orca.storage, nextState)

      // Best-effort focus on the newly launched terminal, falling back to opening the host workspace.
      let focused = false
      if (crossAgent.terminalId && orca.host.has('terminal.focus')) {
        try {
          const focusRes = await orca.host.call('terminal.focus', {
            terminalId: crossAgent.terminalId
          })
          focused = Boolean(focusRes?.focused)
        } catch (error) {
          orca.log(`feature.launchCrossAgent: terminal.focus failed: ${normalizeErrorMessage(error)}`)
        }
      }
      if (!focused) {
        try {
          await orca.host.call('workspace.open', { workspaceId: targetWorkspaceId })
        } catch (error) {
          orca.log(
            `feature.launchCrossAgent: workspace.open fallback failed: ${normalizeErrorMessage(error)}`
          )
        }
      }

      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return {
        feature: updatedFeature,
        crossAgent,
        contextFilePath,
        snapshot
      }
    })
  )

  disposables.push(
    orca.panels.handle('feature.focusCrossAgent', async (input) => {
      const featureId = input.featureId?.trim()
      if (!featureId) {
        throw workerError('invalid_params', 'featureId 不能为空')
      }
      const current = await loadState(orca.storage)
      const feature = current.features.find((f) => f.id === featureId)
      if (!feature) {
        throw workerError('invalid_params', `未找到需求: ${featureId}`)
      }
      const crossAgent = feature.crossAgent
      if (!crossAgent) {
        throw workerError('action_failed', '该需求尚未绑定跨仓智能体会话')
      }

      if (crossAgent.terminalId && orca.host.has('terminal.focus')) {
        try {
          const res = await orca.host.call('terminal.focus', {
            terminalId: crossAgent.terminalId
          })
          if (res?.focused) {
            return {
              ok: true,
              focusedTerminal: true,
              fellBackToWorkspace: false,
              message: `已切回跨仓会话（${crossAgent.agent} · ${crossAgent.hostWorkspaceName}）`
            }
          }
        } catch (error) {
          orca.log(`feature.focusCrossAgent: terminal.focus failed: ${normalizeErrorMessage(error)}`)
        }
      }

      await orca.host.call('workspace.open', { workspaceId: crossAgent.workspaceId })
      return {
        ok: true,
        focusedTerminal: false,
        fellBackToWorkspace: true,
        message: `原会话终端已关闭或不可聚焦，已切回宿主工作区「${crossAgent.hostWorkspaceName}」`
      }
    })
  )

  disposables.push(
    orca.panels.handle('feature.clearCrossAgent', async (input) => {
      const featureId = input.featureId?.trim()
      if (!featureId) {
        throw workerError('invalid_params', 'featureId 不能为空')
      }
      const current = await loadState(orca.storage)
      let nextState: FeatureHubStoredState
      let feature: FeatureGroup
      try {
        ;({ state: nextState, feature } = setFeatureCrossAgent(current, featureId, null))
      } catch (error) {
        throw workerError('invalid_params', normalizeErrorMessage(error))
      }
      await saveState(orca.storage, nextState)
      const snapshot = await publishSnapshot({ refreshGit: false, stateOverride: nextState })
      return { feature, snapshot }
    })
  )

  // --- Event Subscriptions ---

  async function handleEventRefresh(refreshGit: boolean): Promise<void> {
    if (inFlightRefresh) {
      await inFlightRefresh.catch(() => undefined)
    }
    const run = publishSnapshot({ refreshGit }).finally(() => {
      if (inFlightRefresh === run) {
        inFlightRefresh = null
      }
    })
    inFlightRefresh = run
    await run
  }

  disposables.push(
    orca.events.on('workspace.created', async () => {
      branchCache.clear()
      await handleEventRefresh(true)
    })
  )

  disposables.push(
    orca.events.on('workspace.removed', async (payload) => {
      const idsToRemove = new Set<string>([payload.workspaceId])
      if (payload.workspaceListId) {
        idsToRemove.add(payload.workspaceListId)
      }
      for (const id of idsToRemove) {
        gitCache.delete(id)
      }
      branchCache.clear()
      const current = await loadState(orca.storage)
      const { state: nextState, changed } = removeWorkspaceFromAllFeatures(current, idsToRemove)
      if (changed) {
        await saveState(orca.storage, nextState)
      }
      await handleEventRefresh(false)
    })
  )

  disposables.push(
    orca.events.on('workspace.changed', async () => {
      await handleEventRefresh(false)
    })
  )

  disposables.push(
    orca.events.on('agent.status.changed', async () => {
      await handleEventRefresh(false)
    })
  )

  // Sync status bar once on worker startup: hide when unfocused, or restore badge if focus was persisted.
  void loadState(orca.storage)
    .then(async (state) => {
      if (!state.focus) {
        if (orca.host.has('statusBar.update')) {
          await orca.host.call('statusBar.update', { id: STATUS_BAR_ID, visible: false })
        }
        return
      }
      const snapshot = await buildSnapshot({ refreshGit: false, stateOverride: state })
      await syncStatusBar(snapshot)
    })
    .catch(() => undefined)

  activeDisposables.push(...disposables)
}

export function deactivate(): void {
  while (activeDisposables.length > 0) {
    const disposable = activeDisposables.pop()
    try {
      disposable?.dispose()
    } catch {
      // Ignore cleanup errors on shutdown.
    }
  }
}
