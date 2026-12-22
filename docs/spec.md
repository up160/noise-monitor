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

This phase is the analysis core only. It works on recorded or synthetic readings.

- **R1 Readings.** Load per-second readings from UTF-8 CSV (a leading byte-order mark is
  ignored) with columns `timestamp` (ISO 8601 with
  offset; the offset may change between rows, as at a clock change, and the data's offsets
  are authoritative), `dba` (A-weighted level), `band63` and `band125` (63 Hz and 125 Hz octave-band
  levels, dB). Reject malformed rows with a precise error, and never silently drop data. A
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

## Acceptance Criteria

Defined on each GitHub issue. The issue is authoritative.

## Out of Scope

- Microphone capture, a background service and calibration files (a later epic).
- Weather data, event-calendar matching, trends across weeks, real-time alerts.
- Any network access or hosted service.

## Edge Cases / Failure Behaviour

- Gaps in the readings (the recording machine asleep) are reported as gaps, never filled in.
- Readings out of order or duplicated are an error, not something to repair silently.
- A window with too few readings is marked incomplete rather than given a misleading value.
- A readings file with a header but no rows is refused, not reported as a night with no music.
- A recording that crosses a clock change is analysed in real time: the repeated autumn hour
  gets its own windows, told apart by offset, and the skipped spring hour leaves no gap.

## Data / Privacy / Security

Numbers only: levels and band energies. No audio, so no recorded speech. Everything stays
on the local machine. The repository contains no location or personal details. Real readings
and reports stay out of version control (`recordings/` and `reports/` are ignored).

## Architecture Summary

Plain JavaScript ES modules on Node 22 or later, with no dependencies. `node --test` is the
test runner. Pure functions in `src/`, with fixtures in `test/fixtures/`.

## Deployment / Observability

`deploy: none`. The analysis runs locally and an issue is done once merged with green checks.

## Risks / Unknowns

- Detection thresholds need tuning on real data once capture exists.
- A mic indoors measures what reaches it, not the level at the property boundary.

## Decision History

- The analysis core is built first on synthetic readings, before any calibrated microphone
  is available. A computer's built-in mic can supply relative readings later.
