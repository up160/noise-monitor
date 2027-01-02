# Noise monitor

Logs and analyses amplified-music noise from a nearby source. See `docs/spec.md`.

This phase is the **analysis core**: per-second sound-level readings go in, and windowed
levels, detected music sessions and an HTML report come out. A recorder turns audio into those
readings, with a small macOS helper that brings it from the microphone.

```bash
npm test
```

No dependencies, Node 22 or later. To change the code, run `npm ci` once, then `npm run check`: it
runs ESLint, Prettier and the tests. `npx prettier --write .` fixes the formatting.

## Writing a report

```bash
node src/cli.js <readings.csv or folder>... <out.html> [--late-hour H] [--late-end-hour H]
```

Give one readings file, or several when the recorder split a night across files: they are
joined in time order whatever order they are given in, the time between them is reported as
a recording gap, and files that overlap in time are refused. The report lists every source.
A folder stands for every `.csv` file directly inside it (hidden files and sub-folders are
skipped), so `node src/cli.js recordings/2026-10-23 reports/night.html` reports a whole night.

Given a parent folder instead (no `.csv` files of its own, but sub-folders that have some),
each sub-folder is one night and the last argument is a folder, not a file:
`node src/cli.js recordings reports` writes `reports/<night folder name>.html` for every
night. A night that cannot be read is named on stderr and the exit code is 1, but the other
nights are still reported. An `index.html` in the same folder lists every night with a link,
its recording period, music sessions, sessions after 23:00 and loudest LAeq, and marks any night
that could not be reported. A `trends.html` beside it charts music minutes and loudest LAeq night by night, in date order of each night's first reading (with the table
behind each chart). Both tables mark a night "Uncertain" when its totals rest on a session whose start is uncertain or that
may be longer, or when raised levels were not counted; the night's own summary says so too, and its report gives the reason. A night folder called `index` or `trends` is refused (exit 2) because its report would clash with the index.

If a crash or power cut left a file cut short, the night is still reported from the rest. A last row
with no line break after it is left out, and a file that is empty or stops at or within its header holds
no readings. The report says which file and what was left out, and the overview pages mark the night
"File cut short". A CSV from another program needs a line break after its last row, or that row is
left out too.

If the readings contain a gap of four hours or more, the report opens with a warning that they
look like several nights; report each night from its own folder instead.

`--late-hour H` (whole hour, 0 to 23, default 23) sets when a session starts counting as late
night, and `--late-end-hour H` (default 7) when late night ends; the two must differ. The
summary and the index say "after HH:00", or "between HH:00 and HH:00" when the end is not 07:00.
Anywhere on the command line is fine, and `--late-hour=H` also works.

For example, with the synthetic evening in the test fixtures:

```bash
mkdir -p reports
node src/cli.js test/fixtures/evening.csv reports/evening.html
```

The readings file is a UTF-8 CSV (Excel's "CSV UTF-8" export is fine) with the header
`timestamp,dba,band63,band125`, one row per
second, timestamps in ISO 8601 with an explicit offset, which may change at a clock change (see R1 in
`docs/spec.md`). The report
is a single self-contained HTML file: music sessions, recording gaps and 15-minute windows.
It shows only the readings' file name, never their path; the same goes for the overview pages
when a night cannot be read.

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Report written. |
| 1 | The readings could not be read, are malformed, contain no rows or overlap another file, or the report could not be written. The reason (for a malformed row, `Line N: …`, prefixed by the file when there are several) is on stderr and no report is written. |
| 2 | Usage error: fewer than two arguments, or the output would overwrite an input. |

Keep real readings under `recordings/` and write real output under `reports/`: both folders are
git-ignored, so real readings and reports stay out of version control. `npm run fixtures` regenerates `test/fixtures/evening.csv`.

## Recording

On a Mac, build the microphone helper once with Apple's Xcode Command Line Tools, then pipe it
into the recorder (these hours are only an example):

```bash
swiftc -O capture/microphone.swift -o capture/microphone
capture/microphone --rate 48000 | node src/record-cli.js recordings --rate 48000 --from 19:00 --to 08:00
```

macOS asks for microphone permission the first time. If the input runs at another rate, the
helper says which one to give to both. `capture/microphone --list` names the input devices, and
`--device NAME` picks one instead of the default. The helper sends audio only into a pipe, never
to a file, and stops with a message if the device changes or goes quiet for good.

`--from` and `--to` are the nightly hours, in local time, and have no default. They may run past
midnight; giving the same time twice records all day, with a new night starting then. The
recorder runs until stopped (Ctrl-C or a termination signal: exit 0). It exits 1 when the audio
ends or nothing more can be written, and 2 for a usage error.

The stream is mono 32-bit little-endian float samples and nothing else, with times taken from when
they arrive. That is a proposal, still open in `docs/adr/0001-capture-architecture.md`. Audio that
does not arrive at the stated rate is refused, because every level would be wrong.

The recorder (`createRecorder` in `src/recorder.js`) turns audio samples into readings files, one
folder per night with one file per hour, and drops the audio: only levels are ever written.
`node src/cli.js recordings reports` then reports every night.

Existing files are never changed, and only one recorder can use a folder at a time. A second that
was not measured in full is left out, so it shows as a gap in the report. That covers missing
audio (more than 10 ms in the second, which is 1%), the first few seconds after each start, and input with no
signal, as when macOS refuses the microphone. Input that reaches full scale is kept, although its
true level may be higher. Each problem is noted in `recorder.log` in the recordings folder, and shown on stderr.

Levels are relative to the loudest the input can carry, so they are negative.

## Keeping a second copy

Everything is on one disk, so a disk failure or a deleted folder would lose it. To keep dated
copies somewhere else, create `config.json` in the project folder (Git ignores it) and name a folder
that already exists, on another disk if you can (a folder inside that disk, not the disk itself, so
that an unplugged disk is noticed):

```json
{ "backupFolder": "/path/to/second/folder" }
```

Then run this, by hand or from a daily schedule. Until `backupFolder` is set, it copies nothing, says
so and exits 1.

```bash
cd /path/to/project && node src/backup-cli.js
```

Each run copies the `.csv` and `.html` files in `recordings/` and `reports/`, and nothing else, to a
new folder such as `noise-monitor-2026-10-24T08-00-00Z` (the time is UTC). It reads the copy back to
check it, and never changes the originals. Links inside those folders are not followed; a warning
names each one.

It then removes older copies, keeping the newest from each of the latest seven days and four weeks
that have one. With a copy every day, a file you delete can be brought back for a week, or for about
three weeks if it was in the last copy of a week (weeks end on Sunday).

If the second folder is missing or full, or there are no readings, the reason is on stderr and the
exit code is 1. Earlier copies stay. A backup that was cut off leaves `noise-monitor-unfinished`
behind, which stops others for six hours and is then cleared. If an expired copy cannot be deleted, a
warning says why, and what is left of it has a name ending in `-expired`.

To get a copy back, name it and an empty or new folder:

```bash
node src/backup-cli.js restore /path/to/second/folder/noise-monitor-2026-10-24T08-00-00Z restored
```

It never overwrites or deletes anything. If files in the copy are damaged, missing or unexpected, it
names them and restores nothing. Then move `recordings` and `reports` to where you want them.

## How this repo is built

Work is tracked in GitHub issues, and each change is one pull request with a separate review.
`AGENTS.md` holds the rules for coding agents. `.ai/` holds settings for an automated runner,
which is switched off.
