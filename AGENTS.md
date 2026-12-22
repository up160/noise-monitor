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
- Run `npm test` before opening a pull request. If you touch the fixtures or their generators, also run `npm run fixtures`: it must leave the committed fixtures unchanged. Say what you ran and the result. Never report a check you didn't run.
- Stop and ask the owner about any architecture decision (including how audio is captured), a security concern, a new dependency, spending money, deleting data, or an ambiguous issue. Also ask before changing `.github/`, `.ai/` or these instructions. Record an agreed architecture decision in `docs/adr/`.
- If behaviour changes, update the matching requirement in `docs/spec.md` in the same pull request.

## Rules that matter

- **This repository is public.** Never publish real readings, recordings or reports, or anything that identifies a person, an address or a venue. Real data stays in `recordings/` and `reports/`, which Git ignores. Tests use synthetic readings.
- **Numbers only: never store audio or speech.** Everything stays on the local machine, with no network access or hosted service.
- **Be honest about limits.** Levels are relative unless they come from a calibrated microphone. Never silently drop data; mark uncertain sessions as uncertain.
- Reports and error pages show file names, never folder paths.
- **Never expose secrets or real data:** not in commits, issues, pull requests, comments or logs. All of them are public here. If something leaks, tell the owner at once.

## Review and merge

The reviewer is a separate session that wrote none of the change. It checks each acceptance criterion against its test, and that the change stays inside the issue. Its verdict covers only the commit it reviewed: a new commit needs a new verdict.

Don't push fixes to someone else's branch. Nobody merges their own work: once the review approves the exact commit, the coordinating session merges it.
