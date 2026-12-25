# Sikka

Sikka (سكة, a path) remembers how your coding agent finished a task, and gives those steps back when a similar task returns. All data stays on this machine.

It does the same job as [Memorable](https://www.memorable.sh), which inspired it. The name, code, text and design are its own, and it is not connected to Memorable.

## Start

Needs Node 24 or newer.

```sh
npm install
npm link            # makes the "sikka" command available
sikka demo          # look around with invented sample data
sikka start         # turn learning on, get the model (about 23 MB), add the Claude Code hooks
sikka backfill      # learn from old Claude Code sessions of this project
sikka dash          # http://127.0.0.1:4747
```

`sikka hooks --remove` undoes the change to the Claude Code settings. `sikka` alone lists every command.

## Other agents

- Send a run: `sikka ingest run.json`, or `POST /v1/ingest` while the dashboard runs. Format: `{session_id, task_description, cwd, tool_calls: [{name, input, result: {ok}}]}`.
- `POST /v1/extract` gives the procedure back and stores nothing.
- MCP (read-only): `claude mcp add sikka -- sikka mcp`.
- `sikka agents-md >> AGENTS.md` adds instructions that any agent can follow.

## Privacy

- Nothing is learned before `sikka enable` or `sikka start`.
- Stored: the first line of the task, tool names, file paths, commands, and whether each call worked. Not stored: file contents, output, conversation.
- Keys, passwords, email addresses and the home folder name are removed first. This uses patterns, so an unusual secret typed into a command can get through.
- The only download is the model, from huggingface.co. The server listens on this machine only.

Design and sources: [docs/DESIGN.md](docs/DESIGN.md). Measured results: [docs/BENCHMARKS.md](docs/BENCHMARKS.md). Tests: `npm test`.
