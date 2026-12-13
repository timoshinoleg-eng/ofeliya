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
  const layers=[];
  function display() {
    const obj = { x:0, y:0, setPosition(x,y){ this.x=x; this.y=y; return this; } };
    return new Proxy(obj, { get: (o,k) => o[k] ?? function () {return this;} });
  }
  const scene = {
    add: { image: display, graphics: () => {
      const obj=display();
      Object.assign(obj,{
        calls:[],
        clear() { this.calls=[]; return this; },
        setDepth(value) { this.depth=value; return this; },
        destroy() { this.disposed=true; }
      });
      for(const fn of ['moveTo','lineTo','arc','strokeCircle']) {
        obj[fn]=function(...args){this.calls.push([fn,...args]);return this;};
      }
      layers.push(obj);
      return obj;
    } },
    time: { now:0 }, cameras: { main: { width: 320, height: 568 } },
    tweens: { killTweensOf() {}, add() {} },
  };
  const signals=[];
  let draws=0;
  const pool = new HostCellSystem(scene, { x:0, y:0 }, ()=>{}, undefined,
    () => { draws++; return 0; }, undefined, index => signals.push(index));
  return { pool, signals, layers, draws:()=>draws };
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

test('resting host has open corners below telegraphs, not the same two rings and four ticks',()=>{
  const {pool,layers,draws}=make();
  const count=layers.length;
  pool.reserveObjectiveCell({x:134,y:40});
  pool.update(10,0,0);
  const ring=pool.cells[0].ring;
  assert.equal(ring.calls.filter(x=>x[0]==='strokeCircle').length,0);
  const guide=layers.find(x=>x.depth<8&&x.calls.some(op=>op[0]==='moveTo'));
  assert.ok(guide,'host geometry must stay under regular danger warnings at 8');
  const steps=guide.calls.filter(x=>x[0]==='moveTo'||x[0]==='lineTo');
  const corners=new Set();
  for(const [op,x,y] of steps){
    const r=Math.hypot(x-134,y-40);
    assert.ok(r>48&&r<56,'corner clears a marked site and stays inside the 58px default perimeter');
    if(op==='moveTo')corners.add(Math.sign(x-134)+','+Math.sign(y-40));
  }
  assert.equal(corners.size,4);
  assert.equal(guide.calls.some(x=>x[0]==='strokeCircle'),false);
  assert.equal(ring.calls.filter(x=>x[0]==='arc').length,1,'existing initial progress mark retained');
  const frames=pool.snapshot();
  pool.resetStage();
  assert.equal(guide.calls.length,0);
  pool.restore(frames);
  pool.update(50,0,0);
  assert.equal(guide.calls.length,steps.length,'reuses one layer without trailing shapes');
  pool.player.x=76;pool.player.y=40;
  pool.update(100,125,0);
  assert.equal(pool.cells[0].infection,0.1,'original interaction at radius 58');
  assert.equal(ring.calls.filter(x=>x[0]==='arc'&&x[3]===58).length,12,'all true perimeter arcs');
  pool.player.x=75;
  pool.update(225,125,0);
  assert.equal(pool.cells[0].infection,0.1-125/5000,'decay when one pixel outside');
  assert.equal(layers.length,count);
  assert.equal(draws(),0);
  pool.destroy();
  assert.equal(guide.disposed,true);
});
