# Slipdex (`v0.3.0`)

<p align="center">
  <img src="./assets/hero-banner.webp" alt="Slipdex v0.3 local multi-vault memory for coding agents" width="100%" />
</p>

<p align="center">
  <a href="https://phosphorhouse.github.io/slipdex/demo/"><strong>Live Interactive Studio Demo</strong></a> ·
  <a href="./assets/slipdex-launch.mp4"><strong>60fps Launch Reel (MP4)</strong></a> ·
  <a href="#one-command-agent-onboarding-slipdex-init"><strong>Quick Start (`slipdex init`)</strong></a> ·
  <a href="#historical-session-harvester-slipdex-harvest"><strong>Session Harvester</strong></a>
</p>

Local-first multi-vault agent memory, revision lineage, out-of-band session leases, historical session harvesting, turn fork capsules, and a `127.0.0.1` visual Studio built on zero-dependency SQLite WAL + FTS5.

Slipdex runs on Node.js `>= 22.13` (`node:sqlite`) or Bun `>= 1.1` (`bun:sqlite`) with `0` npm runtime dependencies and MIT licensing.

<p align="center">
  <a href="./assets/slipdex-launch.mp4">
    <img src="./assets/slipdex-preview.gif" alt="Slipdex v0.2 Studio and CLI walkthrough" width="800" />
  </a>
</p>

## Why Slipdex Exists

Flat Markdown memory files grow stale, lack atomic concurrency checks, and leak personal or operational notes into every coding prompt. Putting everything into one SQLite table mixes engineering conventions with personal data and leaves no safe path to edit, undo, or audit changes.

Slipdex stores memories as revisioned **slips** isolated into separate SQLite databases by vault scope. Agents read and write authorized technical vaults at `0 MB` background overhead through CLI or stdio MCP (`slipdex --mcp`), while human-verified rules require explicit proposal approval before changing head revisions.

## Key Capabilities

- **Zero-Bloat Session Radar & Lifecycle Hooks (`slipdex radar` / `slipdex hook`):** Compiles a `~130-token` session briefing (`< 35 ms`, `0` LLM cost) containing your consented shared identity (so agents greet and assist you with full awareness on Turn 1 without burning a tool call), pinned preferences, active repo handoff, and live category taxonomy (`vaults`, `domains`, `topTags`). `slipdex init` wires native `SessionStart` and deep-session `PreInvocation` hooks into Antigravity (`hooks.json`) and Claude Code (`settings.json`), plus compact always-on global rules across Codex, OpenCode, and Cursor.
- **One-Command Multi-Agent Onboarding (`slipdex init`):** Auto-detects installed agent harnesses (`Antigravity`, `OpenAI Codex`, `Claude Code`, `Claude Desktop`, `Cursor`, and `OpenCode`), wires MCP (`--no-mcp` available for pure CLI + Hooks setups), installs global memory rules + `SKILL.md`, creates the Desktop Studio shortcut, and automatically reconciles any legacy `~/.gemini/config/vault/brain.db` store with `0` data loss.
- **Category Taxonomy Directory (`slipdex taxonomy`):** Exposes existing vaults, domain counts, active projects, and canonical tags so agents file new `preference`, `gotcha`, `decision`, `fact`, and `pattern` slips into your existing categories instead of inventing fragmented names.
- **Historical Session Harvester (`slipdex harvest`):** Scans local session transcripts across Antigravity, Codex, Claude Code, and OpenCode to extract structured preferences, root-cause fixes, and decisions with `BRAIN-001` secret scrubbing and 100% provenance idempotency (plus `--agent-pack` / `--apply-pack` for deep agent-assisted distillation).
- **One-Click Desktop Studio Launcher (`slipdex desktop`):** Installs a native OS launcher (`Slipdex Studio.lnk` + `.ico` without a console flash on Windows, `.desktop` on Linux, `.app` on macOS). Clicking the icon reuses an already-running Studio instance in `< 150 ms` via a constant-time single-use launch token, and auto-closes cleanly after `--idle-timeout` (default `30m`, or `0` to stay resident).
- **Multi-Vault Isolation (`Store Format 2.0`):** Separate `STRICT` SQLite WAL databases per vault (`engineering`, `project:<slug>`, named `on-demand` vaults, `personal-profile`, and `sealed-journal`).
- **Anti-Self-Lobotomy Revision Lineage:** Append-only `memory_revisions` and `origins` tables protected by SQLite `BEFORE UPDATE` / `BEFORE DELETE` triggers. Agent edits on `human_verified = 1` or `legacy_locked = 1` slips write pending rows to `memory_proposals` without touching `head_rev`. Compare-and-swap (`--if-rev`) prevents lost updates, and `undo` restores any prior revision `R` as new revision `N + 1`.
- **Zero-Password-in-Chat Leases:** CLI hard-rejects `--password` and `--passphrase` flags (`exit 2`). Access to `gated` or `encrypted` vaults requires an explicit human lease granted via the local Studio UI or native OS approval dialog, with TTL expiration and a `PANIC LOCK ALL` kill switch.
- **Toggleable Personal Identity Card:** Typed fields (`name`, `email`, `age`, `timezone`, `location`, `handles`, `languages`, `hardware`) encrypted at rest (`scrypt` + `chacha20-poly1305`) with double-lock consent (`card_enabled` + per-field `share_with_agents`) and automatic re-consent reset on value edits.
- **Write-While-Locked Sealed Journal:** Asymmetric sealed capture built on native `node:crypto` (ephemeral `X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305`). Agents append opaque ciphertext using only the public key and receive an opaque receipt; titles, counts, and plaintext never appear in recall, context packs, stats, audits, exports, graphs, or MCP tools.
- **Cross-Harness Interop & MCP:** Bidirectional import/export across 8 ecosystems (`native-jsonl`, `obsidian` Markdown + JSON Canvas 1.0 `.canvas`, `opencode`, `antigravity`, `claude-memory`, `codex`, `cursor`, `mcp-memory`) plus a 6-tool JSON-RPC 2.0 stdio MCP server (`slipdex --mcp`).
- **Local Visual Studio (`127.0.0.1`) & Static Demo:** Dual-theme (`Warm Archival Atelier` light mode and `Phosphor Instrument Bench` dark mode) workbench featuring a HiDPI `<canvas>` force-directed lineage graph, live `Context-Pack` token budget simulator, revision time-slider, 3-way proposal diff drawer, session explorer, and static demo bundle (`docs/demo/index.html`).

## One-Command Agent Onboarding (`slipdex init`)

Requires Node.js `>= 22.13.0` or Bun `>= 1.1.0`. No C++ compiler or native addons are needed.

```bash
# 1. Install globally directly from GitHub (0 npm runtime dependencies)
npm install -g git+https://github.com/phosphorhouse/slipdex.git

# 2. Auto-detect installed coding agents, wire rules + lifecycle hooks + MCP, and place the Slipdex Studio icon on your Desktop
slipdex init

# Zero-MCP CLI + Hooks mode (0 MCP tool-schema overhead; agents use CLI + SessionStart/PreInvocation hooks)
slipdex init --no-mcp

# Optional: also inject the idempotent Slipdex memory protocol into a repository's AGENTS.md
slipdex init --workspace .
```

**Installing with your coding agent:** paste this into Antigravity, Codex, Claude Code, Cursor, or OpenCode:

> `Install git+https://github.com/phosphorhouse/slipdex.git globally with npm install -g, then run slipdex init.`

`slipdex init` places a custom-icon **Slipdex Studio** launcher on your Desktop & Start Menu (Windows `.lnk`), Applications/Desktop (Linux `.desktop`), or `~/Applications` (macOS `.app`) automatically (pass `--no-desktop` to skip it). Studio stays closed at `0 MB` background RAM while agents read/write SQLite vaults; double-clicking the icon opens the local `127.0.0.1` Studio workbench and shuts it down cleanly after 30 minutes of inactivity (`--idle-timeout 0` keeps it resident).

## Historical Session Harvester (`slipdex harvest`)

Populate your vaults immediately from existing Antigravity, Codex, Claude Code, and OpenCode session logs:

```bash
# 1. Instant local deterministic harvest (0 LLM tokens, secret-redacted, idempotent)
slipdex harvest --since 30d

# 2. Deep agent-assisted distillation pack (for Claude, Codex, Antigravity, or Cursor)
slipdex harvest --since 30d --agent-pack ./harvest-pack.md
# Have your active agent distill ./harvest-pack.md -> ./distilled.json, then apply:
slipdex harvest --apply-pack ./distilled.json
```

## Everyday CLI & Desktop Usage

```bash
# Manage the one-click Desktop Studio launcher (30m idle auto-shutdown by default, 0 = stay resident)
slipdex desktop install --idle-timeout 30m
slipdex desktop open
slipdex desktop status

# Store an engineering gotcha directly (works even when Studio UI is closed)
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

## Vault Access Matrix

| Vault / Scope | Store Kind | Access Mode | Default Agent Behavior |
| :--- | :--- | :--- | :--- |
| `engineering` | `text` | `read-write` (`open`) | Included in default `recall`, `context-pack`, and `stats`. |
| `project:<slug>` | `text` | `read-write` (`open`) | Included when `--project <slug>` matches; explicit `--vault` otherwise. |
| `<named-vault>` (e.g. `ops`, `trading`, `hobby`) | `text` | `on-demand` (`gated` / `encrypted`) | Excluded from defaults; requires explicit `--vault` and active human lease. |
| `personal-profile` | `profile` | `on-demand` | Raw DB blocked; agents receive only consented `## Shared profile` JSON when `card_enabled = 1`. |
| `sealed-journal` | `sealed` | `write-only` (`encrypted`) | Public-key append only; zero agent read surface, zero counts or metadata exposed. |

## Core CLI Commands

| Command | Purpose |
| :--- | :--- |
| `slipdex init` | Auto-configure global rules, lifecycle hooks, MCP, `SKILL.md`, and Desktop icon (`--no-mcp`, `--no-hooks`, `--no-desktop`, `--workspace`). |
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
| `slipdex migrate-v1 [legacy-brain.db]` | Snapshot via `VACUUM INTO` and migrate or merge (`--merge`) legacy v1.1 stores losslessly (`--dry-run` supported; `brain` shim included). |
| `slipdex setup --client <name>` / `slipdex --mcp` | Merge MCP config with `.bak` backup or launch the 6-tool JSON-RPC 2.0 stdio server. |

## Security Model (Honest Boundaries)

Slipdex `v0.2.0` ships **Mode A (Single-User Multi-DB + Sealed Crypto)**:

- Accidental CLI, MCP, export, stats, audit, and graph leaks are blocked by separate SQLite files, pre-query vault allowlists, redacted `BRAIN-001` SHA-256 fingerprints, and `sealed-journal` / `share = 0` omission.
- Unshared profile fields and `sealed-journal` payloads are encrypted at rest (`scrypt` + `X25519` + `ChaCha20-Poly1305`) and remain unreadable on disk while locked.
- The local Studio HTTP server binds strictly to `127.0.0.1`, verifies exact `Host` and mutation `Origin` headers, exchanges single-use launch codes for in-memory `Bearer` tokens (no cookies), guards singleton code minting via `0o600` constant-time `x-slipdex-mint-secret`, rejects `TRACE` (`405`), returns RFC 9457 `application/problem+json` without stack traces, and enforces `script-src 'self'` CSP.
- **Known Mode A boundary:** Non-TTY `lease list` and MCP surfaces filter and redact cross-session lease identifiers, but under Mode A a prompt-injected process running as the same OS user with arbitrary shell execution can still spoof local environment variables or read unencrypted plaintext SQLite files directly from disk. Cryptographic broker credentials and OS-account isolation (Mode B over ACL-guarded pipes/sockets) are planned for `v1.0.0`.
- **SQLite `3.50.3` / `3.50.4` WAL note:** Slipdex avoids `wal_checkpoint(TRUNCATE|RESTART)` and uses `VACUUM INTO` for snapshots; `slipdex doctor` reports runtime SQLite advisories.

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

### `v0.3.0` ile Gelen Yenilikler

- **Sıfır Şişkinlikli Oturum Radarı ve Kancalar (`slipdex radar` / `slipdex hook`):** Oturum başlarken `< 35 ms` içinde sadece `~130 token` harcayarak paylaştığın kimlik kartı alanlarını (ör. adın, dil tercihlerin), sabitlenmiş kuralları, aktif proje devir notunu ve mevcut kategori haritasını (`vaults`, `domains`, `tags`) ajana verir. Böylece ajan daha ilk mesajda ("Merhaba") seni tanır, içeride hangi kategorilerin olduğunu bilir ve uzun oturumlarda (`PreInvocation` kontrol noktasıyla) yeni bulguları (`preference`, `gotcha`, `decision`, `fact`, `pattern`) kaydetmeyi unutmaz.
- **Tek Komutla Çoklu Ajan Kurulumu (`slipdex init` ve `--no-mcp`):** Bilgisayarındaki `Antigravity`, `OpenAI Codex`, `Claude Code`, `Claude Desktop`, `Cursor` ve `OpenCode` ortamlarını algılar; global kural dosyalarını, yaşam döngüsü kancalarını (`hooks.json` / `settings.json`), masaüstü simgesini ve isteğe bağlı MCP ayarlarını kurar (`--no-mcp` ile sıfır MCP yüküyle sadece CLI + Hook modunda da çalışır). Eski `brain.db` veritabanı varsa sıfır kayıpla otomatik birleştirir ve `brain` uyumluluk komutunu kurar.
- **Geçmiş Oturumlardan Otomatik Hafıza Hasadı (`slipdex harvest`):** Eski ajan konuşmalarını tarayıp tekrar eden kullanıcı tercihlerini, hata kök neden/çözümlerini ve mimari kararları gizli anahtarları temizleyerek (`BRAIN-001`) ilgili kasalara aktarır (`--agent-pack` ve `--apply-pack` ile derin ajan damıtma modunu da destekler).
- **Tek-Tık Masaüstü Kısayolu (`slipdex desktop install`):** Masaüstüne özel `.ico` simgeli **Slipdex Studio** kısayolu kurar (Linux `.desktop` ve macOS `.app` destekli). Studio kapalıyken ajanlar `0 MB` arka plan yüküyle doğrudan SQLite kasalarına yazar; simgeye tıkladığında mevcut çalışan sunucu varsa `< 150 ms` içinde yeni sekme açar ve varsayılan `30m` boşta kalma süresinden sonra kendi kendini kapatır (`--idle-timeout 0` ile sürekli açık da bırakılabilir).

### Hızlı Kurulum ve Kullanım

```bash
# 1. Doğrudan GitHub üzerinden global kur (0 harici npm bağımlılığı)
npm install -g git+https://github.com/phosphorhouse/slipdex.git

# 2. Kurulu ajanları bağla, hafıza kuralını öğret ve Masaüstü simgesini otomatik kur
slipdex init

# 3. Son 30 günün geçmiş ajan oturumlarından otomatik bellek çıkar
slipdex harvest --since 30d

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

Kurulum bitince masaüstünde ve Başlat Menüsünde (Linux'ta Uygulamalar, macOS'ta `~/Applications`) özel simgeli **Slipdex Studio** kısayolu otomatik oluşur (`--no-desktop` ile atlanabilir). Studio kapalıyken ajanlar arka planda sıfır RAM yüküyle doğrudan SQLite kasalarına yazar; görsel arayüzü görmek istediğinde masaüstündeki simgeye tıklaman yeterlidir.

### Güvenlik Sınırları (Mode A)

`v0.2.0` sürümünde izolasyon ayrı SQLite dosyaları, yetki listeleri, şifreli `sealed-journal` / paylaşılmayan profil alanları ve sıkılaştırılmış `127.0.0.1` sunucu kontrolleriyle sağlanır. Aynı işletim sistemi kullanıcısı altında serbest kabuk çalıştıran bir süreç düz metin kasaları diskten doğrudan okuyabilir; işletim sistemi kullanıcı ayrımı (Mode B) `v1.0.0` sürümü için planlanmıştır.

</details>
