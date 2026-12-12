// Provisional target for playtesting; not tied to campaign XP levels or rewards.
export const SHORT_MISSIONS = Object.freeze([
  Object.freeze({ id: 'survive', title: 'Пережить волну', limitMs: 120_000 }),
  Object.freeze({ id: 'rna', title: 'Собрать РНК', limitMs: 180_000, rnaTarget: 50 }),
  Object.freeze({ id: 'shield', title: 'Разрушить защиту', limitMs: 240_000 }),
] as const);

type Definition = typeof SHORT_MISSIONS[number];
export type ShortMissionId = Definition['id'];

export interface ShortMissionFrame {
  /** Active combat time only. Zero discards the whole frame, including events. */
  activeDeltaMs: number;
  hp: number;
  /** Units picked up on this frame, not the cumulative count or current XP bar. */
  rnaGained?: number;
  /** Current occupancy, not a latched visit to the exit. */
  exitReached?: boolean;
  /** True only for a confirmed lysis break on the marked target. */
  markedShieldBroken?: boolean;
  markedTargetDefeated?: boolean;
}

export interface ShortMissionState {
  readonly missionId: ShortMissionId;
  readonly status: 'playing' | 'won' | 'lost';
  readonly reason: 'completed' | 'death' | 'timeout' | null;
  readonly elapsedMs: number;
  readonly remainingMs: number;
  readonly rna: number;
  readonly shieldBroken: boolean;
}

/** Create once after the starting choice. Retry creates a new controller. */
export class ShortMission {
  readonly definition: Definition;
  private current: ShortMissionState;

  constructor(missionId: ShortMissionId) {
    const definition = SHORT_MISSIONS.find(item => item.id === missionId);
    if (!definition) throw new RangeError('Unknown short mission');
    this.definition = definition;
    this.current = Object.freeze({
      missionId, status: 'playing', reason: null,
      elapsedMs: 0, remainingMs: definition.limitMs, rna: 0, shieldBroken: false,
    });
  }

  get state(): ShortMissionState {
    return this.current;
  }

  advance(frame: ShortMissionFrame): ShortMissionState {
    const previous = this.current;
    const { activeDeltaMs, hp, rnaGained = 0 } = frame;
    if (previous.status !== 'playing' || !Number.isFinite(activeDeltaMs) ||
        activeDeltaMs <= 0 || !Number.isFinite(hp)) return previous;

    const def = this.definition;
    const end = previous.elapsedMs + activeDeltaMs;
    const elapsedMs = Math.min(end, def.limitMs);
    let rna = previous.rna;
    let shieldBroken = previous.shieldBroken;

    // Survival is decided at the deadline even when a frame straddles it.
    // Never credit a pickup, exit or target event reported after the deadline.
    let completed = def.id === 'survive' && end >= def.limitMs;
    if (end <= def.limitMs) {
      if (def.id === 'rna') {
        if (Number.isSafeInteger(rnaGained) && rnaGained > 0) rna += rnaGained;
        completed = rna >= def.rnaTarget && frame.exitReached === true;
      } else if (def.id === 'shield') {
        shieldBroken ||= frame.markedShieldBroken === true;
        completed = shieldBroken && frame.markedTargetDefeated === true;
      }
    }

    const reason = hp <= 0 ? 'death' : completed ? 'completed' : end >= def.limitMs ? 'timeout' : null;
    this.current = Object.freeze({
      missionId: def.id,
      status: reason === null ? 'playing' : reason === 'completed' ? 'won' : 'lost',
      reason, elapsedMs, remainingMs: def.limitMs - elapsedMs, rna, shieldBroken,
    });
    return this.current;
  }
}
