const HEADER = "timestamp,dba,band63,band125";
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;

function fail(line, reason) {
  throw new Error(`Line ${line}: ${reason}`);
}

function parseTimestamp(timestamp, line) {
  const match = TIMESTAMP.exec(timestamp);
  if (!match) fail(line, "timestamp must be ISO 8601 with an explicit offset");
  const [, year, month, day, hour, minute, second, fraction, offset, sign, oh, om] = match;
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (m < 1 || m > 12 || d < 1 || d > days[m - 1]) {
    fail(line, "invalid calendar date");
  }
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) {
    fail(line, "invalid time");
  }
  if (offset !== "Z" && (Number(oh) > 23 || Number(om) > 59)) {
    fail(line, "invalid offset");
  }
  const offsetMinutes =
    offset === "Z" ? 0 : (sign === "-" ? -1 : 1) * (Number(oh) * 60 + Number(om));
  // setUTCFullYear avoids Date.UTC's special treatment of years 00–99.
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0);
  const epochSeconds = date.getTime() / 1000 + Number(fraction ?? 0) - offsetMinutes * 60;
  return { epochSeconds };
}

/** Load validated CSV readings, preserving timestamp text, row order and gaps. */
export function parseReadings(csvText) {
  // Excel's "CSV UTF-8" export starts with a byte-order mark; it is not part of the header.
  const lines = csvText.replace(/^\uFEFF/, "").split(/\r?\n/);
  // Other Excel encodings decoded as UTF-8 leave NULs (UTF-16) or U+FFFD (invalid bytes).
  const encodingLine = (character) => lines.findIndex((text) => text.includes(character)) + 1;
  if (encodingLine("\u0000")) {
    fail(
      encodingLine("\u0000"),
      'the file is UTF-16 text, not UTF-8; save it from Excel as "CSV UTF-8"',
    );
  }
  if (encodingLine("\uFFFD")) {
    fail(
      encodingLine("\uFFFD"),
      'the file is not UTF-8 text (Excel\'s plain "CSV" may use another encoding); save it as "CSV UTF-8"',
    );
  }
  if (lines[0] !== HEADER) fail(1, `header must be exactly ${HEADER}`);
  // A final newline terminates the last row; other empty rows are malformed.
  if (lines.at(-1) === "") lines.pop();
  const readings = [];
  for (let index = 1; index < lines.length; index += 1) {
    const line = index + 1;
    const fields = lines[index].split(",");
    if (fields.length !== 4) fail(line, "expected four CSV fields");
    const [timestamp, ...levels] = fields;
    // The offset may change between rows (a clock change); epochSeconds keeps the order honest.
    const { epochSeconds } = parseTimestamp(timestamp, line);
    const values = levels.map((value, i) => {
      if (!NUMBER.test(value) || !Number.isFinite(Number(value))) {
        fail(line, `${["dba", "band63", "band125"][i]} must be a finite number`);
      }
      return Number(value);
    });
    const previous = readings.at(-1);
    if (previous && epochSeconds <= previous.epochSeconds) {
      fail(
        line,
        epochSeconds === previous.epochSeconds ? "duplicate timestamp" : "out-of-order timestamp",
      );
    }
    const [dba, band63, band125] = values;
    readings.push({ timestamp, epochSeconds, dba, band63, band125 });
  }
  return readings;
}

/**
 * Read a readings file that a crash or power cut may have cut short: { readings, cut }. A last
 * row with no line break after it is left out (cut "row"), because a number that lost its last
 * digits looks like any other. A file that is empty ("empty") or stops within its header
 * ("header") or right after it ("rows") holds no readings. `cut` is null for a file that ends properly. Anything else wrong
 * throws, as in parseReadings.
 */
export function readFile(csvText) {
  const text = csvText.replace(/^\uFEFF/, "");
  if (text === "") return { readings: [], cut: "empty" };
  if (text.endsWith("\n")) return { readings: parseReadings(text), cut: null };
  if (text.replace(/\r$/, "") === HEADER) return { readings: [], cut: "rows" };
  if (HEADER.startsWith(text)) return { readings: [], cut: "header" };
  // With no line break at all this is not a cut row but a wrong header, which parseReadings refuses.
  const end = text.lastIndexOf("\n") + 1;
  return end
    ? { readings: parseReadings(text.slice(0, end)), cut: "row" }
    : { readings: parseReadings(text), cut: null };
}

/**
 * List gaps between consecutive readings from parseReadings, counted in missing seconds. Given
 * the files a night was joined from ({ name, readings }), each gap also names the file of the
 * reading before it and of the reading after it.
 */
export function readingGaps(readings, files) {
  const fileAt = (epochSeconds) =>
    files.find(
      ({ readings: own }) =>
        own.length &&
        epochSeconds >= own[0].epochSeconds &&
        epochSeconds <= own.at(-1).epochSeconds,
    )?.name;
  const gaps = [];
  for (let index = 1; index < readings.length; index += 1) {
    const before = readings[index - 1];
    const after = readings[index];
    // Readings 61 s apart have 60 missing seconds, as in session detection.
    const missingSeconds = Math.round(after.epochSeconds - before.epochSeconds) - 1;
    if (missingSeconds > 0) {
      const gap = { before: before.timestamp, after: after.timestamp, missingSeconds };
      if (files)
        Object.assign(gap, {
          beforeFile: fileAt(before.epochSeconds),
          afterFile: fileAt(after.epochSeconds),
        });
      gaps.push(gap);
    }
  }
  return gaps;
}

/** A recording gap this long (missing seconds) is taken to be a break between nights. */
export const NIGHT_BREAK_SECONDS = 4 * 3600;

/** The gaps from readingGaps long enough to mean the readings span more than one night. */
export function nightBreaks(gaps) {
  return gaps.filter((gap) => gap.missingSeconds >= NIGHT_BREAK_SECONDS);
}

/**
 * Join the readings of one recording split across several files into time order. Files are
 * ordered by their first reading, so they may be given in any order; files that overlap in
 * time are an error naming both, never merged. Files without readings add nothing.
 */
export function mergeReadings(files) {
  const ordered = files
    .filter((file) => file.readings.length)
    .sort((a, b) => a.readings[0].epochSeconds - b.readings[0].epochSeconds);
  for (let index = 1; index < ordered.length; index += 1) {
    const before = ordered[index - 1];
    const after = ordered[index];
    if (after.readings[0].epochSeconds <= before.readings.at(-1).epochSeconds) {
      throw new Error(
        `${after.name} overlaps ${before.name}: its first reading ${after.readings[0].timestamp} ` +
          `is not after ${before.name}'s last reading ${before.readings.at(-1).timestamp}`,
      );
    }
  }
  return ordered.flatMap((file) => file.readings);
}
