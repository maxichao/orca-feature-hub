// Scenarios for `orca plugin check`: renders the panel with the real worker on a fresh mock host.
import { defineCheck } from 'orca/testing'
import { STORAGE_KEY } from './store'
import { showcaseGroupingSnapshot, showcaseSnapshot } from './showcase'

const baseProjects = [
  { id: 'proj-order', name: 'order-service', kind: 'git', hostId: 'local', path: '/nonexistent/order', hidden: false },
  { id: 'proj-pay', name: 'payment-service', kind: 'git', hostId: 'local', path: '/nonexistent/pay', hidden: false },
  { id: 'proj-web', name: 'user-web', kind: 'git', hostId: 'local', path: '/nonexistent/web', hidden: false },
  { id: 'proj-billing', name: 'billing-service', kind: 'git', hostId: 'local', path: '/nonexistent/billing', hidden: false },
  { id: 'proj-gateway', name: 'gateway-api', kind: 'git', hostId: 'local', path: '/nonexistent/gateway', hidden: false },
  { id: 'proj-bots', name: 'Bots', kind: 'folder', hostId: 'local', path: '/nonexistent/bots', hidden: false }
]

const baseWorkspaces = [
  {
    id: 'ws-order-1',
    kind: 'worktree',
    name: 'feature/order-sync',
    project: 'order-service',
    projectId: 'proj-order',
    path: '/nonexistent/order-wt',
    branch: 'feature/order-sync',
    hostId: 'local',
    status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1700000000000 }
  },
  {
    id: 'ws-pay-1',
    kind: 'worktree',
    name: 'feature/order-sync',
    project: 'payment-service',
    projectId: 'proj-pay',
    path: '/nonexistent/pay-wt',
    branch: 'feature/order-sync',
    hostId: 'local',
    status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: 1700000000000 }
  },
  {
    id: 'ws-billing-intl',
    kind: 'worktree',
    name: 'feature_alice_国际支付优化',
    project: 'billing-service',
    projectId: 'proj-billing',
    path: '/nonexistent/billing',
    branch: 'feature_alice_国际支付优化',
    hostId: 'local',
    status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1700002000000 }
  },
  {
    id: 'ws-gateway-release',
    kind: 'worktree',
    name: 'release',
    project: 'gateway-api',
    projectId: 'proj-gateway',
    path: '/nonexistent/gateway',
    branch: 'release',
    hostId: 'local',
    status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
  },
  {
    id: 'ws-web-auto',
    kind: 'worktree',
    name: 'feat/coupon-v2',
    project: 'user-web',
    projectId: 'proj-web',
    path: '/nonexistent/web-wt',
    branch: 'feat/coupon-v2',
    hostId: 'local',
    status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
  }
]

const fiftyProjects = Array.from({ length: 50 }, (_, i) => ({
  id: `proj-${i + 1}`,
  name: `microservice-${String(i + 1).padStart(2, '0')}`,
  kind: 'git' as const,
  hostId: 'local',
  path: `/nonexistent/svc-${i + 1}`,
  hidden: false
}))

const fiftyWorkspaces = Array.from({ length: 50 }, (_, i) => ({
  id: `ws-${i + 1}`,
  kind: 'worktree' as const,
  name: `feature/batch-${(i % 5) + 1}`,
  project: `microservice-${String(i + 1).padStart(2, '0')}`,
  projectId: `proj-${i + 1}`,
  path: `/nonexistent/wt-${i + 1}`,
  branch: `feature/batch-${(i % 5) + 1}`,
  hostId: 'local',
  status: { state: i % 4 === 0 ? 'working' : 'inactive', unread: false, terminalCount: i % 2, lastActivityAt: null }
}))

const communityResults = {
  'project.list': { projects: showcaseSnapshot.projects, truncated: false },
  'workspace.list': {
    workspaces: Object.values(showcaseSnapshot.workspaces).map((workspace) => ({
      ...workspace,
      project: workspace.projectName,
      status: workspace.agent
    })),
    truncated: false
  },
  'workspace.readContext': null,
  'agents.list': { agents: [] },
  'statusBar.update': { ok: true }
}
const communityStorage = {
  [STORAGE_KEY]: JSON.parse(JSON.stringify({ version: 1, focus: null, features: showcaseSnapshot.features }))
}

export default defineCheck({
  communityOverview: {
    storage: communityStorage,
    results: communityResults
  },
  communityAutoGroup: {
    persisted: { plugin: { 'hub.activeView': { kind: 'auto-group' } } },
    storage: { [STORAGE_KEY]: JSON.parse(JSON.stringify({ version: 1, focus: null, features: showcaseGroupingSnapshot.features })) },
    results: communityResults
  },
  empty: {
    results: {
      'project.list': { projects: baseProjects, truncated: false },
      'workspace.list': { workspaces: baseWorkspaces, truncated: false },
      'workspace.readContext': null,
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true }
    }
  },
  activeFeatures: {
    storage: {
      [STORAGE_KEY]: {
        version: 1,
        focus: null,
        features: [
          {
            id: 'feat-order-sync',
            name: '订单支付联调',
            status: 'in-progress',
            notes: '涉及订单中心与支付网关，先合支付再合订单。',
            mrLinks: [
              { id: 'mr-1', label: 'order-service !42', url: 'https://git.example.com/team/order-service/-/merge_requests/42' }
            ],
            workspaceIds: ['ws-order-1', 'ws-pay-1'],
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          }
        ]
      }
    },
    results: {
      'project.list': { projects: baseProjects, truncated: false },
      'workspace.list': { workspaces: baseWorkspaces, truncated: false },
      'workspace.readContext': { workspaceId: 'ws-order-1', branch: 'feature/order-sync', displayName: 'order-service', terminals: [] },
      'agents.list': { agents: [{ terminalId: 't1', title: 'Antigravity', agent: 'antigravity', state: 'working', stateStartedAt: 1700000000000 }] },
      'statusBar.update': { ok: true }
    }
  },
  mixedWorktreeAndLocalBranches: {
    storage: {
      [STORAGE_KEY]: {
        version: 1,
        focus: null,
        features: [
          {
            id: 'feat-intl-pay',
            name: '国际支付优化',
            status: 'in-progress',
            notes: 'billing-service 已检出工作区，gateway-api 主目录停在 release、需求分支在本地未检出。',
            mrLinks: [
              { id: 'mr-intl', label: 'gateway-api !42', url: 'https://git.example.com/team/gateway-api/-/merge_requests/42' }
            ],
            workspaceIds: ['ws-billing-intl'],
            branchRefs: [
              { projectId: 'proj-gateway', branch: 'feature_alice_国际支付优化' }
            ],
            createdAt: 1700001000000,
            updatedAt: 1700002000000
          }
        ]
      }
    },
    results: {
      'project.list': { projects: baseProjects, truncated: false },
      'workspace.list': { workspaces: baseWorkspaces, truncated: false },
      'workspace.readContext': { workspaceId: 'ws-billing-intl', branch: 'feature_alice_国际支付优化', displayName: 'billing-service', terminals: [] },
      'agents.list': { agents: [{ terminalId: 't2', title: 'Antigravity', agent: 'antigravity', state: 'working', stateStartedAt: 1700002000000 }] },
      'statusBar.update': { ok: true }
    }
  },
  focusModeActive: {
    storage: {
      [STORAGE_KEY]: {
        version: 1,
        focus: {
          featureId: 'feat-order-sync',
          snapshot: {
            'proj-order': { hostId: 'local', hidden: false },
            'proj-pay': { hostId: 'local', hidden: false },
            'proj-web': { hostId: 'local', hidden: false },
            'proj-billing': { hostId: 'local', hidden: false },
            'proj-gateway': { hostId: 'local', hidden: false }
          }
        },
        features: [
          {
            id: 'feat-order-sync',
            name: '订单支付联调',
            status: 'testing',
            notes: '专注模式已隐藏无关仓库。',
            mrLinks: [],
            workspaceIds: ['ws-order-1', 'ws-pay-1'],
            branchRefs: [],
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          }
        ]
      }
    },
    results: {
      'project.list': {
        projects: [
          { ...baseProjects[0], hidden: false },
          { ...baseProjects[1], hidden: false },
          { ...baseProjects[2], hidden: true },
          { ...baseProjects[3], hidden: true },
          { ...baseProjects[4], hidden: true },
          baseProjects[5]
        ],
        truncated: false
      },
      'workspace.list': { workspaces: baseWorkspaces, truncated: false },
      'workspace.readContext': null,
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true }
    }
  },
  crossAgentActiveAndDrawer: {
    persisted: {
      plugin: {
        'hub.crossAgentDrawerFeatureId': 'feat-order-sync',
        'form.surface': 'chat'
      }
    },
    storage: {
      [STORAGE_KEY]: {
        version: 1,
        focus: null,
        features: [
          {
            id: 'feat-order-sync',
            name: '订单支付联调',
            status: 'in-progress',
            notes: '涉及订单中心与支付网关，联调幂等回调与状态机。',
            mrLinks: [
              { id: 'mr-1', label: 'order-service !42', url: 'https://git.example.com/team/order-service/-/merge_requests/42' }
            ],
            workspaceIds: ['ws-order-1', 'ws-pay-1'],
            branchRefs: [],
            crossAgent: {
              workspaceId: 'ws-order-1',
              terminalId: null,
              sessionId: 'sess-cross-1',
              surface: 'chat',
              agent: 'antigravity',
              launchedAt: 1700001800000,
              hostWorkspaceName: 'order-service · feature/order-sync',
              contextFilePath: '/tmp/orca-feature-hub/feat-order-sync-context.md'
            },
            createdAt: 1700000000000,
            updatedAt: 1700001800000
          },
          {
            id: 'feat-intl-cli',
            name: '国际支付优化',
            status: 'testing',
            notes: 'CLI 终端模式跨仓会话示例。',
            mrLinks: [],
            workspaceIds: ['ws-billing-intl'],
            branchRefs: [],
            crossAgent: {
              workspaceId: 'ws-billing-intl',
              terminalId: 'term-cross-2',
              sessionId: null,
              surface: 'terminal',
              agent: 'claude',
              launchedAt: 1700001900000,
              hostWorkspaceName: 'billing-service · feature_alice_国际支付优化',
              contextFilePath: '/tmp/orca-feature-hub/feat-intl-cli-context.md'
            },
            createdAt: 1700001000000,
            updatedAt: 1700001900000
          }
        ]
      }
    },
    results: {
      'project.list': { projects: baseProjects, truncated: false },
      'workspace.list': { workspaces: baseWorkspaces, truncated: false },
      'workspace.readContext': { workspaceId: 'ws-order-1', branch: 'feature/order-sync', displayName: 'order-service', terminals: [] },
      'agents.list': { agents: [{ terminalId: 'term-cross-2', title: 'Claude Code', agent: 'claude', state: 'working', stateStartedAt: 1700001900000 }] },
      'statusBar.update': { ok: true }
    }
  },
  inlineCardAttachDrawer: {
    persisted: {
      plugin: {
        'hub.activeView': { kind: 'attach-workspace', featureId: 'feat-rebook' }
      }
    },
    storage: {
      [STORAGE_KEY]: {
        version: 1,
        focus: null,
        features: [
          {
            id: 'feat-order-sync',
            name: '订单支付联调',
            status: 'in-progress',
            notes: '涉及订单中心与支付网关。',
            mrLinks: [],
            workspaceIds: ['ws-order-1'],
            branchRefs: [],
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          },
          {
            id: 'feat-rebook',
            name: '多次改签',
            status: 'in-progress',
            notes: '就地展开关联仓选择表单示例。',
            mrLinks: [],
            workspaceIds: ['ws-pay-1'],
            branchRefs: [],
            createdAt: 1700001000000,
            updatedAt: 1700002000000
          }
        ]
      }
    },
    results: {
      'project.list': { projects: baseProjects, truncated: false },
      'workspace.list': { workspaces: baseWorkspaces, truncated: false },
      'workspace.readContext': { workspaceId: 'ws-pay-1', branch: 'feature/order-sync', displayName: 'payment-service', terminals: [] },
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true }
    }
  },
  fiftyReposScale: {
    storage: {
      [STORAGE_KEY]: {
        version: 1,
        focus: null,
        features: [
          {
            id: 'feat-scale-1',
            name: '大促链路升级',
            status: 'in-progress',
            notes: '跨 5 个核心微服务',
            mrLinks: [],
            workspaceIds: ['ws-1', 'ws-2', 'ws-3', 'ws-4', 'ws-5'],
            branchRefs: [],
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          },
          {
            id: 'feat-scale-2',
            name: '对账定时任务优化',
            status: 'merging',
            notes: '',
            mrLinks: [],
            workspaceIds: ['ws-6', 'ws-7'],
            branchRefs: [],
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          }
        ]
      }
    },
    results: {
      'project.list': { projects: fiftyProjects, truncated: false },
      'workspace.list': { workspaces: fiftyWorkspaces, truncated: false },
      'workspace.readContext': null,
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true }
    }
  }
})
