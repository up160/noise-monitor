# Dependency Graph

Cross-issue hard dependencies for this project, mirrored from each issue's own
`Dependencies` section. Any disagreement between this file and an issue blocks readiness.

`A -> B` means B has a hard dependency on A: B is not started until A is done.

```text
#5 -> #2
#5 + #2 -> #3
#76 -> #77
#77 -> #78
#78 -> #79
#77 + #78 + #79 -> #80
#77 -> #81
```
