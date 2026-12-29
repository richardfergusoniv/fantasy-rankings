# Perf Analysis

Performance work enters the loop only with numbers attached.

- Live counters only: build time, bundle size, load time on a named view, query or egress volume, pipeline duration. No claim from reading code alone.
- Before and after on the same measure, same conditions, same data. Interleave runs when the measure is noisy; a single fast run proves nothing.
- Name the counter and its current value in the task spec before building. The acceptance check is that counter moving, with no correctness gate regressing.
- Perf work that changes behavior is Class B at minimum, whatever it does to the counter.
- Watch the budgets this repo actually has: Supabase egress on the free tier, Vercel function count, the roughly 11 MB dashboard snapshot. A local speedup that grows any of those is a trade, and trades get stated plainly.
