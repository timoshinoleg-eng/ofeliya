# OFELIYA Short Missions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add three short and mechanically distinct missions without affecting campaign results.
**Architecture:** A pure mission controller decides the clock, objective and terminal state; Phaser scenes adapt actual combat events to it. Mission records use their own store and a separate termination path.
**Tech Stack:** TypeScript, Phaser 3, Vite, existing test and input stack.
**Spec:** [Three short missions](../specs/2026-12-13-three-short-missions-design.md)

## Global Constraints
Separate isolated feature branch stemming from the approved design branch; reconcile candidate commits later, without changing #329–331 or main. No publish, bots, backends, ecosystem changes, campaign rule versions, assets or dependencies. 2:00 / 3:00 / 4:00 active time; pause, background and pre-start selection excluded. One pre-start choice; no modal upgrade during combat. Preserve existing campaign storage, checkpoint, progression and scoring. Preview flag off by default.

## Review Focus
Disallow completion after the deadline, duplicate result after repeated callbacks, finish before mission initialization, stale gesture crossing into play, any mission writes into campaign, and startup regression in both modes. Death wins ties with success; a living survival run completes at its deadline; a qualifying objective at its exact deadline succeeds.

### 1. Deterministic mission rules
Files: new `src/game/missions/ShortMission.ts`, `tests/short-mission-flow.mjs`.
- [ ] Write failing tests for stable mission IDs, limits and all three success paths: survive; RNA threshold and get to exit; break mark by lysis and defeat target. Include low RNA, unbroken shield, death tie, exact deadline and post-deadline success prevention.
- [ ] Write failing pause/background tests and tests that updates after terminal state cannot change it.
- [ ] Implement declarative definitions and `ShortMission.advance({ activeDeltaMs, hp, rnaGained, exitReached, markedShieldBroken, markedTargetDefeated })` returning immutable view state. Skip non-playing time. Use provisional tunables Ruby-free plain TS constants; keep configurable and deterministic. Integrate existing repository's TypeScript test loader.
- [ ] Pass focused rules tests and commit independently.

### 2. Store and scene integration
Files: new `src/game/missions/ShortMissionStore.ts`; scoped entry, finish and display calls in `src/scenes/MenuScene.ts`, `GameScene.ts`, and `UIScene.ts`.
- [ ] Write failing tests for invalid/missing stored data, exactly-once successful mission write, failed attempts not recorded as wins, clearing or reopening one mission not touching the campaign.
- [ ] Use a short-mission-specific storage key and stable run ID. Do not call campaign SaveSystem.recordRun, leaderboard, quest/season, collection or RunCheckpoint.clear/save from a mission; isolate reads of campaign checkpoint at entry. Preserve versioning and regular campaign behavior. Respect native pause/background, existing joystick, and new deliberate resume where pulled in.
- [ ] Add opt-in mode select, visible objective and countdown, start choice, isolated result and buttons. Reuse existing art and controls; no new gameplay event if there is already an authoritative signal in the game.
- [ ] Use deterministic browser checks at 320×568/390×844 for three successful scenarios, out-of-time defeat, and persistence across reload; compare before/after fingerprints of campaign state, and actually launch and finish a campaign fixture. Test failed result routes and repeated CTA input.
- [ ] Record exact SHA, tsc + build + relevant checks, normal browser entry and separate physical MAX/Telegram QA status. Open draft only; no release.

### 3. Candidate validation and pacing
- [ ] Have a tester play all three missions from their real entry without accelerated time; report actual wall and active time, causes of any overrun, which objective was clear, and what felt different. On devices test back, background, resume and interruption without phantom wins.
- [ ] Tune provisional targets only if playtest supplies evidence; no expansion of campaign or prototype merge in this plan.