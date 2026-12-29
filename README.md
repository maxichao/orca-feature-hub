# 跨项目需求管家 / Feature Hub (`feature-hub`)

[English](README.en.md) · [MIT 许可证](LICENSE) · [项目主页](https://github.com/maxichao/orca-feature-hub)

![Feature Hub：多仓分支汇合成一个需求](assets/cover.png)

面向多仓库微服务开发场景的 Orca 右侧栏插件（当前版本 `v0.2.18`）：按 **需求（Feature）** 维度聚合跨仓 Git Worktree 与本地特性分支，提供自动归组、Git 与智能体实时状态监控、**跨仓 Bot 编排交接（默认 PM Bot、本机会话切回与跨机回执核验）**、单仓 Chat / CLI 双模式拉起、一键跳转 / 安全切分支 / 建独立 Worktree、后台并发跨仓批量建分支，以及隐藏无关仓库的左侧栏专注模式。

在需求列表标题右侧点击 **新建需求**，选择本需求的开发位置（Mac 或 Windows）。项目纵向排列，分组默认收起。取消会清空草稿，保存失败可原地修改重试。交接有开发位置的需求前，插件会复核所选工作区、项目映射和目标 PM（PM-mac 或 PM-win）。

交给 Bot 时可选择本机或已配对主机。本机优先选择 PM-mac。跨机预览仅包含拟发送的标题与任务说明，排除本机路径、Git 记录和对话摘要。跨机直派需要宿主提供有效的 Orca 会话或在线终端身份。缺少身份时，插件会在写入绑定前提示「未发出」。

遇到「已受理」或「送达待核验」时，请在需求卡上选择「只读核验交接」。插件会核对配对安装和目标 Bot，在原调用身份与请求号可用时查询回执。旧绑定如缺少请求号，请核对原主机上的收件记录。同名会话不能证明送达，缺少回执也不能证明未发出。结果未明时保留绑定并阻止重发。

在 Windows 同步需求卡中，旧版 PM-win 交接若没有请求号且仍待核验，可点击「只读核验交接」。人工核实旧件未送达后，选择「确认未送达，重新交接」，填写 1 至 240 个字符的简短任务说明，检查项目范围，再勾选并确认交给本机 Hermes。修改说明后要重新勾选。预览三分钟后过期，可重新核验并保留当前面板的草稿。未关联项目时仅限需求分析。

插件先加密登记，再交给本机 Hermes 主会话转至原配对主机的 PM-win 新会话。接力内容包括关联号、标题、核准范围和说明，另附目标标识与接力规则。请勿填写敏感信息。核验会读取 Hermes 近期回复及 PM-win 会话收件记录，两端回执匹配才显示收件已核实。仅本机受理或结果未知时不会自动重发。

Windows 同步默认关闭。如需在 Mac 上启用，在 `~/.config/orca-feature-hub/windows-sync.json` 中填写 `{"environmentId":"<配对 ID>","installationId":"<安装 ID>","sshAlias":"<已验证的 SSH 别名>"}`，设置文件权限为 `600` 并重启插件。两个 ID 来自本机 `orca environment list --json`。插件仅查询指定的 Windows 配对端，使用严格 SSH 主机密钥校验读取其 `local.feature-hub` 需求，每两分钟刷新一次。加密缓存使用 Mac 钥匙串及 Swift 工具链。移除配置并重启即可停止同步。

在原需求卡打开 **交付看板**，可继续使用原有需求和交接功能。交付从手工确认完整范围开始；旧卡不会自动参与。

1. **拆分与派工**：选择关联的特性分支工作区，填写各仓分工与验收条件，或让 PM 提议拆分后逐仓核对。范围变更生成新版本，未变化的派工保留，只补派缺失或确认未送达的任务。状态未知的发送不会自动重试。
2. **交付进度 / 联调与验收**：按请求标记读取各仓专属会话中的自测结果，核对工作树、分支与完整 Git 提交号。自测齐全后可开启独立联调会话；确认验收前必须有针对同一组提交的逐仓联调结果。超过七天、Git 有未提交改动或提交不匹配的证据不算通过。
3. **上线与归档**：可以预演 `release` 或 `master`，预演不会推送。后台自动合入 `release` 默认关闭，按需求启用；范围修订会重置开关。手工合入 `master` 必须预演后输入 `master` 确认，后台只核对其远端包含关系。冲突或分支变化停止对应合入；结果按仓显示，可重新预演重试。新交付范围默认开启自动归档，需确认所有远端 `master` 已包含验收提交，归档会保留快照。

交付会把需求说明、已确认分工及验收结果发送给目标 PM。跨机派工需要已有配对和 Orca 调用身份；在 Mac 核对并合入已绑定的 Windows 工作区时，额外使用上述已验证的 SSH 别名与 Windows 工作区身份。需要 Git 支持 `merge-tree --write-tree`。不符合条件时请在工作区所在端核实。已有普通交接不受影响。Windows 备份与回退见 [恢复说明](docs/windows-delivery-recovery.md)。

## 最短使用流程

1. 在 Orca 中加入需要协作的本地 Git 仓库，安装并由你确认插件授权。
2. 打开右侧栏 **跨项目需求管家**，点击 **自动归组**，预览分支匹配结果，再新建需求或并入已有需求。也可手动新建需求并关联仓。
3. 查看分支、改动数、ahead/behind 与智能体状态；点 **跳转** 返回工作区。需要新分支时，使用 **批量建分支** 并确认仓库及基线；每仓失败独立报告。
4. 需要联合分析时，点击 **跨仓智能体**，预览上下文，选择目标工作区、智能体、Chat 或 CLI，以及是否包含 Git / 历史对话摘要，然后由你决定启动。
5. 使用 **专注** 暂时隐藏无关 Git 仓库；退出时恢复原显示状态。完成后将需求归档。

![真实面板：统一结账的跨仓分支及 Git / 智能体状态](assets/feature-overview.png)

![真实自动归组面板：相同分支归为一个需求](assets/auto-group.png)

展示图使用真实面板代码、本机 Orca 组件渲染器和虚构数据离线生成；没有截取真实用户界面，没有操作真实业务仓库或启动会话。原始面板图与复现步骤见 [展示资源说明](assets/README.md)。

## 核心能力

- **聊天 (Chat) / CLI (终端) 双启动方式（V0.2.1 新增）**：无论是 **跨仓智能体** 还是单仓库 **智能体** 快速拉起，均支持选择 **聊天 (Chat)** 或 **CLI (终端)** 模式启动（默认聊天模式并记住上次选择）；已绑定的跨仓会话条会展示对应模式徽章（`聊天` / `CLI`），点击 **「切回跨仓会话」** 可直达聊天所在工作区或聚焦原终端。

- **跨仓智能体（V0.2.0 新增）**：在任意多仓需求卡片上点击 **「跨仓智能体」**，自动汇总该需求下所有仓库（含已检出 Worktree 与未检出本地分支）的本地绝对路径、分支、对比基线提交记录、Diff Stat、未提交改动、需求备注与 MR 链接，以及近 14 天各仓的 Orca 历史对话摘要，一键带完整跨仓上下文启动新智能体；并将完整未截断 Markdown 快照写入临时目录供智能体按需查阅。启动后需求卡片自动绑定该跨仓会话，支持点击 **「切回跨仓会话」** 一键切回或随时解绑。

- **需求分组管理**：创建 / 编辑 / 删除 / 归档与恢复需求，支持状态流转（进行中 / 测试中 / 待合并 / 已归档）、备注、MR/PR 外部链接管理，以及按需求名、备注、仓库名、分支名实时搜索。
- **删除需求**：默认只删除需求记录，保留工作树和分支。勾选「一并删除关联 Worktree」后，请核对直接关联的本地工作树、仓库和完整分支名。再勾选「同时删除对应的本地分支」，Orca 仅删除能确认已合并的本地分支。远端分支保留。若部分工作树移除失败，需求和剩余关联会保留，方便重试。
- **跨仓自动归组（已检出 Worktree + 未检出本地分支）**：自动扫描本地 Git 仓库的特性分支与 Worktree（过滤 `main` / `master` / `release` / `dev` / `develop` / `prd` / `prod` 等主干分支），按规范化分支名聚合跨仓需求，优先展示多仓需求，并支持一键新建需求或直接并入已有需求。
  - 通用支持常见团队分支规范（不依赖个人用户名硬编码），例如：
    - `feature_<user>_<slug>`、`feat_<user>_<slug>`、`fix_<user>_<slug>`、`bugfix_<user>_<slug>`、`hotfix_<user>_<slug>`（支持中文需求名，如 `feature_alice_国际支付优化` 与 `feature_bob_国际支付优化` 自动归入同一组）
    - `feature/<slug>`、`feat/<slug>`、`fix/<slug>`、`bugfix/<slug>`、`hotfix/<slug>`
    - `feature/<user>/<slug>`、`feature/<user>_<slug>`、`<user>/<slug>`、`<user>/feature/<slug>`
    - `feature_<slug>`、`feat_<slug>`、`fix_<slug>`（无用户名段，如 `feature_checkout` -> `checkout`、`feature_国际支付优化` -> `国际支付优化`）
- **实时 Git 与 Agent 状态**：聚合 Orca 工作区智能体状态（运行中 / 待确认 / 已完成 / 空闲）与本地仓库 `git status`（未提交改动数、ahead / behind），监听工作区和智能体事件自动刷新并同步状态栏。
- **一键操作**：
  - 已检出工作区：一键 **跳转** 工作区、选择智能体与启动方式（**聊天 (Chat)** / **CLI (终端)**）并附带初始提示词 **拉起智能体**。
  - 未检出本地分支：一键 **安全切分支**（先校验主目录工作区是否干净，有未提交改动自动拦截防冲突）或 **建独立 Worktree** 并自动挂入当前需求。
- **跨仓批量建分支**：在多仓库中搜索筛选后批量创建同分支名 Worktree（单仓失败不影响其余仓库，成功工作区自动挂入需求）。
- **左侧栏专注模式**：一键仅保留当前需求关联的 Git 仓库（绝不隐藏 `folder` 类型项目，如 Bots），并在顶部横幅与状态栏展示专注状态；跨需求切换专注时保留最初快照，退出专注后精确恢复每个仓库原有的显示/隐藏状态。

## 前置条件

- **Orca**：版本 `>= 1.4.300`（macOS / Windows 均支持）
- **启用插件系统**：在 Orca 中打开 `Settings -> Plugins` 启用插件，或执行：

```sh
orca plugin system on
```

## 安装（macOS & Windows）

> 以下命令在 macOS（Terminal / zsh）与 Windows（PowerShell / Git Bash）中完全一致。公开仓库所有者为 `maxichao`；私有仓库示例中的 `<owner>` 请替换为实际所有者。这些是用户自行执行的安装步骤，不代表社区收录或官方审核。

### 1. 从公开 GitHub 仓库安装

```sh
orca plugin install maxichao/orca-feature-hub
```

指定某个版本标签或分支（可选）：

```sh
orca plugin install maxichao/orca-feature-hub@v0.2.18
```

### 2. 从私有 GitHub 仓库安装

Orca 使用本机 Git 凭据拉取仓库（不会交互式弹窗提示密码，也拒绝在 URL 中硬编码 Token）。

- **方式 A：SSH（推荐，macOS 与 Windows 通用）**
  - macOS：确认 SSH Key 已加入 `ssh-agent`（`ssh-add --apple-use-keychain ~/.ssh/id_ed25519`）。
  - Windows：确认 OpenSSH Authentication Agent 已启动并已加载密钥（`ssh-add`），且 `ssh -T git@github.com` 可连通。
  - 安装命令：
    ```sh
    orca plugin install git@github.com:<owner>/orca-feature-hub.git
    ```
- **方式 B：HTTPS**
  - macOS：运行 `gh auth setup-git` 或确认 Git 已配置 `osxkeychain` 凭据助手。
  - Windows：运行 `gh auth setup-git` 或确认已登录 Git Credential Manager（GCM）。
  - 安装命令：
    ```sh
    orca plugin install https://github.com/<owner>/orca-feature-hub.git
    ```

### 3. 首次安装授权（`--approve`）

本插件运行在 `trusted-worker` 中，以你的系统账户权限执行本机 Node 代码，用于读取/创建工作区、拉起智能体与扫描本地分支。首次执行 `orca plugin install` 时，Orca 会先输出所需权限清单与内容指纹（exit code `3`，`approval_required`），未授权不会安装插件。请你阅读来源、权限和下面的数据流，确认后才使用该次命令返回的指纹重新执行；不要直接照抄占位符：

```sh
orca plugin install maxichao/orca-feature-hub --approve <fingerprint>
```

安装完成后，可在右侧栏打开 **跨项目需求管家** 面板，或运行：

```sh
orca plugin open maxichao.feature-hub --panel feature-hub
```

## 更新与管理

更新所有已安装插件：

```sh
orca plugin update --all
```

仅更新本插件（先用 `orca plugin list` 查看准确的 `<pluginKey>`，从 GitHub 安装时通常为 `<owner>.feature-hub`）：

```sh
orca plugin update <pluginKey>
```

> 若新版本未新增权限或变更 `execution` 级别，更新会自动复用原有授权；若新增了权限，按提示追加 `--approve <fingerprint>` 即可。

## 本地开发与验证

克隆仓库后，可使用以下命令离线校验、测试与渲染检查。`test` 和 `check` 会执行代码，请仅对信任的代码运行：

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
```

如需 JSON 输出用于自动化脚本：

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

无需编译步骤：Orca 直接加载 TypeScript/TSX；`check` 会校验清单并渲染各测试场景，不等同于完整 TypeScript 类型检查。

## 权限、数据流与隐私

| 清单权限 | 实际用途 |
| --- | --- |
| `workspace:read` | 读取项目、工作区路径、分支及状态，响应工作区事件 |
| `workspace:write` | 跳转工作区、聚焦会话、专注模式显示/隐藏项目 |
| `workspace:create` | 创建分支与 Worktree；项目的 setup 脚本可能按 Orca 设置执行 |
| `agent:read` | 读取智能体状态和状态变更 |
| `agent:launch` | 在选定工作区启动所选智能体，Chat 或 CLI 模式 |
| `storage:own` | 保存需求、关联关系、会话绑定和专注状态 |

清单保持以上六项权限；publisher 由 GitHub 仓库所有者推断，不显式声明。`trusted-worker` **不是文件系统沙箱**：Node worker 可调用本机 Git / Orca CLI，并在系统临时目录写文件。`Git` 用于分支扫描、提交记录、Diff Stat、改动文件名及安全切分支；`Orca CLI` 用于近期会话查询与 Chat 启动。主目录有未提交改动时安全切分支会被拒绝；需要并行工作请建独立 Worktree。

数据流：本地项目与 Git → worker 汇总 → 需求面板/预览 → 你选定的智能体。跨仓上下文可包含本地绝对路径、分支、基线提交记录、Diff Stat、未提交文件名、备注与 MR/PR 链接，以及近 14 天每仓至多 3 条历史对话的标题、初始提示词和末条回复节选；Git 与历史摘要可在面板中选择是否包含。完整 Markdown 快照写入系统临时目录的 `orca-feature-hub` 子目录，内联提示可能按长度截断，所选智能体可按提示查阅完整文件；此文件不会由插件自动上传为公开展示图。

历史查询依赖本机 Orca CLI 的可用性与现有设置；无法读取时会降级。**本清单没有 `history:read` 权限；历史摘要通过本机 CLI 获取，不表示授予了该宿主 API 权限。** 不要把 capabilities 当作 Node 的系统访问限制。所选智能体及其模型服务可能接收提示和文件内容，请遵循其数据政策、仓库保密要求与企业配置；关闭 Git / 历史摘要也不会消除备注、路径和你自己输入的敏感信息。启动前检查预览，避免把凭据或私人对话放进备注与提示，必要时在使用后清理临时快照。面板上的 **待确认** 状态应由人处理，插件不会代你批准权限。

## 排错

| 情况 | 处理 |
| --- | --- |
| `approval_required` / `approval_stale` | 阅读来源和当前权限，仅由你决定是否使用该次返回的 `--approve` 命令 |
| `plugin_system_disabled` | 在 Settings → Plugins 启用插件系统 |
| 面板找不到 | `orca plugin list --json` 查看实际 plugin key，然后 `orca plugin open <pluginKey> --panel feature-hub`；本地目录安装通常是 `local.feature-hub` |
| 归组没有候选 | 确认仓库已加入 Orca、分支存在于本机且不是被过滤的主干；点击刷新 |
| Git 状态不可用 | 检查本机 Git、路径、访问权限及上游配置；远程主机不会按本地 Git 扫描 |
| 切分支被拦截 | 先自行提交/暂存处理改动，或改用独立 Worktree；插件不会丢弃改动 |
| Chat 无法启动 | 检查所选智能体安装与 Chat 支持、Orca CLI 和工作区定位；根据提示选择 CLI，或查看回退说明 |
| 历史摘要缺失 | 检查本机 CLI 与历史功能是否可用，不为补摘要自动开启历史设置 |
| 私有仓库安装失败 | 在运行 Orca 的主机配置 Git 凭据，勿将 Token 写进 URL |

## 版本说明

- `0.2.15` 在原需求卡新增版本化派工、证据联调、受控合入与上线快照；原有交接和存储架构保留。
- `0.2.16` 增加旧卡交付账本接管：逐仓核验已有提交后可直接预演上线，范围或提交漂移会阻断，接管不派工。
- `0.2.17` 为旧卡接管增加打开即自动只读扫描，展示短 SHA 与摘要并要求确认前复核。
- `0.2.18` 为旧卡扫描增加逐仓远端 release/master 合入证据，未知远端或证据漂移会阻断接管，并覆盖双仓隔离回归。
- `0.2.14` 支持按项目搜索与勾选多个本机工作区，保存所选分支并在派工前核对。选择分支不会执行切换；分支不一致时请改选已检出对应分支的工作区。
- `0.2.12` 按 Orca 宿主平台显示「Windows 本机」或「Mac 本机」，平台未知时显示「本机」。显式开发位置和交接规则保持原样。
- `0.2.11` 支持在 Windows 旧交接卡上人工确认后由 Hermes 单次接力，增加防重登记和两端收件核验。
- `0.2.10` 增加跨机发送身份检查、脱敏回执和只读核验，区分明确拒绝、已受理、待核验与确认送达，保护旧版待确认绑定。
- `0.2.9`：Windows 同步需求分为「进行中」和「已归档」两个标签页，分别计数。只有明确归档的需求进入归档页；刷新保留所选标签，与本机列表独立。
- `0.2.8`：支持需求级开发位置和派发校验，项目纵向排列，新建表单默认收起，创建成功后返回列表顶部。
- `0.2.7`：支持向配对主机 Bot 直接交接、可选的 Windows 需求及项目同步，以及默认收起的独立工作区分组。
- `0.2.6`：删除需求时可选择清理关联工作树及已合并的本地分支，并逐项查看分支处理结果。
- `0.2.5`：跨仓交接精简为纯 Bot 编排（默认自动选 `PM`，`--from FH` 短前缀标题，`bot chats open --focus` 精准切回，保留单仓 Chat/CLI）；批量建分支改为后台有界并发 + 实时进度 + 幂等防重（彻底解决 30s RPC 超时与重复建 `-2`）；增加事件刷新防抖与 Storage 串行写队列；保持 6 项权限不变。
- `0.2.4`：MIT 开源材料、双语说明、原创图标/封面和脱敏真实组件展示；保留 `0.2.3` 功能、最低版本及六项权限，运行时逻辑未变。
- `0.2.3`：规范化 Chat 启动的 CLI Worktree selector，并提供路径回退（`d709fb6`）。
- `0.2.2`：Windows Orca CLI 路径与环境修复，卡片表单就地展开。
- `0.2.1`：Chat / CLI 双启动方式。
- `0.2.0`：跨仓上下文智能体。
- `0.1.0`：需求管理、自动归组、状态、批量 Worktree 与专注模式。

## 许可证

[MIT License](LICENSE)，Copyright (c) 2026 maxichao。社区目录索引和官方审核状态独立于本仓库发布，本文不作已收录或已审核声明。
