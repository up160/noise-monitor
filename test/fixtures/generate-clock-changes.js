import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Two UK nights that cross a clock change, written as a recorder would: each timestamp in the
// offset in force at that second. An optional directory lets tests reproduce them.
const directory = process.argv[2] ?? fileURLToPath(new URL(".", import.meta.url));
const pad = (number) => String(number).padStart(2, "0");

function night(file, { start, seconds, change, before, after, music }) {
  const rows = ["timestamp,dba,band63,band125"];
  for (let second = 0; second < seconds; second += 1) {
    const utc = start + second * 1000;
    const hours = utc >= change ? after : before;
    const sign = hours < 0 ? "-" : "+";
    const offset = `${sign}${pad(Math.abs(hours))}:00`;
    const timestamp = new Date(utc + hours * 3600_000).toISOString().replace(".000Z", offset);
    const playing = utc >= music[0] && utc < music[1];
    // The same slow deterministic variation as the evening fixture.
    const variation = Math.sin(second / 53) * 0.8 + Math.sin(second / 211) * 0.4;
    const levels = playing ? [55, 64, 61] : [35, 43, 40];
    rows.push(`${timestamp},${levels.map((level) => (level + variation).toFixed(2)).join(",")}`);
  }
  writeFileSync(join(directory, file), `${rows.join("\n")}\n`);
}

// Spring: 00:59:59+00:00 is followed by 02:00:00+01:00. Music 00:40+00:00 to 02:20+01:00.
night("spring-forward.csv", {
  start: Date.parse("2026-03-29T00:00:00Z"),
  seconds: 2 * 3600,
  change: Date.parse("2026-03-29T01:00:00Z"),
  before: 0,
  after: 1,
  music: [Date.parse("2026-03-29T00:40:00Z"), Date.parse("2026-03-29T01:20:00Z")],
});

// Autumn: 01:59:59+01:00 is followed by 01:00:00+00:00. Music 01:30+01:00 to 01:30+00:00.
night("autumn-back.csv", {
  start: Date.parse("2026-10-24T23:30:00Z"),
  seconds: 2.5 * 3600,
  change: Date.parse("2026-10-25T01:00:00Z"),
  before: 1,
  after: 0,
  music: [Date.parse("2026-10-25T00:30:00Z"), Date.parse("2026-10-25T01:30:00Z")],
});
