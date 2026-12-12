// node --test tests/short-mission-flow.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// Same in-memory TS loader as the other Phaser-free game contracts.
function loadTs(name, imports = {}) {
  const source = readFileSync(new URL('../src/game/missions/' + name + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)(id => {
    assert.ok(Object.hasOwn(imports, id), 'unexpected dependency: ' + id);
    return imports[id];
  }, exports);
  return exports;
}

const core = loadTs('ShortMission');
const { ShortMission, SHORT_MISSIONS } = core;
const rnaTarget = SHORT_MISSIONS.find(def => def.id === 'rna').rnaTarget;
const objectives = {
  survive: {},
  rna: { rnaGained: rnaTarget, exitReached: true },
  shield: { markedShieldBroken: true, markedTargetDefeated: true },
};

function step(mission, activeDeltaMs, events = {}) {
  return mission.advance({ activeDeltaMs, hp: 1, ...events });
}

test('stable IDs, titles and active-time limits; unknown IDs never start another mode', () => {
  assert.deepEqual(SHORT_MISSIONS.map(def => [def.id, def.title, def.limitMs]), [
    ['survive', 'Пережить волну', 120000],
    ['rna', 'Собрать РНК', 180000],
    ['shield', 'Разрушить защиту', 240000],
  ]);
  assert.ok(Number.isSafeInteger(rnaTarget) && rnaTarget > 1);
  assert.ok(Object.isFrozen(SHORT_MISSIONS) && SHORT_MISSIONS.every(Object.isFrozen));
  assert.throws(() => new ShortMission('campaign'), RangeError);
});

for (const { id, limitMs } of SHORT_MISSIONS) {
  test(id + ': paused/background or invalid deltas cannot age the run, add progress or cause death', () => {
    const mission = new ShortMission(id);
    const snapshot = mission.state;
    assert.ok(Object.isFrozen(snapshot));
    assert.equal(snapshot.missionId, id);
    assert.equal(snapshot.status, 'playing');
    assert.equal(snapshot.elapsedMs, 0);
    assert.equal(snapshot.remainingMs, limitMs);
    for (const delta of [0, -1, NaN, Infinity]) {
      assert.equal(step(mission, delta, objectives[id]), snapshot);
      assert.equal(step(mission, delta, { hp: 0 }), snapshot);
    }
    const active = step(mission, 17.5);
    assert.equal(active.remainingMs, limitMs - 17.5);
    assert.equal(active.elapsedMs, 17.5);
    assert.equal(active.status, 'playing');
    assert.equal(step(mission, 0, { hp: 0, ...objectives[id] }), active);
    assert.equal(snapshot.elapsedMs, 0);
  });

  test(id + ': success at the exact deadline is immutable, retry is a new instance', () => {
    const mission = new ShortMission(id);
    assert.equal(step(mission, limitMs - 1).status, 'playing');
    const result = step(mission, 1, objectives[id]);
    assert.ok(Object.isFrozen(result));
    assert.equal(result.status, 'won');
    assert.equal(result.reason, 'completed');
    assert.equal(result.elapsedMs, limitMs);
    assert.equal(result.remainingMs, 0);
    assert.equal(step(mission, 1, { hp: 0 }), result);
    assert.equal(mission.state, result);
    assert.equal(new ShortMission(id).state.elapsedMs, 0);
  });

  test(id + ': death beats success both early and at the exact deadline; no late callbacks', () => {
    for (const time of [42, limitMs]) {
      const mission = new ShortMission(id);
      const result = step(mission, time, { ...objectives[id], hp: 0 });
      assert.equal(result.status, 'lost');
      assert.equal(result.reason, 'death');
      assert.equal(step(mission, limitMs, objectives[id]), result);
    }
  });
}

test('surviving a frame that crosses the deadline wins at 2:00, not after it', () => {
  const mission = new ShortMission('survive');
  step(mission, 119995);
  const result = step(mission, 16);
  assert.equal(result.status, 'won');
  assert.equal(result.elapsedMs, 120000);
});

for (const id of ['rna', 'shield']) {
  test(id + ': missing objective at time limit or first achieved too late is a terminal loss', () => {
    for (const overshoot of [0, 0.5]) {
      const mission = new ShortMission(id);
      const result = step(mission, mission.state.remainingMs + overshoot, overshoot ? objectives[id] : {});
      assert.equal(result.status, 'lost');
      assert.equal(result.reason, 'timeout');
      assert.equal(result.remainingMs, 0);
      assert.equal(result.rna, 0);
      assert.equal(result.shieldBroken, false);
      assert.equal(step(mission, 10, objectives[id]), result);
    }
  });
}

test('RNA is incremental; an early visit to the exit is not a win or a sticky exit', () => {
  const mission = new ShortMission('rna');
  assert.equal(step(mission, 5, { rnaGained: rnaTarget - 1, exitReached: true }).status, 'playing');
  for (const rnaGained of [NaN, -2, Infinity]) {
    assert.equal(step(mission, 2, { rnaGained, exitReached: true }).rna, rnaTarget - 1);
  }
  const collected = step(mission, 4, { rnaGained: 2 });
  assert.equal(collected.rna, rnaTarget + 1);
  assert.equal(collected.status, 'playing');
  assert.equal(step(mission, 1, { exitReached: true }).status, 'won');
});

test('a defeated target alone cannot win; a lysis break must precede or coincide with defeat', () => {
  const mission = new ShortMission('shield');
  assert.equal(step(mission, 10, { markedTargetDefeated: true }).status, 'playing');
  const broken = step(mission, 20, { markedShieldBroken: true });
  assert.equal(broken.shieldBroken, true);
  assert.equal(broken.status, 'playing');
  const result = step(mission, 35, { markedTargetDefeated: true });
  assert.equal(result.status, 'won');
  assert.equal(result.elapsedMs, 65);
});

test('other objectives cannot finish a mission or leak into its progress', () => {
  for (const id of ['survive', 'rna', 'shield']) {
    const mission = new ShortMission(id);
    for (const [other, events] of Object.entries(objectives)) {
      if (id !== other) step(mission, 1, events);
    }
    assert.equal(mission.state.status, 'playing');
    assert.equal(mission.state.rna, 0);
    assert.equal(mission.state.shieldBroken, false);
  }
});

const { ShortMissionStore } = loadTs('ShortMissionStore', { './ShortMission': core });
const campaign = new Map([
  ['ofeliya_run_checkpoint_v1', '{"untouched":1}'],
  ['ofeliya_save_v1', '{"runs":12,"bestKills":321}'],
  ['ofeliya_daily_history_v1', '{"streak":7}'],
  ['ofeliya.collection.v1', '{"selectedSkinId":"default"}'],
  ['ofeliya.quests.v1', '{"daily":2}'],
  ['ofeliya.season-quests.v1', '{"season":10}'],
  ['ofeliya.meta.v1', '{"rna":200}'],
]);

function memoryStorage() {
  const data = new Map(campaign);
  const writes = [];
  return {
    data, writes,
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { writes.push(key); data.set(key, value); },
    removeItem(key) { writes.push(key); data.delete(key); },
  };
}

function win(id, time = 120_000) {
  return step(new ShortMission(id), time, objectives[id]);
}

for (const { id } of SHORT_MISSIONS) {
  test(id + ': only a confirmed win is written, once per run even after reopening', () => {
    const storage = memoryStorage();
    const store = new ShortMissionStore(storage);
    assert.equal(store.read(id), null);
    assert.equal(store.recordWin('run-1', new ShortMission(id).state), 'ignored');
    assert.equal(store.recordWin('run-1', step(new ShortMission(id), 1, { hp: 0 })), 'ignored');
    assert.equal(store.recordWin('', win(id)), 'ignored');
    assert.equal(storage.writes.length, 0);
    const won = win(id);
    assert.equal(store.recordWin('run-1', won), 'saved');
    assert.equal(store.recordWin('run-1', won), 'duplicate');
    const reopened = new ShortMissionStore(storage);
    assert.deepEqual(reopened.read(id), { wins: 1, bestTimeMs: 120_000 });
    assert.equal(reopened.recordWin('run-1', won), 'duplicate');
    assert.equal(storage.writes.length, 1);
    assert.equal(reopened.recordWin('run-2', won), 'saved');
    assert.equal(store.recordWin('run-1', won), 'duplicate');
    assert.equal(storage.writes.length, 2);
    assert.deepEqual(store.read(id), { wins: 2, bestTimeMs: 120_000 });
  });
}

test('RNA and shield keep the fastest time across distinct attempts, including reload', () => {
  for (const id of ['rna', 'shield']) {
    const storage = memoryStorage();
    const store = new ShortMissionStore(storage);
    for (const ms of [24000.25, 17000.5, 30000]) {
      assert.equal(store.recordWin('win-' + ms, win(id, ms)), 'saved');
    }
    assert.deepEqual(new ShortMissionStore(storage).read(id), { wins: 3, bestTimeMs: 17000.5 });
    assert.equal(store.recordWin('timeout', step(new ShortMission(id), 250_000)), 'ignored');
    assert.equal(storage.writes.length, 3);
  }
});

test('different mission keys survive selective clearing, campaign storage remains byte-identical', () => {
  const storage = memoryStorage();
  const store = new ShortMissionStore(storage);
  for (const { id } of SHORT_MISSIONS) store.recordWin('run-' + id, win(id));
  assert.equal(new Set(storage.writes).size, 3);
  assert.equal(store.clear('rna'), true);
  const reopened = new ShortMissionStore(storage);
  assert.equal(reopened.read('rna'), null);
  assert.equal(reopened.read('shield').wins, 1);
  assert.equal(reopened.read('survive').wins, 1);
  assert.equal(reopened.clear('shield'), true);
  assert.equal(reopened.clear('survive'), true);
  assert.deepEqual(storage.data, campaign);
  assert.ok(storage.writes.every(key => !campaign.has(key)));
});

test('missing, malformed and impossible stored results are not treated as completions', () => {
  const storage = memoryStorage();
  const store = new ShortMissionStore(storage);
  store.recordWin('one', win('rna'));
  const key = storage.writes[0];
  for (const raw of ['{', 'null', '42', '{}', '[]', '{"bestTimeMs":123}',
    '{"runIds":["a","a"],"bestTimeMs":123}', '{"runIds":["bad"],"bestTimeMs":0}',
    '{"runIds":["bad"],"bestTimeMs":180001}', '{"runIds":[null],"bestTimeMs":100}']) {
    storage.data.set(key, raw);
    assert.equal(store.read('rna'), null);
  }
  assert.equal(store.recordWin('new', win('rna')), 'saved');
  assert.equal(store.read('rna').wins, 1);
  assert.equal(store.read('campaign'), null);
  assert.equal(store.clear('campaign'), false);
});

test('a blocked or full store does not claim a save or consume the run ID', () => {
  const storage = memoryStorage();
  const blocked = () => { throw new Error('unavailable'); };
  for (const broken of [null, { getItem: blocked, setItem: blocked, removeItem: blocked }]) {
    const store = new ShortMissionStore(broken);
    assert.equal(store.read('shield'), null);
    assert.equal(store.recordWin('id', win('shield')), 'unavailable');
    assert.equal(store.clear('shield'), false);
  }
  const store = new ShortMissionStore(storage);
  const set = storage.setItem;
  storage.setItem = blocked;
  assert.equal(store.recordWin('retry', win('rna')), 'unavailable');
  assert.equal(store.read('rna'), null);
  storage.setItem = set;
  assert.equal(store.recordWin('retry', win('rna')), 'saved');
  assert.deepEqual(store.read('rna'), { wins: 1, bestTimeMs: 120_000 });
});

test('silent storage refusal and a blocked read can never confirm or replace a previous save', () => {
  const storage = memoryStorage();
  const store = new ShortMissionStore(storage);
  assert.equal(store.recordWin('first', win('shield')), 'saved');
  const get = storage.getItem;
  storage.getItem = () => { throw new Error('cannot read'); };
  assert.equal(store.recordWin('second', win('shield')), 'unavailable');
  assert.equal(storage.writes.length, 1);
  storage.getItem = get;
  storage.setItem = () => {};
  assert.equal(store.recordWin('second', win('shield')), 'unavailable');
  assert.deepEqual(store.read('shield'), { wins: 1, bestTimeMs: 120_000 });
});

test('the browser may deny access before even returning localStorage', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true, get() { throw new Error('blocked'); },
    });
    const store = new ShortMissionStore();
    assert.equal(store.read('survive'), null);
    assert.equal(store.recordWin('blocked', win('survive')), 'unavailable');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

test('only the three newly registered mission keys are written', () => {
  const { STORAGE_KEYS } = loadTs('../storageKeys');
  const storage = memoryStorage();
  const store = new ShortMissionStore(storage);
  for (const { id } of SHORT_MISSIONS) store.recordWin('test-' + id, win(id));
  assert.equal(storage.writes.length, 3);
  for (const key of storage.writes) {
    assert.equal(STORAGE_KEYS[key]?.owner, 'src/game/missions/ShortMissionStore.ts');
  }
});
