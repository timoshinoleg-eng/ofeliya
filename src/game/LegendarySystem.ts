import type { RunState } from './RunState';
import type { EvolutionId, UpgradeDef, UpgradeFamily } from './UpgradeSystem';
import type { RunRng } from './RunRng';
import { HEART_SAFE_POCKET } from './HeartPacing';

export type LegendaryId =
  | 'split-geometry'
  | 'lysis-chain'
  | 'zero-point'
  | 'core-predator'
  | 'myocardial-rhythm'
  | 'last-carrier';

export type LegendaryArchetype =
  | 'projectile'
  | 'lysis'
  | 'control'
  | 'boss'
  | 'heartbeat'
  | 'survival';

export interface LegendaryDefinition {
  id: LegendaryId;
  title: string;
  effect: string;
  desc: string;
  archetype: LegendaryArchetype;
  stage: 'any' | 'bloodstream' | 'heart';
  weight: number;
  prerequisites: readonly string[];
  forbiddenWith: readonly LegendaryId[];
  maxPerRun: 1;
  family: UpgradeFamily;
}

export const MAX_LEGENDARIES_PER_RUN = 2;
export const LEGENDARY_PITY_OFFERS = 8;
export const LEGENDARY_BASE_CHANCE = 0.1;
export const MAX_RANDOM_LEGENDARIES_BEFORE_FIRST_BOSS = 1;

export const LEGENDARIES: readonly LegendaryDefinition[] = [
  {
    id: 'split-geometry',
    title: 'ГЕОМЕТРИЯ РАСКОЛА',
    effect: 'При первом попадании до 2 копий снаряда под углом ±32°',
    desc: 'Нужен Гипершип. Урон копии — 45%. До двух делений.',
    archetype: 'projectile',
    stage: 'any',
    weight: 1,
    prerequisites: ['evo:prism'],
    forbiddenWith: [],
    maxPerRun: 1,
    family: 'weapon',
  },
  {
    id: 'lysis-chain',
    title: 'ЦЕПЬ ЛИЗИСА',
    effect: 'Взрыв задевает ещё 1–2 цели за кругом. Урон: 30%',
    desc: 'Нужна Сингулярность. Каждую цель задевает лишь раз.',
    archetype: 'lysis',
    stage: 'any',
    weight: 1,
    prerequisites: ['evo:singularity'],
    forbiddenWith: [],
    maxPerRun: 1,
    family: 'weapon',
  },
  {
    id: 'zero-point',
    title: 'НУЛЕВАЯ ТОЧКА',
    effect: 'Раз в 12 с стягивает врагов на 2,5 с',
    desc: 'Стягивает к ближайшему врагу. Боссов не сдвигает.',
    archetype: 'control',
    stage: 'any',
    weight: 0.9,
    prerequisites: [],
    forbiddenWith: [],
    maxPerRun: 1,
    family: 'core',
  },
  {
    id: 'core-predator',
    title: 'ХИЩНИК ЯДРА',
    effect: 'Урон снарядов по цели +75% на 1,5 с',
    desc: 'Попади 4 раза в одного босса или элитного врага. Паузы до 1,6 с.',
    archetype: 'boss',
    stage: 'any',
    weight: 1,
    prerequisites: [],
    forbiddenWith: [],
    maxPerRun: 1,
    family: 'weapon',
  },
  {
    id: 'myocardial-rhythm',
    title: 'РИТМ МИОКАРДА',
    effect: 'Первое попадание снарядом задевает и соседних врагов',
    desc: `В момент пульса будь в безопасной зоне. Окно: ${HEART_SAFE_POCKET.legendaryWindowMs} мс.`,
    archetype: 'heartbeat',
    stage: 'heart',
    weight: 1.15,
    prerequisites: [],
    forbiddenWith: [],
    maxPerRun: 1,
    family: 'core',
  },
  {
    id: 'last-carrier',
    title: 'ПОСЛЕДНИЙ НОСИТЕЛЬ',
    effect: 'Раз за забег спасает от гибели. Останется 1 ед. прочности.',
    desc: 'Исчезнут все враги, кроме босса. Потеряешь 25% РНК уровня.',
    archetype: 'survival',
    stage: 'any',
    weight: 0.72,
    prerequisites: [],
    forbiddenWith: [],
    maxPerRun: 1,
    family: 'defense',
  },
];

function prerequisiteMet(state: RunState, prerequisite: string): boolean {
  if (prerequisite.startsWith('evo:')) {
    return state.hasEvolution(prerequisite.slice(4) as EvolutionId);
  }
  return state.stackOf(prerequisite) > 0;
}

export function eligibleLegendaries(state: RunState): LegendaryDefinition[] {
  if (state.run.legendaryIds.size >= MAX_LEGENDARIES_PER_RUN) return [];
  return LEGENDARIES.filter((def) => {
    if (state.hasLegendary(def.id)) return false;
    if (def.stage !== 'any' && def.stage !== state.stage.id) return false;
    if (!def.prerequisites.every((id) => prerequisiteMet(state, id))) return false;
    if (def.forbiddenWith.some((id) => state.hasLegendary(id))) return false;
    return true;
  });
}

function toChoice(def: LegendaryDefinition): UpgradeDef {
  return {
    id: `legendary:${def.id}`,
    shortName: def.title,
    name: def.effect,
    desc: def.desc,
    max: 1,
    family: def.family,
    rarity: 'legendary',
    kind: 'legendary',
    legendaryId: def.id,
    showProgress: false,
    apply: (state) => {
      state.addLegendary(def.id);
    },
  };
}

function weightedPick(
  pool: readonly LegendaryDefinition[],
  rng: RunRng
): LegendaryDefinition {
  const total = pool.reduce((sum, def) => sum + Math.max(0, def.weight), 0);
  if (total <= 0) return pool[0];
  let cursor = rng.next('progression') * total;
  for (const def of pool) {
    cursor -= Math.max(0, def.weight);
    if (cursor <= 0) return def;
  }
  return pool[pool.length - 1];
}

export function guaranteedLegendaryChoices(
  state: RunState,
  count = 2,
  rng: RunRng
): UpgradeDef[] {
  const pool = [...eligibleLegendaries(state)];
  const picks: UpgradeDef[] = [];
  const limit = Math.max(0, Math.min(count, pool.length));

  while (picks.length < limit && pool.length > 0) {
    const picked = weightedPick(pool, rng);
    picks.push(toChoice(picked));
    pool.splice(pool.indexOf(picked), 1);
  }

  if (picks.length > 0) state.noteLegendaryOffer(true);
  return picks;
}

export function rollLegendaryChoice(
  state: RunState,
  rng: RunRng
): UpgradeDef | null {
  // Reserve the second run-wide Legendary slot for the IMMUNE PRIME trophy contract.
  // Random level-ups before the first boss may grant at most one Legendary.
  if (
    state.run.bossesDefeated === 0 &&
    state.run.legendaryIds.size >= MAX_RANDOM_LEGENDARIES_BEFORE_FIRST_BOSS
  ) {
    return null;
  }

  const eligible = eligibleLegendaries(state);
  if (eligible.length === 0) return null;

  const guaranteed = state.run.legendaryPity >= LEGENDARY_PITY_OFFERS;
  if (!guaranteed && rng.next('progression') >= LEGENDARY_BASE_CHANCE) {
    state.noteLegendaryOffer(false);
    return null;
  }

  state.noteLegendaryOffer(true);
  return toChoice(weightedPick(eligible, rng));
}

export function getLegendaryDefinition(id: LegendaryId): LegendaryDefinition {
  const found = LEGENDARIES.find((def) => def.id === id);
  if (!found) throw new Error(`Unknown Legendary: ${id}`);
  return found;
}