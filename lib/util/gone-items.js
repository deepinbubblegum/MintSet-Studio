import { toast } from 'sonner';

/** What to show, and longer than the usual second, which is too short to read this */
export const goneToast = t => ({ message: t('common.itemsGone'), duration: 6000 });

/**
 * Tells the person that some items no longer exist, when that is why the server refused a request.
 * @param {object} [data] the body of an error answer
 * @param {Function} t
 * @returns {string[]} the ids that are gone; none for any other error, such as lost access to the project
 */
export function reportGoneItems(data, t) {
  const ids = data?.missingIds ?? [];
  const { message, ...options } = goneToast(t);
  if (ids.length > 0) toast.error(message, options);
  return ids;
}

/** Gives a state updater that takes these ids out of a selection */
export const without = ids => {
  const gone = new Set(ids);
  return selected => selected.filter(id => !gone.has(id));
};
