const OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Read the offset from a validated reading's timestamp, keeping its text ("Z" or "±hh:mm")
 * and its value in seconds east of UTC, and return a formatter that writes epoch seconds as
 * local ISO 8601 text in that offset.
 */
export function readingsOffset(timestamp) {
  const text = timestamp.match(OFFSET)[0];
  const seconds = text === "Z" ? 0
    : (text[0] === "-" ? -1 : 1) * (Number(text.slice(1, 3)) * 3600 + Number(text.slice(4)) * 60);
  const format = (epochSeconds) => new Date((epochSeconds + seconds) * 1000)
    .toISOString().replace(/(?:\.000)?Z$/, text);
  return { text, seconds, format };
}
