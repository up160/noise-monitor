# Changelog

All notable changes to this project are recorded here. Releases follow
Semantic Versioning.

## [Unreleased]

- A small macOS helper carries microphone audio to the recorder, with a command to run it (#78).
- A recorder turns audio samples into hourly readings files, one folder per night (#77).
- A readings file cut short by a crash or power cut no longer stops the night from being reported; the report says what was left out (#87).
- Audio lost across the boundary between two seconds counts against each for its own part (#89).
- Levels can be computed from audio samples, ready for the recorder (#76).
- A command keeps dated copies of recordings and reports in a second folder, and another restores one (#92).
- Nights with uncertain music totals are marked in their summary, the index and the trends table (#72).
- Music that resumes after a recording gap or short pause is no longer missed (#65).
- The report explains uncertain session starts and raised levels it could not judge (#66).
- Music playing when recording starts is reported whole, not cut to its loudest part (#66).

- `--late-end-hour` sets the end of late night in the CLI (#60).

- Trend charts use a date axis from each night's first reading (#58).

- Parent-folder runs also write a night-by-night trends page (#54).

- `--late-hour` sets the start of late night in the CLI (#52).
- A night folder called `index` is refused rather than overwritten by the index page (#50).

- A parent folder of night folders writes one report per night (#44).
- Parent-folder runs also write an index of the nights (#48).
- Report warns when readings span more than one night (#46).

## [0.1.0] - 2026-10-20

- Initial project baseline from the engineering-system template: pinned skills, policies, CI and a dependency-free Node test scaffold.
