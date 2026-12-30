import { atom, Badge, Box, Button, Callout, Checkbox, Input, plugin, read, Row, Select, set, Stack, Text, Textarea } from 'orca'
import type { DeliveryAction, DeliveryDraft, DeliveryView } from './delivery'
import { acceptedFingerprint, dispatchKey, evidenceFingerprint, evidenceLifetime, missingDispatch } from './delivery'
import type { FeatureGroup } from './protocol'

type Tab = '交付进度' | '拆分与派工' | '联调与验收' | '上线与归档'
const tabs: Tab[] = ['交付进度', '拆分与派工', '联调与验收', '上线与归档']
const openCard = atom('delivery.open', '')
const selectedTab = atom<Tab>('delivery.tab', '交付进度')
const viewAtom = atom<DeliveryView | null>('delivery.view', null)
const scopeDraft = atom<DeliveryDraft[]>('delivery.draft', [])
const queryAtom = atom('delivery.query', '')
const confirmAtom = atom('delivery.confirm', '')
const busyAtom = atom('delivery.busy', false)
const errorAtom = atom('delivery.error', '')

function drafts(view: DeliveryView) {
  const groups = [...new Set(view.candidates.map(c => c.projectId))]
  return groups.map(projectId => {
    const options = view.candidates.filter(c => c.projectId === projectId)
    const saved = view.card?.projects.find(p => p.projectId === projectId)
    return {key: saved && options.some(c => c.key === saved.key) ? saved.key : options.length === 1 ? options[0].key : '',
      task: saved?.task ?? '', acceptance: saved?.acceptance ?? ''}
  })
}

async function run(input: DeliveryAction, resetDraft = false) {
  if (read(busyAtom)) return
  set(busyAtom, true)
  set(errorAtom, '')
  set(confirmAtom, '')
  try {
    const view = await plugin.request('delivery.action', input, {timeoutMs: 120000})
    if (read(openCard) !== input.id) return
    set(viewAtom, view)
    if (input.action === 'view' && !view.card?.projects.length && view.candidates.length && !view.card?.legacySnapshot && !view.card?.snapshot) {
      const scanned = await plugin.request('delivery.action', {id: input.id, action: 'scan'}, {timeoutMs: 120000})
      if (read(openCard) === input.id) set(viewAtom, scanned)
    }
    if (resetDraft) set(scopeDraft, drafts(view))
  } catch (error) { set(errorAtom, error instanceof Error ? error.message : '交付操作未完成') }
  finally { set(busyAtom, false) }
}

function edit(index: number, patch: Partial<DeliveryDraft>) {
  set(scopeDraft, read(scopeDraft).map((row, i) => i === index ? {...row, ...patch} : row))
}

export function renderDelivery(feature: Pick<FeatureGroup, 'id' | 'status'>, disabled: boolean) {
  const id = feature.id
  const opened = read(openCard) === id
  const busy = disabled || read(busyAtom)
  const head = <Button size="xs" variant="outline" disabled={busy} onPress={() => {
    if (opened) { set(openCard, ''); return }
    set(openCard, id)
    set(selectedTab, '交付进度')
    set(viewAtom, null)
    set(scopeDraft, [])
    set(queryAtom, '')
    return run({id, action: 'view'}, true)
  }}>{opened ? '收起交付' : '交付看板'}</Button>
  if (!opened) return head
  const view = read(viewAtom)
  const failure = read(errorAtom)
  const card = view?.card
  const text = (label: string, action: 'scan' | 'refresh' | 'dispatch' | 'suggest' | 'integrate' | 'openIntegration' | 'accept' | 'archive' | 'archiveLegacy', off = false) =>
    <Button size="xs" variant="outline" disabled={busy || off} onPress={() => run({id, action})}>{label}</Button>
  const archived = feature.status === 'archived' || !!card?.snapshot || !!card?.legacySnapshot
  const accepted = !!card && !!acceptedFingerprint(card, Date.now())
  const passed = !!card && !!evidenceFingerprint(card, Date.now())
  const missing = card ? missingDispatch(card).length : 0
  const selected = read(selectedTab)
  const takeoverReady = !view?.problem && !!view?.takeover?.length && view.takeover.length === view.candidates.length && view.takeover.every(row =>
    row.state === 'ready' && !!row.commit && ['merged', 'unmerged'].includes(row.release) && ['merged', 'unmerged'].includes(row.master))
  const takeoverEntry = <Stack gap="xs">
    <Text size="xs" muted>核对绑定的工作区、分支和完整需求提交后可单独接管；release/master 尚未包含提交不阻断接管，未知或不一致状态会阻断。空说明保持为空，不生成验收证据。</Text>
    {view?.takeover?.map(row => {
      const candidate = view.candidates.find(item => item.key === row.key)
      const remote = (state: typeof row.master) => state === 'merged' ? '已包含' : state === 'unmerged' ? '未包含' : '未知'
      return <Box key={row.key} border padding="xs" gap="xs">
        <Text weight="semibold">{candidate?.name ?? row.key}</Text>
        <Text size="xs" muted>{[candidate?.branch, candidate?.workspaceId, row.commit?.slice(0, 8), row.summary].filter(Boolean).join(' · ')}</Text>
        <Text size="xs">{`release：${remote(row.release)} · master：${remote(row.master)}`}</Text>
        <Text size="xs" muted>{row.detail}</Text>
      </Box>
    })}
    {text('重新只读扫描', 'scan')}
    <Input label="确认接管请输入 接管" value={read(confirmAtom)} onChange={value => set(confirmAtom, value)} />
    <Button size="xs" variant="outline" disabled={busy || !takeoverReady || read(confirmAtom) !== '接管'}
      onPress={() => run({id, action: 'takeover', confirmation: read(confirmAtom),
        expectedCommits: view?.takeover?.map(row => [row.key, row.commit!])}, true)}>接管已有需求</Button>
  </Stack>
  const list = (showEvidence: boolean) => card?.projects.map(project => {
    const key = dispatchKey(project)
    const task = card.dispatch[key]
    const report = card.evidence[key]
    const fresh = !!report && (archived || Date.now() - report.checkedAt <= evidenceLifetime)
    return <Box key={key} border padding="xs" gap="xs">
      <Row justify="between" wrap><Text weight="semibold">{project.name}</Text><Badge>{fresh ? `${report.count} 项自测通过` : task?.state === 'sent' ? '已发 · 等待证据' : task?.state === 'pending' ? '发送状态待核对 · 不重派' : '待补派'}</Badge></Row>
      <Text size="xs">{project.branch} · {project.task}</Text>
      <Text size="xs" muted>{'验收：' + project.acceptance}</Text>
      {showEvidence && fresh ? <Text size="xs">{report.commit + ' · ' + report.summary}</Text> : null}
      {showEvidence && !fresh ? <Text size="xs" muted>尚未核实当前提交的通过证据</Text> : null}
      {showEvidence && !fresh && task?.settled && !archived ? <Button size="xs" variant="outline" disabled={busy}
        onPress={() => void run({id, action: 'recheck', key: project.key})}>请求复核自测</Button> : null}
    </Box>
  })
  return <Box border padding="sm" gap="xs">
    <Row justify="between" wrap>{head}{card?.version ? <Badge>{'范围 v' + card.version}</Badge> : null}</Row>
    {card?.takeover ? <Badge>已接管已有需求</Badge> : null}
    <Row gap="xs" wrap>{tabs.map(tab => <Button key={tab} size="xs" variant={selected === tab ? 'outline' : 'ghost'}
      onPress={() => set(selectedTab, tab)}>{tab}</Button>)}</Row>
    {failure ? <Callout tone="danger" title="交付操作未完成">{failure}</Callout> : null}
    {view?.problem ? <Text size="xs" muted>{view.problem}</Text> : null}
    {!view ? <Text size="sm" muted>读取范围中…</Text> : null}
    {selected === '交付进度' ? <Stack gap="xs">
      <Text size="sm" weight="semibold">{card?.snapshot || card?.legacySnapshot ? '已归档 · 上线快照已保存' : card?.takeover && !card.accepted ? '已接管 · 逐仓需求提交已保存' : accepted ? '已确认验收 · 核对上线状态' : passed ? '自测齐全 · 进入联调与验收' : missing ? `${missing} 个仓库待补派` : '需求拆分 → 并行开发 → 联调验收 → 上线归档'}</Text>
      {list(false)}
      {!card?.projects.length ? <Stack gap="xs">
        <Text size="xs" muted>此卡尚未启用交付范围。旧卡可在核对逐仓工作区、分支和完整需求提交后接管；范围不完整、提交漂移或证据不足会阻断接管，不会派工或推送。</Text>
        <Text size="xs" muted>可从“拆分与派工”或“上线与归档”接管已有需求。</Text>
      </Stack> : text('刷新逐仓进度', 'refresh', archived)}
    </Stack> : null}
    {selected === '拆分与派工' && view ? <Stack gap="xs">
      {archived ? list(false) : <>
        {!card?.version && !card?.projects.length ? takeoverEntry : null}
        <Row gap="xs" wrap>{text('智能拆分', 'suggest', !view.candidates.length)}{text('读取拆分结果', 'refresh', !card?.proposal)}</Row>
        <Input label="搜索交付仓库" value={read(queryAtom)} onChange={value => set(queryAtom, value)} />
        {[...new Set(view.candidates.map(c => c.projectId))].map((projectId, index) => {
          const options = view.candidates.filter(c => c.projectId === projectId)
          const row = read(scopeDraft)[index]
          if (!row || !options[0].name.toLowerCase().includes(read(queryAtom).trim().toLowerCase())) return null
          return <Box key={projectId} border padding="xs" gap="xs">
            <Text weight="semibold">{options[0].name}</Text>
            <Select label="固定工作区和分支" value={row.key} disabled={busy} options={options.map(p => ({value: p.key, label: p.branch + ' · ' + p.workspaceId}))}
              onChange={key => edit(index, {key})} />
            <Textarea label="负责范围" rows={2} value={row.task} disabled={busy} onChange={task => edit(index, {task})} />
            <Textarea label="逐仓验收条件" rows={2} value={row.acceptance} disabled={busy} onChange={acceptance => edit(index, {acceptance})} />
          </Box>
        })}
        <Row gap="xs" wrap>
          {view.suggestion ? <Button size="xs" onPress={() => set(scopeDraft, [...new Set(view.candidates.map(c => c.projectId))].map((projectId, index) =>
            view.suggestion?.find(s => view.candidates.some(c => c.projectId === projectId && c.key === s.key)) ?? read(scopeDraft)[index]))}>填入建议，继续核对</Button> : null}
          <Button size="xs" variant="outline" disabled={busy || !read(scopeDraft).length} onPress={() => void run({id, action: 'scope', expected: card?.version ?? 0, rows: read(scopeDraft)}, true)}>确认范围</Button>
          {missing ? text(`补派 ${missing} 仓（仅发缺失项）`, 'dispatch') : null}
        </Row>
      </>}
    </Stack> : null}
    {selected === '联调与验收' ? <Stack gap="xs">
      {list(true)}
      {card?.integrationEvidence?.projects.map(result => <Text key={result.key} size="xs">{(card.projects.find(p => p.key === result.key)?.name ?? '') + ' · ' + result.summary}</Text>)}
      <Row gap="xs" wrap>{text('自动收集自测和联调证据', 'refresh', archived || !card)}
        {text('发起独立联调', 'integrate', archived || !passed || !!card?.integration && card.integration.state !== 'rejected' &&
          (!card.integration.settled || !!card.integrationPassed))}
        {text('打开联调会话', 'openIntegration', archived || !card?.integration)}
        {text(accepted && card?.accepted ? '已确认验收' : '确认验收', 'accept', archived || !card?.integrationPassed || !!card.accepted)}
      </Row>
    </Stack> : null}
    {selected === '上线与归档' && card ? <Stack gap="xs">
      {(card.snapshot || card.legacySnapshot) && !card.archivePending && feature.status !== 'archived' ? <Button size="xs" variant="outline" disabled={busy}
        onPress={() => void run({id, action: 'reopen'}, true)}>保留历史快照并开启新交付</Button> : null}
      {!card.version && !archived ? <Stack gap="xs">
        <Text size="xs" muted>旧卡可直接核验并归档：逐仓重新确认绑定工作区、分支、干净状态、需求提交及远端 master 包含关系。release 状态不影响此路径，不创建验收或说明证据；未打开卡片不会触发归档。</Text>
        {takeoverEntry}
        {text('重新核验全部 master 并归档', 'archiveLegacy', !!view.problem || !view.takeover || view.takeover.length !== view.candidates.length || !view.candidates.length ||
          view.takeover.some(row => row.state !== 'ready' || !row.commit || !row.targetCommit || row.master !== 'merged'))}
      </Stack> : null}
      <Checkbox label="本需求验收后自动合入 release" checked={card.autoRelease} disabled={busy || archived || !card.version}
        onChange={autoRelease => void run({id, action: 'policy', autoRelease, autoArchive: card.autoArchive})} />
      <Checkbox label="核实全部 master 后自动归档" checked={card.autoArchive} disabled={busy || archived || !card.version}
        onChange={autoArchive => void run({id, action: 'policy', autoRelease: card.autoRelease, autoArchive})} />
      <Text size="xs" muted>master 只在手工预演并输入 master 后推送；后台只检查其远端包含关系。</Text>
      <Row gap="xs" wrap>{(['release', 'master'] as const).map(target => <Button key={target} size="xs" variant="outline"
        disabled={busy || archived || !accepted} onPress={() => void run({id, action: 'preview', target})}>{`预演 ${target}`}</Button>)}</Row>
      {view?.plan ? <Box border padding="xs" gap="xs">
        <Text weight="semibold">{`预演通过 · ${view.plan.target}`}</Text>
        {view.plan.rows.map(row => <Text key={row.key} size="xs">{(card.projects.find(p => p.key === row.key)?.name ?? '') + '：' + row.commit + ' → ' + row.targetCommit}</Text>)}
        <Input label={`确认推送，请输入 ${view.plan.target}`} value={read(confirmAtom)} onChange={value => set(confirmAtom, value)} />
        <Button size="xs" tone="danger" disabled={busy || read(confirmAtom) !== view.plan.target} onPress={() => {
          const plan = view.plan
          if (plan) void run({id, action: 'merge', token: plan.token, confirmation: read(confirmAtom)})
        }}>{`确认并推送 ${view.plan.target}`}</Button>
      </Box> : null}
      {card.results?.rows.map(row => <Text key={row.key} size="xs">{(card.projects.find(p => p.key === row.key)?.name ?? '') + ' · ' + row.detail}</Text>)}
      {(card.snapshot?.proof ?? card.legacySnapshot?.proof ?? view?.production)?.map(row => <Text key={row.key} size="xs">{`master 已包含 ${row.commit} · 远端 ${row.targetCommit}`}</Text>)}
      <Row gap="xs" wrap>{text('核对远端 master', 'refresh', archived || !accepted)}{text('保存上线快照并归档', 'archive', archived || !accepted || view?.production?.length !== card.projects.length)}</Row>
    </Stack> : null}
  </Box>
}
