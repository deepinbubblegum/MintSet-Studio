/** The ids of the blocks that a task was started for, or none when it is for all of them */
export function parseTaskChunkIds(note) {
  if (!note) return [];
  try {
    const parsed = typeof note === 'string' ? JSON.parse(note) : note;
    if (!Array.isArray(parsed?.chunkIds)) return [];
    return [...new Set(parsed.chunkIds.map(id => String(id)).filter(Boolean))];
  } catch {
    return [];
  }
}
