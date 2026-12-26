const OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Read the offset from a validated reading's timestamp, keeping its text ("Z" or "±hh:mm")
 * and its value in seconds east of UTC, and return a formatter that writes epoch seconds as
 * local ISO 8601 text in that offset.
 */
export function readingsOffset(timestamp) {
  const text = timestamp.match(OFFSET)[0];
  const seconds =
    text === "Z"
      ? 0
      : (text[0] === "-" ? -1 : 1) * (Number(text.slice(1, 3)) * 3600 + Number(text.slice(4)) * 60);
  const format = (epochSeconds) =>
    new Date((epochSeconds + seconds) * 1000).toISOString().replace(/(?:\.000)?Z$/, text);
  return { text, seconds, format };
}

/**
 * The clock across ordered readings. The offset in force at an instant is that of the latest
 * reading at or before it (the first reading's, before the recording starts), so a clock
 * change takes effect at the first reading written in the new offset. Equal offsets written
 * differently ("Z", "+00:00") are one offset, shown as its first reading wrote it.
 */
export function readingsClock(readings) {
  const runs = [];
  for (const reading of readings) {
    const offset = readingsOffset(reading.timestamp);
    if (!runs.length || runs.at(-1).offset.seconds !== offset.seconds) {
      runs.push({ from: reading.epochSeconds, offset, first: reading, last: reading });
    } else {
      runs.at(-1).last = reading;
    }
  }
  const offsetAt = (epochSeconds) => {
    let index = runs.length - 1;
    while (index > 0 && runs[index].from > epochSeconds) index -= 1;
    return runs[index].offset;
  };
  return {
    offsetAt,
    format: (epochSeconds) => offsetAt(epochSeconds).format(epochSeconds),
    changes: runs.slice(1).map((run, index) => ({
      from: runs[index].offset.text,
      to: run.offset.text,
      lastBefore: runs[index].last.timestamp,
      firstAfter: run.first.timestamp,
    })),
  };
}
