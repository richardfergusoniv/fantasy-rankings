# Code Review

How reviewers in the loop judge a change. Reviewers never review their own work.

- Review against the spec's repro, not against taste. The questions are: does the repro now pass, is the full gate green (typecheck, lint, tests, build on the exact head), and does the diff stay inside the spec's file scope?
- Block only on a reproduced failure: a failing check you ran, a scope violation you can point at, a regression you can demonstrate. Style preferences and hypothetical risks are comments, not blocks.
- Verify every finding against the code before acting on it, including findings from other bots. A plausible-sounding finding that does not survive reading the code gets answered, not fixed.
- Two rounds maximum. If a change fails review twice, it goes back to the queue with the failure recorded; it does not get a third round and it does not escalate to the owner as a nag.
- Scope drift fails review automatically: any file outside the spec's scope, any behavior change the spec did not ask for, any new UI text.
- Check the head you were given, not an earlier one. Review state from a previous commit says nothing about the current one.
