import { SHORT_MISSIONS, type ShortMissionId, type ShortMissionState } from './ShortMission';

type MissionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type MissionWrite = 'saved' | 'duplicate' | 'ignored' | 'unavailable';
export interface ShortMissionRecord {
  readonly wins: number;
  readonly bestTimeMs: number;
}

interface LocalWins {
  runIds: string[];
  bestTimeMs: number;
}

function missionKey(id: ShortMissionId): string {
  return 'ofeliya.short-mission.' + id + '.v1';
}

function validRunId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 128 && id.trim().length > 0;
}

function validTime(id: ShortMissionId, time: number): boolean {
  const def = SHORT_MISSIONS.find(mission => mission.id === id);
  return !!def && Number.isFinite(time) && time > 0 &&
    (id === 'survive' ? time === def.limitMs : time <= def.limitMs);
}

function decode(id: ShortMissionId, raw: string | null): LocalWins | null {
  if (raw === null) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed?.runIds) || !parsed.runIds.length ||
      !parsed.runIds.every(validRunId) || new Set(parsed.runIds).size !== parsed.runIds.length ||
      !validTime(id, parsed.bestTimeMs)) return null;
  return { runIds: parsed.runIds, bestTimeMs: parsed.bestTimeMs };
}

function browserStorage(): MissionStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** One isolated record per mission. No attempts, checkpoints or personal data. */
export class ShortMissionStore {
  constructor(private readonly storage: MissionStorage | null = browserStorage()) {}

  read(id: ShortMissionId): ShortMissionRecord | null {
    if (!this.storage || !SHORT_MISSIONS.some(def => def.id === id)) return null;
    try {
      const saved = decode(id, this.storage.getItem(missionKey(id)));
      return saved && { wins: saved.runIds.length, bestTimeMs: saved.bestTimeMs };
    } catch {
      return null;
    }
  }

  /** Use one stable ID per started run, never a new ID for a repeated finish callback. */
  recordWin(runId: string, state: ShortMissionState): MissionWrite {
    const { missionId, elapsedMs } = state;
    if (state.status !== 'won' || state.reason !== 'completed' ||
        !validRunId(runId) || !validTime(missionId, elapsedMs)) return 'ignored';
    if (!this.storage) return 'unavailable';

    try {
      const key = missionKey(missionId);
      // Read afresh: an older callback may arrive after another win or a reopen.
      // If reading throws, do not replace an unreadable history with a new one.
      const wins = decode(missionId, this.storage.getItem(key)) ?? { runIds: [], bestTimeMs: elapsedMs };
      if (wins.runIds.includes(runId)) return 'duplicate';
      wins.runIds.push(runId);
      wins.bestTimeMs = Math.min(wins.bestTimeMs, elapsedMs);
      const encoded = JSON.stringify(wins);
      this.storage.setItem(key, encoded);
      return this.storage.getItem(key) === encoded ? 'saved' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  clear(id: ShortMissionId): boolean {
    if (!this.storage || !SHORT_MISSIONS.some(def => def.id === id)) return false;
    try {
      const key = missionKey(id);
      this.storage.removeItem(key);
      return this.storage.getItem(key) === null;
    } catch {
      return false;
    }
  }
}
