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
