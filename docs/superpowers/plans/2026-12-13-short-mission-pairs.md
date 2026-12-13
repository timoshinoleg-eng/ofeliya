# OFELIYA: short missions, controlled comparison

Isolated branch from f9587484f6a60b3a11f55be6c3adb276d86a7b89. No campaign, global balance or release edits.

1. Extend the local Chromium input driver with an explicit QA-only, pre-launch seed. Compare damage / health / speed in each of four fixed seeds per mission on Canvas 390×844. Keep default unseeded runs unchanged. No clock, health or world writes. Record all losses, elapsed active and real times, times of reinforcement / pursuit / shield break, minimum HP fraction, net HP cost and estimated time under 25% HP.
2. Do not rebalance based on this small, automated sample. Consider one focused follow-up from the results: improve confusing instructions first; otherwise optional mastery without power, rewards or changes to win conditions. No prototype branches or new game types in parallel.
3. Test changes and old records, denied storage, retries, aborts, controller gating, and narrow layouts. Disclose fixture-driven vs observed timings. Verify isolated branch and private QA output only.
