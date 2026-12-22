/**
 * Noise monitor: analysis core.
 *
 * Turns per-second sound-level readings into windowed levels, detected music sessions and a
 * report. The recorder (record-cli.js) produces the readings from audio piped into it. Plain
 * JavaScript with no dependencies, so `npm test` needs no install step.
 */
export const projectName = "noise-monitor";
