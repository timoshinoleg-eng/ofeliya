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
const cues = [];
let writes = 0;
class ShortMissionStore {
  recordWin() { writes++; return 'saved'; }
}
const { ShortMissionRun } = load('missions/ShortMissionRun',{
  '../../systems/Sfx': { Sfx: { play: name => cues.push(name) } },
  '../Enemy': { Enemy },
  '../DangerEcho': load('DangerEcho',{'./CombatTelegraphLanguage': load('CombatTelegraphLanguage')}),
  '../config': { UI_FONT: 'system-ui' },
  '../RunRng': { generateRunSeed: () => 'test' },
  '../UpgradeSystem': load('UpgradeSystem'),
  './ShortMission': load('missions/ShortMission'),
  './ShortMissionStore': { ShortMissionStore },
});

function setup(id, upgrade = 'dmg') {
  const run = new ShortMissionRun({ id, upgrade });
  const stage = { hp:100, maxHp:100, damageMul:1, speedMul:1 };
  const display = () => new Proxy({
    text:'', visible:false, width:114, height:22, tips:[],
    clear() { this.tips.length=0; return this; },
    fillTriangle(...xy) { this.tips.push(xy); return this; },
    setText(t) { this.text=t; return this; },
    setVisible(v) { this.visible=v; return this; },
    setPosition(x,y) { this.x=x; this.y=y; return this; },
  }, {get: (obj,key) => key in obj ? obj[key] : function () { return this; }});
  const scene = {
    registry:new Map(),
    runState: { stage, hostLysisRadius:150, infectionRadius:58 },
    player: { x:0, y:0, body:{ velocity:{ x:1, y:0 } } }, runSeed:'seed',
    physics:{ world:{ pause(){}, resume(){} } },
    add: { graphics:display, text:display },
    cameras:{ main:{ scrollX:-160, scrollY:-284, width:320, height:568,
      on(name,cb) { assert.equal(name,'followupdate');this.paint=cb; },
      off(name,cb) { assert.equal(name,'followupdate');assert.equal(this.paint,cb);this.paint=undefined; },
    } },
  };
  let next = 0, released = false;
  const hosts = {
    reserveObjectiveCell:() => ++next,
    releaseObjectiveCells:() => {released = true;},
    ensureOpportunityNearPlayer(){},
    snapshot:() => ({cells:[]}),
  };
  run.begin(scene,{ add(){}, getChildren:()=>[] },hosts);
  assert.ok(run.waiting);
  run.waiting = false;
  const tick = (delta=1, pickups=0) => {
    run.rnaGained += pickups;
    const done=run.advance(scene, delta);
    scene.cameras.main.paint?.();
    return done;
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

test('RNA signals are edge-triggered: boost, gate, no duplicate on wait/Retry or death', () => {
  cues.length = 0;
  const a = setup('rna');
  a.tick(1,24); assert.deepEqual(cues, []);
  a.tick(1,1); a.tick(1,24); assert.deepEqual(cues,['levelup']);
  a.tick(1,1); a.tick(1,5); a.run.awaitGesture(a.scene); a.tick(999);
  a.run.waiting = false; a.tick(1); assert.deepEqual(cues,['levelup','exit']);
  const b = setup('rna'); b.tick(3,60); assert.deepEqual(cues,['levelup','exit','exit']);
  const c = setup('rna'); c.stage.hp = 0; c.tick(1,55);
  const d = setup('rna'); d.tick(180001,51);
  assert.deepEqual(cues,['levelup','exit','exit']);
});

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
  assert.match(run.notice,/Взрыв усилен · 1 заряд/i);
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


const aimCopy = 'Автоогонь: цель — ближайший враг';
function brokenShield() {
  const attempt = setup('shield');
  const {run,prepare,tick,lyse,scene} = attempt;
  prepare();
  const cell=run.burstCell, target=run.target;
  assert.match(run.labels[0].text,/^ЩИТ/);
  target.x=cell.x; target.y=cell.y;
  lyse(cell.id);
  tick();
  assert.equal(run.state.shieldBroken,true);
  Object.assign(target,{x:scene.player.x, y:scene.player.y+40});
  run.drawMarker(scene);
  return {...attempt,target,caption:run.labels[0]};
}

test('shield caption follows real HP, stays off the avatar, and preserves offscreen direction', () => {
  const {run,scene,target,tick,caption}=brokenShield();
  assert.equal(caption.text,'ЦЕЛЬ · 85/85');
  assert.ok(caption.visible && Math.abs(caption.y-scene.player.y)>=28);
  assert.ok(Math.abs(caption.y-target.y)>=28);
  target.takeDamage(12.5);
  tick();
  assert.equal(caption.text,'ЦЕЛЬ · 72,5/85');
  target.x=600;
  target.takeDamage(72.49);
  tick();
  assert.equal(caption.text,'ЦЕЛЬ · 0,1/85');
  assert.equal(run.marker.tips.length,1);
  const [tip, ,base] = run.marker.tips[0];
  assert.ok(tip > base && tip <= 160 - 4, 'vector pointer points right and fits');
  assert.ok(caption.x+caption.width/2 <= 160-4);
  assert.ok(run.target.hp > 0);
});

test('stalled marked HP shows one brief hint, not contact advice or a permanent banner', () => {
  const {run,tick,target}=brokenShield();
  tick(5999); assert.equal(run.notice,'');
  target.takeDamage(3); tick();
  tick(5999); assert.equal(run.notice,'');
  target.takeDamage(0); tick();
  assert.equal(run.notice,aimCopy);
  tick(3999); assert.equal(run.notice,aimCopy);
  tick(); assert.equal(run.notice,'');
  target.takeDamage(1); tick(); tick(12000);
  assert.equal(run.notice,'');
  assert.equal(run.target.hp,81);
});

test('manual aim and actual damage cancel the hint; waiting never consumes the delay', () => {
  for (const byStick of [true,false]) {
    const {run,tick,target,scene}=brokenShield();
    scene.registry.set('aimJoy',{x:0,y:0.18});
    tick(7000); assert.equal(run.notice,'');
    scene.registry.set('aimJoy',{x:0.17,y:0});
    tick(5000); run.awaitGesture(scene); tick(20000);
    assert.equal(run.notice,'');
    run.waiting=false;
    tick(999); assert.equal(run.notice,'');
    tick(); assert.equal(run.notice,aimCopy);
    if (byStick) scene.registry.set('aimJoy',{x:0.3,y:0}); else target.takeDamage(0.5);
    tick(); assert.equal(run.notice,'');
    scene.registry.delete('aimJoy'); tick(12000); assert.equal(run.notice,'');
  }
});

test('shield readout clears at every ending, fresh attempts can see a fresh hint', () => {
  for (const ending of ['win','death','timeout','release']) {
    const {run,tick,target,stage,caption}=brokenShield();
    tick(6200); assert.equal(run.notice,aimCopy);
    if (ending==='release') run.release();
    else {
      if (ending==='win') target.takeDamage(85);
      if (ending==='death') stage.hp=0;
      assert.equal(tick(ending==='timeout'?run.state.remainingMs+1:1),true);
    }
    assert.equal(caption.visible,false);
    assert.equal(run.notice,'');
  }
});

for(const [w,h] of [[320,520],[320,568],[390,844]]) {
  test('objective labels avoid player, header and each other through approaches '+w+'×'+h,()=>{
    for(const mode of ['shield','rna']) {
      const {run,scene,tick}=setup(mode);
      if(mode==='rna') tick(1,50);
      const cam=scene.cameras.main;
      Object.assign(cam,{scrollX:57,scrollY:-46,width:w,height:h});
      for(const playerY of [h/2,180,h-60]) for(let oct=0;oct<8;oct++){
        const px=cam.scrollX+w/2,py=cam.scrollY+playerY;
        Object.assign(scene.player,{x:px,y:py});
        for(let step=0;step<=120;step+=4){
          const point={x:px+step*Math.cos(oct*Math.PI/4),y:py+step*Math.sin(oct*Math.PI/4)};
          if(mode==='rna')run.exit=point;
          else for(const site of run.sites) Object.assign(site,point);
          run.drawMarker(scene);
          for(const l of run.labels){
            assert.ok(l.visible && l.y>=cam.scrollY+152 && l.y<=cam.scrollY+h-16);
            assert.ok(l.x-l.width/2>=cam.scrollX+4&&l.x+l.width/2<=cam.scrollX+w-4);
            assert.ok(Math.abs(l.y-py)>=38 || Math.abs(l.x-px)>=l.width/2+27,
              JSON.stringify({mode,playerY,oct,step,x:l.x-px,y:l.y-py}));
          }
          if(mode==='shield')assert.ok(Math.abs(run.labels[0].y-run.labels[1].y)>=24);
        }
      }
    }
  });
}
test('native pointers: all octants, no text arrows, stale pointers cleared',()=>{
  const {run,scene,tick}=setup('rna');
  tick(1,50);
  for(let oct=0;oct<8;oct++){
    const a=oct*Math.PI/4,u=Math.cos(a),v=Math.sin(a);
    run.exit={x:u*1000,y:v*1000};
    run.drawMarker(scene);
    const l=run.labels[0];
    assert.equal(l.text,'ВЫХОД'); assert.equal(run.marker.tips.length,1);
    const [x,y,bx,by,cx,cy]=run.marker.tips[0];
    const dx=x-(bx+cx)/2,dy=y-(by+cy)/2;
    assert.ok(dx*u+dy*v>7 && Math.abs(dx*v-dy*u)<.01,'points at octant '+oct);
    for(const n of [x,bx,cx])assert.ok(n<=156&&n>l.x+l.width/2-1);
    for(const n of [y,by,cy])assert.ok(n>=-144&&n<=270);
  }
  run.exit={x:15,y:68};
  run.drawMarker(scene);
  assert.equal(run.marker.tips.length,0);
});

test('camera lead and postupdate movement do not expose stale marker positions or callbacks',()=>{
  const {scene,run,tick}=setup('shield');
  const cam=scene.cameras.main;
  Object.assign(run.sites[0],{x:1200,y:-900});
  Object.assign(run.sites[1],{x:0,y:96});
  tick();
  const old=JSON.stringify([run.state,run.insideBurstCell,run.notice]);
  // One dropped frame: at update the label was clear. Arcade syncs the sprite at
  // postupdate and Camera.preRender follows it before visibility is evaluated.
  scene.player.y=18;
  cam.scrollY+=25;
  cam.paint?.();
  assert.ok(run.labels[0].y-cam.scrollY>=152);
  assert.ok(Math.abs(run.labels[1].y-scene.player.y)>=42);
  assert.equal(JSON.stringify([run.state,run.insideBurstCell,run.notice]),old);
  run.release();
  assert.equal(cam.paint,undefined);
  run.release();
});

// Independent 320x568 field probe, player (160,284), site (66,314).
// Keep the marker's original size; never clear a ray by shrinking the caption.
for (const id of ['shield','rna']) {
  test('a label yields only to a warning with a clear second position: '+id,()=>{
    const {run,scene,tick,lyse}=setup(id);
    const site={x:-94,y:30};
    if(id==='shield'){
      lyse(1);tick();assert.equal(run.state.activatedMask,1);
      Object.assign(run.sites[1],site);
    }else{
      tick(1,50);
      Object.assign(run.exit,site);
    }
    const label=run.labels[id==='shield'?1:0];
    Object.assign(label,{width:id==='shield'?74:58,height:23});
    scene.time={now:1339.285714};
    const live=[];
    run.enemies={getChildren:()=>live};
    const ray=(x,y)=>({kind:'runner',active:true,getDangerEcho(t){
      assert.equal(t,scene.time.now);
      const n=Math.hypot(x,y);
      return {shape:'lane',x,y,dirX:-x/n,dirY:-y/n,start:18,end:154,
              radius:0,level:'dangerous',scale:.96,alpha:.58};
    }});
    const paint=()=>{scene.cameras.main.paint();assert.ok(label.visible);return label.y};
    const preferred=paint(), original=JSON.stringify(run.state);
    assert.ok(preferred<0);
    const upper=ray(-116,-26), lower=ray(-119,118);
    live.push(lower);
    assert.equal(paint(),preferred,'do not move into an opposite charge');
    live[0]=upper;
    assert.ok(paint()>60,'move below the objective rather than hide the upper charge');
    live.push(lower);
    assert.equal(paint(),preferred,'both blocked: keep existing label priority');
    live[1]={kind:'brute',active:true,getDangerEcho:()=>({
      shape:'radial',x:-94,y:147,radius:58,start:0,end:0,dirX:0,dirY:0,level:'dangerous'
    })};
    assert.equal(paint(),preferred,'do not move into a radial warning');
    upper.active=false;live.splice(1);
    assert.equal(paint(),preferred);
    assert.equal(JSON.stringify(run.state),original);
  });
}

test('collect visible threat geometry at most once per paint, not per candidate/label',()=>{
  for(const mode of ['rna','shield']){
    const {run,scene,tick}=setup(mode);
    let scans=0,cues=0;
    scene.time={now:1339};
    const group=[
      {kind:'runner',active:true,getDangerEcho(){cues++;return null}},
      {kind:'swarm',active:true,getDangerEcho(){assert.fail('ordinary swarm')}},
      {kind:'runner',active:false,getDangerEcho(){assert.fail('inactive actor')}},
    ];
    run.enemies={getChildren(){scans++;return group}};
    if(mode==='rna'){
      scene.cameras.main.paint();
      assert.equal(scans,0,'no pass before RNA reaches the exit phase');
      tick(1,50);
    }else scene.cameras.main.paint();
    assert.equal(scans,1);
    assert.equal(cues,1);
    run.release();
    assert.equal(scene.cameras.main.paint,undefined);
    assert.equal(run.warnings.length,0);
  }
});
