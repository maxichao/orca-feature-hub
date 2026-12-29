import type { FeatureStatus } from './protocol'
export type RemoteItem = { id: string; name: string; projectId?: string; branch?: string }
export type WindowsWorkspacePin = { workspaceId: string; projectId: string; branch: string }
export type WindowsCard = { id: string; name: string; status: FeatureStatus; notes: string; workspaceIds: string[]; branchRefs: { projectId: string; branch: string }[]; workspacePins?: WindowsWorkspacePin[] }
export type WindowsMirror = {
  hostId: string; installationId: string; updatedAt: number
  localLocations?: Record<string, Pick<import('./protocol').FeatureGroup,'developmentLocation'|'locationMappings'>>
  inventoryAt?: number; cardsAt?: number; warning?: string
  projects: RemoteItem[]; workspaces: RemoteItem[]; cards: WindowsCard[]
}
export type RemoteSelection = { hostId: string; installationId?: string; kind: 'project' | 'workspace'; id: string }
export function selectedLines(refs: RemoteSelection[], mirror?: WindowsMirror) {
  return refs.map(ref => {
    const item = mirror?.hostId === ref.hostId && (ref.kind === 'project' ? mirror.projects : mirror.workspaces).find(x => x.id === ref.id)
    if (!item) return '未定位的 Windows 关联：' + ref.id
    const project = mirror?.projects.find(p => p.id === item.projectId)
    return (ref.kind === 'project' ? '项目 ' : '工作区 ') + [project?.name, item.name, item.branch].filter(Boolean).join(' · ') + ' [' + ref.id + ']'
  })
}

export function mirrorFeatures(mirror?: WindowsMirror): import('./protocol').FeatureGroup[] {
  if (!mirror) return []
  return mirror.cards.map(card => ({
    ...mirror.localLocations?.[card.id], id: JSON.stringify(['windows',mirror.hostId,card.id]), name: card.name, notes: card.notes, status: card.status,
    workspaceIds: [], branchRefs: [], mrLinks: [], createdAt: 0, updatedAt: mirror.updatedAt,
    remoteRefs: [...card.workspaceIds.map(id => ({hostId: mirror.hostId, kind:'workspace' as const, id})),
      ...Array.from(new Set(card.branchRefs.map(b => b.projectId))).map(id => ({hostId:mirror.hostId, kind:'project' as const,id}))],
    windowsBranches: card.branchRefs,
    ...(card.workspacePins?.length ? {windowsWorkspacePins:card.workspacePins} : {})
  }))
}

export function remoteBody(feature: import('./protocol').FeatureGroup, mirror: WindowsMirror | undefined, prompt: string) {
  const refs = selectedLines(feature.remoteRefs || [], mirror)
  const branches = (feature.windowsBranches || []).map(b => '分支 ' + (mirror?.projects.find(p => p.id === b.projectId)?.name || b.projectId) + ' · ' + b.branch)
  return [prompt.trim() || feature.name, ...(feature.windowsBranches ? [feature.status, feature.notes] : []), ...refs, ...branches].filter(Boolean).join('\n')
}
