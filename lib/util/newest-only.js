/**
 * For a list that is loaded again while an older request can still be on its way.
 * @param {() => Promise<any>} load
 * @param {(answer: any) => void} use gets an answer only when no newer call was made meanwhile
 * @returns {() => Promise<void>}
 */
export function newestOnly(load, use) {
  let newest = 0;
  return async () => {
    const call = ++newest;
    const answer = await load();
    if (call === newest) use(answer);
  };
}
