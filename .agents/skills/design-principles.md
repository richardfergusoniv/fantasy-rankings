# Design Principles

Judgment for builders and reviewers in this repo. Mechanics live in code and tests; this file holds only durable judgment. Read it fresh on every run.

- Green and red mean good and bad only. Never use them for decoration, branding, or neutral emphasis.
- Add no UI text the owner did not request. The only exception is the minimal label that is itself the fix, and even that stays out of the autonomous loop: UI/UX changes are Never-auto (see project-goals.md).
- Prefer the smallest diff that removes the reproduced failure. A fix that also refactors, renames, or restyles is scope drift.
- When two approaches tie, pick the one that keeps existing patterns: shared controls, existing helpers, existing data shapes.
- Consistency with the app's existing views beats a locally better idea. Novelty needs the owner's call.
- Every number the app shows must be derivable from data the app already has. If a figure cannot be computed honestly, the honest display decision is the owner's, not the loop's.
