# Design: the problem, the choices and the sources

Research date: 25 December 2026.

## The problem

An agent finishes a task and forgets how. Next time it searches for the same files, tries the same wrong commands, and pays for all of it again. Most memory tools store facts ("the user likes tabs"). The missing part is *how a thing was done*: which files, which commands, in which order, and what proved it worked. This is called procedural memory.

It is hard for four reasons:

1. **A run is mostly noise.** The way is hidden among searches, failures and repeats.
2. **A wrong memory is worse than none.** Agents follow what they are given.
3. **Memories go stale.** Files move, and commands change.
4. **It is easy to fool yourself.** Without a comparison, any tool looks helpful.

## How Memorable does it

From its public pages: [white paper](https://www.memorable.sh/whitepaper), [CLI](https://www.memorable.sh/doc/cli), [API](https://www.memorable.sh/doc/api), [integration](https://www.memorable.sh/doc/integrate), [security](https://www.memorable.sh/legal/security).

- Records tool calls. Rules, not a model, turn them into steps, needed files, made files and a proving command.
- Links procedures when one makes a file another needs.
- Recalls with exact, word and meaning matches, combined by rank position.
- Gives one short note, or an ordered plan with gaps named.

Its figures (19% fewer turns, 40% fewer tool calls) are its own. We found no independent test. It also reports a neutral result on tau-bench: memory helps when an agent must work out a path again, not in plain dialogue.

## What we chose, and why

| Choice | Reason | Source |
|---|---|---|
| Rules, no model, for extraction | Same input gives the same output. Rules matched a model on WebArena (35.6% and 35.5%), though a model did better on Mind2Web. | [Agent Workflow Memory](https://arxiv.org/abs/2409.07429) |
| Store only with proof | Storing everything gave flat or falling success. If failures count as passes, nothing bad is ever removed. | [Memory management](https://arxiv.org/abs/2505.16067), [Ratchet](https://arxiv.org/abs/2605.22148) |
| Weak proof must work twice | Trust should grow with evidence. | [Progressive Crystallization](https://arxiv.org/abs/2607.07052) |
| At most one procedure | One memory did better than four (49.7 and 44.4). | [ReasoningBank](https://arxiv.org/abs/2509.25140) |
| Stay silent on a weak match | Choosing the wrong skill cost up to 21%. | [More Skills, Worse Agents?](https://arxiv.org/abs/2605.24050) |
| Common words count for little | Similar wording gives false matches. | [Agentic Plan Caching](https://arxiv.org/abs/2506.14852) |
| Combine three rankings by position | No need to make different scores comparable. | [Reciprocal Rank Fusion](https://research.google/pubs/pub36196/) |
| Retire after 3 or more runs, if most failed | Retiring too early also did harm. | [Library Drift](https://arxiv.org/abs/2605.19576) |
| Keep the whole run beside the procedure | Raw traces often beat distilled skills, and people need the evidence. | [SkillEvolBench](https://arxiv.org/abs/2605.24117), [WikiTrace](https://arxiv.org/abs/2611.14320) |
| Stay inside one project | Skills lose value outside their setting. | [AFTER](https://arxiv.org/abs/2606.23127) |
| Mark notes as data, remove secrets | Memory can be poisoned through normal use. | [MINJA](https://arxiv.org/abs/2503.03704), [AgentPoison](https://arxiv.org/abs/2407.12784) |
| Hold back 10% of matches | Gives an honest comparison. | [Trodden](https://github.com/aayank13/trodden) |

Also read: [Voyager](https://arxiv.org/abs/2305.16291), [Synapse](https://arxiv.org/abs/2306.07863), [Reflexion](https://arxiv.org/abs/2303.11366), [ExpeL](https://arxiv.org/abs/2308.10144), [CoALA](https://arxiv.org/abs/2309.02427), [AutoGuide](https://arxiv.org/abs/2403.08978), [SkillWeaver](https://arxiv.org/abs/2504.07079), [Agent Skill Induction](https://arxiv.org/abs/2504.06821), [Dynamic Cheatsheet](https://arxiv.org/abs/2504.07952), [Memp](https://arxiv.org/abs/2508.06433), [ACE](https://arxiv.org/abs/2510.04618), [LEGOMem](https://arxiv.org/abs/2510.04851), [SkillsBench](https://arxiv.org/abs/2602.12670). Abstracts were opened for all of these, and selected passages for some. No paper was read in full. Many 2026 papers are preprints.

## What the tests on real data changed

The first version passed its tests. Then it read 327 real Claude Code sessions (1,258 tasks), and only counts were looked at:

- It stored 933 procedures, of which 21 had strong proof. Agents usually run `npm test | tail`, which hides the exit code. Some failed tests looked like passes. Roadbook now reads the test summary, and strong proof rose to 136 of 645 stored.
- Agents read most files through the shell (`cd x && sed -n 1,80p file`), and Roadbook did not see them. It now does.
- A command that a person did not allow counted as a failed check, and the whole run was lost. It no longer counts.
- One shared word is right no more often than chance. A match now needs two, or a file name. See [BENCHMARKS.md](BENCHMARKS.md), test 4.
- The meaning model scored "fix the failing auth test" against "fix the failing payment test" at 0.57, but a true match at 0.41. So meaning alone never hands anything over.

## What v0.3 changed

The real-session replay in [BENCHMARKS.md](BENCHMARKS.md) (test 4) showed that strict two-word title matching reached about 2% of tasks: real prompts average five words, rephrase earlier titles, and often assume the files already open in the working tree. v0.3 makes four concrete changes around those findings:

1. **Six-field BM25F, active git context, and ambiguity silence.** Instead of scoring task titles alone, `rank()` scores six weighted fields (`title`, `aliases`, `writes`, `note`, `verify`, `needs`), detects exact paths or unique basenames across the first 20 lines of a prompt, and reads uncommitted/recent git files as active context. When active modified files overlap a proven procedure, a short prompt ("auth") or an actionable generic prompt ("make the build pass") can match. To keep silence safe, a top-1 vs top-2 ambiguity margin refuses to guess when two disjoint procedures score nearly identically.
2. **Chronological token-budgeted notes and line-level drift.** Earlier notes printed flat lists of files and commands and measured drift only by commit count since a timestamp. `render()` now emits an ordered step sequence whenever edits and commands interleave, stays within a 220-token budget by dropping lower-priority lines first, and `drift.js` records `.git/HEAD` at capture time so later checks query exact `gitHead..HEAD` commit counts, net line deltas (`+added/-deleted`), and severity.
3. **Deterministic red → green hazards.** Task procedures do not help when a single command fails mid-task with a specific error (port bound, lock timeout, missing module). During transcript and hook ingestion, failed commands are scrubbed and fingerprinted transiently without storing raw output. When 1 to 6 subsequent edits or commands make the same command or a later check pass, Roadbook extracts a hazard. `PostToolUseFailure` (and Cursor's `afterShellExecution`) matches proven hazards in memory with no embeddings and no git subprocesses, returning a short `<roadbook-hazard>` note.
4. **Zero-dependency multi-harness capture and subagent splicing.** Codex CLI (`rollout-*.jsonl` and hooks), Cursor (ephemeral live hooks and transcript backfill), OpenCode (`opencode.db` read via built-in `node:sqlite`, plus JSON storage fallback and local MCP), and Claude Code subagent sidecars (`agent-*.jsonl` spliced directly after the launching `Agent` or `Task` call) all write into the same local SQLite store without adding runtime dependencies.

These v0.3 retrieval, rendering and hazard changes have not yet been re-benchmarked against the Hono task or the real-session replay in [BENCHMARKS.md](BENCHMARKS.md).

## The dashboard, compared

Their live dashboard needs an account, and we did not try to get in. These public sources show it: the [launch post](https://www.ycombinator.com/launches/U2j-memorable-graph-procedural-memory-for-ai-agents-stop-re-teaching-your-agents) (a clip of the home and detail screens), the launch film on their [home page](https://www.memorable.sh) (the graph with a lit route), and the docs. We matched what each screen does. The look is our own.

| Seen in theirs | In Roadbook |
|---|---|
| Total, step count, and the newest 50 | Map, left panel |
| "Describe the task" box with a recall button | Map, "Ask memory", with Recall and Plan |
| List with status, steps and age | Map, left panel, and the Library |
| Network of tasks and shared items: hover, drag, zoom, open | The map itself: tasks are places, shared files are roads |
| A route that lights up | The amber road from "Your task" |
| Recalled, helped, clean steps, tool calls | Procedure page |
| Why it was admitted, and how recall can reach it | Procedure page |
| Steps with repeats and exit status | Procedure page, with a replay and the reason each step was cut |
| Savings per run, including runs without a gain | Savings page, as a running total that can go down |
| Connect page | Connect page. No account is needed. |
| Full prompt text | Not kept. Roadbook stores the first line only, for privacy. |
| A model as judge of what to admit | Not used. Roadbook asks for proof instead. |
| Team | Files in the repository, reviewed like code. No account. |
| Account, billing | Not built. Roadbook is local. |

Not seen in theirs: find anything (Cmd or Ctrl + K), live Server-Sent Events map pulses as runs and recalls happen, directional dependency roads, dashed drift rings with line-level git deltas, recall-heat terrain mode, a three-mode test bench (Recall, Plan, Hazard), an MCP inspector, pin and pause, two ways side by side, export as a skill or AGENTS.md bullet, fenced `CLAUDE.md` lesson sync, a warning when files changed since, tasks that are repeated but never proved, and a control for how many matches are held back.

The look is a night map. The ground is drawn from the data: it is higher where more work was proved. Amber is used only where memory is at work.

Screens that no public source shows may exist, and would be missing here.

## Benchmarks

See [BENCHMARKS.md](BENCHMARKS.md).

## Similar projects

| Project | What it keeps | Compared with Roadbook |
|---|---|---|
| [Memorable](https://www.memorable.sh) | Procedures | The original. Also has checked browser replay, team accounts and hosted connectors. Extraction runs on its server. |
| [Trodden](https://github.com/aayank13/trodden) | Procedures | Closest in method. Command line only, as far as we saw. |
| [MuscleMemory](https://github.com/TheWariend/MuscleMemory) | Skills | Stricter: a person approves each one. Has a dashboard. |
| [BrainBox](https://github.com/thebasedcapital/brainbox) | Links between files, errors and fixes | Better for single errors, less for whole tasks. |
| [Acontext](https://github.com/memodb-io/Acontext) | Skill files written by a model | Easy to read, but results vary. |
| [mem0](https://github.com/mem0ai/mem0), [Graphiti](https://github.com/getzep/graphiti), [claude-mem](https://github.com/thedotmack/claude-mem) | Facts or notes | A different job. |

Other writing: [OpenHome on Memorable](https://openhome.com/blog/memorable) (a partner, so not independent).

## Not built

- Checked browser replay. It needs its own browser engine and is a second product.
- Accounts, billing and hosted connectors. Everything is local.
- The gbrain and Quartermaster storage options.

## Known limits

- The internal session formats of Claude Code, Codex, Cursor and OpenCode can change without notice.
- Nested subagents beyond depth 1, and subagents in harnesses other than Claude Code, are not spliced into the parent trace.
- The meaning model knows English only. Word matching works in any language.
- Files changed by a script, not by an edit tool, are often missed.
- The comparison counts only runs that passed, and a few runs prove little.
- The v0.3 retrieval, rendering and hazard changes have not yet been re-benchmarked against Hono or real sessions.
