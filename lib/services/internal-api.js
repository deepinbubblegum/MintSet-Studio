import http from 'http';
import axios from 'axios';
import { currentSignal, TaskStoppedError } from '@/lib/services/task-context';

/**
 * Requests that a running task sends to the app itself. withAuth answers them for the person of the task, only
 * for its project and only while it runs. Throws TaskStoppedError once the task has ended.
 * @param {string} taskId
 * @returns {{ get: (path: string) => Promise<any>, post: (path: string, body: object) => Promise<any> }} the JSON
 *   answers to paths such as "/api/projects/..."
 */
export function internalApi(taskId) {
  const request = async (method, path, data) => {
    const { PORT, INTERNAL_AUTH_SECRET } = process.env;
    // Any other port could belong to another program, which must not get the secret
    if (!PORT || !INTERNAL_AUTH_SECRET) throw new Error('The app was not started correctly');
    const signal = currentSignal();
    try {
      const answer = await axios({
        method,
        url: `http://127.0.0.1:${PORT}${path}`,
        data,
        headers: { 'x-internal-secret': INTERNAL_AUTH_SECRET, 'x-internal-task': taskId },
        signal,
        maxRedirects: 0,
        // HTTP_PROXY is for other computers, and a new agent does not read it either
        proxy: false,
        httpAgent: new http.Agent()
      });
      return answer.data;
    } catch (error) {
      if (signal?.aborted || error.response?.status === 409) throw new TaskStoppedError();
      // Not the error itself, because it holds the secret
      throw new Error(error.message);
    }
  };
  return { get: path => request('get', path), post: (path, body) => request('post', path, body) };
}
