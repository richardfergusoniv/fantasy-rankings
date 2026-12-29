# Empirical Research

How the loop establishes facts before it builds anything.

- No repro, no task. Every fix starts from a falsifiable check: a failing test, a screenshot diff, or a live counter with a current value and a target value. A finding that cannot be turned into one of those is not a bug report yet.
- Primary sources first: the current code on main, the live snapshot data, the actual API payload. Aggregations, summaries, and prior audit notes are leads, not evidence.
- Check existing code and data before proposing any new source or dependency. This repo already carries more data than most fixes need.
- Verify a claimed failure still reproduces on current main before building. Code moves daily; a stale repro produces a confident, useless fix.
- When a source disagrees with a summary of it, believe the source and say so.
- A repro that stops reproducing is a result, not an inconvenience: record it and close the task instead of building around it.
