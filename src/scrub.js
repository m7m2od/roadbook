import os from 'node:os'

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[secret]'],
  [/\b(sk|pk|rk|mk|mp|ghp|gho|ghs|github_pat|glpat|xox[abpr]|npm|hf)[-_][A-Za-z0-9_-]{12,}/g, '[secret]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[secret]'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[secret]'],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [secret]'],
  [/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1[secret]@'],
  [/((?:pass(?:word|wd)?|secret|token|api[-_]?key|access[-_]?key|auth)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;&|]+)/gi, '$1[secret]'],
  [/(--(?:password|token|secret|api-key)\s+)(\S+)/gi, '$1[secret]'],
  [/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, '[email]'],
]

export function scrub(text, max = 1000) {
  let s = String(text ?? '')
  for (const [re, to] of RULES) s = s.replace(re, to)
  return s.replaceAll(os.homedir(), '~').replace(/\/(Users|home)\/[^/\s"']+/g, '~').slice(0, max)
}
