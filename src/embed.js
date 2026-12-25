import path from 'node:path'
import { home } from './store.js'

export const MODEL = 'Xenova/all-MiniLM-L6-v2' // shortcut: English only, use a multilingual model if tasks are often in Arabic
let loading

/** Loads the local model. Only `sikka model` may download it, so normal use never opens a connection. */
export function load(download = false) {
  if (loading && !download) return loading
  return (loading = (async () => {
    const { pipeline, env } = await import('@huggingface/transformers')
    env.cacheDir = process.env.SIKKA_MODELS || path.join(home(), 'models')
    env.allowRemoteModels = download
    return pipeline('feature-extraction', MODEL, { dtype: 'q8' })
  })().catch(e => { if (download) throw e; return null }))
}
export async function embed(text) {
  const run = await load()
  return run ? new Float32Array((await run(String(text).slice(0, 1000), { pooling: 'mean', normalize: true })).data) : null
}
