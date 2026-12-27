function createSerialQueue() {
  let tail = Promise.resolve();
  return (work) => {
    const task = tail.catch(() => {}).then(work);
    tail = task.catch(() => {});
    return task;
  };
}

async function persistMutation({ snapshot, mutate, persist, restore, failureMessage }) {
  const previous = await snapshot();
  try {
    const result = await mutate();
    if (!(await persist())) throw new Error(failureMessage || 'Не удалось сохранить состояние шифрования');
    return result;
  } catch (error) {
    try {
      await restore(previous);
    } catch (restoreError) {
      const failure = new Error(`${failureMessage || 'Не удалось сохранить состояние шифрования'}; откат состояния тоже не удался: ${restoreError.message}`, { cause: error });
      failure.rollbackError = restoreError;
      throw failure;
    }
    throw error;
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { createSerialQueue, persistMutation };
