# For administrators

## Rules for everyone on a computer

Put a file in a folder that normal users cannot change:

- macOS: `/Library/Application Support/Pacenote/policy.json`
- Linux: `/etc/pacenote/policy.json`
- Windows: `%ProgramData%\Pacenote\policy.json`

```json
{
  "learning": "read-only",
  "retentionDays": 90,
  "team": false,
  "exclude": ["/work/customer-data"]
}
```

| Rule | Meaning |
|---|---|
| `learning` | The most a user may choose: `on`, `read-only` (recall, but learn nothing) or `off`. |
| `retentionDays` | Older data is removed. A user may choose a shorter time, not a longer one. |
| `team` | `false` stops the use and the sharing of team files. Without this rule, each user decides for each project. |
| `exclude` | Nothing is learned or recalled in these folders and the folders inside them. |

A file with a mistake, or with an unknown rule, switches memory off and says why in `pacenote status`. The rules guide honest use. A user who changes the program itself can avoid them.

## Everyday work

| Task | Command |
|---|---|
| See what is on, and which rules apply | `pacenote status` |
| See what was changed, and when | `pacenote audit` (it does not record who) |
| Copy, and put back | `pacenote backup <file>`, `pacenote restore <file>` |
| Delete everything | `pacenote wipe --yes` |
| Remove the program | `pacenote hooks --remove`, then `npm uninstall -g pacenote` |

A copy is not covered by the time limit or by `wipe`. Delete old copies yourself.

## Team memory

There is no server. `pacenote share <id>` writes one procedure to `.pacenote/shared` in the repository. Commit the file, and review it like code. After a pull, each person runs `pacenote trust` once in that project. `pacenote trust --remove` undoes it.

Trust is for the project, not for one file: shared files that arrive later are used too. Protect the folder in the same way as your code, for example with required reviews.

Each computer counts its own results. The time limit does not remove shared files, because they belong to the repository.

## Not available

Single sign-on, roles and central reports.
