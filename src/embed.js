import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { home } from './store.js'

export const MODEL = 'Xenova/all-MiniLM-L6-v2' // shortcut: English only, use a multilingual model if tasks are often in another language
export const SEARCH_MODEL = 'Xenova/bge-small-en-v1.5' // reads long text better; used by `search`, about 130 MB
const ENGINE = '@huggingface/transformers', VERSION = '4.3.2'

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

const loaded = new Map()
/** Loads a local model. Only `roadbook model` may download one, so normal use never opens a connection. */
function pipe(model, dtype, download) {
  if (loaded.has(model) && !download) return loaded.get(model)
  const run = (async () => {
    const { pipeline, env } = await engine(download)
    env.cacheDir = process.env.ROADBOOK_MODELS || path.join(home(), 'models')
    env.allowRemoteModels = download
    return pipeline('feature-extraction', model, { dtype })
  })().catch(e => { if (download) throw e; return null })
  loaded.set(model, run)
  return run
}
export const load = (download = false) => pipe(MODEL, 'q8', download)
export async function embed(text) {
  const run = await load()
  return run ? new Float32Array((await run(String(text).slice(0, 1000), { pooling: 'mean', normalize: true })).data) : null
}

export const loadSearch = (download = false) => pipe(SEARCH_MODEL, 'fp32', download)
/** The model `search` uses, or null if `roadbook model` has not fetched it. */
export async function searchModel() {
  const run = await loadSearch()
  if (!run) return null
  const unit = async texts => {
    const out = []
    for (let i = 0; i < texts.length; i += 16) {
      const t = await run(texts.slice(i, i + 16), { pooling: 'cls', normalize: true }), n = t.dims[1]
      for (let k = 0; k < t.dims[0]; k++) out.push(t.data.slice(k * n, (k + 1) * n))
    }
    return out
  }
  return { query: async q => (await unit(['Represent this sentence for searching relevant passages: ' + q]))[0], passages: unit }
}
