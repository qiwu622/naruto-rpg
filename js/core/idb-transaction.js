const BACKING_STORE_ERROR_RE = /backing store|indexeddb\.open|internal error opening|leveldb/i;

export function isBackingStoreOpenError(error) {
  if (!error) return false;
  if (error.name === 'UnknownError') return true;
  return BACKING_STORE_ERROR_RE.test(String(error.message || error));
}

export function formatIndexedDbOpenError(error) {
  if (!isBackingStoreOpenError(error)) return error;
  return new Error(
    '本地存档数据库打开失败（浏览器底层存储被锁或空间不足）。请先彻底划掉浏览器或 App 进程后重新打开，并确认设备剩余空间充足；若仍无法打开，请在确认已有云端或本地备份后，清除站点数据再重新导入。',
    { cause: error }
  );
}

export async function openIndexedDbWithRetry(openOnce, { delaysMs = [250, 700, 1500] } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await openOnce();
    } catch (error) {
      if (!isBackingStoreOpenError(error)) throw error;
      if (attempt >= delaysMs.length) throw formatIndexedDbOpenError(error);
      const waitMs = Math.max(0, Number(delaysMs[attempt]) || 0);
      attempt += 1;
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }
}

// Retry only transaction creation. Once a transaction exists, its own
// completion/abort handlers decide the result and its writes are never replayed.
export async function withTimelineTransaction(open, forget, stores, mode, run) {
  const db = await open();
  let tx;
  try {
    tx = db.transaction(stores, mode);
  } catch (error) {
    if (error?.name !== 'InvalidStateError') throw error;
    forget(db);
    const reopened = await open();
    try {
      tx = reopened.transaction(stores, mode);
    } catch (reopenError) {
      if (reopenError?.name !== 'InvalidStateError') throw reopenError;
      forget(reopened);
      throw new Error('本地存档数据库连接已关闭，请关闭其他游戏标签页后重新打开。', { cause: reopenError });
    }
  }
  return new Promise((resolve, reject) => run(tx, resolve, reject));
}
