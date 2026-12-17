// Offline capture using Orca's installed renderer and CSS, never its running window.
// node scripts/render-assets.mjs <Orca resources directory> <playwright-core module directory>
import { createServer } from 'node:http'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { resolve, join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'

const [resources, playwrightPath] = process.argv.slice(2)
if (!resources || !playwrightPath) throw new Error('Pass Orca resources and playwright-core directories')
const { chromium } = await import(pathToFileURL(join(resolve(playwrightPath), 'index.mjs')))
const assets = join(resolve(resources), 'app.asar.unpacked/out/renderer/assets')
const files = await readdir(assets)
const asset = (prefix, suffix = '.js') => {
  const file = files.find((name) => name.startsWith(prefix) && name.endsWith(suffix))
  if (!file) throw new Error(`Missing installed Orca asset: ${prefix}`)
  return file
}
const client = files.find((name) => /^client-[\w-]{8}\.js$/.test(name))
const renderer = asset('PluginDeclarativeView-')
const css = asset('client-', '.css')
const html = `<!doctype html><html class="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="/orca-assets/${css}"><style>html,body,#root{margin:0;width:100%;min-height:100%;background:var(--sidebar,#14191f)}body{font-family:Arial,'Microsoft YaHei',sans-serif}</style></head><body><div id="root"></div><script type="module">
try {
  const client = await import('/orca-assets/${client}');
  const {t: View} = await import('/orca-assets/${renderer}');
  const React = client.hIt();
  const ReactDOM = client.t();
  const tree = await fetch('/tree.json').then(r=>r.json());
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(client.wlt,{},React.createElement(View,{tree,onEvent:()=>{}})));
} catch(error) { document.body.dataset.error=error.stack; }
</script></body></html>`
let tree = null
function wireNode(node) {
  if (typeof node !== 'object' || node === null) return node
  const props = Object.fromEntries(Object.entries(node.props ?? {}).filter(([, value]) => value !== '[handler]'))
  return { ...node, props, children: (node.children ?? []).map(wireNode) }
}
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/tree.json') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(tree)); return }
    if (req.url.startsWith('/orca-assets/')) {
      const name = basename(req.url)
      res.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript')
      res.end(await readFile(join(assets, name))); return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html)
  } catch { res.writeHead(404); res.end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
let browser
try {
  browser = await chromium.launch({ executablePath, headless: true })
  await mkdir('assets', { recursive: true })
  for (const name of ['overview', 'grouping']) {
    tree = wireNode(JSON.parse(await readFile(`.orca/showcase/${name}.json`, 'utf8')))
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 })
    await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    page.on('pageerror', (error) => console.error(error.stack))
    await page.goto(origin, { waitUntil: 'networkidle' })
    const error = await page.locator('body').getAttribute('data-error')
    if (error) throw new Error(error)
    await page.getByText('跨项目需求管家', { exact: true }).waitFor({ timeout: 10000 })
    const metrics = await page.locator('#root').evaluate((node) => ({ width: node.scrollWidth, height: node.scrollHeight, text: node.innerText }))
    if (metrics.width > 1000) throw new Error('Panel overflows horizontally')
    await page.screenshot({ path: `assets/panel-${name}.png`, fullPage: true })
    console.log(JSON.stringify({ name, ...metrics }))
    await page.close()
  }
  const mark = await readFile('assets/icon.svg', 'utf8')
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
  const styles = `<style>*{box-sizing:border-box}body{margin:0;font-family:Arial,'Microsoft YaHei',sans-serif;color:#eaf4f7;background:#0a1922}.canvas{width:1600px;height:1000px;padding:70px;position:relative;overflow:hidden;background:radial-gradient(ellipse at 85% 20%,#164958 0%,#0a1922 65%)}.eyebrow{color:#67ddca;letter-spacing:4px;font-size:18px;font-weight:700}.muted{color:#a2b9c3}.pill{display:inline-block;padding:10px 18px;border:1px solid #35606b;border-radius:24px;font-size:18px;color:#9feee0}h1{font-size:88px;line-height:1.05;letter-spacing:-3px;margin:28px 0}h2{font-size:42px;margin:20px 0;line-height:1.35}p{font-size:24px;line-height:1.7}footer{position:absolute;left:70px;bottom:54px;color:#8da8b5;font-size:18px}.panel{position:absolute;left:560px;top:50px;width:1000px;height:900px;border-radius:16px;overflow:hidden;box-shadow:0 20px 80px #0007;border:1px solid #34535b}.panel img{width:1000px;height:900px;display:block}.step{margin-top:40px;border-left:3px solid #48d7bd;padding-left:24px}.step b{display:block;font-size:25px;margin-bottom:12px}.step span{font-size:19px;color:#a2b9c3;line-height:1.7}</style>`
  await page.setViewportSize({ width: 256, height: 256 })
  await page.setContent(`<style>body{margin:0}</style>${mark}`)
  await page.screenshot({ path: 'assets/icon.png' })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.setContent(`${styles}<div class="canvas"><div class="eyebrow">ORCA PLUGIN · FEATURE HUB</div><h1>One feature.<br>Every repo.</h1><h2>跨项目需求管家</h2><p class="muted">把分散的分支、工作区与智能体状态<br>汇合成一个可追踪的跨仓需求。</p><div style="display:flex;gap:14px;margin-top:38px"><span class="pill">自动归组</span><span class="pill">批量建分支</span><span class="pill">Chat / CLI</span></div><div style="position:absolute;right:110px;top:170px;width:520px;height:520px">${mark.replace('width="256" height="256"','width="520" height="520"')}</div><div style="position:absolute;right:120px;top:740px;font-size:23px;line-height:1.7;color:#a2b9c3">checkout-web · order-service · payment-api<br><span style="color:#67ddca">feature/unified-checkout → 一个需求</span></div><footer>maxichao / orca-feature-hub &nbsp; · &nbsp; MIT &nbsp; · &nbsp; v0.2.4</footer></div>`)
  await page.screenshot({ path: 'assets/cover.png' })
  for (const name of ['overview', 'grouping']) {
    const image = (await readFile(`assets/panel-${name}.png`)).toString('base64')
    const overview = name === 'overview'
    await page.setContent(`${styles}<div class="canvas"><div class="eyebrow">FEATURE HUB / ${overview ? '01' : '02'}</div><h2>${overview ? '一个需求<br>三个仓库' : '同一分支<br>自动汇合'}</h2><p class="muted" style="font-size:21px">统一结账 / Unified checkout<br>虚构多仓协作示例</p><div class="step"><b>${overview ? '分支与状态，一眼可见' : '先预览，再归组'}</b><span>${overview ? '运行中 · 待确认 · 已完成<br>Git 改动数与领先提交数' : '相同规范化分支名跨仓汇合<br>可新建需求或并入已有需求'}</span></div><div class="step"><b>${overview ? '按需操作' : '继续跨仓协作'}</b><span>批量建分支 / 独立 Worktree<br>选择智能体与 Chat / CLI</span></div><div class="step"><b>上下文交给所选智能体</b><span>先预览并选择 Git / 历史摘要<br>遵循所选智能体与服务的数据政策</span></div><footer style="font-size:16px">真实 Orca 组件离线渲染 · 虚构测试数据<br>无真实仓库操作，无会话启动</footer><div class="panel"><img src="data:image/png;base64,${image}" alt="Real panel rendering"></div></div>`)
    await page.screenshot({ path: overview ? 'assets/feature-overview.png' : 'assets/auto-group.png' })
  }
  await page.close()
} finally {
  await browser?.close()
  server.close()
}
