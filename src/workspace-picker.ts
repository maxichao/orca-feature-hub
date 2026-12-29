import type { DashboardSnapshot, FeatureGroup, WorkspaceSnapshot } from './protocol'

function local(host?: string | null) { return !host || host === 'local' }

export type WorkspacePin = { workspaceId: string; projectId: string; path: string; branch: string }

export function pickerProjects(snapshot: DashboardSnapshot, query: string, excluded = new Set<string>()) {
  const term = query.trim().toLowerCase()
  const projects = new Map<string, {id: string; name: string; workspaces: WorkspaceSnapshot[]}>()
  for (const ws of Object.values(snapshot.workspaces)) {
    if (ws.kind !== 'worktree' || !ws.projectId || !local(ws.hostId) || excluded.has(ws.id)) continue
    const name = snapshot.projects.find(p => p.id === ws.projectId)?.name || ws.projectName
    if (!name.toLowerCase().includes(term)) continue
    const group = projects.get(ws.projectId) || {id: ws.projectId, name, workspaces: []}
    group.workspaces.push(ws)
    projects.set(group.id, group)
  }
  return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function workspacePinProblem(pin: WorkspacePin, ws?: Pick<WorkspaceSnapshot, 'kind' | 'hostId' | 'projectId' | 'path' | 'branch'>) {
  if (!ws || ws.kind !== 'worktree' || !local(ws.hostId) || ws.projectId !== pin.projectId || ws.path !== pin.path)
    return `所选工作区已离线或身份已变化：${pin.path}。请重新选择。`
  if (ws.branch !== pin.branch)
    return `分支冲突：${pin.path} 当前是「${ws.branch || '未检出分支'}」，所选为「${pin.branch}」。请选择已检出该分支的工作区，或在核对未提交修改后自行处理。`
  return ''
}

export function selectedPins(feature: Pick<FeatureGroup, 'workspaceIds' | 'workspacePins'>) {
  return (feature.workspacePins || []).filter(pin => feature.workspaceIds.includes(pin.workspaceId))
}
