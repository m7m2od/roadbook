# Security

## What Pacenote protects against

| Risk | What Pacenote does | What is left |
|---|---|---|
| Another user of the computer reads the memory | Files can be read by their owner only. The dashboard needs a key, which `pacenote dash` puts in the link it prints. | An administrator, or a program that runs as you, can read it. The file is not encrypted: use disk encryption. |
| A website reaches the dashboard through your browser | It listens on 127.0.0.1 only, and checks the host, the origin and the key. | |
| Secrets end up in the memory | Known kinds of keys, passwords and card numbers are removed before saving. File contents, output and the conversation are never stored. | This works by pattern. An unusual secret typed into a command can get through. Exclude sensitive folders. |
| Stored text gives the agent orders | The note is marked as reference data. It holds a task title, paths and commands only. | The risk is lower, but not gone. |
| A shared file in a repository gives the agent orders | Nothing is used before you trust the project. Each file is checked strictly, and it is marked as reference data. | Trust also covers files that arrive later. A person who can change the repository can change them. Review them like code. |
| Data leaves the computer | No telemetry. Only `pacenote model` opens a connection. | A recalled note becomes part of the prompt, so your AI provider sees it. A procedure that you share goes where you push the repository, with its title, paths, commands and your note. |

Not done: an outside security test, and encryption of the memory file.

## Report a problem

There is no public address for reports yet. Add one here before the first release.
