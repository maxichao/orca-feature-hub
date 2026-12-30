# Feature Hub / 跨项目需求管家 (`feature-hub`)

[简体中文](README.md) · [MIT license](LICENSE) · [Project home](https://github.com/maxichao/orca-feature-hub)

![Teal repository branches converge into one feature](assets/cover.png)

Feature Hub is an Orca sidebar plugin for work spanning several Git repositories. Version `0.2.23` groups worktrees and local branches by feature, shows Git and agent status, creates worktrees in background batches with deduplication, and hands cross-repository context to a local Orca Bot (such as `PM`) in a dedicated chat while keeping per-repo Chat/CLI launches. Focus mode temporarily hides unrelated Git projects and restores their previous visibility when you exit.

Use **新建需求** in the feature list header to open the form. Choose Mac or Windows for the feature. Its projects appear in vertical, initially collapsed groups. Cancel discards the draft, while a failed save keeps the fields available for retry. Handoffs for features with a development location check the selected workspaces, project mappings and target PM (PM-mac or PM-win) before sending.

Choose a local or paired host in the Bot selector. Local PM-mac is preferred. The paired-host preview includes the proposed title and instructions and excludes local paths, Git history and chat summaries. Direct delivery requires a valid Orca session or live terminal identity from the host. For a first PM-win handoff from a panel without this identity, Feature Hub offers a local Hermes relay when it can verify the Windows project scope. Inventory project names may contain dots and underscores. Review the target and projects, enter short instructions, check the authorization box, and confirm. After Hermes accepts the request, verify remote delivery on the original card.

For accepted or unconfirmed handoffs, select **只读核验交接** (read-only verification) on the feature card. The plugin checks the paired installation and target Bot and looks up the receipt when the original caller and request ID are available. For older bindings without a request ID, inspect the original host’s inbox. A matching title cannot prove delivery, and a missing receipt cannot prove failure. Unresolved handoffs keep their bindings and block repeat sends.

For a legacy Windows PM-win card with a pending handoff and no request ID, use **只读核验交接**. Only after manually confirming that the original never arrived, choose **确认未送达，重新交接**. Review the scope, enter a short description (1–240 characters), then check the confirmation box and submit to local Hermes. Editing clears the checkbox. After three minutes, verify again to keep the draft in the current panel. An empty project list permits analysis only.

Feature Hub saves an encrypted reservation before asking the local Hermes home chat to relay the ticket to a new PM-win chat on the original paired host. The request contains a ticket ID, title, approved scope and task, plus routing details and relay instructions. Keep sensitive data out of the description. Verification reads recent Hermes replies and PM-win inbox records. Only matching receipts on both sides confirm delivery. Local acceptance or an unknown outcome never triggers an automatic retry.

Windows sync is off by default. To enable it on a Mac, create `~/.config/orca-feature-hub/windows-sync.json` with `{"environmentId":"<paired environment ID>","installationId":"<installation ID>","sshAlias":"<trusted SSH alias>"}`, set its mode to `600`, and restart the plugin. Both IDs are available from `orca environment list --json`. Every two minutes the plugin reads the selected Windows inventory and its `local.feature-hub` cards using strict SSH host-key verification. The encrypted cache uses macOS Keychain and the Swift toolchain. Remove the configuration and restart to stop syncing.

Open **交付看板** (Delivery) on an existing feature card to confirm a versioned project scope. A PM can propose the split. Supplementary dispatch only sends missing or definitively rejected assignments, and an ambiguous receipt is never retried automatically. The board collects self-test results from the dedicated assignment chats and ties them to the exact clean worktree commits. The separate integration chat must report passing results against the same commits before you can accept delivery. Evidence older than seven days does not count.

Previewing a merge checks branches and commits without pushing. Background pushes to `release` are off unless explicitly enabled for that scope. Changes to the scope reset the release setting. `master` requires a fresh preview and typed confirmation; the background worker only reads its remote state. Automatic archiving is on for activated delivery scopes and requires all remote `master` branches to contain their accepted commits. Legacy cards also have a direct **re-verify and archive** action: it rechecks every bound worktree, branch, clean state, source commit and remote `master`, then saves one per-repository commit snapshot. Empty notes and an unmerged `release` are allowed on this path; partial or unknown remotes, dirty worktrees, branch mismatch and commit drift block it. Opening the card never archives it. Existing cards and handoffs are not migrated into active delivery. The feature needs a Git version with `merge-tree --write-tree`. Paired Windows worktrees on a Mac require the configured pinned SSH alias and matching Orca worktree identities. See [Windows backup and recovery](docs/windows-delivery-recovery.md).

## Install and authorize

Requires **Orca >= 1.4.300**, local Git and readable repository paths. Windows and macOS are supported. Enable the plugin system under **Settings → Plugins**, or run `orca plugin system on` yourself.

```sh
orca plugin install maxichao/orca-feature-hub
# Optional: pin a published version
orca plugin install maxichao/orca-feature-hub@v0.2.23
```

Code plugins require consent. The initial command returns `approval_required` (exit 3), the source, requested access and a content fingerprint; it does not install the plugin without approval. Read the access and data-flow sections below. If you agree, use the fingerprint returned for that exact command:

```sh
orca plugin install maxichao/orca-feature-hub --approve <fingerprint>
orca plugin open maxichao.feature-hub --panel feature-hub
```

Approval is your decision. Do not copy a placeholder fingerprint or let an agent approve access for you. Publisher identity comes from the repository owner; the manifest intentionally omits the deprecated `publisher` field. These source-install instructions do not imply a community listing or official review.

For a private fork, configure Git credentials on the machine running Orca. SSH uses a loaded agent key and a known host key (`ssh -T git@github.com` can check GitHub connectivity). On macOS use your SSH agent or Keychain; on Windows use OpenSSH Agent or Git Credential Manager. For HTTPS, `gh auth setup-git` or your credential helper configures Git. Never put tokens in the URL:

```sh
orca plugin install git@github.com:<owner>/orca-feature-hub.git
orca plugin install https://github.com/<owner>/orca-feature-hub.git
```

## First feature in five steps

1. Add the local repositories to Orca and open **跨项目需求管家** in the sidebar.
2. Choose **自动归组** (Auto-group), preview matches, then create a feature or merge them into an existing feature. You can also create a feature manually and attach repositories.
3. Inspect each branch, changed-file count, ahead/behind and agent state. **跳转** opens its workspace. **批量建分支** creates matching worktrees across selected repositories from your chosen base; failures are reported per repository.
4. Choose **跨仓智能体**, preview context, select the target workspace, agent, Chat or CLI, and whether to include Git / conversation summaries. Start only after reviewing the content.
5. Use **专注** to hide unrelated Git projects. Exit focus to restore visibility, and archive the feature when finished.

![Real component rendering of the fictional Unified checkout feature](assets/feature-overview.png)

![Real auto-grouping preview for the same three repositories](assets/auto-group.png)

These are offline renders of the real panel with the installed Orca component renderer and fictional test data. No real user interface was captured, no business repository was changed and no agent session was started. See [asset provenance and reproduction](assets/README.md), including the original panel images.

## Capabilities

- Create, edit, delete, archive and restore features; track in-progress, testing, ready-to-merge and archived states, notes and MR/PR links. Search by feature, notes, repository or branch.
- **Delete a feature** to remove its record only. Both cleanup options are off by default. Select worktree removal to review the directly linked local worktrees, repositories and full branch names. You can then opt to delete local branches that Orca confirms are merged. Remote branches are preserved. If a worktree removal fails, the feature and remaining links are kept for retry.
- Group checked-out worktrees and un-checked-out local branches by normalized branch name. Multi-repository candidates rank first. Common mainline names (`main`, `master`, `release`, `dev`, `develop`, `prd`, `prod`) are filtered.
- Recognize common branch conventions without hardcoded personal usernames: `feature_<user>_<slug>`, `feat_<user>_<slug>`, `fix_<user>_<slug>`, `bugfix_<user>_<slug>`, `hotfix_<user>_<slug>`; slash forms such as `feature/<slug>`, `feature/<user>/<slug>`, `feature/<user>_<slug>`, `<user>/<slug>`, `<user>/feature/<slug>`; and no-user forms such as `feature_checkout`. Chinese feature names work too.
- Show Git changed-file counts and ahead/behind plus working, permission, done and idle agent states. Workspace/agent events refresh the panel and status bar.
- Open workspaces, launch a selected agent with an initial prompt in Chat or CLI, safely switch local branches, or create independent worktrees. Safe switching refuses a dirty main workspace.
- Launch a cross-repository agent with collected context, bind the resulting session, return to it or unbind it. The panel remembers the chosen launch surface; Orca may report a terminal fallback when Chat is unavailable.
- Batch-create worktrees without one repository's failure cancelling successful ones. Attach successful results to the feature.
- Focus only related Git projects; folder projects stay visible. Switching focus preserves the original visibility snapshot for restoration.

## Permissions and data flow

| Declared capability | Purpose |
| --- | --- |
| `workspace:read` | Read project/workspace names, paths, branches and status; receive workspace events |
| `workspace:write` | Open workspaces, focus sessions and change project visibility for focus mode |
| `workspace:create` | Create branches/worktrees; project setup scripts may run according to Orca settings |
| `agent:read` | Observe agent state and state changes |
| `agent:launch` | Start the selected agent in the selected workspace using Chat or CLI |
| `storage:own` | Persist features, associations, session bindings and focus state |

The plugin retains these six capabilities. Its `trusted-worker` runs Node code with your operating-system account's access: **it is not a filesystem sandbox**. It invokes local Git and the Orca CLI and writes context snapshots in the system temporary directory. Git supplies local branches, commit records, diff statistics and changed filenames, and performs safe checkout. The Orca CLI supplies conversation summaries and Chat launches. The manifest has no `history:read` grant: summaries are queried through the local CLI, not that host API. Capability grants do not restrict Node's operating-system access.

Data flows from local projects/Git into the worker, then the panel/preview, then the agent you select. Cross-repository context can include absolute local paths, branches, base-relative commit records, diff statistics, changed filenames, feature notes and MR/PR links. Optional conversation context contains up to three entries per repository from the past 14 days: titles, initial prompts and excerpts from the latest assistant responses. Git and conversation inclusion can be selected in the panel; unavailable history degrades gracefully and depends on the local CLI and existing history settings.

The full Markdown snapshot is written beneath `orca-feature-hub` in the system temporary directory. Inline prompts may be shortened; the selected agent can read the full file at the supplied path. The plugin does not automatically publish this snapshot as a public showcase image. Your selected agent and model service may receive prompts and file contents under their own policies and your organization settings. Disabling Git/history does not remove sensitive notes, paths or your own prompt. Review before launching, keep credentials/private conversations out of notes and prompts, and clean temporary snapshots after use when appropriate. Permission prompts shown as **待确认** remain for a person to handle.

## Updates and troubleshooting

```sh
orca plugin list --json
orca plugin update maxichao.feature-hub
orca plugin update --all
```

Use the actual plugin key from `list`; a local folder normally becomes `local.feature-hub`. Updates from the same source with no new access reuse existing approval; expanded access requires a new review and fingerprint.

| Symptom | Action |
| --- | --- |
| `approval_required` / `approval_stale` | Review the current source and access; only you decide whether to run its returned approval command |
| `plugin_system_disabled` | Enable the plugin system in Settings → Plugins |
| Cannot find panel | Check `plugin list`, then `orca plugin open <pluginKey> --panel feature-hub` |
| No grouping candidates | Add repositories to Orca, confirm local non-mainline branches exist, then refresh |
| Git status missing | Check Git, local paths, permissions and upstream configuration; remote hosts are not scanned as local Git |
| Checkout blocked | Handle uncommitted changes yourself, or create an independent worktree; the plugin does not discard changes |
| Chat launch fails | Check the agent installation, Chat support, Orca CLI and workspace selector; use CLI or read the fallback explanation |
| Conversation summaries absent | Check local CLI/history availability; do not enable history just to populate a preview |
| Private install fails | Configure Git credentials on the Orca host; never embed tokens in a URL |

## Development and versions

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

There is no build step: Orca loads TypeScript/TSX directly. Test and check execute trusted code locally, outside a sandbox. Check validates the manifest and renders scenarios; it is not a complete TypeScript type check.

- **0.2.20** lets legacy cards with blank notes adopt verified bindings and commits from either delivery tab, even before full remote containment. Takeover neither dispatches nor pushes and creates no acceptance evidence.
- **0.2.19** lets legacy cards verify and archive existing commits directly when every remote `master` contains the corresponding commit, storing a per-repository snapshot without dispatching or inventing acceptance evidence.
- **0.2.15** adds versioned dispatch, evidence-backed integration, controlled merges, and production snapshots to existing feature cards.
- **0.2.16** adds read-only takeover for legacy cards after verifying each existing delivery commit.
- **0.2.17** automatically scans bound workspaces on legacy card open and shows short commit IDs and summaries before confirmation.
- **0.2.18** adds per repository remote release/master containment evidence and blocks takeover when the remote cannot be verified.
- **0.2.14** adds a searchable local workspace picker with saved branch choices and checks them before dispatch. Selecting a branch does not change the worktree; use a workspace where the requested branch is already checked out.
- **0.2.12** labels local projects by the Orca host platform, with a generic local label on other platforms. Explicit development locations and handoff rules stay the same.
- **0.2.11** adds a manually confirmed, single-use Hermes relay for legacy Windows handoffs, with duplicate prevention and receipt checks on both hosts.
- **0.2.10** checks sender identity, keeps redacted receipt metadata and adds read-only verification for paired handoffs. It distinguishes rejection, acceptance, uncertain delivery and confirmed delivery while protecting older pending bindings.
- **0.2.9** splits synced Windows features into independently counted active and archived tabs. Only explicitly archived features move to the archive. Refresh keeps the selected tab, independently of the local list.
- **0.2.8** adds per-feature development locations and handoff checks, vertical project lists and an inline creation form that closes after a successful save.
- **0.2.7** adds direct paired-host Bot handoffs, opt-in Windows feature and project sync, and independently collapsible workspace groups that start closed.
- **0.2.6** adds optional cleanup of linked worktrees and merged local branches when deleting a feature, with results for each branch.
- **0.2.5:** Simplify cross-repository handoffs to dedicated Orca Bot chats (defaulting to `PM`, compact `FH:` chat title prefix, exact `bot chats open --focus` refocus, keeping per-repo Chat/CLI), move batch worktree creation to bounded background jobs with progress & deduplication (avoiding 30s RPC timeouts), add event debouncing and serialized storage writes, keeping all 6 capabilities unchanged.
- **0.2.4:** MIT license, bilingual documentation, original icon/cover and fictional real-component showcase. Runtime logic, minimum Orca version and permissions remain those of 0.2.3.
- **0.2.3:** Normalize CLI worktree selectors for Chat launches with path fallback (`d709fb6`).
- **0.2.2:** Windows Orca CLI path/environment fixes and inline card forms.
- **0.2.1:** Chat / CLI launch selection.
- **0.2.0:** Cross-repository context agents.
- **0.1.0:** Feature management, grouping, status, batch worktrees and focus mode.

## License

[MIT License](LICENSE), Copyright (c) 2026 maxichao. Repository releases, community indexing and official review are separate; this README does not claim acceptance or review.
