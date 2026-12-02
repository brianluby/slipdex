---
name: slipdex
description: >-
  Local multi-vault SQLite + FTS5 agent memory, instant read_file Memory Packs,
  ambient session radar, revision lineage, and session harvesting via Slipdex CLI
  and MCP. Activate whenever recalling prior context, inspecting domain categories,
  reading compiled memory packs, or recording verified preferences, bug gotchas,
  architectural decisions, benchmark facts, reusable patterns, and repo handoffs.
---

# Slipdex Memory Skill (`slipdex` v0.4.3)

Use Slipdex for low-token cross-session memory, consented user context, and append-only revision lineage across coding agents.

---

## 1. Turn-0 Read, Compaction Recovery & Instant Memory Packs (`read_file`)

1. **Check the Session Radar:**
   - If `[Slipdex Memory Radar]` is already present in your context, use its `Local time`, `Shared identity`, `Recent pulse`, `Domains`, and `Memory packs` directly without running an extra startup command.
   - If `[Slipdex Memory Radar]` is missing (or was dropped after context compaction in a long session), run once:
     ```bash
     slipdex radar              # Full session radar (~250-350 tokens)
     slipdex radar --compact    # Post-compaction refresh (~120 tokens: pinned rules, domains, packs)
     ```
     *(Or via MCP: call `slipdex_vault_status` or `slipdex_context_pack` with `budget: 800`.)*

2. **Ambient Multi-Hop Synthesis:**
   - When `Local time`, consented `Shared identity` (`name`, `role`, `routine`, `focus`, `languages`), and `Recent pulse` are present, connect them naturally like an attentive teammate (for example, greeting with awareness of time-of-day, user schedule, and recent work without reciting raw JSON).

3. **Read Relevant Domain Packs in `< 5 ms` via `read_file`:**
   - Whenever the user's request touches a domain listed under `Memory packs`, read that `.md` file directly with your file-reading tool (`read_file` / `Read` / `View`) instead of spawning a shell search.
   - Active pack-head slips and pinned rules are decay-protected automatically (`hitCount` strictly counts CLI/MCP recall touches, never direct `read_file` pack reads).
   - Follow cross-domain `See Also` links inside the pack when the task spans multiple areas.
   - Use CLI search only when looking up older long-tail entries omitted from a pack or querying across specific filters:
     ```bash
     slipdex packs list
     slipdex recall "<english search keywords>" --domain <domain> --no-touch --json
     slipdex context-pack "<task summary>" --project <repo-slug> --budget 800 --json
     ```

---

## 2. Category, Project Scope & Language Rules

1. **Reuse Existing Domains First:**
   - Check `Domains` in `[Slipdex Memory Radar]` (or run `slipdex taxonomy`) before saving. Always reuse an existing domain name when it fits; create a new lowercase `kebab-case` domain (`backend`, `frontend`, `security`, `sqlite`) only when none fits.
2. **Project vs Global Scope:**
   - Pass `--project <repo-slug>` **only** when saving knowledge specific to the current Git/code repository (`project:<repo-slug>` vault).
   - Omit `--project` for cross-project engineering rules so they land in the default `engineering` vault.
3. **Memory Language (`en` Default):**
   - Store `title`, `text`, `fix`, and `rationale` in clear, unambiguous English by default (unless `Memory language` in Radar specifies another language via `slipdex config --memory-lang <code|native>`).
   - When the user chats in a non-English language while `Memory language` is `en`, translate `slipdex recall` queries into English and attach 1-2 native-language alias words in `--tags` when saving so both languages match.

---

## 3. Concrete Write Commands (Run Immediately Once Verified)

Never store unverified guesses, transient chat filler, API keys, tokens, or passwords (`BRAIN-001` blocks secrets automatically).

- **User Workflow or Style Rule (`preference`):**
  ```bash
  slipdex prefer "Always add explicit indexes on PostgreSQL foreign key columns" --domain backend --tags postgres,schema --pinned
  ```
- **Reproduced Bug Root Cause + Verified Fix (`gotcha`):**
  ```bash
  slipdex gotcha "PowerShell 5.1 Set-Content -Encoding utf8 prepends a UTF-8 BOM" --fix "Use [System.IO.File]::WriteAllText with UTF8Encoding($false)" --domain windows --tags powershell,utf8 --files "scripts/build.ps1"
  ```
- **Architectural or Stack Trade-Off (`decision`):**
  ```bash
  slipdex decision "Use keyset cursor pagination on events table" --rationale "Avoids O(N) OFFSET scan degradation above 100k rows" --domain backend --project billing-api --tags sql,pagination
  # Mark exploratory/provisional plans with --tentative and optional --ttl (e.g. 7d):
  slipdex decision "Evaluate dual-write migration before cutover" --domain backend --tentative --ttl 14d
  ```
- **Measured Benchmark, Limit, or Environment Fact (`fact`):**
  ```bash
  slipdex remember "Node.js >= 22.13 ships unflagged node:sqlite with FTS5 enabled" --kind fact --domain sqlite --tags nodejs,sqlite
  ```
- **Reusable Multi-Step Recipe (`pattern`):**
  ```bash
  slipdex remember "Run release gates before git push" --kind pattern --fix "npm test -> ponytail deslop --diff --strict -> sec-audit scan --strict -> ship-gate run --strict" --domain engineering --tags release,qa
  ```
- **User Personal Routine, Role, or Focus (`profile` Candidate):**
  - When the user shares durable personal schedule, role, or focus details, pass them via `slipdex remember "User has lectures Tue/Thu 09:00-15:30" --domain profile`; Slipdex queues them safely as pending Identity Card candidates for human consent instead of writing to open vaults.

---

## 4. Conflict Detection, Updating Rules & Session Handoffs

- **Resolve Write-Time Conflicts (Never Leave Contradicting Rules Active):**
  - `prefer`, `decision`, `gotcha`, and `remember` automatically scan active/pinned slips in the same vault and return `potentialConflicts` (and a CLI `[potential-conflict]` hint) when an existing slip overlaps or conflicts. Follow the suggested command to supersede or refine the older slip:
  ```bash
  slipdex supersede <oldId> "Updated rule text" --domain <domain> --rationale "Why the rule changed"
  slipdex edit <id> --if-rev <currentRev> --text "Refined text" --fix "Refined fix"
  ```
  *(If the target slip is human-verified/locked, `edit` automatically opens a reviewable diff proposal without overwriting head.)*
- **Save or Read a Repo Session Handoff:**
  ```bash
  slipdex handoff save --project <repo-slug> --goal "Current milestone" --summary "Progress summary" --done "Step A;Step B" --next "Step C;Step D"
  slipdex handoff show --project <repo-slug>
  ```
- **Maintenance, Auto-Fix & 1-Click Migration:**
  ```bash
  slipdex audit --fix                      # Auto-fix safe FTS5/file-ref/low-signal issues; surfaces BRAIN-009 tentative/expired overlaps
  slipdex interop discover                 # Auto-detect Claude, Codex, Cursor, OpenCode, Obsidian sources
  slipdex clean --scope cache --dry-run    # Preview safe cache/pack cleanup (human-only for vault/all)
  ```
