import type { DeliveryCandidate } from './delivery'
import type { DashboardSnapshot, FeatureGroup } from './protocol'
import { workspacePinProblem } from './workspace-picker'

const supported = (name: string | null | undefined): name is string => !!name &&
  !/^(?:master|main|release|develop|development|staging|production)(?:\/|$)/i.test(name) && !name.startsWith('-')
const local = (host: string | null | undefined) => !host || host === 'local'

export function deliveryScope(feature: FeatureGroup, snapshot: DashboardSnapshot, now = Date.now()) {
  const candidates = new Map<string, DeliveryCandidate>()
  let complete = true
  const machine = snapshot.localPlatform === 'win32' ? 'windows' : snapshot.localPlatform === 'darwin' ? 'mac' : undefined
  const expectedBranches = new Map((feature.workspacePins ?? []).map(pin => [pin.workspaceId, pin]))
  const mirror = snapshot.windows
  const addLocal = (id: string) => {
    const ws = snapshot.workspaces[id]
    const pin = expectedBranches.get(id)
    if (!machine || (feature.developmentLocation && feature.developmentLocation !== machine) || !ws ||
        ws.kind !== 'worktree' || !local(ws.hostId) || !ws.projectId || !supported(ws.branch) || (pin && workspacePinProblem(pin, ws))) {
      complete = false
      return
    }
    const project = snapshot.projects.find(p => p.id === ws.projectId && p.kind === 'git' && local(p.hostId))
    if (!project) { complete = false; return }
    const rule = snapshot.macRules?.find(r => !r.host && r.project === project.id)
    if (rule?.machine && rule.machine !== machine) { complete = false; return }
    const key = JSON.stringify(['local', project.id, ws.id, ws.branch])
    candidates.set(key, {key, name: project.name, projectId: project.id, workspaceId: id, branch: ws.branch, machine})
  }
  feature.workspaceIds.forEach(addLocal)
  for (const ref of feature.branchRefs) {
    const matches = Object.values(snapshot.workspaces).filter(ws => ws.kind === 'worktree' && local(ws.hostId) &&
      ws.projectId === ref.projectId && ws.branch === ref.branch)
    if (matches.length === 1) addLocal(matches[0].id)
    else complete = false
  }
  for (const ref of feature.remoteRefs ?? []) {
    if (!mirror || mirror.warning || mirror.hostId !== ref.hostId || ref.installationId !== mirror.installationId ||
      !mirror.inventoryAt || now - mirror.inventoryAt > 5 * 60 * 1000 || feature.developmentLocation === 'mac') {
      complete = false
      continue
    }
    const matches = mirror.workspaces.filter(w => ref.kind === 'workspace' ? w.id === ref.id : w.projectId === ref.id)
    const pinned = (feature.windowsWorkspacePins ?? []).find(p => matches.some(w => w.id === p.workspaceId))
    const selected = pinned ? matches.filter(w => w.id === pinned.workspaceId && w.projectId === pinned.projectId && w.branch === pinned.branch)
      : matches.filter(w => (feature.windowsBranches ?? []).some(b => b.projectId === w.projectId && b.branch === w.branch))
    const ws = selected[0]
    const project = mirror.projects.find(p => p.id === ws?.projectId)
    if (selected.length !== 1 || !project || !supported(ws?.branch)) { complete = false; continue }
    const key = JSON.stringify([mirror.hostId, mirror.installationId, project.id, ws.id, ws.branch])
    candidates.set(key, {key, name: project.name, projectId: project.id, workspaceId: ws.id, branch: ws.branch,
      machine: 'windows', hostId: mirror.hostId, installationId: mirror.installationId})
  }
  return {complete, candidates: [...candidates.values()]}
}
