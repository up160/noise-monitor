# Noise monitor — agent instructions

Turns per-second sound-level readings into music sessions and an HTML report. Plain JavaScript on Node 22 or later, with no dependencies. GitHub issues are the source of truth for what to build.

## What to read

Read the issue and its pull request first, then only what matches the work.

| Working on | Read |
| --- | --- |
| Reading files, detecting music or the report | The matching requirement (R1, R2 and so on) in [docs/spec.md](docs/spec.md) |
| The command line or its options | [README.md](README.md#writing-a-report) |
| Architecture | The decisions in `docs/adr/` that the issue names |

## Working rules

- One issue, one branch, one pull request. The pull request body starts `Closes #N`. Anything outside the issue becomes a new issue.
- Each acceptance criterion gets a test, written first where that is practical.
- Run `npm test` before opening a pull request, and say what you ran and the result. Never report a check you didn't run.
- Ask the owner before any architecture decision, including how audio is captured. Also ask before adding a dependency, or when the issue is ambiguous.
- If behaviour changes, update the matching requirement in `docs/spec.md` in the same pull request.

## Rules that matter

- **This repository is public.** Never commit real readings, recordings or reports, or anything that identifies a person, an address or a venue. Real data stays in `recordings/` and `reports/`, which Git ignores. Tests use synthetic readings.
- **Be honest about limits.** Levels are relative unless they come from a calibrated microphone. Never silently drop data; mark uncertain sessions as uncertain.
- Reports and error pages show file names, never folder paths.
- Never commit secrets.

## Review and merge

The reviewer is a separate session that wrote none of the change. It checks each acceptance criterion against its test, and that the change stays inside the issue. Its verdict covers only the commit it reviewed: a new commit needs a new verdict.

Don't push fixes to someone else's branch. Nobody merges their own work: after the review, the coordinating session merges.
