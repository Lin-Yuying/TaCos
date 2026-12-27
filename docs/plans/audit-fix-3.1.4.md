# TaCos v3.1.4 Security & Reliability Audit Fix Ledger

Baseline (`Control`): `/Volumes/Storage/tacos-shots/impl-agent-org/release-wt` (`release/3.1.4`, `3a1e169`) — untouched.  
Treatment (`Fix`): `/Volumes/Storage/TaCos-audit-fix` (`fix/security-audit-3.1.4`, branched from `3a1e169`).

## Phases

| Phase | Scope | Status | Commit |
| --- | --- | --- | --- |
| 0 | Worktree & CoW `node_modules` setup | done | — |
| 1 | Auth, DB, Secrets, Access Control & Core Domain (`issues.ts`, `actions.ts`) | done | pending |
| 2 | Agent Runtime, Approval Security, Tools, Delegation & Agent Org | in_progress | pending |
| 3 | Harness Adapters, Desktop Runner, REST/Internal APIs, Uploads & MCP | pending | pending |
| 4 | Docs, Collab (Hocuspocus/Yjs), Markdown & Editor Core | pending | pending |
| 5 | Automations, Search, Planning, Insights & Task Views/Fields/Templates | pending | pending |
| 6 | Electron Desktop Shell, Deploy Scripts, Ops/Backups & Export/Import/Transfer | pending | pending |
| 7 | Frontend App Router Pages & Components | pending | pending |
| 8 | Controlled E2E Experiments (`对照实验`), Regression Suite & Full Verification | pending | pending |

## Findings Checklist

### Critical (C-01..C-16)
- [ ] C-01 Shared Agent `ToolGrant` cross-user/cross-workspace escalation
- [ ] C-02 Cross-user/cross-thread/cross-task approval spoofing & predictable `requestId`
- [ ] C-03 `reviewDelegation` impersonating requester's personal agent
- [ ] C-04 OpenCode `"*": "allow"` builtin tool sandbox escape
- [ ] C-05 Persistent `cwd` symlink traversal read/write/rm
- [ ] C-06 Inline AI edit (`openCliStream`) leaving CLI tools & write sandbox enabled
- [ ] C-07 Electron unscoped privileged IPC exposed to remote pages/iframes
- [ ] C-08 macOS `hasTrustedAppSignature` `stderr: "pipe"` bug + `mac-update.js` ad-hoc/quarantine/URL traversal
- [ ] C-09 `auto-update.sh` low-disk HTTP 503 false rollback overwriting live DB
- [ ] C-10 `DocumentImage` unvalidated protocol + right-click download Stored XSS + plain-text paste HTML parse
- [ ] C-11 Inbox `onKey` bare `Enter` hijacking Deny/Reject `<button>` into Allow/Approve
- [x] C-12 Overview comments cross-workspace/post-revocation IDOR
- [x] C-13 Co-admin `rotateApiKey` owner escalation & `inviteTeammates` minting admin
- [ ] C-14 Post-removal `personal.schedule` automation exfiltration & `seesAllTasks` fail-open
- [ ] C-15 Zip bomb unbounded stream decompression + client `attachmentCapBytes` + 256MB `workspace.json` OOM
- [ ] C-16 Host key import theft in non-server mode + default weak credentials/demo seed + `startTaskChat`/`assignIssueToSquad`/`squadOfTask` restricted/trashed task bypass

### High (H-01..H-30)
- [x] H-01 `device_accounts.verified_at` TTL & `tacos_device` validation/rotation
- [ ] H-02 `WorkspaceIssuesPage` missing `requireWorkspace`
- [ ] H-03 Join code & sensitive admin/key/proxy/path RSC leaks to plain members
- [ ] H-04 Cross-tenant user/email enumeration & unconsented member addition
- [x] H-05 `deleteSiteMember` not revoking `runner_tokens` & model keys
- [ ] H-06 `requireOpsOwner` bypass via throwaway workspace
- [ ] H-07 Subtree page ACL/share/delete/purge over non-owned private subpages
- [ ] H-08 Hocuspocus sockets kept open after member removal/workspace deletion
- [ ] H-09 `membersSeeAllTasks=0` leaks across Trash/Review/Move/REST pages/Templates/page_links/Initiatives/Cycles/Insights/Views/Search/Export/Activity/Automations
- [ ] H-10 Harness child env leaking `TACOS_RUNNER_TOKEN` & `0644` `mcp.json`
- [ ] H-11 Runner Codex ambient MCP isolation fail-open & proactive `workspace-write`
- [ ] H-12 `agy` & `agent-acp` approval bypass & Deny→Allow confusion
- [ ] H-13 `install-recipes` `curl | bash` & unapproved remote installs
- [ ] H-14 `turn-files.ts` fallback raw `id` path traversal
- [ ] H-15 Personal memories leaking into shared threads & proactive preference poisoning
- [ ] H-16 Personal tool rules bypass & cross-project `writesElsewhere` bypass
- [ ] H-17 Squad leader takeover & loop-limit bypass/deadlocks
- [ ] H-18 Skill `SKILL.md`/`skill.md` collision & YAML frontmatter injection
- [ ] H-19 `moveIssue` review gate, `editComment`/`deleteComment` `null===null`, `addCommentAction` options, automation loop across async delegation
- [ ] H-20 Model endpoint SSRF, missing `redirect: "error"`, unbounded probe body
- [x] H-21 `ai-secret.ts` catching all errors & overwriting `ai.key` without `wx`
- [ ] H-22 Pre-rate-limit key usage disk log + spoofable IP; TUS zero-byte quota DoS
- [ ] H-23 ReDoS (`mentions.ts`, `daily-papers.ts`, `markdown.ts`), invalid cycle dates, unbounded Yjs payload
- [ ] H-24 Restore atomicity/uploads/lock, deploy script hardening, `storage/logs` & `diagnostics` redaction, `staleCutoff` `Math.max`, CSV formula injection
- [ ] H-25 Inbox blind approval (`request.params`) & Agent Chat approval queue TOCTOU
- [ ] H-26 Agent Chat unmount abort + `DelegationRow`/`HandoffRow` polling races/lockouts
- [ ] H-27 `useDocCollab` `localStorage` token leak, auth fallback & 8s offline unmount
- [ ] H-28 `DocDiffRendered` dropping lists/todos/images/embeds
- [ ] H-29 `ProjectOverview`/`MarkdownEditor` stale snapshot overwrite & tab-switch data loss
- [ ] H-30 Electron `will-navigate` protocol block & no auto `openExternal`

### Medium & Low Groups
- [x] M-Auth/Crypto (scrypt async, cookie `Secure`, session rotation, agent login block, `deleteSiteMember` tx, GCM `authTagLength: 16`, bootstrap tx)
- [ ] M-API/MCP/Transfers (MCP rate-limit/body/null-batch, rate-limiter LRU, project oracle, deps filter, `.ics` CRLF, `tacos-mcp.mjs`, export job oracle, `apply.ts` folder-wrap)
- [ ] M-Core/Docs/Collab/Harness/Runner (issues tx & validation, recurrence, reminders UTC, `changeIssueCollection`, `bulkUpdateIssues`, collab mutex, `keepUnsavedText`, CLI `--` args, brief delimiter, SSE CRLF, usage finite, `hub.ts` leak, `event-spool`, `killProcessTree`)
- [ ] M-Search/Planning/Insights/Views/Cleanup (FTS5 NUL/pagination, cycle rollover/burndown, insights reopen, view favorites/subscriptions, field restore, `permanent-cleanup`, `ssh-tunnel`, `backup.mjs`)
- [ ] M-Frontend (notifications `Object.hasOwn`, activity/review redirect auth/encode, `draft-journal` UUID, `openCollabCache`, runner stop on switch, board/grid/table/calendar/bulk/batch/planning/insights/org forms)
- [ ] Low cleanup group (`applyInlineStyle` shadowing, `/api/health` error text, `verifyPassword` length, `instrumentation.ts` isolation, `mailto:`, `personal:` prefix, `VirtualStack`, `DocOutlinePanel`, `useStoredJson`, `CopyButton`, `ThreadSidebar`)
