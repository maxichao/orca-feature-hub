import type { DashboardSnapshot, FeatureGroup } from './protocol'
import type { RemoteSelection } from './windows-model'
import { selectedPins, workspacePinProblem } from './workspace-picker'

export type MacRule = {
  host: string | null
  project: string
  machine?: 'mac' | 'windows'
  remoteHost?: string
  remoteInstallation?: string
  remoteProject?: string
  installation?: string
  workspace?: string
  repo?: string
  path?: string
  knownWorkspaces: string[]
}
export const localInstruction = '仅在 Mac 开发。PM-mac 只可使用本机 Worker，不得转派 Windows。'
export const windowsLocalInstruction = '仅在此 Windows 主机开发。PM-win 只可使用下列已核对的本机工作区。'
export function local(host?: string | null) { return !host || host === 'local' }

export function projectScope(f: FeatureGroup, s: DashboardSnapshot) {
  const rules = (s.macRules || []).filter(r => r.machine !== 'windows')
  const ids = new Set<string>()
  const remote: RemoteSelection[] = []
  const problems: string[] = []
  let uncertain = false
  let protectedScope = false
  const repair = '请在需求编辑中选择正确仓库和分支的本机工作区，或拆分需求。'
  function resolve(rule: MacRule, branch?: string) {
    protectedScope = true
    const ws = rule.workspace && s.workspaces[rule.workspace]
    const repo = s.projects.find(p => p.id === rule.repo && local(p.hostId))
    if (!ws || !repo || repo.path !== rule.path || !local(ws.hostId) || ws.projectId !== repo.id ||
        (branch && ws.branch !== branch)) problems.push(repair)
    else ids.add(ws.id)
  }
  for (const id of f.workspaceIds) {
    const ws = s.workspaces[id]
    if (!ws && rules.length) { uncertain = true; protectedScope = true; problems.push(repair); continue }
    const rule = rules.find(r => (r.host === null && (r.project === ws?.projectId || r.knownWorkspaces.includes(id))) || (r.repo && r.repo === ws?.projectId))
    if (rule) {
      protectedScope = true
      if (ws && local(ws.hostId) && ws.projectId === (rule.repo || rule.project)) ids.add(id)
      else problems.push(repair)
    }
  }
  for (const ref of f.branchRefs) {
    if (rules.some(r => (r.host === null && r.project === ref.projectId) || r.repo === ref.projectId)) {
      protectedScope = true
      const ws = Object.values(s.workspaces).filter(w => w.projectId === ref.projectId && local(w.hostId) && w.branch === ref.branch)
      if (ws.length === 1) ids.add(ws[0].id)
      else problems.push(repair)
    }
  }
  for (const ref of f.remoteRefs || []) {
    const mirror = s.windows?.hostId === ref.hostId ? s.windows : undefined
    const item = mirror?.workspaces.find(w => w.id === ref.id)
    const project = ref.kind === 'project' ? ref.id : item?.projectId
    const candidates = rules.filter(r => r.host === ref.hostId)
    const rule = candidates.find(r => r.project === project || (ref.kind === 'workspace' && r.knownWorkspaces.includes(ref.id)))
    if (rule) {
      protectedScope = true
      if (!mirror || mirror.installationId !== rule.installation || !mirror.projects.some(p => p.id === rule.project) ||
          project !== rule.project) { uncertain = true; problems.push(repair); continue }
      const pin = f.windowsWorkspacePins?.find(p => p.workspaceId === ref.id)
      const branches = ref.kind === 'workspace' ? [pin?.branch || item?.branch] : (f.windowsBranches || []).filter(b => b.projectId === project).map(b => b.branch)
      for (const branch of branches.length ? branches : [undefined]) resolve(rule, branch)
    } else if (!project && candidates.length) { uncertain = true; protectedScope = true; problems.push(repair) }
    else remote.push(ref)
  }
  return {protectedScope, uncertain, ids: [...ids], remote, problem: problems[0]}
}
export function localFeature(f: FeatureGroup, ids: string[]): FeatureGroup {
  return {...f, workspaceIds:ids, branchRefs:[], remoteRefs:[], windowsBranches:undefined, notes:'', mrLinks:[], crossAgent:null}
}
export function remotePlan(f: FeatureGroup, s: DashboardSnapshot) {
  const scope = projectScope(f,s)
  if (!scope.protectedScope || scope.uncertain || !scope.remote.length || !s.windows) return null
  const mirror = s.windows
  const lines: string[] = []
  for (const ref of scope.remote) {
    const item = (ref.kind === 'project' ? mirror.projects : mirror.workspaces).find(i => i.id === ref.id)
    if (!item || ref.hostId !== mirror.hostId) return null
    lines.push([item.name, item.branch].filter(Boolean).join(' · ') + ' [' + ref.id + ']')
  }
  return {subject:'Windows 项目交接', body:lines.join('\n'), host:mirror.hostId}
}

export type ProjectTab = {
  key: string
  project: string
  name: string
  host: string | null
  machine: 'mac' | 'windows'
  rule?: MacRule
  feature: FeatureGroup
}

export function featureProjects(feature: FeatureGroup, snapshot: DashboardSnapshot) {
  const tabs = new Map<string,ProjectTab>()
  const rules = snapshot.macRules || []
  function add(host: string | null, id: string, name?: string) {
    const exact = rules.find(r => r.host === host && r.project === id)
    const aliases = rules.filter(r => host
      ? r.remoteHost === host && r.remoteProject === id && r.remoteInstallation === snapshot.windows?.installationId
      : r.host && r.repo === id && r.path === snapshot.projects.find(p => p.id === id && local(p.hostId))?.path)
    const rule = exact || (aliases.length === 1 ? aliases[0] : undefined)
    const sourceHost = rule ? rule.host : host
    const sourceId = rule?.project || id
    const key = JSON.stringify([sourceHost,sourceId])
    const existing = tabs.get(key)
    if (existing) return existing.feature
    const scoped = {...feature, workspaceIds:[] as string[], branchRefs:[], remoteRefs:[], windowsBranches:[], notes:'', mrLinks:[]}
    tabs.set(key,{key, host:sourceHost, project:sourceId, name:name || id, machine:rule ? rule.machine || 'mac' : host ? 'windows' : 'mac', rule, feature:scoped})
    return scoped as FeatureGroup
  }
  for (const id of feature.workspaceIds) {
    const ws = snapshot.workspaces[id]
    const project = ws?.projectId || rules.find(r => !r.host && r.knownWorkspaces.includes(id))?.project
    if (project && local(ws?.hostId)) add(null,project,ws?.projectName).workspaceIds.push(id)
  }
  for (const b of feature.branchRefs) {
    const p = snapshot.projects.find(item => item.id === b.projectId)
    if (local(p?.hostId)) add(null,b.projectId,p?.name).branchRefs.push(b)
  }
  for (const ref of feature.remoteRefs || []) {
    const m = snapshot.windows?.hostId === ref.hostId ? snapshot.windows : undefined
    const id = ref.kind === 'project' ? ref.id : m?.workspaces.find(w => w.id === ref.id)?.projectId ||
      rules.find(r => r.host === ref.hostId && r.knownWorkspaces.includes(ref.id))?.project
    if (id) add(ref.hostId,id,m?.projects.find(p => p.id === id)?.name).remoteRefs!.push(ref)
  }
  for (const tab of tabs.values()) {
    tab.feature.windowsBranches = feature.windowsBranches?.filter(b => b.projectId === (tab.host ? tab.project : tab.rule?.remoteProject))
  }
  return [...tabs.values()]
}

export function projectDelivery(tab: ProjectTab, snapshot: DashboardSnapshot) {
  const mirror = snapshot.windows
  const rule = tab.rule
  const pins = selectedPins(tab.feature)
  if (pins.length && snapshot.localPlatform === 'win32' && !tab.host && !rule?.remoteProject && !tab.feature.remoteRefs?.length) {
    if (tab.machine !== 'windows') return {ids:[],problem:'所选工作区在 Windows；请选择 Windows 开发位置',plan:null}
    const problem = pins.map(pin => workspacePinProblem(pin,snapshot.workspaces[pin.workspaceId])).find(Boolean)
    if (problem) return {ids:[],problem,plan:null}
    const ids = tab.feature.workspaceIds.filter(id => {
      const ws = snapshot.workspaces[id]
      return ws?.projectId === tab.project && ws.kind === 'worktree' && local(ws.hostId)
    })
    return ids.length ? {ids,problem:'',plan:null} : {ids,problem:'请选择本机 Windows 工作区',plan:null}
  }
  if (tab.machine === 'mac') {
    const problem = pins.map(pin => workspacePinProblem(pin,snapshot.workspaces[pin.workspaceId])).find(Boolean)
    if (problem) return {ids:[],problem,plan:null}
    const active = rule || {host:tab.host,project:tab.project,knownWorkspaces:[]}
    const rules = [active]
    if (!tab.host && rule?.remoteProject && tab.feature.remoteRefs?.length) {
      rules.push({...rule,host:rule.remoteHost || null,project:rule.remoteProject,installation:rule.remoteInstallation,
        repo:tab.project, path:rule.path, workspace:rule.workspace})
    }
    const scope = projectScope(tab.feature,{...snapshot,macRules:rules})
    return {ids:scope.ids,problem:scope.problem || (!scope.ids.length ? '请选择或检出本机项目工作区' : ''),plan:null}
  }
  const host = tab.host || rule?.remoteHost
  const id = tab.host ? tab.project : rule?.remoteProject
  const installation = tab.host ? rule?.installation : rule?.remoteInstallation
  const target = mirror?.projects.find(p => p.id === id)
  if (!host || !target || host !== mirror?.hostId || (installation && mirror.installationId !== installation))
    return {ids:[],problem:'请选择或重新绑定 Windows 项目',plan:null}
  const locked = snapshot.macRules?.some(r => r.machine !== 'windows' && (
    (r.host === host && r.project === id) || (!r.host && r.remoteHost === host && r.remoteProject === id) ||
    ((r.repo || (!r.host && r.project)) === (tab.host ? rule?.repo || '__unbound__' : tab.project))))
  if (locked) return {ids:[],problem:'该仓库已限定在 Mac 开发，请核对项目绑定',plan:null}
  const refs = tab.feature.remoteRefs || []
  const lines = [target.name + ' [' + id + ']']
  const explicitWorkspaces = refs.filter(r => r.kind === 'workspace')
  const chosen = new Set<string>()
  for (const ref of explicitWorkspaces) {
    const w = mirror.workspaces.find(item => item.id === ref.id && item.projectId === id)
    if (!w) return {ids:[],problem:'Windows 工作区身份已变化，请刷新关联',plan:null}
    const pin = tab.feature.windowsWorkspacePins?.find(p => p.workspaceId === w.id)
    if (pin && (pin.projectId !== w.projectId || pin.branch !== w.branch))
      return {ids:[],problem:'Windows 工作区分支冲突：' + w.name + ' 应检出「' + pin.branch + '」',plan:null}
    chosen.add(w.id)
    lines.push([w.name,w.branch,w.id].filter(Boolean).join(' · '))
  }
  for (const pin of pins) {
    const matches = mirror.workspaces.filter(w => w.projectId === id && w.branch === pin.branch &&
      (!explicitWorkspaces.length || chosen.has(w.id)))
    if (matches.length !== 1)
      return {ids:[],problem:'Windows 工作区分支冲突：请关联唯一检出「' + pin.branch + '」的工作区',plan:null}
    const w = matches[0]
    if (!chosen.has(w.id)) lines.push([w.name,w.branch,w.id].join(' · '))
    chosen.add(w.id)
  }
  for (const b of tab.feature.windowsBranches || []) lines.push('分支 ' + b.branch)
  return {ids:[],problem:'',plan:{host,installation:mirror.installationId,subject:'Windows 项目交接',body:lines.join('\n')}}
}

export function requirementDelivery(feature: FeatureGroup, s: DashboardSnapshot) {
  const machine = feature.developmentLocation!
  const tabs = featureProjects(feature,s)
  const key = JSON.stringify(['requirement',feature.id,machine])
  const empty = {key,machine,ids:[] as string[],plan:null}
  const invalid = (problem:string) => ({...empty,problem})
  if (feature.remoteRefs?.some(r => r.installationId && (s.windows?.hostId !== r.hostId || s.windows.installationId !== r.installationId))) return invalid('Windows 配对身份已变化，请在编辑中移除旧关联并重新选择')
  if (!tabs.length) return invalid('请先关联该需求的项目或工作区')
  if (feature.workspaceIds.some(id => !tabs.some(t => t.feature.workspaceIds.includes(id))) ||
      feature.branchRefs.some(b => !tabs.some(t => t.feature.branchRefs.includes(b))) ||
      feature.remoteRefs?.some(r => !tabs.some(t => t.feature.remoteRefs?.includes(r)))) return invalid('部分关联已失效，请修复关联后重新预览')
  const ids = new Set<string>()
  const bodies = new Set<string>()
  let plan: NonNullable<ReturnType<typeof projectDelivery>['plan']> | null = null
  for (const tab of tabs) {
    if (tab.rule && tab.machine !== machine) return invalid(tab.name + ' 已有不同的项目位置限制，请拆分需求或修改本需求开发位置')
    const mapping = feature.locationMappings?.find(r => r.project === tab.project && r.host === tab.host)
    const rule = mapping ? {...tab.rule,...mapping,machine} : tab.rule
    const delivery = projectDelivery({...tab,machine,rule},s)
    if (delivery.problem) return invalid(tab.name + '：' + delivery.problem + '。请编辑需求，关联目标端已有仓库或工作区。')
    for (const id of delivery.ids) ids.add(id)
    if (delivery.plan) {
      if (plan && (plan.host !== delivery.plan.host || plan.installation !== delivery.plan.installation)) return invalid('项目分属不同主机，请拆分需求')
      plan = delivery.plan
      bodies.add(plan.body)
    }
  }
  return {key,machine,problem:'',ids:[...ids],plan:plan && {...plan,body:[...bodies].join('\n')}}
}
