# Benchmarks

Run on 25 December 2026. Raw results are in `bench/results`. "Memorable" figures are from its [white paper](https://www.memorable.sh/whitepaper), and we did not check them.

## LongMemEval-S: finding the right past conversation

[LongMemEval](https://github.com/xiaowu0162/LongMemEval) (ICLR 2025) is the benchmark most memory systems publish. Each question comes with about 50 past chat sessions, and the system must find the ones that hold the answer. Run on 27 December 2026 with `roadbook search`, the same function the command runs. It needs no API key and no paid model.

**All sessions that hold the answer are in the top 5** (470 questions; the 30 with no answer are left out, as the benchmark says):

| System | Score | What it needs |
|---|---|---|
| gbrain, older build ([report](https://github.com/garrytan/gbrain-evals)) | 95.96% | paid embeddings and paid reranker |
| gbrain, current build ([report](https://github.com/garrytan/gbrain-evals/blob/e0ae7a37dbcc5a10d411f4f5399367119d0b3900/docs/benchmarks/2026-12-05-readme-refresh-v060806-longmemeval.md)) | 94.89% | paid embeddings and paid reranker |
| **Roadbook** | **94.47%** | **a 130 MB local model** |
| Postgres hybrid, gbrain's baseline (same report) | 88.09% | paid embeddings |
| **Roadbook, words only** | **85.96%** | **nothing** |
| agentmemory ([report](https://github.com/rohitg00/agentmemory/blob/main/docs/benchmarks/2026-10-28-retrieval-evaluation.md)) | 84.7% | nothing |

**At least one of them is in the top 5** (all 500 questions, the figure most often quoted):

| System | Score |
|---|---|
| **Roadbook** | **98.8%** |
| **Roadbook, words only** | **97.8%** |
| [MemPalace](https://github.com/MemPalace/mempalace/blob/main/benchmarks/BENCHMARKS.md), no LLM | 96.6% |

MemPalace also reports 99% and more with a paid LLM that reorders the results. We do not reach that. Its ranking score (NDCG@10) without an LLM is 88.9; ours is 95.7.

- **We are not first.** gbrain's paid setup is 2 questions ahead of us, and its older build 7.
- **Held-out questions.** One setting, the weight of word match against meaning, was chosen on 124 questions. On the other 346 the strict score is 93.64%, and any-hit is 98.84%. Quote these if you want the figure with no tuning in it.
- **What it measures.** It tests finding past conversations. It does not test procedures, hazards, or whether an agent then does better.
- **The other numbers are as their authors published them.** We did not run those systems. gbrain says it tuned on this set.
- The passage index for this run was built on the GPU. 200 passages built on the CPU matched it (cosine 1.00000).

```sh
roadbook model
node bench/longmemeval.mjs longmemeval_s_cleaned.json          # an hour or more the first time
node bench/longmemeval.mjs longmemeval_s_cleaned.json --words  # a few minutes, no model
```

## 1. Finding the right earlier run

[Proced-Mem](https://github.com/qpiai/Proced_mem_bench) is public: 40 questions over 336 runs. The score is MAP, where 1 is perfect. The questions, judge prompt, limits and formula are the benchmark's own.

| Method | Roadbook's test | Memorable reports |
|---|---|---|
| Baseline: task, state and action text | 0.780 | 0.795 |
| Baseline: actions only | 0.832 | 0.72 |
| Task text only | 0.917 | not given as a score |
| **With the product's matcher** | **0.943** | **0.959** |
| Gain over the first baseline | 0.16 (0.08 to 0.25) | 0.16 (0.09 to 0.23) |

Roadbook was better on 23 questions and worse on 3.

- **The judge is different.** Memorable used GPT-5. We had no key for it and used Claude Sonnet 5.6, so the two columns are close but not equal tests.
- On the labels that ship with the benchmark, with no judge, the order is less clear: Roadbook 0.778, task text only 0.787, first baseline 0.607. Most of the gain comes from comparing task text. The three-way matching adds little here.
- This test ranks everything. In real use Roadbook also refuses weak matches, which this test does not measure.

## 2. Fixing three bugs, with and without memory

Memorable's own bug task is not public, so we made one: a small shop with three bugs. Each side has 25 runs in Claude Code. A hidden check, which the agent never sees, decides if a run passed. All 200 runs passed.

| Model | Round | Turns without | Turns with | Change | Chance it is luck |
|---|---|---|---|---|---|
| Sonnet 5.6 | 1 | 11.9 | 10.8 | −9% | under 0.1% |
| Sonnet 5.6 | 2 | 12.0 | 11.1 | −7% | 0.2% |
| Haiku 5.5 | 1 | 16.5 | 16.4 | −1% | 97% |
| Haiku 5.5 | 2 | 15.4 | 11.8 | −23% | 4% |
| Memorable, Claude Code | | 16 | 13 | −19% | under 0.01% |

Between the rounds we fixed a fault: the note gave a proving command that could not be run. No other round was run. Later we added lines to the note: commands that never worked, files that changed since, and a person's own sentence. These results do not include them.

- For Sonnet the gain is small and steady. Cost fell 6 to 7%.
- For Haiku the gain is uncertain: one round showed nothing, and in that round it used 17% more tokens.
- We did not reach 19% on the stronger model. Our shop is small, so there is little searching to save. We did not test a larger project.
- Every run repeats the task that was learned. This is the best case for any memory.

## 3. A real project, new wording, and a wrong note

We put three bugs into [Hono](https://github.com/honojs/hono) 5.0.5 (268 source files). One run learned the task. Then the task was given in other words to Sonnet 5.6, 12 times in each group. All 72 runs passed a hidden check.

| Average | Round | No note | Right note | Wrong note |
|---|---|---|---|---|
| Turns | 1 | 17.0 | 14.8 | (12.8) |
| Turns | 2 | 17.1 | 15.1 | 13.3 |
| Cost | 1 | $0.138 | $0.119 | ($0.097) |
| Cost | 2 | $0.143 | $0.127 | $0.105 |
| Seconds | 1 | 36 | 38 | (30) |
| Seconds | 2 | 38 | 45 | 29 |

- With the right note, cost fell 12% over both rounds (chance that it is luck: 2%). Turns fell 12%, which can be luck (11%). Runs were not faster.
- **A wrong note did at least as well.** In round 2 it named files and a test command that have nothing to do with the bugs. Only the title was right. So this test does not show that the remembered files are what helps. The title says the task more clearly than the new wording, and the wrong note names a short test command. Either can be the reason. We did not test which.
- In round 1 the wrong note still held the right commands by mistake, so its numbers are in brackets. One run without a note in round 1 gave no figures, and is left out of the averages.
- A wrong note did no harm here. Harder tasks can differ.

## 4. Replay of real sessions

We replayed one person's Claude Code history in time order: 1,262 tasks, counts only. For each note that Roadbook would have handed over, we checked if the session then used a file that the note names.

| | Notes handed over | Named a file that was used | A random note from the same project |
|---|---|---|---|
| Before | 58 | 5 of 41 | 5 of 41 |
| After stricter matching | 28 | 5 of 20 | 1 to 2 of 20 |

Most real prompts have about five words, so they say little about the task. The stricter rule was chosen on the same data, so expect less on new data. The numbers are small. Notes reach about 2% of tasks.

We also tested hints by file ("runs that opened this file also needed that one"). They were wrong about 70% of the time, so we did not build them.

## Not replicated

- **Codex (40% fewer tool calls):** Codex is not installed here.
- **Second Visit (browser):** Roadbook has no browser replay.
- **Vague prompts:** uses their private prompts.
- **gstack skill (15,593 tokens against 293):** not run. Roadbook's note in the bug task is 136 to 168 tokens.

## Run them again

`node bench/real.mjs <folder with Hono> 12` repeats test 3.

```sh
git clone https://github.com/qpiai/Proced_mem_bench /tmp/pmb
node bench/retrieval.mjs /tmp/pmb                      # no judge, free
node bench/retrieval.mjs /tmp/pmb claude-sonnet-5-6    # with a judge, about $7 at list price
node bench/agent.mjs 25 claude-sonnet-5-6              # about $3 at list price
```
