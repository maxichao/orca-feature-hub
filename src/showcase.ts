// Presentation-only fixtures. No filesystem, CLI, host writes or real sessions.
import type { DashboardSnapshot, WorkspaceSnapshot } from './protocol'
import { discoverAutoGroups } from './store'

const timestamp = 1797465600000
const names = ['checkout-web', 'order-service', 'payment-api']
const states = ['working', 'permission', 'done'] as const

const workspaces: WorkspaceSnapshot[] = names.map((name, index) => ({
  id: `demo-workspace-${index}`,
  kind: 'worktree',
  name: 'unified-checkout',
  projectId: `demo-project-${index}`,
  projectName: name,
  path: `/nonexistent/feature-hub-demo/${name}`,
  branch: 'feature/unified-checkout',
  hostId: 'demo-offline',
  git: { dirtyCount: index === 0 ? 3 : 0, ahead: index + 1, behind: 0, error: null },
  agent: {
    state: states[index],
    unread: false,
    terminalCount: 1,
    lastActivityAt: timestamp,
    activeAgentName: 'codex',
    activeAgentTitle: 'Codex'
  },
  isFocused: index === 0
}))

export const showcaseSnapshot: DashboardSnapshot = {
  features: [{
    id: 'demo-feature-checkout',
    name: '统一结账 / Unified checkout',
    status: 'in-progress',
    notes: '虚构示例 · 前端、订单、支付一起联调；先确认回调幂等，再合并。',
    mrLinks: [],
    workspaceIds: workspaces.map((workspace) => workspace.id),
    branchRefs: [],
    createdAt: timestamp,
    updatedAt: timestamp
  }],
  workspaces: Object.fromEntries(workspaces.map((workspace) => [workspace.id, workspace])),
  unassignedWorkspaces: [],
  localBranches: [],
  projects: names.map((name, index) => ({
    id: `demo-project-${index}`,
    name,
    kind: 'git',
    hostId: 'demo-offline',
    path: `/nonexistent/feature-hub-demo/${name}`,
    hidden: false
  })),
  autoGroups: [],
  focus: null,
  focusedWorkspaceId: workspaces[0].id,
  updatedAt: timestamp
}

// Before the other two repositories are attached: derive real grouping candidates.
const groupingFeatures = showcaseSnapshot.features.map((feature) => ({
  ...feature,
  workspaceIds: [workspaces[0].id]
}))

export const showcaseGroupingSnapshot: DashboardSnapshot = {
  ...showcaseSnapshot,
  features: groupingFeatures,
  unassignedWorkspaces: workspaces.slice(1),
  autoGroups: discoverAutoGroups(workspaces, groupingFeatures)
}
