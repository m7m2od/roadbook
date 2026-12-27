# Open-Source Launch Kit

Everything needed to take Roadbook public cleanly on GitHub, npm, Hacker News, and social channels.

## 1. Five-minute pre-push checklist

1. **Replace the `OWNER` placeholder** with your GitHub username or organization across the repository:
   - `README.md` (CI badge URL)
   - `SECURITY.md` (Private Vulnerability Reporting URL)
   - `CONTRIBUTING.md` (clone URL)
   - `CODE_OF_CONDUCT.md` (maintainer URL and enforcement email)
   - `.github/ISSUE_TEMPLATE/config.yml` (Discussions and Security Advisory URLs)
   - `package.json` (`repository`, `homepage`, `bugs` fields if added)
2. **Verify local checks pass:**
   ```sh
   npm test
   npm pack --dry-run
   node bin/roadbook.js doctor
   ```
3. **Ensure the default branch is `main`:**
   ```sh
   git branch -M main
   ```
4. **Create the GitHub repository (`OWNER/roadbook`)** and paste the Description and Topics from Section 2 below.
5. **Configure repository settings on GitHub:**
   - **Discussions:** Settings → General → Features → enable **Discussions**.
   - **Private Vulnerability Reporting:** Settings → Code security and analysis → enable **Private vulnerability reporting**.
   - **GitHub Pages:** Settings → Pages → Build and deployment → Source: **GitHub Actions**.
   - **Branch protection (`main`):** Require the `test` status check to pass before merging.
6. **Configure npm publishing (optional, for automated releases):**
   - Add an `NPM_TOKEN` secret under Settings → Secrets and variables → Actions → Secrets (or configure npm Trusted Publishing for `OWNER/roadbook` and `.github/workflows/release.yml`).
   - Add repository variable `NPM_PUBLISH` = `true` under Settings → Secrets and variables → Actions → Variables.
7. **Push `main` and cut the `v0.3.0` release tag:**
   ```sh
   git remote add origin https://github.com/OWNER/roadbook.git
   git push -u origin main
   git tag -a v0.3.0 -m "v0.3.0"
   git push origin v0.3.0
   ```
   Pushing `v0.3.0` runs `.github/workflows/release.yml`, verifies tests and version parity, creates the GitHub Release with the packed tarball, and publishes to npm with provenance when `NPM_PUBLISH=true`.

## 2. GitHub repository metadata

**Description (1 line):**

```text
Local-first procedural memory and error-to-fix hazards for coding agents (Claude Code, Codex CLI, Cursor, OpenCode, MCP). Zero runtime deps.
```

**Topics (12):**

```text
claude-code codex cursor opencode mcp procedural-memory coding-agents ai-agents local-first sqlite cli nodejs
```

## 3. GitHub Release `v0.3.0` notes

```markdown
## Roadbook v0.3.0

First public open-source release of Roadbook (MIT license, zero runtime dependencies, Node >=24).

### Highlights

- **Multi-harness support (`roadbook connect` & `roadbook backfill`):** One shared local `~/.roadbook` store across Claude Code, Codex CLI, Cursor, OpenCode, and any stdio MCP client, including Claude Code subagent sidecar splicing.
- **Error-to-fix hazards (`<roadbook-hazard>`):** Transient scrubbed error fingerprinting and deterministic red-to-green recovery extraction. Matches proven fixes in memory on `PostToolUseFailure` (and Cursor `afterShellExecution`) without storing raw command output.
- **Sharper, silence-first recall:** Six-field BM25F (`title`, `aliases`, `writes`, `note`, `verify`, `needs`), active dirty/recent git-context awareness, top-1 vs top-2 ambiguity-margin silence, chronological token-budgeted notes (<=220 tokens), and exact `gitHead..HEAD` line-level drift deltas.
- **Live night-map dashboard (`roadbook dash`):** Localhost-only UI with Server-Sent Events (`/api/events`), directional dependency roads, drift rings, depth vs recall-heat terrain elevation, a three-mode test bench (Recall, Plan, Hazard), and an MCP inspector.
- **Autonomous repo lessons (`roadbook lessons --apply`):** Writes vetted recurring pitfalls into a fenced block in `CLAUDE.md` or `AGENTS.md` using symlink-safe atomic writes.
- **Diagnostics, export, and MCP:** `roadbook doctor`, `roadbook verify`, `roadbook export --skill|--agents|--json`, and an expanded read-only MCP server (8 tools, 5 resources/templates, 2 prompts).
- **Expanded secret scrubbing:** Covers provider API tokens, private keys, CLI password flags, URL query secrets, JWTs, bearer/basic auth headers, emails, card numbers, and home paths before persistence.

### Install

```sh
npm install -g roadbook
roadbook demo
```
```

## 4. Show HN launch post

**Title:**

```text
Show HN: Roadbook – Local procedural memory and error-to-fix hazards for coding agents
```

**First comment (post immediately after submitting):**

```text
Hi HN, I built Roadbook to solve a specific annoyance with coding agents: every new session starts cold, greps the same files, hits the same broken command, and burns tokens rediscovering a path it already proved yesterday.

Most agent memory tools store conversational facts ("the user prefers tabs"). Roadbook stores procedures: which files were read and changed, which command proved the fix worked, what failed along the way, and short error-to-fix "hazards" when a failing command turned green. Everything stays on your machine in SQLite, shared across Claude Code, Codex CLI, Cursor, OpenCode, and MCP.

How it works under the hood:
- Zero runtime dependencies, Node >=24 using built-in `node:sqlite`.
- Deterministic rule-based extraction with no LLM call in the hot path. A run is only stored if something changed and a check proved it worked; weak proof must pass twice before automatic recall.
- Raw file contents, command stdout/stderr, and full conversations are never persisted. Only the first line of the prompt, paths, commands, pass/fail status, git HEAD, and a scrubbed <=180-char error fingerprint for fixed failures are kept.
- Recall uses six-field BM25F (`title`, `aliases`, `writes`, `note`, `verify`, `needs`) fused with exact path matches, active dirty git files, and optional local embeddings (`roadbook model`). If two unrelated procedures score close together, it stays silent instead of guessing.
- When a command fails mid-run, `PostToolUseFailure` matches proven hazards in memory (<20ms) and injects a <=120-token `<roadbook-hazard>` note.

Try it without touching any settings or data:
  npm install -g roadbook
  roadbook demo

That launches the local night-map dashboard on synthetic data so you can inspect the graph, test recall/plan/hazard matching, and see exact note payloads.

Honest benchmark caveats (all raw JSON and scripts are in `bench/`):
- On Proced-Mem retrieval (40 queries / 336 runs), MAP moved from 0.780 baseline to 0.943 (with Claude Sonnet 5.6 as judge; most of the gain comes from task text).
- On a 3-bug shop repo (25 runs/arm), Sonnet 5.6 used 7-9% fewer turns and 6-7% less cost. Haiku was noisy: round 1 was flat (-1%, +17% tokens) and round 2 dropped 23%.
- On Hono (268 source files, reworded prompt, 12 runs/arm), the right note cut cost by 12% ($0.143 -> $0.127), but a deliberately wrong note naming unrelated files and a short test command did at least as well ($0.105). That tells me clearer task framing and fast verification commands can matter as much as remembered file paths, and we should not overclaim what procedural memory alone causes.
- In a replay of 1,262 real Claude Code prompts, strict matching only fires on ~2% of tasks because real prompts average ~5 words. The v0.3 BM25F + active git-context + hazard changes were built specifically to address that, and have not yet been re-benchmarked on the Hono or replay sets.

Credit where due: the project was inspired by Memorable (memorable.sh), though Roadbook is an independent, local-first, MIT-licensed codebase with no hosted server.

Happy to answer questions on the extraction heuristics, secret scrubbing, or why silence-first recall turned out to matter more than recall coverage.
```

## 5. Short X / social announcement (3-post thread)

**Post 1:**
```text
Built Roadbook: local-first procedural memory and error-to-fix hazards for coding agents.

Zero runtime dependencies. Node 24 + built-in SQLite. Works across Claude Code, Codex CLI, Cursor, OpenCode, and MCP.

Try the interactive night map with sample data in 10 seconds:
npm install -g roadbook && roadbook demo

https://github.com/OWNER/roadbook
```

**Post 2:**
```text
How it avoids polluting prompts:
- Deterministic extraction (no LLM in the hot path)
- Only stores runs where a test or check proved the fix
- Never saves raw file contents, stdout/stderr, or conversations
- Six-field BM25F + active git context, with an ambiguity guardrail that stays silent instead of guessing
- Red-to-green error hazards recalled on PostToolUseFailure in <20ms
```

**Post 3:**
```text
All benchmarks and negative results are published in `docs/BENCHMARKS.md` — including a Hono test where a wrong note tied the right note, and why strict matching only fired on ~2% of real 5-word prompts before v0.3.

MIT licensed. Code, design notes, and benchmarks: https://github.com/OWNER/roadbook
```
