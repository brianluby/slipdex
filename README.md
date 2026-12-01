<div align="center">

![Slipdex v0.3](./assets/hero-banner.webp)

# Slipdex

**Structured multi-vault memory, revision lineage, and a 130-token Session Radar across every AI coding tool you run, stored 100% locally.**

[![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-2ea043?style=flat-square)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20deps-0-1f6feb?style=flat-square)](#60-second-quickstart)
[![100% Local](https://img.shields.io/badge/memory-100%25%20local-00c896?style=flat-square)](#security-model-honest-boundaries)
[![Session Radar](https://img.shields.io/badge/session%20radar-~130%20tokens-e2a03f?style=flat-square)](#what-it-does)
[![Live Demo](https://img.shields.io/badge/studio-live%20demo-c86432?style=flat-square)](https://phosphorhouse.github.io/slipdex/demo/)
[![License: MIT](https://img.shields.io/badge/license-MIT-8b949e?style=flat-square)](./LICENSE)

[Live Studio Demo](https://phosphorhouse.github.io/slipdex/demo/) · [60-Second Quickstart](#60-second-quickstart) · [Supported Tools](#supported-tools) · [Session Harvester](#historical-session-harvester-slipdex-harvest) · [Privacy & Security](#security-model-honest-boundaries)

</div>

---

Flat Markdown memory files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`) grow noisy fast: old project rules burn context window on unrelated tasks, coding agents occasionally overwrite rules you already verified, and switching between **Antigravity**, **Codex**, **Claude Code**, **Cursor**, and **OpenCode** means repeating the same bug fixes across separate silos.

**Slipdex** stores durable knowledge as revisioned **slips** isolated into separate local SQLite WAL + FTS5 vaults (`engineering`, `project:<slug>`, gated `on-demand` vaults, a toggleable `Identity Card`, and an asymmetric write-only `sealed-journal`). Agents wake up with a `~130-token` Session Radar showing your consented identity and existing category map, while the visual Studio stays at `0 MB` background RAM until you click its desktop icon.

No cloud accounts. No vector-DB daemons. Zero npm runtime packages.

<p align="center">
  <img src="./assets/studio-constellation.webp" alt="Slipdex Studio dark mode showing the force-directed Constellation lineage graph and live Context-Pack token budget simulator" width="100%" />
  <br />
  <sub>Local Visual Studio (<code>127.0.0.1</code>): force-directed Constellation lineage map and live <code>Context-Pack</code> token budget simulator (<a href="https://phosphorhouse.github.io/slipdex/demo/">try interactive demo in browser</a>).</sub>
</p>

<p align="center">
  <img src="./assets/studio-vaults.webp" alt="Slipdex Studio Vaults and Leases workbench showing per-vault isolation, temporary session leases, and encrypted write-only sealed journal" width="100%" />
  <br />
  <sub>Multi-vault access policies, temporary out-of-band session leases with live TTL countdowns, and the write-while-locked <code>sealed-journal</code>.</sub>
</p>

<p align="center">
  <a href="./assets/slipdex-launch.mp4">
    <img src="./assets/slipdex-preview.gif" alt="Slipdex walkthrough showing Studio constellation, revision history slider, and CLI capture" width="100%" />
  </a>
  <br />
  <sub>Walkthrough: multi-vault Studio, revision history slider, and CLI capture (<a href="./assets/slipdex-launch.mp4">60fps MP4 with audio</a>).</sub>
</p>

---

## What It Does

- **Zero-Bloat Session Radar & Prompt Auto-Recall (`< 35 ms`):** At `SessionStart`, Slipdex injects a `~130-token` micro-briefing with your consented shared identity, active repo handoff, and existing category taxonomy (`vaults`, `domains`, `topTags`). When you submit a prompt (`PreInvocation` in Antigravity, `UserPromptSubmit` in Claude Code), Slipdex matches your prompt against local FTS5 vaults in `< 25 ms` and injects relevant slips once per session with `0` tool calls (`0` tokens on casual chat), plus a silent `6+` step write checkpoint if nothing has been saved yet.
- **One-Command Multi-Agent Onboarding (`slipdex init`):** Auto-detects installed harnesses, installs compact global rules + `SKILL.md` + lifecycle hooks, merges MCP configs non-destructively (or pass `--no-mcp` for pure zero-overhead CLI + Hooks mode), creates your Desktop Studio shortcut, and reconciles any legacy `brain.db` store with `0` data loss.
- **Category Taxonomy Directory (`slipdex taxonomy`):** Shows existing vaults, domain counts, active projects, and canonical tags so agents file new `preference`, `gotcha`, `decision`, `fact`, and `pattern` slips into your existing categories instead of inventing duplicate names.
- **Historical Session Harvester (`slipdex harvest`):** Scans local transcripts across Antigravity, Codex, Claude Code, and OpenCode to extract recurring preferences, root-cause fixes, and architectural decisions with `BRAIN-001` secret scrubbing and 100% provenance idempotency (plus `--agent-pack` / `--apply-pack`).
- **Anti-Self-Lobotomy Revision Lineage:** Append-only `memory_revisions` and `origins` tables guarded by SQLite `BEFORE UPDATE` / `BEFORE DELETE` triggers. Agent edits targeting `human_verified = 1` or `legacy_locked = 1` slips open reviewable diff proposals in `memory_proposals` instead of mutating head directly.
- **Toggleable Identity Card & X25519 Sealed Journal:** Double-locked personal profile fields (`scrypt` + `ChaCha20-Poly1305`, automatic re-consent on edits) and an asymmetric `write-only` journal (`X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305`) where agents can append ciphertext while locked without ever reading, listing, or counting entries.
- **One-Click Desktop Studio Launcher (`0 MB` Idle RAM):** Native OS shortcut (`Slipdex Studio.lnk` + `.ico` on Windows without console flash, `.desktop` on Linux, `.app` on macOS). Reuses a running instance in `< 150 ms` and shuts down cleanly after `--idle-timeout` (default `30m`, `0` = stay resident).

---

## Supported Tools

| Tool / Ecosystem | Integration Surface | What Slipdex Wires Automatically |
| :--- | :--- | :--- |
| **Antigravity 2.0 / IDE / CLI** | `hooks.json` (`SessionStart` + `PreInvocation`) + `GEMINI.md` + `SKILL.md` + optional MCP | Turn-1 identity & taxonomy radar, deep-session write checkpoint, session harvesting & Turn `#N` Fork Capsules |
| **Claude Code** | `settings.json` (`SessionStart` hook) + `CLAUDE.md` + `SKILL.md` + `.claude.json` MCP | Automatic startup radar, category-aware CLI/MCP capture, `MEMORY.md` 2-way sync & transcript harvesting |
| **OpenAI Codex CLI & App** | `~/.codex/AGENTS.md` + `SKILL.md` + fenced `config.toml` MCP | Non-destructive TOML MCP block, Turn-0 radar protocol, and local Codex thread harvesting |
| **Cursor** | `~/.cursor/rules/slipdex.mdc` (`alwaysApply: true`) + `.cursor/mcp.json` | Always-on `.mdc` rule + 6-tool stdio MCP server + `.mdc` rule import/export |
| **OpenCode** | `~/.config/opencode/AGENTS.md` + `SKILL.md` + `opencode.json(c)` MCP | Global memory protocol, comment-preserving JSONC MCP merge, and session transcript harvesting |
| **Claude Desktop** | `claude_desktop_config.json` + MCP `InitializeResult.instructions` | Zero-config system prompt instructions + 6-tool stdio MCP (`slipdex_vault_status`, `recall`, `remember`, ...) |
| **Obsidian** | `slipdex export-md` / `import --from obsidian` | Clean Markdown vaults (`[[wikilinks]]`, YAML frontmatter) + **JSON Canvas 1.0** (`memory-graph.canvas`) |

---

## 60-Second Quickstart

### Prerequisites
- **Node.js `>= 22.13.0`** (`node:sqlite` built-in) or **Bun `>= 1.1.0`** (`bun:sqlite` built-in). No C++ compiler, Python, or `node-gyp` needed.

### Install & Initialize

```bash
# 1. Install globally from GitHub (0 npm runtime dependencies)
npm install -g git+https://github.com/phosphorhouse/slipdex.git

# 2. Auto-detect installed coding agents, wire rules + hooks + MCP, and add Desktop Studio icon
slipdex init

# Zero-MCP option (0 MCP schema tokens; uses CLI + SessionStart / PreInvocation hooks)
slipdex init --no-mcp

# Optional: store memories in your native language instead of the default English ('en')
slipdex config --memory-lang native

# Optional: inject the idempotent Slipdex protocol block into a team repo's AGENTS.md
slipdex init --workspace .
```

**Or let your coding agent set it up in one line:** paste this into Antigravity, Codex, Claude Code, Cursor, or OpenCode:

> `Install git+https://github.com/phosphorhouse/slipdex.git globally with npm install -g, then run slipdex init.`

Once installed, `slipdex init` places a custom-icon **Slipdex Studio** shortcut on your Desktop & Start Menu (Windows `.lnk`), Applications (Linux `.desktop`), or `~/Applications` (macOS `.app`). Pass `--no-desktop` if you prefer CLI-only without a shortcut.

---

## Historical Session Harvester (`slipdex harvest`)

Seed your vaults immediately from past Antigravity, Codex, Claude Code, and OpenCode transcripts:

```bash
# 1. Instant local deterministic harvest (0 LLM tokens, secret-redacted, idempotent)
slipdex harvest --since 30d

# 2. Deep agent-assisted distillation pack (for Claude, Codex, Antigravity, or Cursor)
slipdex harvest --since 30d --agent-pack ./harvest-pack.md
# Have your active agent distill ./harvest-pack.md -> ./distilled.json, then apply:
slipdex harvest --apply-pack ./distilled.json
```

---

## Everyday CLI & Desktop Usage

```bash
# Inspect your live ~130-token Session Radar and existing category directory
slipdex radar
slipdex taxonomy

# Manage the one-click Desktop Studio launcher (30m idle auto-shutdown by default, 0 = stay resident)
slipdex desktop open
slipdex desktop status

# Store an engineering gotcha directly into an existing domain (works while Studio UI is closed)
slipdex gotcha "PostgreSQL does not auto-index foreign keys" \
  --fix "Add explicit index on every FK column" \
  --domain backend --tags postgres,drizzle

# Recall with Turkish / ASCII dual-indexed FTS5 search
slipdex recall "foreign key index" --no-touch

# Build a balanced, token-budgeted context pack
slipdex context-pack "Order webhook handler" --project billing-api --budget 1200

# Append to sealed-journal over stdin (literal text, safe against shell expansion)
printf '%s' "Private journal note" | slipdex sealed append --stdin
```

Default data root (override with `SLIPDEX_HOME` or `--data-dir`):

- Windows: `%LOCALAPPDATA%\slipdex`
- macOS: `~/Library/Application Support/slipdex`
- Linux: `${XDG_DATA_HOME:-~/.local/share}/slipdex`

---

## Vault Access Matrix

| Vault / Scope | Store Kind | Access Mode | Default Agent Behavior |
| :--- | :--- | :--- | :--- |
| `engineering` | `text` | `read-write` (`open`) | Included in default `radar`, `taxonomy`, `recall`, `context-pack`, and `stats`. |
| `project:<slug>` | `text` | `read-write` (`open`) | Included when `--project <slug>` or active repo `cwd` matches; explicit `--vault` otherwise. |
| `<named-vault>` (e.g. `ops`, `trading`, `hobby`) | `text` | `on-demand` (`gated` / `encrypted`) | Excluded from defaults; requires explicit `--vault` and active human lease. |
| `personal-profile` | `profile` | `on-demand` | Raw DB blocked; agents receive only consented `Shared identity` JSON when `card_enabled = 1`. |
| `sealed-journal` | `sealed` | `write-only` (`encrypted`) | Public-key append only; zero agent read surface, zero counts or metadata exposed. |

---

## Core CLI Commands

| Command | Purpose |
| :--- | :--- |
| `slipdex init` | Auto-configure global rules, lifecycle hooks, MCP, `SKILL.md`, and Desktop icon (`--no-mcp`, `--no-hooks`, `--no-desktop`, `--memory-lang`, `--workspace`). |
| `slipdex config` | View or set Slipdex preferences (`--memory-lang en\|native\|tr\|...`; defaults to `en` for compact cross-model recall). |
| `slipdex radar` | Compile the `~130-token` Session Radar (consented identity, pinned preferences, repo handoff, and category map). |
| `slipdex taxonomy` | Inspect existing vaults, domain counts, active projects, kinds, and canonical tags. |
| `slipdex hook session-start\|pre-invocation` | Fast fail-open lifecycle hook handlers for Antigravity (`hooks.json`) and Claude Code (`settings.json`). |
| `slipdex harvest` | Extract slips from past agent sessions (`--since`, `--dry-run`, `--agent-pack`, `--apply-pack`). |
| `slipdex desktop install\|open\|status\|uninstall` | Manage the zero-console OS shortcut and singleton Studio lifecycle (`--idle-timeout`). |
| `slipdex remember\|gotcha\|decision\|prefer` | Capture a slip (`--stdin` and `--input-json` supported; `BRAIN-001` secret guard active). |
| `slipdex edit <id> --if-rev <N>` | CAS revision edit; creates a pending proposal when an agent targets a locked slip. |
| `slipdex undo <id> --to-rev <R> --if-rev <N>` | Restore revision `R` as a new head revision `N + 1` without deleting history. |
| `slipdex supersede <oldId> ...` | Mark old slip `superseded`, insert replacement, and record a `supersedes` edge. |
| `slipdex recall <query>` | Ranked FTS5 + RRF search (`--no-touch` disables `hit_count` updates). |
| `slipdex context-pack <query>` | Balanced sub-budget pack (`sharedProfile`, `preferences`, `gotchas`, `decisionsAndPatterns`). |
| `slipdex proposals list\|approve\|reject` | Inspect and decide pending agent proposals with stale `base_rev` and review fingerprint protection. |
| `slipdex profile show\|enable\|disable\|set\|share\|set-passphrase\|decide` | Manage the toggleable Personal Identity Card, passphrase encryption, and pending PII candidates. |
| `slipdex sealed init\|append\|read` | Initialize passphrase key, append while locked, or decrypt entries locally. |
| `slipdex request-access <vault>` / `slipdex lease list\|grant\|revoke` / `slipdex lock --all` | Request out-of-band OS approval, manage scoped temporary vault leases, or trigger immediate panic lock. |
| `slipdex session start --off-the-record` | Enable zero-write off-the-record session latch. |
| `slipdex sessions list\|show\|distill\|harvest` / `slipdex fork` | Browse local harness sessions, distill/harvest turns, or compile Turn `#N` Fork Capsules. |
| `slipdex import` / `slipdex export` | Run 2-way sync across all 8 ecosystem adapters (`--dry-run` supported). |
| `slipdex ui` (alias `studio`) | Start or reuse hardened `127.0.0.1` Visual Studio (`--singleton`, `--idle-timeout`, `--demo`). |
| `slipdex export-static <dir>` | Emit a static, CSP-clean studio bundle (`index.html`, `styles.css`, `app.js`, `demo-data.js`). |
| `slipdex audit` / `slipdex audit-stale` / `slipdex doctor` | Run `BRAIN-001..008` hygiene checks, contradiction detection, and SQLite health checks. |
| `slipdex migrate-v1 [legacy-brain.db]` | Snapshot via `VACUUM INTO` and migrate or merge (`--merge`) legacy v1.1 stores losslessly (`brain` shim included). |
| `slipdex setup --client <name>` / `slipdex --mcp` | Merge MCP config with `.bak` backup or launch the 6-tool JSON-RPC 2.0 stdio server. |

---

## Security Model (Honest Boundaries)

Slipdex `v0.3.0` ships **Mode A (Single-User Multi-DB + Sealed Crypto)**:

- **Strict Vault & Canary Isolation:** Separate SQLite files, pre-query vault allowlists, redacted `BRAIN-001` SHA-256 secret fingerprints, and `sealed-journal` / `share = 0` omission across CLI, radar, taxonomy, hooks, MCP, exports, stats, audits, and graphs.
- **Encryption at Rest for Private Stores:** Unshared profile fields and `sealed-journal` payloads are encrypted at rest (`scrypt` + `X25519` + `ChaCha20-Poly1305`) and remain unreadable on disk while locked.
- **Hardened Loopback Studio (`127.0.0.1`):** Verifies exact `Host` and mutation `Origin` headers, exchanges single-use `#code` nonces for in-memory `Bearer` tokens (zero cookies), never exposes singleton launch codes over HTTP JSON, rejects `TRACE` (`405`), returns RFC 9457 `application/problem+json` without stack traces, and enforces `script-src 'self'` CSP.
- **Known Mode A boundary:** Non-TTY `lease list`, hooks, and MCP surfaces isolate session state, but under Mode A a prompt-injected process running as the same OS user with arbitrary shell execution can still spoof local environment variables or read unencrypted plaintext SQLite files directly from disk. Cryptographic broker credentials and OS-account isolation (Mode B over ACL-guarded pipes/sockets) are planned for `v1.0.0`.
- **SQLite `3.50.3` / `3.50.4` WAL note:** Slipdex avoids `wal_checkpoint(TRUNCATE|RESTART)` and uses `VACUUM INTO` for snapshots; `slipdex doctor` reports runtime SQLite advisories.

---

## Testing

```bash
npm test
```

## License

MIT. See [LICENSE](./LICENSE).

---

<details>
<summary>Türkçe Açıklama ve Kurulum Rehberi</summary>

### Slipdex Nedir?

Slipdex (`v0.3.0`), kodlama ajanları için yerel çalışan, çok kasalı (multi-vault) bir bellek, dinamik kategori radarı, oturum hasadı ve sürüm izleme aracıdır. Harici npm bağımlılığı içermez; Node.js `>= 22.13` (`node:sqlite`) veya Bun `>= 1.1` (`bun:sqlite`) ile doğrudan çalışır.

Tek bir Markdown dosyasına veya tek bir SQLite tablosuna tüm notları doldurmak zamanla bağlam kirliliğine, yanlışlıkla silinen kurallara ve kişisel bilgilerin kodlama istemlerine sızmasına yol açar. Slipdex bu sorunu her kapsamı ayrı `STRICT` SQLite WAL + FTS5 veritabanlarına bölerek çözer.

### Öne Çıkan Özellikler

- **Sıfır Şişkinlikli Oturum Radarı ve Kancalar (`slipdex radar` / `slipdex hook`):** Oturum başlarken `< 35 ms` içinde sadece `~130 token` harcayarak paylaştığın kimlik kartı alanlarını (ör. adın, dil tercihlerin), sabitlenmiş kuralları, aktif proje devir notunu ve mevcut kategori haritasını (`vaults`, `domains`, `tags`) ajana verir. Böylece ajan daha ilk mesajda seni tanır, içeride hangi kategorilerin olduğunu bilir ve uzun oturumlarda (`PreInvocation` kontrol noktasıyla) yeni bulguları (`preference`, `gotcha`, `decision`, `fact`, `pattern`) kaydetmeyi unutmaz.
- **Tek Komutla Çoklu Ajan Kurulumu (`slipdex init` ve `--no-mcp`):** Bilgisayarındaki `Antigravity`, `OpenAI Codex`, `Claude Code`, `Claude Desktop`, `Cursor` ve `OpenCode` ortamlarını algılar; global kural dosyalarını, yaşam döngüsü kancalarını (`hooks.json` / `settings.json`), masaüstü simgesini ve isteğe bağlı MCP ayarlarını kurar (`--no-mcp` ile sıfır MCP yüküyle sadece CLI + Hook modunda da çalışır). Eski `brain.db` veritabanı varsa sıfır kayıpla otomatik birleştirir ve `brain` uyumluluk komutunu kurar.
- **Geçmiş Oturumlardan Otomatik Hafıza Hasadı (`slipdex harvest`):** Eski ajan konuşmalarını tarayıp tekrar eden kullanıcı tercihlerini, hata kök neden/çözümlerini ve mimari kararları gizli anahtarları temizleyerek (`BRAIN-001`) ilgili kasalara aktarır (`--agent-pack` ve `--apply-pack` ile derin ajan damıtma modunu da destekler).
- **Tek-Tık Masaüstü Kısayolu (`slipdex desktop`):** Masaüstüne özel `.ico` simgeli **Slipdex Studio** kısayolu kurar (Linux `.desktop` ve macOS `.app` destekli). Studio kapalıyken ajanlar `0 MB` arka plan yüküyle doğrudan SQLite kasalarına yazar; simgeye tıkladığında mevcut çalışan sunucu varsa `< 150 ms` içinde yeni sekme açar ve varsayılan `30m` boşta kalma süresinden sonra kendi kendini kapatır (`--idle-timeout 0` ile sürekli açık da bırakılabilir).

### Hızlı Kurulum ve Kullanım

```bash
# 1. Doğrudan GitHub üzerinden global kur (0 harici npm bağımlılığı)
npm install -g git+https://github.com/phosphorhouse/slipdex.git

# 2. Kurulu ajanları bağla, kancaları ve Masaüstü simgesini otomatik kur
slipdex init

# MCP olmadan saf CLI + Kanca modu (0 MCP şema token yükü)
slipdex init --no-mcp

# 3. Son 30 günün geçmiş ajan oturumlarından otomatik bellek çıkar
slipdex harvest --since 30d

# Canlı oturum radarını ve mevcut kategori haritasını görüntüle
slipdex radar
slipdex taxonomy

# Görsel Studio'yu aç (veya masaüstündeki Slipdex Studio simgesine tıkla)
slipdex desktop open

# Teknik bir hata notu (gotcha) ekle
slipdex gotcha "SQLite yabancı anahtar kontrolleri bağlantı bazlı açılır" \
  --fix "Her bağlantıda PRAGMA foreign_keys = ON çalıştır" \
  --domain backend --tags sqlite,schema

# Türkçe ve ASCII eşleştirmeli arama yap
slipdex recall "yabanci anahtar sqlite" --no-touch

# Bütçeli bağlam paketi üret
slipdex context-pack "SQLite migration" --budget 1200
```

Kodlama ajanına tek satırla kurdurmak istersen şu istemi verebilirsin:

> `git+https://github.com/phosphorhouse/slipdex.git paketini npm install -g ile global kur ve slipdex init çalıştır.`

### Güvenlik Sınırları (Mode A)

`v0.3.0` sürümünde izolasyon ayrı SQLite dosyaları, yetki listeleri, şifreli `sealed-journal` / paylaşılmayan profil alanları ve sıkılaştırılmış `127.0.0.1` sunucu kontrolleriyle sağlanır. Aynı işletim sistemi kullanıcısı altında serbest kabuk çalıştıran bir süreç düz metin kasaları diskten doğrudan okuyabilir; işletim sistemi kullanıcı ayrımı (Mode B) `v1.0.0` sürümü için planlanmıştır.

</details>
