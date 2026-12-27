# Contributing to Roadbook

Roadbook is a small, strict, local-first codebase. Before opening a pull request, read the design invariants below so your change fits the way the project works.

## Design invariants

Every change must preserve these five rules:

1. **Zero runtime dependencies.** `package.json` has no `dependencies`. Anything required at runtime must be written directly or use Node.js built-ins. Optional local embeddings (`roadbook model`) are installed on demand into `~/.roadbook/models`.
2. **Node >=24 built-ins only.** Roadbook uses `node:sqlite`, `node:http`, `node:crypto`, `node:fs`, `node:test`, and standard ESM with no build step or transpiler.
3. **Deterministic, rule-based extraction with no LLM in the hot path.** Recording, procedure extraction, hazard fingerprinting, and recall must run locally by fixed rules and produce repeatable results on the same input.
4. **Proof-gated storage and silence-first recall.** Only record procedures where something changed and a check proved it worked. When recall is uncertain or two unrelated procedures tie, stay silent instead of guessing.
5. **Never persist raw content or unscrubbed secrets.** File contents, raw command output, and full conversations are never written to SQLite, live hook buffers, or shared files (`search` stores only vectors). All paths, commands, titles, and transient error fingerprints pass through `src/scrub.js` before storage.

See [docs/DESIGN.md](docs/DESIGN.md) for the research behind these choices.

## Architecture map

| Path | Responsibility |
|---|---|
| `bin/roadbook.js` | CLI entry point, command dispatch, hook stdin/stdout handling, and interactive commands (`demo`, `dash`, `doctor`, `verify`, `export`, etc.) |
| `src/store.js` | Local SQLite schema (`node:sqlite`), file permissions (`0o700`/`0o600`), CRUD, audit log, backup/restore, retention, and unique ID prefix lookup |
| `src/extract.js` | Deterministic rule-based procedure extraction from tool traces, shell file/command parsing, test summary parsing, and workflow skeletons |
| `src/recall.js` | Six-field BM25F ranking, Reciprocal Rank Fusion, active git-context boosting, ambiguity-margin silence, chronological token-budgeted `render()`, pattern detection, and skill/AGENTS.md export |
| `src/hazard.js` | Transient scrubbed error fingerprinting, deterministic red-to-green recovery extraction, in-memory hazard matching, and `<roadbook-hazard>` rendering |
| `src/drift.js` | `.git/HEAD` capture and exact `gitHead..HEAD` commit counts, line-level `+added/-deleted` deltas, and active dirty/recent git file inspection |
| `src/harnesses.js` | Multi-harness transcript parsers, backfill discovery, and live Cursor hook capture (`claude`, `codex`, `opencode`, `cursor`) |
| `src/transcript.js` | Claude Code JSONL parser and depth-1 subagent sidecar splicing |
| `src/setup.js` | Safe, atomic hook and MCP configuration writers (`roadbook start`, `roadbook hooks`, `roadbook connect`) with backup files and symlink checks |
| `src/service.js` | Core workflow orchestration: prompt recall, failure recovery, recording, planning, and holdout accounting |
| `src/mcp.js` | Read-only MCP stdio server (`roadbook_*` tools, `roadbook://*` resources/templates, and prompts) |
| `src/lessons.js` | Repeated failure/search detection and fenced-block updates for `CLAUDE.md` / `AGENTS.md` |
| `src/scrub.js` | Secret, token, credential, email, card number, and home-path scrubbing |
| `src/team.js` | Strict schema validation and `.roadbook/shared/` import/export for git-reviewed team procedures |
| `src/policy.js` | Organization-wide administrator policy enforcement (see [docs/ADMIN.md](docs/ADMIN.md)) |
| `src/embed.js` | Optional local embedding loader for `roadbook model` |
| `src/server.js` | Local `127.0.0.1` dashboard HTTP server, bearer/cookie auth, `/api/events` SSE stream, and HTTP ingest API |
| `src/sample.js` | Isolated synthetic dataset for `roadbook demo` and landing-page builds |
| `web/` | Browser dashboard (`index.html`, `app.js`, `map.js`, `style.css`, bundled fonts) |
| `site/` | Static landing-page builder (`site/build.mjs`) and assets |
| `bench/` | Reproducible retrieval, bug-fix, and Hono benchmark harnesses plus raw JSON results |
| `test/` | `node:test` suites (`core.test.js`, `engine.test.js`, `edges.test.js`, `harnesses.test.js`) |

## Local setup and verification

Needs Node.js 24 or newer.

```sh
git clone https://github.com/OWNER/roadbook.git
cd roadbook
npm install
npm test
```

Useful local checks while developing:

```sh
node bin/roadbook.js demo       # open the live night map on isolated sample data
node bin/roadbook.js doctor     # verify Node, node:sqlite, store health, and harnesses
npm pack --dry-run              # confirm only intended files ship in the package
```

To build the static landing page into `dist/` (requires the optional local embedding model once via `node bin/roadbook.js model`):

```sh
npm run site
```

## Adding a new harness adapter

To support another coding agent:

1. **Register the harness and parser in `src/harnesses.js`:** add its key to `HARNESSES` and `HARNESS_LABELS`, implement transcript discovery and parsing that emits `{ session_id, task_description, cwd, harness, tool_calls, started, ended, tokens, cost, model }`, and route failed command text through `errorFingerprint()` without persisting raw output.
2. **Add hook or MCP installation in `src/setup.js`:** wire `connect` and `--remove` (plus `--project` if the harness supports repo-scoped config) using atomic writes, backup files, and symlink safety checks.
3. **Expose it in `bin/roadbook.js`:** add the target to `connect`, `backfill --harness`, and `doctor` detection.
4. **Add thorough tests in `test/harnesses.test.js`:** cover transcript parsing, refusal handling, secret scrubbing, backfill discovery, and idempotent connect/disconnect round-trips.

## Commit and pull request conventions

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
- Keep diffs focused on one problem. Avoid unrelated reformatting.
- Every bug fix, new scrubbing pattern, extraction heuristic, or recall rule must include a regression test in `test/`.
- Update `README.md`, `SECURITY.md`, or `CHANGELOG.md` when user-facing behavior or security guarantees change.
- Run `npm test` before opening or updating a pull request.
