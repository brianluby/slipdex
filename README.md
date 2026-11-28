# Slipdex (`v0.1.0`)

Local-first multi-vault agent memory, revision lineage, out-of-band session leases, turn fork capsules, and a `127.0.0.1` visual studio built on zero-dependency SQLite WAL + FTS5.

Slipdex runs on Node.js `>= 22.13` (`node:sqlite`) or Bun `>= 1.1` (`bun:sqlite`) with `0` npm runtime dependencies and MIT licensing.

## Why Slipdex Exists

Flat Markdown memory files grow stale, lack atomic concurrency checks, and leak personal or operational notes into every coding prompt. Putting everything into one SQLite table mixes engineering conventions with personal data and leaves no safe path to edit, undo, or audit changes.

Slipdex stores memories as revisioned **slips** isolated into separate SQLite databases by vault scope. Agents read authorized technical vaults through FTS5 BM25 + Reciprocal Rank Fusion (`1 / (60 + rank)`), while human-verified rules require explicit proposal approval before changing head revisions.

## Key Capabilities

- **Multi-Vault Isolation (`Store Format 2.0`):** Separate `STRICT` SQLite WAL databases per vault (`engineering`, `project:<slug>`, named `on-demand` vaults, `personal-profile`, and `sealed-journal`).
- **Anti-Self-Lobotomy Revision Lineage:** Append-only `memory_revisions` and `origins` tables protected by SQLite `BEFORE UPDATE` / `BEFORE DELETE` triggers. Agent edits on `human_verified = 1` or `legacy_locked = 1` slips write pending rows to `memory_proposals` without touching `head_rev`. Compare-and-swap (`--if-rev`) prevents lost updates, and `undo` restores any prior revision `R` as new revision `N + 1`.
- **Zero-Password-in-Chat Leases:** CLI hard-rejects `--password` and `--passphrase` flags (`exit 2`). Access to `gated` or `encrypted` vaults requires an explicit human lease granted via the local Studio UI or native OS approval dialog, with TTL expiration and a `PANIC LOCK ALL` kill switch.
- **Toggleable Personal Identity Card:** Typed fields (`name`, `email`, `age`, `timezone`, `location`, `handles`, `languages`, `hardware`) encrypted at rest (`scrypt` + `chacha20-poly1305`) with double-lock consent (`card_enabled` + per-field `share_with_agents`) and automatic re-consent reset on value edits.
- **Write-While-Locked Sealed Journal:** Asymmetric sealed capture built on native `node:crypto` (ephemeral `X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305`). Agents append opaque ciphertext using only the public key and receive an opaque receipt; titles, counts, and plaintext never appear in recall, context packs, stats, audits, exports, graphs, or MCP tools.
- **Off-the-Record Mode:** Monotonic session latch blocking 100% of writes, handoffs, and `hit_count` telemetry while opening permitted reads strictly with `{ readOnly: true }`.
- **Cross-Harness Interop & MCP:** Bidirectional import/export across 8 ecosystems (`native-jsonl`, `obsidian` Markdown + JSON Canvas 1.0 `.canvas`, `opencode`, `antigravity`, `claude-memory`, `codex`, `cursor`, `mcp-memory`) plus an opt-in 6-tool JSON-RPC 2.0 stdio MCP server (`slipdex --mcp`).
- **Session Explorer & Turn Fork Capsules:** Read-only timeline inspection across local Antigravity, Codex, Claude Code, and OpenCode sessions with one-step turn distillation and secret-scrubbed Turn `#N` Fork Capsule generation.
- **Local Visual Studio (`127.0.0.1`):** Dual-theme (`Warm Archival Atelier` light mode and `Phosphor Instrument Bench` dark mode) workbench featuring a HiDPI `<canvas>` force-directed lineage graph, live `Context-Pack` token budget simulator, revision time-slider, 3-way proposal diff drawer, identity card preview, lease broker, and hygiene panel.

## Requirements & Quick Start

Requires Node.js `>= 22.13.0` or Bun `>= 1.1.0`. No C++ compiler or native addons are needed.

```bash
# Launch the local Visual Studio with a populated demo dataset
node ./bin/slipdex.mjs ui --demo

# Store an engineering gotcha
node ./bin/slipdex.mjs gotcha "PostgreSQL does not auto-index foreign keys" \
  --fix "Add explicit index on every FK column" \
  --domain backend --tags postgres,drizzle

# Recall with Turkish / ASCII dual-indexed FTS5 search
node ./bin/slipdex.mjs recall "foreign key index" --no-touch

# Build a balanced, token-budgeted context pack
node ./bin/slipdex.mjs context-pack "Order webhook handler" --project billing-api --budget 1200

# Append to sealed-journal over stdin (literal text, safe against shell expansion)
printf '%s' "Private journal note" | node ./bin/slipdex.mjs sealed append --stdin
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
| `slipdex remember\|gotcha\|decision\|prefer` | Capture a slip (`--stdin` and `--input-json` supported; `BRAIN-001` secret guard active). |
| `slipdex edit <id> --if-rev <N>` | CAS revision edit; creates a pending proposal when an agent targets a locked slip. |
| `slipdex undo <id> --to-rev <R> --if-rev <N>` | Restore revision `R` as a new head revision `N + 1` without deleting history. |
| `slipdex supersede <oldId> ...` | Mark old slip `superseded`, insert replacement, and record a `supersedes` edge. |
| `slipdex recall <query>` | Ranked FTS5 + RRF search (`--no-touch` disables `hit_count` updates). |
| `slipdex context-pack <query>` | Balanced sub-budget pack (`sharedProfile`, `preferences`, `gotchas`, `decisionsAndPatterns`). |
| `slipdex proposals list\|approve\|reject` | Inspect and decide pending agent proposals with stale `base_rev` conflict protection. |
| `slipdex profile show\|enable\|disable\|set\|share\|set-passphrase\|decide` | Manage the toggleable Personal Identity Card, passphrase encryption, and pending PII candidates. |
| `slipdex sealed init\|append\|read` | Initialize passphrase key, append while locked, or decrypt entries locally. |
| `slipdex request-access <vault>` / `slipdex lease list\|grant\|revoke` / `slipdex lock --all` | Request out-of-band OS approval, manage scoped temporary vault leases, or trigger immediate panic lock. |
| `slipdex session start --off-the-record` | Enable zero-write off-the-record session latch. |
| `slipdex sessions list\|show\|distill` / `slipdex fork` | Browse local harness sessions, distill turns, or compile Turn `#N` Fork Capsules. |
| `slipdex import` / `slipdex export` | Run 2-way sync across all 8 ecosystem adapters (`--dry-run` supported). |
| `slipdex ui` (alias `studio`) | Start hardened `127.0.0.1` Visual Studio (`--demo`, `--port`, `--no-open`). |
| `slipdex export-static <dir>` | Emit a static, CSP-clean studio bundle (`index.html`, `styles.css`, `app.js`, `demo-data.js`). |
| `slipdex audit` / `slipdex audit-stale` / `slipdex doctor` | Run `BRAIN-001..008` hygiene checks, contradiction detection, and SQLite health checks. |
| `slipdex migrate-v1 <legacy-brain.db>` | Snapshot via `VACUUM INTO` and migrate legacy v1.1 stores losslessly (`--dry-run` supported). |
| `slipdex setup --client <name>` / `slipdex --mcp` | Merge MCP config with `.bak` backup or launch the 6-tool JSON-RPC 2.0 stdio server. |

## Security Model (Honest Boundaries)

Slipdex `v0.1.0` ships **Mode A (Single-User Multi-DB + Sealed Crypto)**:

- Accidental CLI, MCP, export, stats, audit, and graph leaks are blocked by separate SQLite files, pre-query vault allowlists, redacted `BRAIN-001` SHA-256 fingerprints, and `sealed-journal` / `share = 0` omission.
- Unshared profile fields and `sealed-journal` payloads are encrypted at rest (`scrypt` + `X25519` + `ChaCha20-Poly1305`) and remain unreadable on disk while locked.
- The local Studio HTTP server binds strictly to `127.0.0.1`, verifies exact `Host` and mutation `Origin` headers, exchanges a single-use launch code for an in-memory `Bearer` token (no cookies), rejects `TRACE` (`405`), returns RFC 9457 `application/problem+json` without stack traces, and enforces `script-src 'self'` CSP with text-node DOM rendering.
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

Slipdex (`v0.1.0`), kodlama ajanları için yerel çalışan, çok kasalı (multi-vault) bir bellek ve sürüm izleme aracıdır. Harici npm bağımlılığı içermez; Node.js `>= 22.13` (`node:sqlite`) veya Bun `>= 1.1` (`bun:sqlite`) ile doğrudan çalışır.

Tek bir Markdown dosyasına veya tek bir SQLite tablosuna tüm notları doldurmak zamanla bağlam kirliliğine, yanlışlıkla silinen kurallara ve kişisel bilgilerin kodlama istemlerine sızmasına yol açar. Slipdex bu sorunu her kapsamı ayrı `STRICT` SQLite WAL + FTS5 veritabanlarına bölerek çözer.

### Öne Çıkan Özellikler

- **Çok Kasalı İzolasyon:** Teknik kurallar (`engineering` ve `project:<ad>`) varsayılan aramalara girer. Operasyonel veya kişisel kasalar (`ops`, `trading`, `hobby`) varsayılan bağlam paketlerinin dışında kalır; yalnızca açık `--vault` parametresi ve süreli insan izni (lease) ile okunur.
- **Sürüm Geçmişi ve Değişiklik Teklifleri:** `memory_revisions` ve `origins` tabloları yalnızca ekleme (append-only) kabul eder. İnsan onaylı (`human_verified`) veya kilitli (`legacy_locked`) kayıtlara ajan tarafından yapılan düzenleme, arşivleme veya yenileme denemeleri `head_rev` değerini değiştirmeden `memory_proposals` tablosuna düşer. `undo` komutu eski bir sürümü yeni sürüm olarak geri yükler.
- **Sohbette Parola Yasağı:** `--password` ve `--passphrase` bayrakları CLI katmanında doğrudan reddedilir (`exit 2`). Yetkilendirme yerel `127.0.0.1` arayüzü veya işletim sistemi onay penceresi üzerinden yapılır.
- **Çift Kilitli Kimlik Kartı (`personal-profile`):** Kişisel alanlar şifreli saklanır. Hem kart ana anahtarı (`card_enabled`) hem alan bazlı paylaşım (`share_with_agents`) açık değilse ajanlara aktarılmaz. Alan değeri değiştiğinde paylaşım izni otomatik sıfırlanır.
- **Kilitliyken Yazılabilen Mühürlü Günlük (`sealed-journal`):** Yerleşik `node:crypto` (`X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305`) ile yalnızca açık anahtar kullanarak ekleme yapar; ajan yüzeylerinde başlık, sayı veya içerik görünmez.
- **Kayıt Dışı Oturum (`--off-the-record`):** Tüm yazma, devir notu (handoff) ve erişim sayacı (`hit_count`) güncellemelerini kapatır; izinli okumaları salt okunur açar.
- **8 Ekosistemle İki Yönlü Aktarım ve MCP:** `native-jsonl`, `obsidian` (`.md` + JSON Canvas 1.0 `.canvas`), `opencode`, `antigravity`, `claude-memory`, `codex`, `cursor` ve `mcp-memory` desteklenir. İsteğe bağlı `slipdex --mcp` komutu 6 araçlı JSON-RPC 2.0 stdio sunucusu başlatır.
- **Yerel Görsel Stüdyo (`slipdex ui`):** Açık ve koyu temalı yerel arayüzde kuvvet yönelimli grafik, canlı token bütçesi simülatörü, sürüm zaman çubuğu, 3 yönlü teklif karşılaştırma çekmecesi ve oturum çatalı (Turn `#N` Fork Capsule) derleyicisi bulunur.

### Hızlı Kurulum ve Kullanım

Node.js `>= 22.13.0` veya Bun `>= 1.1.0` kurulu olması yeterlidir.

```bash
# Demo verileriyle yerel görsel stüdyoyu başlat
node ./bin/slipdex.mjs ui --demo

# Teknik bir hata notu (gotcha) ekle
node ./bin/slipdex.mjs gotcha "SQLite yabancı anahtar kontrolleri bağlantı bazlı açılır" \
  --fix "Her bağlantıda PRAGMA foreign_keys = ON çalıştır" \
  --domain backend --tags sqlite,schema

# Türkçe ve ASCII eşleştirmeli arama yap
node ./bin/slipdex.mjs recall "yabanci anahtar sqlite" --no-touch

# Bütçeli bağlam paketi üret
node ./bin/slipdex.mjs context-pack "SQLite migration" --budget 1200

# Eski v1.1 brain.db dosyasını kayıpsız aktar (önce önizleme ile)
node ./bin/slipdex.mjs migrate-v1 /yol/brain.db --dry-run
```

### Güvenlik Sınırları (Mode A)

`v0.1.0` sürümünde izolasyon ayrı SQLite dosyaları, yetki listeleri, şifreli `sealed-journal` / paylaşılmayan profil alanları ve sıkılaştırılmış `127.0.0.1` sunucu kontrolleriyle sağlanır. Aynı işletim sistemi kullanıcısı altında serbest kabuk çalıştıran bir süreç düz metin kasaları diskten doğrudan okuyabilir; işletim sistemi kullanıcı ayrımı (Mode B) `v1.0.0` sürümü için planlanmıştır.

</details>
