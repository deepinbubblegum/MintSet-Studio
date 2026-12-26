/**
 * The task with its model set to the project of the task. The use of the AI is written down for the project that
 * the model names, and what is stored in modelInfo came from a browser. Every way to run a task goes through here.
 * @param {object} task a row
 * @returns {object}
 */
export function inOwnProject(task) {
  try {
    return { ...task, modelInfo: JSON.stringify({ ...JSON.parse(task.modelInfo), projectId: task.projectId }) };
  } catch {
    // The task itself reports that it cannot read its model
    return task;
  }
}
