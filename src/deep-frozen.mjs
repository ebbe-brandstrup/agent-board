/**
 * @template T
 * @param {T} value plain data: objects, arrays and values that are neither
 * @returns {T} a copy of the value frozen through every object and array it holds; any other value as it is
 */
export function deepFrozen(value) {
  if (value === null || typeof value !== 'object') return value;
  return Object.freeze(Array.isArray(value) ? value.map(deepFrozen) : Object.fromEntries(Object.entries(value).map(([key, field]) => [key, deepFrozen(field)])));
}
