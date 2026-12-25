import os from 'node:os'

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[secret]'],
  [/\b(sk|pk|rk|mk|mp|ghp|gho|ghs|github_pat|glpat|xox[abpr]|npm|hf)[-_][A-Za-z0-9_-]{12,}/g, '[secret]'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[secret]'],
  [/\bAIza[\w-]{30,}/g, '[secret]'],
  [/\bSG\.[\w-]{16,}\.[\w-]{16,}/g, '[secret]'],
  [/((?:^|\s)(?:-u|--user|--proxy-user)[ =]?["']?[^\s:"']+:)[^\s"']+/g, '$1[secret]'],
  [/(\b(?:mysql|mysqldump|mysqladmin|mariadb|sshpass)\b[^|;&\n]*?\s-p)[^\s"']+/g, '$1[secret]'],
  [/(\bredis-cli\b[^|;&\n]*?\s-a\s+)\S+/g, '$1[secret]'],
  [/\b(?:\d{4}[ -]){3}\d{4}\b/g, '[number]'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[secret]'],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [secret]'],
  [/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1[secret]@'],
  [/((?:pass(?:word|wd)?|secret|token|api[-_]?key|access[-_]?key|account[-_]?key|private[-_]?key|credential|auth)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;&|]+)/gi, '$1[secret]'],
  [/(--(?:password|token|secret|api-key)\s+)(\S+)/gi, '$1[secret]'],
  // A long run of mixed letters and digits is more likely a key than a word.
  [/(?<![\w/.-])(?=[\w+=-]*[a-z])(?=[\w+=-]*[A-Z])(?=[\w+=-]*\d)[\w+=-]{32,}(?![\w/.])/g, '[secret]'],
  [/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, '[email]'],
]

export function scrub(text, max = 1000) {
  let s = String(text ?? '')
  for (const [re, to] of RULES) s = s.replace(re, to)
  return s.replaceAll(os.homedir(), '~').replace(/\/(Users|home)\/[^/\s"']+/g, '~').slice(0, max)
}
