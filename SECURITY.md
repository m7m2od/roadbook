# Security

## What Roadbook protects against

| Risk | What Roadbook does | What is left |
|---|---|---|
| Another user of the computer reads the memory | Files can be read by their owner only (`0o700` folders, `0o600` database and files). The dashboard needs a key, which `roadbook dash` puts in the link it prints. | An administrator, or a program that runs as you, can read it. The file is not encrypted: use disk encryption. |
| A website reaches the dashboard or live stream through your browser | The HTTP server and `/api/events` SSE stream listen on `127.0.0.1` only, and check the `Host` header, `Origin` header, and access key or `SameSite=Strict` cookie. | |
| Secrets end up in the memory or error fingerprints | Raw file contents, command output and conversations are never stored. `roadbook search` reads transcripts when asked, scrubs what it prints, and stores only number vectors for passages; those are derived from the text, so treat the database as private (`roadbook wipe` removes them). Error text is scrubbed before a short normalized fingerprint (at most 180 characters) and hash are extracted for hazards. Scrubbing covers private keys (including age keys), common provider tokens (Anthropic, OpenAI, GitHub, GitLab, Slack, npm, Hugging Face, Stripe, Shopify, DigitalOcean, PyPI, Supabase, Sentry, Linear, Square, Vault, AWS, Google, SendGrid), CLI password flags (`curl -u`, `mysql -p`, `docker login -p`, `sshpass -p`, `redis-cli -a`), URL credentials and sensitive query parameters, JWTs, bearer/basic auth headers, key/value assignments, card numbers, email addresses and home paths. | This works by pattern. An unusual secret typed into a command or printed inside an error line can still get through. Exclude sensitive folders with `roadbook exclude`. |
| Ephemeral Cursor hook data lingers on disk | Live Cursor hooks buffer only scrubbed metadata (first-line prompts, file paths, commands and error fingerprints) in `~/.roadbook/live/` with `0o700`/`0o600` permissions, delete the buffer on the `stop` hook, and prune stale buffers after 24 hours. | If Cursor exits abnormally before `stop`, the scrubbed buffer stays until pruned or overwritten. |
| Writing lessons or exports overwrites files outside the project or through symlinks | `roadbook lessons --apply`, `roadbook export --to`, and project-scoped `roadbook connect --project` verify the destination stays inside the target directory, refuse to traverse or overwrite symlinks, and write atomically through a temporary file. `lessons --apply` also drops lines containing `[secret]`, `[email]`, `[number]`, control characters or HTML comments, and preserves text outside its fenced markers byte-for-byte. | Files already checked into the repository can still be edited by anyone with write access to the repo. |
| Stored text gives the agent orders | Notes (`<roadbook-memory>`, `<roadbook-hazard>`, `<roadbook-plan>`, `<roadbook-pattern>`, `<roadbook-briefing>`) are marked as reference data, stripped of control characters and angle brackets, and hold only task titles, paths, commands and scrubbed fingerprints. | The risk is lower, but not gone. |
| A shared file in a repository gives the agent orders | Nothing is used before you trust the project. Each file is checked strictly, and it is marked as reference data. | Trust also covers files that arrive later. A person who can change the repository can change them. Review `.roadbook/shared` like code. |
| Data leaves the computer | No telemetry. Only `roadbook model` opens a network connection. | A recalled note becomes part of the prompt, so your AI provider sees it. A procedure that you share goes where you push the repository, with its title, paths, commands and your note. |

Not done: an outside security audit, and application-level encryption of the SQLite file.

## Supported versions

Security fixes are applied to the latest `0.x` release on `main`.

## Reporting a Vulnerability

Please do not open a public GitHub issue for security bugs, secret-scrubbing bypasses, prompt-injection escapes, or local server access issues.

Report vulnerabilities privately through GitHub's Private Vulnerability Reporting:

- [Open a private security advisory](https://github.com/OWNER/roadbook/security/advisories/new)

Include steps to reproduce, the affected version (`roadbook --version` or commit SHA), and any example input with real secrets removed.

You can expect an acknowledgement within 72 hours. Once a fix is verified, we will coordinate disclosure and credit you in the release notes if you wish.
