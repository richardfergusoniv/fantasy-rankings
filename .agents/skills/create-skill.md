# Create Skill

How a lesson becomes an edit to one of these skill files, and how edits earn their place.

- A skill edit starts from friction: a shipped fix that got reverted, a reviewer pass the owner had to overturn, a bounce the owner disagreed with. No friction, no edit; these files stay short on purpose.
- Judgment only. If a rule can be enforced by a type, a test, or a lint rule, it belongs in code, not here.
- Every edit is gated by a blinded A/B eval before it ships: take historical cases from the audit ledger (the finding, its evidence, and what the owner actually decided), judge them with and without the edit, with the judge not knowing which side used the edit. The edit ships only if agreement with the owner's recorded decisions improves.
- A rule that shows zero measured lift across evals gets deleted. Long files with dead rules are how judgment systems rot.
- One lesson per edit. Bundled edits cannot be scored, and unscored edits do not ship.
