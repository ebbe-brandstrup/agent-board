/**
 * @param {string} text
 * @returns {Record<string, unknown> | undefined} the JSON object the text is, and undefined for text
 *   that is not JSON or is JSON of another kind
 */
export function jsonObjectOrUndefined(text) {
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
