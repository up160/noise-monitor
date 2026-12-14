/** Round a level to the 0.1 dB the report shows. */
export const roundLevel = (value) => Math.round(value * 10) / 10;

/**
 * Energy average (equivalent continuous level) of dB values, unrounded. Levels are summed in
 * the order given, relative to their maximum so the sum stays finite for large dB values.
 */
export function energyAverage(levels) {
  const maximum = levels.reduce((max, level) => Math.max(max, level), -Infinity);
  const energy = levels.reduce((sum, level) => sum + 10 ** ((level - maximum) / 10), 0);
  return maximum + 10 * Math.log10(energy / levels.length);
}
