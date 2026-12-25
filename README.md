# Pacenote

Pacenote remembers how your coding agent finished a task, and gives those steps back when a similar task returns. In a rally, pacenotes are what the co-driver reads out: notes from an earlier drive of the same road. All data stays on this machine.

It does the same job as [Memorable](https://www.memorable.sh), which inspired it. The name, code, text and design are its own, and it is not connected to Memorable.

## Start

Needs Node 24 or newer.

```sh
npm install
npm link            # makes the "pacenote" command available
pacenote demo          # look around with invented sample data
pacenote start         # turn learning on, add the Claude Code hooks
pacenote model         # optional: also match by meaning (about 500 MB, stays on this machine)
pacenote backfill      # learn from old Claude Code sessions of this project
pacenote dash          # prints a private link to the dashboard
```

`pacenote hooks --remove` undoes the change to the Claude Code settings. `pacenote` alone lists every command.

## More than one run

- `pacenote lessons` finds commands that always fail and searches that come back, and writes them as lines for CLAUDE.md.
- `pacenote note <id> "Stop the worker first"` adds your own sentence to a procedure.
- `pacenote share <id>` writes a procedure into the repository. Commit it, and your team can use it after `pacenote trust`. Read [the risks](SECURITY.md) first.

## Other agents

- Send a run: `pacenote ingest run.json`, or `POST /v1/ingest` while the dashboard runs, with the header `Authorization: Bearer $(pacenote key)`. Format: `{session_id, task_description, cwd, tool_calls: [{name, input, result: {ok}}]}`.
- `POST /v1/extract` gives the procedure back and stores nothing.
- MCP (read-only): `claude mcp add pacenote -- pacenote mcp`.
- `pacenote agents-md >> AGENTS.md` adds instructions that any agent can follow.

## Privacy

- Nothing is learned before `pacenote enable` or `pacenote start`.
- Stored: the first line of the task, tool names, file paths, commands, and whether each call worked. Not stored: file contents, output, conversation.
- Keys, passwords, email addresses and the home folder name are removed first. This uses patterns, so an unusual secret typed into a command can get through.
- Only `pacenote model` downloads anything: an engine from npm and a model from huggingface.co. The server listens on this machine only.

## Your data

`pacenote backup`, `restore`, `retention <days>`, `exclude <folder>`, `audit` and `wipe`. Rules for a whole company: [docs/ADMIN.md](docs/ADMIN.md). Risks and limits: [SECURITY.md](SECURITY.md).

## Remove it

`pacenote hooks --remove`, then `npm uninstall -g pacenote`. Your data stays in `~/.pacenote` until you delete that folder.

## Landing page

`SITE_URL=https://your-address npm run site` builds a static page into `dist/`. It includes the package itself, so the install command on the page works without a registry.

Design and sources: [docs/DESIGN.md](docs/DESIGN.md). Measured results: [docs/BENCHMARKS.md](docs/BENCHMARKS.md). Tests: `npm test`.
