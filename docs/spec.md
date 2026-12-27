# Project Specification

## Problem

Amplified music from a nearby venue can be heard at home, but there's no record of how loud
it is, when it happens or how often. Without data, it's anecdote: both for knowing whether
it's getting worse and for any complaint made later through the proper channels.

## Users

The owner, reading reports on a computer or phone. Later, possibly a third party receiving an
exported report as supporting evidence.

## Goals

- Turn per-second sound-level readings into a clear account of when music played, how loud
  it was and for how long.
- Produce evidence that's honest about its limits: relative levels from an uncalibrated mic
  until a calibrated one is fitted.

## Requirements

R1–R4 are the analysis core, which works on recorded or synthetic readings. R5–R7 produce real
readings on a Mac.

- **R1 Readings.** Load per-second readings from UTF-8 CSV (a leading byte-order mark is
  ignored) with columns `timestamp` (ISO 8601 with
  offset; the offset may change between rows, as at a clock change, and the data's offsets
  are authoritative), `dba` (A-weighted level), `band63` and `band125` (63 Hz and 125 Hz octave-band
  levels, dB). Reject malformed rows with a precise error, and never silently drop data. The one
  exception is a file cut short, as by a crash or power cut: a last row with no line break after it
  is left out, even if it looks whole, because a number that lost its last digits looks like any
  other; and a file that is empty or stops at or within its header holds no readings. The report names
  each such file and what was left out, and `index.html` and `trends.html` mark the night. A
  night split across several files, listed or given as a folder of CSV files, is joined in
  time order; files that overlap in time are an error. A parent folder of night folders gives
  one report per night folder, plus an `index.html` linking and summarising them and a `trends.html` comparing them night by night.
- **R2 Windowed levels.** For fixed 15-minute windows (consecutive blocks of real time, so a
  repeated or skipped clock hour neither overlaps nor loses seconds), compute `LAeq` (energy average),
  `LAmax` (maximum) and `LA90` (the level exceeded 90% of the time; the background floor).
- **R3 Music sessions.** Detect music sessions with deterministic rules: level above the
  background floor (the background before the music or, where there is none, the background
  after it, as when music is already playing when recording starts or resumes after a long
  gap) plus sustained low-frequency energy, held long enough to count, with
  short gaps bridged. The background from before a session is kept for ten minutes after it
  ends, and the lower of it and the recent background is used, so music that resumes after a
  recording gap or a short pause is not mistaken for background. Where music has no background
  before it (it is playing at the first reading, or at the first after a gap of more than ten
  minutes, give or take up to 30 seconds of other sound with no quiet in it, or carries on from such music after a break too short to show the background), the
  session found against the background after it replaces any louder parts found inside it. A
  session with quiet before it keeps the result found against that quiet. A session with no
  background before it may include background that was already playing, so its start is marked
  uncertain, with the later start (if any) found by judging it only against earlier readings.
  Each session has a start, end, duration, LAeq and LAmax.
- **R4 Report.** Write a self-contained HTML report that opens with a summary (the recording period from first to last reading, time recorded,
  time missing across gaps, the number and total length of music sessions, how many run after
  23:00, and the loudest session by LAeq), then lists the sessions, flagging any
  session running after 23:00 local time (or the hours given by the CLI's `--late-hour` and `--late-end-hour`), and listing every recording gap (consecutive
  readings more than a second apart) with its length and, for a night joined from several
  files, the file or files it falls in or between. It must state that levels are relative unless the
  readings come from a calibrated microphone, and state any clock change with the readings
  either side of it, and warn when a gap of four hours or more suggests the readings span
  more than one night. It must also explain each uncertain start beside its session, give the longer times for a session that may
  be only the loudest part of music that began after other sound but no quiet, say that
  music throughout a recording would not be detected when no session was found, and list any
  stretch after a long gap that stays raised with too little quiet to judge it against. The summary, and the
  tables on `index.html` and `trends.html`, mark a night whose totals rest on any of these uncertain sessions or stretches. Every time is shown in the offset in force at that moment, and "after
  23:00" is judged in that local time.
- **R5 Capture.** Read the default input device, or a named one, and turn its samples into one
  reading per second: `dba` (A-weighted LAeq over the second), and the `band63` and `band125`
  octave-band levels. Readings use R1's header, UTF-8, and local ISO 8601 timestamps with offset.
  Never write a reading for a second that was not measured: when the machine sleeps, the device
  disappears or capture stalls, the file simply has a gap, which R4 reports. Clipped input, and
  silent or zeroed input (such as when microphone permission is denied), is detected and reported,
  never written as real quiet. It is reported in a log beside the recordings, because the readings
  format has no place for it. No audio sample is ever written to disk or leaves the process that
  measures it.
- **R6 Recorder.** Run unattended over a configured nightly window. Write into
  `recordings/<YYYY-MM-DD>/`, named for the date the night starts, in files that roll over hourly
  and are flushed at least every minute, so a crash loses at most a minute. Never overwrite an
  existing file, and never let files overlap in time, so R1 can join them.
- **R7 Calibration.** An optional file gives a level offset in dB for each input device. With one,
  the report can say the levels are calibrated; without one, it keeps saying they are relative.
- **R8 Second copy.** Once a second folder is named in `config.json`, a command copies the readings
  and reports, and no other kind of file, to a new dated folder there. A copy gets its dated name
  only after it is checked. Then all but the newest copy from each of the latest seven days and four
  weeks are removed, and any that an earlier run could not finish removing are tried again. One that
  `recordings` or `reports`, or a link inside them, leads into is kept. Originals are never changed.
  A restore command puts a copy into an empty folder. It never overwrites or deletes, and refuses a
  copy that does not match its list of checksums.

## Acceptance Criteria

Defined on each GitHub issue. The issue is authoritative.

## Out of Scope

- Storing or keeping any audio, and recording on anything other than macOS.
- Weather data, event-calendar matching, trends across weeks, real-time alerts.
- Any network access or hosted service.

## Edge Cases / Failure Behaviour

- Gaps in the readings (the recording machine asleep) are reported as gaps, never filled in.
- Readings out of order or duplicated are an error, not something to repair silently.
- A window with too few readings is marked incomplete rather than given a misleading value.
- A night with no whole reading in any file is refused, not reported as a night with no music.
- A recording that crosses a clock change is analysed in real time: the repeated autumn hour
  gets its own windows, told apart by offset, and the skipped spring hour leaves no gap.

## Data / Privacy / Security

Numbers only: levels and band energies. Audio is measured in memory and never stored, so there
is no recorded speech. Everything stays on the local machine, except copies the owner sends to a second
folder (R8). The repository contains no location or personal details. Real readings
and reports stay out of version control (`recordings/` and `reports/` are ignored).

## Architecture Summary

Plain JavaScript ES modules on Node 22 or later, with no dependencies. `node --test` is the
test runner, and ESLint and Prettier check the code in development. Pure functions in `src/`, with fixtures in `test/fixtures/`.

Capture ([ADR-0001](adr/0001-capture-architecture.md)): a small Swift helper in `capture/` carries
raw samples from the microphone through a local pipe to the recorder in `src/`, which computes the
levels. Only the helper needs a Mac, with Apple's Xcode Command Line Tools to build it.

## Deployment / Observability

`deploy: none`. The analysis runs locally and an issue is done once merged with green checks.

## Risks / Unknowns

- Detection thresholds need tuning on real data once capture exists.
- macOS may refuse the microphone to a helper started in the background, or give it silence. A
  trial on the Mac has to show what works.
- Nothing is recorded while the Mac sleeps.
- Built-in microphones may adjust their own gain or suppress noise, which distorts levels.
- The nightly hours, and whether recording starts at login or by hand, are not decided.
- A mic indoors measures what reaches it, not the level at the property boundary.

## Decision History

- The analysis core is built first on synthetic readings, before any calibrated microphone
  is available. A computer's built-in mic can supply relative readings later.
- A small Swift helper carries audio from the microphone to the recorder, and the recorder
  computes the levels ([ADR-0001](adr/0001-capture-architecture.md)).
