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
  /** Site identity, not a count. Only a marked host-cell lysis can supply this. */
  activatedSite?: 1 | 2;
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
  /** Two independent bits: 0 = none, 1 / 2 = one site, 3 = both. */
  readonly activatedMask: number;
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
      elapsedMs: 0, remainingMs: definition.limitMs, rna: 0, activatedMask: 0, shieldBroken: false,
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
    let activatedMask = previous.activatedMask;
    let shieldBroken = previous.shieldBroken;

    // Survival is decided at the deadline even when a frame straddles it.
    // Never credit a pickup, exit or target event reported after the deadline.
    let completed = def.id === 'survive' && end >= def.limitMs;
    if (end <= def.limitMs) {
      if (def.id === 'rna') {
        if (Number.isSafeInteger(rnaGained) && rnaGained > 0) rna += rnaGained;
        completed = rna >= def.rnaTarget && frame.exitReached === true;
      } else if (def.id === 'shield') {
        if (activatedMask !== 3) {
          if (frame.activatedSite === 1 || frame.activatedSite === 2) activatedMask |= frame.activatedSite;
          // The pursuer can only appear after this frame. Never credit a stale hit
          // or break its shield with the burst that finished the second site.
        } else {
          shieldBroken ||= frame.markedShieldBroken === true;
          completed = shieldBroken && frame.markedTargetDefeated === true;
        }
      }
    }

    const reason = hp <= 0 ? 'death' : completed ? 'completed' : end >= def.limitMs ? 'timeout' : null;
    this.current = Object.freeze({
      missionId: def.id,
      status: reason === null ? 'playing' : reason === 'completed' ? 'won' : 'lost',
      reason, elapsedMs, remainingMs: def.limitMs - elapsedMs, rna, activatedMask, shieldBroken,
    });
    return this.current;
  }
}

interface Point { x: number; y: number }

// The playfield scrolls freely; these offsets are world coordinates, not CSS
// viewport edges. Derive direction without consuming any combat RNG stream.
function directionBits(seed: string): number {
  let bits = 0;
  for (let i = 0; i < seed.length; i++) bits = Math.imul(bits ^ seed.charCodeAt(i), 16777619);
  return bits;
}

export function shieldSites(origin: Point, seed: string): readonly [Point, Point] {
  const bits = directionBits(seed);
  return [
    { x: origin.x + (bits & 1 ? -1080 : 1080), y: origin.y },
    { x: origin.x, y: origin.y + (bits & 2 ? -1080 : 1080) },
  ];
}

export function exitPoint(origin: Point, velocity: Point, seed: string): Point {
  // A short turn along the minor axis, never backwards, fixed once unlocked.
  const bits = directionBits(seed);
  const alongX = Math.abs(velocity.y) === Math.abs(velocity.x)
    ? Boolean(bits & 1) : Math.abs(velocity.y) > Math.abs(velocity.x);
  const side = Math.sign(alongX ? velocity.x : velocity.y) || (bits & 2 ? -1 : 1);
  const distance = 520 * side;
  return { x: origin.x + (alongX ? distance : 0), y: origin.y + (alongX ? 0 : distance) };
}
