# 跨项目需求管家 (`feature-hub`)

面向多仓库微服务开发场景的 Orca 右侧栏插件（当前版本 `v0.2.3`）：按 **需求（Feature）** 维度聚合跨仓 Git Worktree 与本地特性分支，提供自动归组、Git 与智能体实时状态监控、**跨仓智能体（支持聊天 Chat / CLI 终端双启动方式、跨仓上下文汇总与一键切回会话）**、一键跳转 / 安全切分支 / 建独立 Worktree、跨仓批量建分支，以及隐藏无关仓库的左侧栏专注模式。

## 核心能力

- **聊天 (Chat) / CLI (终端) 双启动方式（V0.2.1 新增）**：无论是 **跨仓智能体** 还是单仓库 **智能体** 快速拉起，均支持选择 **聊天 (Chat)** 或 **CLI (终端)** 模式启动（默认聊天模式并记住上次选择）；已绑定的跨仓会话条会展示对应模式徽章（`聊天` / `CLI`），点击 **「切回跨仓会话」** 可直达聊天所在工作区或聚焦原终端。

- **跨仓智能体（V0.2.0 新增）**：在任意多仓需求卡片上点击 **「跨仓智能体」**，自动汇总该需求下所有仓库（含已检出 Worktree 与未检出本地分支）的本地绝对路径、分支、对比基线提交记录、Diff Stat、未提交改动、需求备注与 MR 链接，以及近 14 天各仓的 Orca 历史对话摘要，一键带完整跨仓上下文启动新智能体；并将完整未截断 Markdown 快照写入临时目录供智能体按需查阅。启动后需求卡片自动绑定该跨仓会话，支持点击 **「切回跨仓会话」** 一键切回或随时解绑。

- **需求分组管理**：创建 / 编辑 / 删除 / 归档与恢复需求，支持状态流转（进行中 / 测试中 / 待合并 / 已归档）、备注、MR/PR 外部链接管理，以及按需求名、备注、仓库名、分支名实时搜索。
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

> 以下命令在 macOS（Terminal / zsh）与 Windows（PowerShell / Git Bash）中完全一致。请将 `<owner>` 替换为实际的 GitHub 用户名或组织名。

### 1. 从公开 GitHub 仓库安装

```sh
orca plugin install <owner>/orca-feature-hub
```

指定某个版本标签或分支（可选）：

```sh
orca plugin install <owner>/orca-feature-hub@v0.2.3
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

本插件运行在 `trusted-worker` 中，用于读取/创建工作区、拉起智能体与扫描本地分支。首次执行 `orca plugin install` 时，Orca 会先输出所需权限清单与内容指纹（exit code `3`，`approval_required`），不会直接写入文件。确认权限后，复制提示的指纹重新执行：

```sh
orca plugin install <owner>/orca-feature-hub --approve <fingerprint>
```

安装完成后，可在右侧栏打开 **跨项目需求管家** 面板，或运行：

```sh
orca plugin open <owner>.feature-hub:feature-hub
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

克隆仓库后，可使用以下命令校验、测试、渲染检查并在本地加载开发版插件：

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev load .
```

如需 JSON 输出用于自动化脚本：

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```
