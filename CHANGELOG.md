# Changes

## Unreleased

- Codex imports wait for a running check's exit code before using it as proof, even when a later `write_stdin` call reports the result.

## 0.3.0

- **Search past conversations:** `roadbook search "<question>" [--all]` reads Claude Code transcripts on demand and combines word and meaning match. On LongMemEval-S it finds every needed session in the top 5 for 94.5% of questions (85.96% with no model). `roadbook model` now also gets a 130 MB search model.
- **Multi-harness support:** `roadbook connect codex|cursor|opencode|mcp` (with `--remove` and `--project` where supported), live hooks for Codex CLI and Cursor, `roadbook backfill --harness all|claude|codex|opencode|cursor [--since <days>] [--dry-run]`, and Claude Code subagent sidecar splicing. All harnesses share one local store.
- **Hazards (error to verified fix):** transient scrubbed error fingerprinting, automatic red-to-green recovery extraction, `PostToolUseFailure` and Cursor `afterShellExecution` reflex hints (`<roadbook-hazard>`), plus `roadbook hazards` and `roadbook recover`.
- **Sharper recall:** six-field BM25F (`title`, `aliases`, `writes`, `note`, `verify`, `needs`), active git-context awareness (`roadbook recall --files`), top-1 vs top-2 ambiguity-margin silence, `roadbook aliases`, recurring workflow patterns (`<roadbook-pattern>`), chronological token-budgeted `render()` (up to 220 tokens), and exact `gitHead..HEAD` line-level drift deltas.
- **Live co-driver dashboard:** Server-Sent Events (`/api/events`) with live map pulses, directional dependency roads, dashed drift rings, depth vs recall-heat terrain elevation, three-mode test bench (Recall, Plan, Hazard), alias editor, and MCP inspector.
- **Autonomous lesson sync:** `roadbook lessons --apply [file] [--dry-run] [--max <n>]` writes vetted lessons into a fenced block in `CLAUDE.md` or `AGENTS.md` with symlink checks and atomic writes.
- **CLI diagnostics and export:** `roadbook doctor`, `roadbook verify`, `roadbook export <id> [--skill | --agents | --json] [--to <dir>]`, and unique ID prefix matching across commands.
- **Expanded MCP server:** 8 read-only tools (added `roadbook_recover`, `roadbook_lessons`, `roadbook_context`), 4 resources (`summary`, `procedures`, `lessons`, `hazards`), 1 resource template (`procedure/{id}`), and 2 prompts (`roadbook_briefing`, `roadbook_postmortem`).
- **Expanded secret scrubbing:** added patterns for provider API tokens, private keys, CLI password flags, URL query secrets, JWTs and auth headers.

## 0.2.0 (not released)

- New dashboard: a live map, find anything, replay, compare, pin and pause, export as a skill, savings over time.
- The dashboard needs a key. Open the link that `roadbook dash` prints. Programs that call its address use `roadbook key`.
- Administrator rules, a time limit for data, excluded folders, backup, restore, wipe and a change log.
- More kinds of secrets are removed before saving.
- The package is under 1 MB. `roadbook model` adds matching by meaning.
- Team memory through git: `roadbook share` and `roadbook trust`.
- Lessons: dead ends that come back, as lines for CLAUDE.md. `roadbook lessons`.
- The note names commands that never worked and files that changed since. You can add one sentence with `roadbook note`.
- Files are found in shell commands. Temporary files and refused commands no longer spoil a procedure. More test tools are known.
- Matching is stricter: two specific words, or a file name.
- The hooks survive an upgrade of Node through Homebrew.
- Landing page.
