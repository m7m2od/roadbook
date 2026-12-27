import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { home } from './store.js'

export const MODEL = 'Xenova/all-MiniLM-L6-v2' // shortcut: English only, use a multilingual model if tasks are often in another language
const ENGINE = '@huggingface/transformers', VERSION = '4.3.2'
let loading

/** The engine is about 480 MB, so it is not part of the package. `roadbook model` puts it next to the data. */
async function engine(download) {
  try { return await import(ENGINE) } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e }
  const dir = path.join(home(), 'engine'), find = () => createRequire(path.join(dir, 'package.json')).resolve(ENGINE)
  if (download) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}')
    execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', `${ENGINE}@${VERSION}`], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' })
  }
  return import(pathToFileURL(find()))
}

/** Loads the local model. Only `roadbook model` may download it, so normal use never opens a connection. */
export function load(download = false) {
  if (loading && !download) return loading
  return (loading = (async () => {
    const { pipeline, env } = await engine(download)
    env.cacheDir = process.env.ROADBOOK_MODELS || path.join(home(), 'models')
    env.allowRemoteModels = download
    return pipeline('feature-extraction', MODEL, { dtype: 'q8' })
  })().catch(e => { if (download) throw e; return null }))
}
export async function embed(text) {
  const run = await load()
  return run ? new Float32Array((await run(String(text).slice(0, 1000), { pooling: 'mean', normalize: true })).data) : null
}
