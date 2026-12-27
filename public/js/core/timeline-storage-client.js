// Only small commands/metadata cross the worker boundary. The worker reads
// IndexedDB itself, rather than receiving a cloned multi-gigabyte save graph.
export function timelineStorageTask(action, options = {}, {
  onProgress = () => {},
  onStreamStart = null,
  onStreamChunk = null,
  onStreamEnd = null,
  signal
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('已取消，原存档保留', 'AbortError')); return; }
    const workerScriptUrl = new URL('./timeline-storage-worker.js', import.meta.url);
    let blobWorkerUrl = '';
    const docOrigin = (typeof globalThis.origin === 'string' && globalThis.origin !== 'null' && globalThis.origin)
      || (typeof location !== 'undefined' ? location.origin : '');
    const isCrossOriginWorker = /^https?:$/i.test(workerScriptUrl.protocol)
      && workerScriptUrl.origin !== docOrigin;
    const worker = isCrossOriginWorker
      ? (() => {
          blobWorkerUrl = URL.createObjectURL(new Blob([`import ${JSON.stringify(workerScriptUrl.href)};`], { type: 'text/javascript' }));
          return new Worker(blobWorkerUrl, { type: 'module' });
        })()
      : new Worker(workerScriptUrl, { type: 'module' });
    let settled = false;
    let streamQueue = Promise.resolve();
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      if (blobWorkerUrl) {
        try { URL.revokeObjectURL(blobWorkerUrl); } catch { /* ignore */ }
      }
      if (error) reject(error); else resolve(value);
    };
    const cancel = () => worker.postMessage({ cancel: true });
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.progress) { onProgress(data.progress); return; }
      if (data.streamStart) {
        streamQueue = streamQueue.then(() => onStreamStart?.(data.streamStart)).catch(err => finish(err));
        return;
      }
      if (data.streamChunk) {
        const bytes = new Uint8Array(data.streamChunk);
        streamQueue = streamQueue.then(() => onStreamChunk?.(bytes)).catch(err => finish(err));
        return;
      }
      if (data.streamEnd) {
        streamQueue = streamQueue.then(() => onStreamEnd?.(data.streamEnd)).catch(err => finish(err));
        return;
      }
      streamQueue.then(() => {
        if (data.error) { const error = new Error(data.error.message); error.name = data.error.name; finish(error); }
        else finish(null, data.result);
      }, finish);
    };
    worker.onerror = event => finish(new Error(event.message || '存档后台任务失败，原档保留'));
    const nextOptions = onStreamChunk ? { ...options, streamExportChunks: true } : options;
    worker.postMessage({ action, options: nextOptions });
  });
}
