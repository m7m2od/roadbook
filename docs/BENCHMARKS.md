# Benchmarks

Run on 25 December 2026. Raw results are in `bench/results`. "Memorable" figures are from its [white paper](https://www.memorable.sh/whitepaper), and we did not check them.

## 1. Finding the right earlier run

[Proced-Mem](https://github.com/qpiai/Proced_mem_bench) is public: 40 questions over 336 runs. The score is MAP, where 1 is perfect. The questions, judge prompt, limits and formula are the benchmark's own.

| Method | Pacenote's test | Memorable reports |
|---|---|---|
| Baseline: task, state and action text | 0.780 | 0.795 |
| Baseline: actions only | 0.832 | 0.72 |
| Task text only | 0.917 | not given as a score |
| **With the product's matcher** | **0.943** | **0.959** |
| Gain over the first baseline | 0.16 (0.08 to 0.25) | 0.16 (0.09 to 0.23) |

Pacenote was better on 23 questions and worse on 3.

- **The judge is different.** Memorable used GPT-5. We had no key for it and used Claude Sonnet 5.6, so the two columns are close but not equal tests.
- On the labels that ship with the benchmark, with no judge, the order is less clear: Pacenote 0.778, task text only 0.787, first baseline 0.607. Most of the gain comes from comparing task text. The three-way matching adds little here.
- This test ranks everything. In real use Pacenote also refuses weak matches, which this test does not measure.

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

## Not replicated

- **Codex (40% fewer tool calls):** Codex is not installed here.
- **Second Visit (browser):** Pacenote has no browser replay.
- **Vague prompts:** uses their private prompts.
- **gstack skill (15,593 tokens against 293):** not run. Pacenote's note in the bug task is 136 to 168 tokens.

## Run them again

```sh
git clone https://github.com/qpiai/Proced_mem_bench /tmp/pmb
node bench/retrieval.mjs /tmp/pmb                      # no judge, free
node bench/retrieval.mjs /tmp/pmb claude-sonnet-5-6    # with a judge, about $7 at list price
node bench/agent.mjs 25 claude-sonnet-5-6              # about $3 at list price
```
