/** The tags of a conversation. Older rows have words with spaces between them instead of a JSON list */
export function readConversationTags(text) {
  if (!text) return [];
  try {
    const tags = JSON.parse(text);
    if (Array.isArray(tags)) return tags;
  } catch {
    // An older row
  }
  return text.split(/\s+/).filter(Boolean);
}
