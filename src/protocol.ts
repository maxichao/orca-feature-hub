import type { RemoteSelection, WindowsMirror } from './windows-model'
// Shared panel <-> worker protocol and domain types for 跨项目需求管家 (local.feature-hub).

export type FeatureStatus = 'in-progress' | 'testing' | 'merging' | 'archived'

export type AgentSurface = 'chat' | 'terminal'

export type MrLink = {
  id: string
  label: string
  url: string
}

export type FeatureBranchRef = {
  projectId: string
  branch: string
}

export type CrossSurface = AgentSurface | 'bot'
export type BotInfo = {
  hostId?: string
  hostName?: string
  hostInstallationId?: string
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string | null
}

export type RemoteHandoff = {
  state: 'unknown' | 'rejected' | 'accepted' | 'delivered'
  callerHash: string
  installationId: string
  requestId?: string
  messageId?: string
  code?: string
}

export type RelayPreview = {
  firstHandoff?: true
  expires: number
  token: string
  host: string
  title: string
  scope: string[]
  ticket: string
}

export type RelayState = 'sending' | 'unknown' | 'accepted' | 'rejected' | 'delivered'

export interface FeatureCrossAgent {
  workspaceId: string
  terminalId: string | null
  agent: string
  launchedAt: number
  hostWorkspaceName: string
  contextFilePath?: string | null
  surface?: CrossSurface
  hostId?: string
  botId?: string
  projectKey?: string
  approvedScope?: string
  pendingChat?: { subject: string; existingIds: string[] }
  handoff?: RemoteHandoff
  botName?: string | null
  chatId?: string | null
  sessionId?: string | null
}

export type DevelopmentLocation = 'mac' | 'windows'

export type FeatureGroup = {
  developmentLocation?: DevelopmentLocation
  locationMappings?: import('./mac-policy').MacRule[]
  remoteRefs?: RemoteSelection[]
  windowsBranches?: FeatureBranchRef[]
  windowsWorkspacePins?: import('./windows-model').WindowsWorkspacePin[]
  id: string
  name: string
  status: FeatureStatus
  notes: string
  mrLinks: MrLink[]
  workspaceIds: string[]
  workspacePins?: import('./workspace-picker').WorkspacePin[]
  branchRefs: FeatureBranchRef[]
  crossAgent?: FeatureCrossAgent | null
  createdAt: number
  updatedAt: number
}

export type FocusProjectSnapshot = {
  hostId?: string | null
  hidden: boolean
}

export type FocusState = {
  featureId: string
  snapshot: Record<string, FocusProjectSnapshot>
}

export type FeatureHubStoredState = {
  version: 1
  features: FeatureGroup[]
  focus: FocusState | null
}

export type GitRepoStatus = {
  dirtyCount: number
  ahead: number | null
  behind: number | null
  error: string | null
}

export type AgentState = 'working' | 'permission' | 'done' | 'active' | 'inactive'

export type AgentSummary = {
  state: AgentState
  unread: boolean
  terminalCount: number
  lastActivityAt: number | null
  activeAgentName: string | null
  activeAgentTitle: string | null
}

export type WorkspaceSnapshot = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  projectId: string | null
  projectName: string
  path: string
  branch: string | null
  hostId: string | null
  git: GitRepoStatus | null
  agent: AgentSummary
  isFocused: boolean
}

export type ProjectSnapshot = {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden: boolean
}

export type LocalBranchSnapshot = {
  key: string
  projectId: string
  projectName: string
  hostId: string | null
  repoPath: string
  branch: string
  lastCommitAt: number | null
  checkedOut: boolean
  workspaceId: string | null
  mainWorkspaceId: string | null
}

export type AutoGroupWorkspaceRef = {
  id: string
  projectId: string | null
  projectName: string
  branch: string
  path: string
  lastActivityAt: number | null
}

export type AutoGroupBranchRef = {
  projectId: string
  projectName: string
  branch: string
  repoPath: string
  lastCommitAt: number | null
}

export type AutoGroupCandidate = {
  key: string
  suggestedName: string
  branchDisplay: string
  repoCount: number
  latestActivityAt: number | null
  workspaceIds: string[]
  workspaces: AutoGroupWorkspaceRef[]
  branchRefs: FeatureBranchRef[]
  localBranches: AutoGroupBranchRef[]
  matchedFeatureId: string | null
  matchedFeatureName: string | null
}

export type FocusSummary = {
  featureId: string
  featureName: string
  hiddenCount: number
  totalGitProjects: number
}

export type BatchJob = {
  jobId: string
  featureId: string
  branchName: string
  results: BatchCreateRepoResult[]
}

export type DashboardSnapshot = {
  revision?: number
  localPlatform?: string
  macRules?: import('./mac-policy').MacRule[]
  windows?: WindowsMirror
  windowsError?: string
  windowsBindings?: Record<string, FeatureCrossAgent>
  relayStates?: Record<string, RelayState>
  batchJobs?: BatchJob[]
  features: FeatureGroup[]
  workspaces: Record<string, WorkspaceSnapshot>
  unassignedWorkspaces: WorkspaceSnapshot[]
  localBranches: LocalBranchSnapshot[]
  projectBranches?: Record<string, string[]>
  projects: ProjectSnapshot[]
  autoGroups: AutoGroupCandidate[]
  focus: FocusSummary | null
  focusedWorkspaceId: string | null
  updatedAt: number
}

export type BatchCreateRepoResult = {
  status?: 'creating' | 'success' | 'failed' | 'skipped'
  projectId: string
  projectName: string
  ok: boolean
  workspaceId?: string
  error?: string
}

export type BatchCreateResult = {
  jobId?: string
  feature: FeatureGroup
  results: BatchCreateRepoResult[]
  snapshot: DashboardSnapshot
}

export type BranchCheckoutResult = {
  ok: boolean
  dirtyCount?: number
  openedWorkspaceId: string | null
  message: string
  snapshot: DashboardSnapshot
}

export type BranchCreateWorktreeResult = {
  workspaceId: string
  feature: FeatureGroup
  snapshot: DashboardSnapshot
}

export type LaunchAgentInput = {
  workspaceId: string
  featureId?: string
  agent: string
  prompt?: string
  surface?: AgentSurface
}

export type LaunchAgentResult = {
  surface: AgentSurface
  terminalId: string | null
  sessionId: string | null
  fellBackToTerminal: boolean
  message: string
}

export type CrossAgentTargetOption = {
  workspaceId: string
  label: string
  projectName: string
  branch: string | null
}

export type FeatureContextPreview = {
  featureId: string
  repoCount: number
  commitCount: number
  dirtyRepoCount: number
  conversationCount: number
  defaultTargetWorkspaceId: string | null
  availableTargets: CrossAgentTargetOption[]
  previewMarkdown: string
  contextFilePath: string | null
}

export type LaunchCrossAgentResult = {
  relayPreview?: RelayPreview
  feature: FeatureGroup
  crossAgent: FeatureCrossAgent
  contextFilePath: string | null
  fellBackToTerminal: boolean
  message: string
  snapshot: DashboardSnapshot
}

export type FocusCrossAgentResult = {
  ok: boolean
  focusedTerminal: boolean
  fellBackToWorkspace: boolean
  message: string
}

export type ClearCrossAgentResult = {
  feature: FeatureGroup
  snapshot: DashboardSnapshot
}

declare module 'orca' {
  interface PluginRequests {
    'delivery.action': {
      input: import('./delivery').DeliveryAction
      output: import('./delivery').DeliveryView & { snapshot?: DashboardSnapshot }
    }
    'project.macRule': {
      input: {host: string | null; project: string; enabled: boolean; machine?: 'mac' | 'windows'; remoteProject?: string; remoteHost?: string; remoteInstallation?: string; workspace?: string; installation?: string}
      output: DashboardSnapshot
    }
    'hub.snapshot': {
      input: { refreshGit?: boolean; syncWindows?: boolean } | undefined
      output: DashboardSnapshot
    }
    'feature.create': {
      input: {
        name: string
        locationMappings?: import('./mac-policy').MacRule[]
        developmentLocation?: DevelopmentLocation
        status?: FeatureStatus
        remoteRefs?: RemoteSelection[]
        notes?: string
        workspaceIds?: string[]
        workspacePins?: FeatureGroup['workspacePins']
        branchRefs?: FeatureBranchRef[]
        mrLinks?: { label: string; url: string }[]
      }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.update': {
      input: {
        installation?: string
        id: string
        name?: string
        locationMappings?: import('./mac-policy').MacRule[]
        developmentLocation?: DevelopmentLocation
        status?: FeatureStatus
        remoteRefs?: RemoteSelection[]
        notes?: string
        workspaceIds?: string[]
        workspacePins?: FeatureGroup['workspacePins']
      }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.prepareRemoval': {
      input: { id: string; workspaceIds: string[] }
      output: { token: string; targets: string[] }
    }
    'feature.delete': {
      input: { id: string; removalToken?: string; deleteBranches?: boolean }
      output: { deleted: boolean; snapshot: DashboardSnapshot; failure?: string; branchResults?: string[] }
    }
    'feature.attachWorkspaces': {
      input: {
        featureId: string
        workspaceIds?: string[]
        branchRefs?: FeatureBranchRef[]
        workspacePins?: FeatureGroup['workspacePins']
      }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.detachWorkspace': {
      input: { featureId: string; workspaceId: string }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.detachBranchRef': {
      input: { featureId: string; projectId: string; branch: string }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.addMrLink': {
      input: { featureId: string; label: string; url: string }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.removeMrLink': {
      input: { featureId: string; linkId: string }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'feature.applyAutoGroup': {
      input: {
        name: string
        workspaceIds?: string[]
        branchRefs?: FeatureBranchRef[]
        targetFeatureId?: string
      }
      output: { feature: FeatureGroup; snapshot: DashboardSnapshot }
    }
    'branch.checkout': {
      input: { projectId: string; branch: string; featureId?:string }
      output: BranchCheckoutResult
    }
    'branch.createWorktree': {
      input: {
        featureId: string
        projectId: string
        branch: string
        name?: string
      }
      output: BranchCreateWorktreeResult
    }
    'workspace.open': {
      input: { workspaceId: string; featureId?: string }
      output: { opened: boolean }
    }
    'agent.launch': {
      input: LaunchAgentInput
      output: LaunchAgentResult
    }
    'feature.batchCreateWorktrees': {
      input: {
        featureId?: string
        featureName?: string
        branchName: string
        baseBranch?: string
        projectIds: string[]
      }
      output: BatchCreateResult
    }
    'focus.enter': {
      input: { featureId: string }
      output: { focus: FocusSummary | null; snapshot: DashboardSnapshot }
    }
    'focus.exit': {
      output: { restoredCount: number; snapshot: DashboardSnapshot }
    }
    'feature.previewContext': {
      input: {
        projectKey?: string
        featureId: string
        includeGit?: boolean
        includeConversations?: boolean
      }
      output: FeatureContextPreview
    }
    'bot.list': { output: BotInfo[] }
    'feature.launchCrossAgent': {
      input: {
        featureId: string
        targetWorkspaceId?: string
        agent: string
        surface?: CrossSurface
        hostId?: string
        botId?: string
        botName?: string
        projectKey?: string
        scopePreview?: string
        userPrompt?: string
        includeGit?: boolean
        includeConversations?: boolean
      }
      output: LaunchCrossAgentResult
    }
    'feature.verifyHandoff': {
      input: { featureId: string }
      output: { state: RemoteHandoff['state']; message: string; preview?: RelayPreview }
    }
    'feature.confirmRelay': {
      input: { featureId: string; token: string; task: string; confirmed: boolean }
      output: { state: RelayState; message: string; snapshot: DashboardSnapshot }
    }
    'feature.focusCrossAgent': {
      input: { featureId: string; projectKey?: string }
      output: FocusCrossAgentResult
    }
    'feature.clearCrossAgent': {
      input: { featureId: string }
      output: ClearCrossAgentResult
    }
  }

  interface PluginPanelEvents {
    'hub.updated': DashboardSnapshot
  }
}
