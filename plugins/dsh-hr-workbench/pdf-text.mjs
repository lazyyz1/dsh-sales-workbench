/** Run PDF text extraction with cancellation owned by the plugin request. */
import { Worker } from 'node:worker_threads'

/** Return text lines by page without launching a service or rendering the PDF. */
export async function readPdfText(bytes, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(18_000)])
  deadline.throwIfAborted()
  const worker = new Worker(new URL('./pdf-text-worker.mjs', import.meta.url), {
    workerData: Uint8Array.from(bytes), stdout: true, stderr: true, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
  })
  worker.stdout?.resume()
  worker.stderr?.resume()
  let abort
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(deadline.reason)
      deadline.addEventListener('abort', abort, { once: true })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('PDF text worker ended before returning data')))
      if (deadline.aborted) abort()
    })
  } finally {
    if (abort) deadline.removeEventListener('abort', abort)
    await worker.terminate()
  }
}
