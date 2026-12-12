/**
 * @param {string} name the gate's name, as `quick` or `full`
 * @param {number} ms the gate's wall time in milliseconds
 * @returns {string} the gate's wall time line, its seconds rounded to the hundredth
 */
export function wallTimeLine(name, ms) {
  return `${name} gate wall time: ${(Math.round(ms / 10) / 100).toFixed(2)} s`;
}
