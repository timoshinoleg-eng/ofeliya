// node --test tests/short-mission-reinforcement.mjs
// Real upgrade definitions, live mission adapter + deterministic actor doubles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(name, deps = {}) {
  const source = readFileSync('src/game/' + name + '.ts','utf8')
    .replace('import.meta.env.VITE_SHORT_MISSIONS', "'1'");
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require','exports',js)(dep => {
    assert.ok(Object.hasOwn(deps,dep),dep);
    return deps[dep];
  },exports);
  return exports;
}

class Enemy {
  activate(scene, kind, x, y) { Object.assign(this,{ active:true, x, y }); }
  takeDamage(amount) { this.hp -= amount; return amount; }
}
let writes = 0;
class ShortMissionStore {
  recordWin() { writes++; return 'saved'; }
}
const { ShortMissionRun } = load('missions/ShortMissionRun',{
  '../Enemy': { Enemy },
  '../RunRng': { generateRunSeed: () => 'test' },
  '../UpgradeSystem': load('UpgradeSystem'),
  './ShortMission': load('missions/ShortMission'),
  './ShortMissionStore': { ShortMissionStore },
});

function setup(id, upgrade = 'dmg') {
  const run = new ShortMissionRun({ id, upgrade });
  const stage = { hp:100, maxHp:100, damageMul:1, speedMul:1 };
  const display = () => new Proxy({}, {get: () => function () { return this; }});
  const scene = {
    runState: { stage, hostLysisRadius:150, infectionRadius:58 },
    player: { x:0, y:0, body:{ velocity:{ x:1, y:0 } } }, runSeed:'seed',
    physics:{ world:{ pause(){}, resume(){} } },
    add: { graphics:display, text:display },
    cameras:{ main:{ scrollX:-160, scrollY:-284, width:320, height:568 } },
  };
  let next = 0, released = false;
  const hosts = {
    reserveObjectiveCell:() => ++next,
    releaseObjectiveCells:() => {released = true;},
    ensureOpportunityNearPlayer(){},
    snapshot:() => ({cells:[]}),
  };
  run.begin(scene,{ add(){} },hosts);
  assert.ok(run.waiting);
  run.waiting = false;
  const tick = (delta=1, pickups=0) => {
    run.rnaGained += pickups;
    return run.advance(scene, delta);
  };
  const lyse = (id, damage=26) => run.onHostLysis({
    interactionId:id, x:run.burstCell?.x ?? 0, y:run.burstCell?.y ?? 0, radius:150, damage,
  });
  const prepare = () => {
    lyse(1); tick(); lyse(1); tick();
    assert.equal(run.state.activatedMask,1);
    assert.equal(run.target, undefined);
    lyse(2); tick();
    assert.equal(run.state.activatedMask,3);
    assert.equal(run.state.shieldBroken,false);
    assert.ok(run.burstCell);
    assert.equal(run.target.hp,85);
  };
  return {run,scene,stage,tick,prepare,lyse,released:()=>released};
}

for (const [track, first, second, label] of [
  ['dmg', [1.25,1,100,100], [1.25**2,1,100,100], /урон.*25%/i],
  ['speed', [1,1.08,100,100], [1,1.08**2,100,100], /скорость.*8%/i],
  ['hp', [1,1,125,125], [1,1,150,150], /прочность.*25/i],
]) {
  test(track + ': starter applies once; first 25/50 crossing repeats only that track', () => {
    const { run,stage,tick,scene } = setup('rna',track);
    const stats = () => [stage.damageMul,stage.speedMul,stage.hp,stage.maxHp];
    assert.deepEqual(stats(),first);
    tick(10,24); assert.deepEqual(stats(),first);
    tick(10,1); assert.deepEqual(stats(),second);
    assert.match(run.notice,label);
    assert.ok(!run.waiting);
    const msg = run.notice;
    run.awaitGesture(scene); tick(8000);
    assert.equal(run.notice,msg);
    run.waiting = false;
    tick(1,3); tick(3999); assert.equal(run.notice,'');
    tick(1,100);
    assert.deepEqual(stats(),second);
    assert.ok(run.exit);
    assert.equal(run.state.status,'playing');
    const fresh = setup('rna',track);
    fresh.tick(1,63);
    assert.deepEqual([fresh.stage.damageMul,fresh.stage.speedMul,fresh.stage.hp,fresh.stage.maxHp],second);
  });
}
test('terminal RNA crossings never grant healing, campaign mutations or extra writes', () => {
  const initial = writes;
  for (const dead of [true,false]) {
    const {stage,tick,run} = setup('rna','hp');
    if (dead) stage.hp = 0;
    assert.ok(tick(dead ? 1:180000,30));
    assert.equal(run.state.status,'lost');
    assert.equal(stage.hp,dead ? 0:125);
    assert.equal(stage.maxHp,125);
    assert.equal(writes,initial);
  }
});
test('one earned charge: neither stale visits, unrelated bursts, standard damage nor a miss spends it', () => {
  const {run,tick,scene,prepare,lyse,released} = setup('shield');
  const initial = writes;
  prepare();
  const t = run.target, first = run.burstCell;
  assert.equal(Math.hypot(first.x,first.y),330);
  assert.match(run.notice,/лизис/i);
  t.x=first.x+125; t.y=first.y;
  tick();
  assert.equal(run.inLysisWindow,true);
  t.takeDamage(9999); t.takeDamage(999,0,0,'lysis'); lyse(12345); tick();
  assert.equal(t.hp,85);
  assert.equal(t.broken,false);
  run.awaitGesture(scene); lyse(first.id); tick();
  assert.equal(run.burstCell.id, first.id);
  run.waiting=false;
  t.x=first.x+150.01;
  lyse(first.id); t.x=first.x; lyse(first.id); tick();
  assert.ok(!run.state.shieldBroken);
  assert.match(run.notice,/мимо/i);
  const next = run.burstCell;
  assert.notEqual(next.id, first.id);
  t.x=next.x+150; t.y=next.y;
  lyse(first.id); tick();
  assert.ok(!t.broken);
  assert.equal(run.inLysisWindow,true);
  assert.equal(run.notice,'', 'an earlier miss cannot cover a live window');
  assert.equal(run.insideBurstCell,false);
  scene.player.x = next.x;
  scene.player.y = next.y;
  tick();
  assert.equal(run.insideBurstCell,true);
  lyse(next.id); t.x+=1; tick();
  assert.equal(run.state.shieldBroken,true);
  assert.equal(t.hp,85);
  assert.equal(run.burstCell,undefined);
  assert.match(run.notice,/щит/i);
  assert.equal(run.insideBurstCell,false);
  assert.equal(run.state.status,'playing');
  lyse(next.id); tick();
  t.takeDamage(85); tick();
  assert.equal(run.state.status,'won');
  assert.ok(released());
  tick();
  assert.equal(writes,initial+1);
  const retry=setup('shield');
  assert.equal(retry.run.target,undefined);
  assert.equal(retry.run.burstCell,undefined);
});
test('abort and timeout release the marked cell; a burst outside active time is not an unlock',()=>{
  for (const abort of [true,false]) {
    const {run,tick,prepare,lyse,released}=setup('shield');
    prepare();
    const cell=run.burstCell;
    run.target.x=cell.x; run.target.y=cell.y;
    if (abort) run.release();
    lyse(cell.id); tick(run.state.remainingMs+1);
    assert.equal(run.state.status,'lost');
    assert.equal(run.state.shieldBroken,false);
    assert.equal(run.burstCell,undefined);
    assert.ok(released());
  }
});
test('survival is still the unmodified two minute comparison',()=>{
  const {run,tick,stage}=setup('survive','speed');
  tick(60000,50);
  assert.equal(stage.speedMul,1.08);
  assert.equal(run.notice,'');
  assert.equal(run.burstCell,undefined);
  tick(60000); assert.equal(run.state.status,'won');
});

test('RNA mastery measures actual HP loss only on the exit leg, including the arrival frame', () => {
  for (const when of ['before', 'earlier', 'arrival', 'paused', 'none']) {
    const {run,tick,stage,scene} = setup('rna','hp');
    assert.equal(run.masteryEarned,false);
    tick(20,24);
    if (when === 'before') stage.hp -= 30;
    tick(20,31); // jump over both thresholds; the starter heals before the leg
    assert.ok(run.exit);
    assert.equal(run.state.rna,55);
    if (when === 'earlier') {
      stage.hp -= 0.01;
      tick(16);
      stage.hp = stage.maxHp; // a heal must not reverse the lost distinction
    }
    if (when === 'paused') {
      run.awaitGesture(scene);
      stage.hp -= 1;
      tick(2500);
      run.waiting=false;
      tick(12);
    }
    if (when === 'none') {
      scene.player.hurtUntil = 1000; // contact / visual feedback, no actual loss
      tick(2);
    }
    Object.assign(scene.player,run.exit);
    if (when === 'arrival') stage.hp -= 1;
    assert.equal(tick(run.state.remainingMs),true);
    assert.equal(run.state.status,'won');
    const clean = !['earlier', 'arrival'].includes(when);
    assert.equal(run.masteryEarned,clean,when);
    stage.hp = 0;
    tick();
    assert.equal(run.masteryEarned,clean,'final outcome is stable');
  }
});

test('no RNA mastery for an unfinished exit or a timed out, invalid or dead arrival', () => {
  for (const ending of ['timeout','dead','no-exit']) {
    const {run,tick,scene,stage}=setup('rna');
    tick(1,50);
    assert.equal(run.masteryEarned,false);
    if (ending !== 'no-exit') Object.assign(scene.player,run.exit);
    if (ending === 'dead') stage.hp=0;
    assert.equal(tick(run.state.remainingMs + (ending === 'timeout' ? 1 : 0)),true);
    assert.equal(run.state.status,'lost');
    assert.equal(run.masteryEarned,false);
  }
  const control = setup('survive');
  control.tick(120000);
  assert.equal(control.run.masteryEarned,false);
});

test('first marked shield burst earns a distinction on the result even if the pursuer wins', () => {
  for (const first of [true,false]) for (const win of [true,false]) {
    const {run,tick,stage,prepare,lyse}=setup('shield');
    const initial=writes;
    prepare();
    lyse(111);
    lyse(run.burstCell.id,0); // zero damage, not a real attempt
    tick();
    if (!first) {
      lyse(run.burstCell.id);
      tick();
      assert.equal(run.state.shieldBroken,false);
    }
    const cell = run.burstCell;
    run.target.x=cell.x + 150; run.target.y=cell.y;
    lyse(cell.id);
    tick();
    assert.equal(run.state.shieldBroken,true);
    assert.equal(run.masteryEarned,false,'result only');
    if (win) run.target.takeDamage(85); else stage.hp=0;
    tick();
    assert.equal(run.state.status,win ? 'won' : 'lost');
    assert.equal(run.masteryEarned,first);
    assert.equal(writes,initial + Number(win),'no storage of mastery');
    assert.equal(setup('shield').run.masteryEarned,false,'retry is clean');
  }
});

test('shield mastery never counts a burst beyond the active clock boundary', () => {
  for (const extra of [0,1]) {
    const {run,tick,prepare,lyse}=setup('shield');
    prepare();
    const cell=run.burstCell;
    run.target.x=cell.x; run.target.y=cell.y;
    lyse(cell.id);
    tick(run.state.remainingMs+extra);
    assert.equal(run.state.reason,'timeout');
    assert.equal(run.masteryEarned,!extra);
  }
});
