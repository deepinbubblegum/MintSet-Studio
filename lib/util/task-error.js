/** What to tell people when a task could not be created */
export const taskError = (t, error) =>
  error.response?.status === 409
    ? t('tasks.alreadyRunning')
    : `${t('tasks.createFailed')}: ${error.response?.data?.error ?? error.message}`;
