# ADR-0001: Capture architecture

## Status

Accepted, 2026-12-22. The owner's decision is recorded on
[#62](https://github.com/up160/noise-monitor/issues/62).

## Context

The analysis core (R1–R4) turns per-second readings into reports, but nothing produces real
readings yet. Producing them means getting audio from the Mac's microphone and turning it into
levels, under these constraints:

- No third-party dependencies, and nothing leaves the machine.
- No audio sample is ever written to disk or leaves the process that measures it.
- The level calculations must be testable on Linux with made-up signals, because CI has no Mac.
- Node has no built-in way to read a microphone, so some macOS-specific code is unavoidable.

## Decision

Capture is split into two processes joined by a local pipe.

- **A small Swift helper in this repository (`capture/`) carries the audio.** It reads the input
  device with Apple's AVAudioEngine and writes the raw samples, as floating-point PCM, to its
  standard output. It computes no levels and writes no files.
- **The recorder, in Node, measures it.** It reads the samples from the pipe, computes each
  second's levels in plain JavaScript under `src/`, and writes the readings as CSV. It is the
  process that measures, so samples stop there: they are held in memory only until their second
  has been measured, then dropped.

The helper is built with `swiftc` from Apple's Xcode Command Line Tools, which are an accepted
tool for this project. They are needed on the Mac only, not for `npm test` or the reports.

## Consequences

- Every number comes from pure JavaScript that the tests cover on any machine.
- The untested part stays small: it only moves samples.
- The repository gains its first source that is not JavaScript. CI cannot build or run it, so
  each change to it needs a manual check on a Mac.
- Raw samples cross a pipe between two local processes. They are never written to a file.

### Still open

This decision does not settle these. Each is tracked in a child issue of #62.

- **What the stream contains** (#78): samples only, or samples in blocks with a header.
  *Recommendation:* samples only, so there is no format for the two sides to keep in step.
- **How the recorder learns the sample rate** (#78): stated on both command lines, or sent by the
  helper. A wrong rate makes every level wrong. *Recommendation:* state it on both sides, and have
  the recorder refuse audio that does not arrive at that rate.
- **Where each sample's time comes from** (#78): when it arrives, or a capture time sent by the
  helper, which is more exact. *Recommendation:* when it arrives, with a gap left for audio that
  stopped or went missing.
- **Microphone permission** (#79). Whether macOS lets the helper record when it is started from a
  terminal, and when it is started in the background, or whether it needs an app bundle. Only a
  trial on the Mac can show this. The result will be added here.
- **What starts the helper and the recorder** (#80), and restarts them if one stops. It depends on the
  permission result and on two owner decisions: the nightly hours, and whether recording
  starts at login or by hand.
- **Where a calibration offset is applied** (#81), and how the report learns that readings are
  calibrated and which device they came from.

## Alternatives considered

- **`ffmpeg` piping audio to Node.** It would leave the level calculations just as testable, but
  adds a third-party dependency. It remains the fallback if the helper cannot get microphone
  permission and an app bundle is unwanted.
- **A Swift helper that computes the levels and writes the CSV itself.** No samples would cross a
  pipe, but the calculations could not be tested on Linux.
- **A separate recording device or app that exports CSV.** No capture code at all, but another
  thing to buy or trust. It stays possible at any time, because R1 already reads CSV.
