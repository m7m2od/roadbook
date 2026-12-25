# For administrators

## Rules for everyone on a computer

Put a file in a folder that normal users cannot change:

- macOS: `/Library/Application Support/Sikka/policy.json`
- Linux: `/etc/sikka/policy.json`
- Windows: `%ProgramData%\Sikka\policy.json`

```json
{
  "learning": "read-only",
  "retentionDays": 90,
  "exclude": ["/work/customer-data"]
}
```

| Rule | Meaning |
|---|---|
| `learning` | The most a user may choose: `on`, `read-only` (recall, but learn nothing) or `off`. |
| `retentionDays` | Older data is removed. A user may choose a shorter time, not a longer one. |
| `exclude` | Nothing is learned or recalled in these folders and the folders inside them. |

A file with a mistake, or with an unknown rule, switches memory off and says why in `sikka status`. The rules guide honest use. A user who changes the program itself can avoid them.

## Everyday work

| Task | Command |
|---|---|
| See what is on, and which rules apply | `sikka status` |
| See what was changed, and when | `sikka audit` (it does not record who) |
| Copy, and put back | `sikka backup <file>`, `sikka restore <file>` |
| Delete everything | `sikka wipe --yes` |
| Remove the program | `sikka hooks --remove`, then `npm uninstall -g sikka` |

A copy is not covered by the time limit or by `wipe`. Delete old copies yourself.

## Not available

Single sign-on, a shared team memory, central reports and roles. Each computer has its own memory.
