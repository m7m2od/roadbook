import os from 'node:os'

const RULES = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, '[secret]'],
  [/\bAGE-SECRET-KEY-1[A-Z0-9]{50,}\b/g, '[secret]'],
  [/\b(?:sk-(?:ant|proj|svcacct|admin)-|(?:sk|pk|rk)_(?:live|test)_|xoxe\.xoxp-)[A-Za-z0-9_-]{8,}/g, '[secret]'],
  [/\b(?:sk|pk|rk|mk|mp|ghp|gho|ghs|ghu|ghr|github_pat|glpat|xox[abpresco]|xapp|npm|hf|whsec|shpat|shpss|shpca|dop_v1|doo_v1|pypi|gsk|r8|sbp|sntrys|sntryu|lin_api|sq0atp|sq0csp|pplx|tvly)[-_][A-Za-z0-9_-]{12,}/g, '[secret]'],
  [/\bhv[sbr]\.[A-Za-z0-9_-]{20,}/g, '[secret]'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[secret]'],
  [/\b(?:IQoJb3JpZ2lu|FwoGZXIvYXdz)[A-Za-z0-9+/=]{40,}/g, '[secret]'],
  [/\bAIza[\w-]{30,}/g, '[secret]'],
  [/\bSG\.[\w-]{16,}\.[\w-]{16,}/g, '[secret]'],
  [/((?:^|\s)(?:-u|--user|--proxy-user)[ =]?["']?[^\s:"']+:)[^\s"']+/g, '$1[secret]'],
  [/(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^|;&\n]*?\s-p)[^\s"']+/g, '$1[secret]'],
  [/(\b(?:docker\s+login|sshpass)\b[^|;&\n]*?\s-p(?:=|\s+)?)[^\s"']+/g, '$1[secret]'],
  [/(\bredis-cli\b[^|;&\n]*?\s-a\s+)\S+/g, '$1[secret]'],
  [/\b(?:\d{4}[ -]){3}\d{4}\b/g, '[number]'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[secret]'],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [secret]'],
  [/(:\/\/[^\s:/@]*:)[^\s@/]+@/g, '$1[secret]@'],
  [/([?&](?:api[-_]?key|key|token|access[-_]?token|auth[-_]?token|secret|sig|signature|client[-_]?secret|x-amz-signature|x-amz-security-token|x-amz-credential)=)([^&\s"'#]+)/gi, '$1[secret]'],
  [/((?:pass(?:word|wd)?|secret|token|(?:api|access|account|private|signing|encryption|master|hmac|ssh|service|anon|client|license|session|webhook|app)[-_]?key|credential|auth)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;&|]+)/gi, '$1[secret]'],
  [/(--(?:pass(?:word|wd)?|token|secret|api-key|auth(?:-token)?|access-token|refresh-token|private-key|client-secret|secret-key)\s+)("[^"]*"|'[^']*'|\S+)/gi, '$1[secret]'],
  // A long run of mixed letters and digits is more likely a key than a word.
  [/(?<![\w/.-])(?=[\w+=-]*[a-z])(?=[\w+=-]*[A-Z])(?=[\w+=-]*\d)[\w+=-]{32,}(?![\w/.])/g, '[secret]'],
  [/(?<!\w)(?!git@(?:github\.com|gitlab\.com|bitbucket\.org)(?![\w.-]))[\w.+-]+@[\w-]+\.[\w.-]*\w/gi, '[email]'],
]

export function scrub(text, max = 1000) {
  let s = String(text ?? '')
  for (const [re, to] of RULES) s = s.replace(re, to)
  return s.replaceAll(os.homedir(), '~').replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+/g, '~').replace(/\/(Users|home)\/[^/\s"']+/g, '~').slice(0, max)
}
