// Check the live six-slot recycling policy with the actual host-cell implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(name, deps) {
  const source = readFileSync('src/systems/' + name + '.ts', 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require','exports',js)(dep=>deps[dep],exports);
  return exports;
}

const { HostCellSystem } = load('HostCellSystem', {
  phaser: { default: { BlendModes: { ADD: 1 } } },
  '../game/ArtMetrics': { artScale: () => 1 },
  '../game/config': { COLORS: {} },
  './HostCellRecycling': load('HostCellRecycling', {}),
});

const point = { x: 1080, y: 0 };
function make() {
  function display() {
    const obj = { x:0, y:0, setPosition(x,y){ this.x=x; this.y=y; return this; } };
    return new Proxy(obj, { get: (o,k) => o[k] ?? function () {return this;} });
  }
  const scene = {
    add: { image: display, graphics: display },
    time: { now:0 }, cameras: { main: { width: 320, height: 568 } },
    tweens: { killTweensOf() {}, add() {} },
  };
  const signals=[];
  let draws=0;
  const pool = new HostCellSystem(scene, { x:0, y:0 }, ()=>{}, undefined,
    () => { draws++; return 0; }, undefined, index => signals.push(index));
  return { pool, signals, draws:()=>draws };
}

test('campaign pool still fills six slots, recycles the farthest available, sends identical signals and consumes only its own RNG', () => {
  const { pool, draws, signals } = make();
  for (let i=0;i<6;i++) pool.spawnNearPlayer();
  assert.equal(draws(),12);
  assert.deepEqual(signals,[0,1,2,3,4,5]);
  pool.cells[2].image.x=point.x;
  pool.spawnNearPlayer();
  assert.equal(draws(),14);
  assert.equal(pool.cells[2].image.x,120);
  assert.deepEqual(signals,[0,1,2,3,4,5,2]);
});
test('two mission sites cannot be recycled while inactive players stray far from the target', () => {
  const { pool, draws, signals } = make();
  const first=pool.reserveObjectiveCell(point);
  const second=pool.reserveObjectiveCell({x:0,y:-1080});
  assert.notEqual(first,second);
  assert.equal(draws(),0);
  for (let i=0;i<8;i++) pool.spawnNearPlayer();
  assert.equal(draws(),8);
  assert.equal(pool.cells[0].interactionId,first);
  assert.equal(pool.cells[1].interactionId,second);
  assert.deepEqual(signals,[0,1,2,3,4,5]);
  pool.releaseObjectiveCells();
  pool.spawnNearPlayer();
  assert.notEqual(pool.cells[0].interactionId,first);
  assert.deepEqual(signals,[0,1,2,3,4,5,0]);
});
test('reset and destroy never carry reservations into a retry or a campaign', () => {
  for (const action of ['resetStage','destroy']) {
    const { pool }=make();
    pool.reserveObjectiveCell(point);
    pool[action]();
    assert.equal(pool.objectiveIds.size,0);
  }
});
