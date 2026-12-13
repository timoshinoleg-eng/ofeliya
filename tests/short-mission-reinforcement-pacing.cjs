// Real-clock scripted playtest on an isolated local QA build only.
// EXPECT_SHA=<full sha> MISSION=shield WIDTH=320 UPGRADE=dmg OFELIYA_URL=http://127.0.0.1:5930/ node tests/short-mission-reinforcement-pacing.cjs
// Reads world coordinates via the QA adapter; uses only menu taps and keyboard
// input. MATCHED_SEED opts into a single fixed seed before starting a local QA
// run. No health, actor, clock, score, progression or storage overrides.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const base = new URL(process.env.OFELIYA_URL || 'http://127.0.0.1:5930/');
const id = process.env.MISSION || 'shield', skill = process.env.UPGRADE || 'dmg';
const press = process.env.SHIELD_PRESS === '1';
const width = Number(process.env.WIDTH || 390), height = width === 320 ? 568 : 844;
const pairedSeed = process.env.MATCHED_SEED;
if (pairedSeed !== undefined) assert.match(pairedSeed, /^[a-f0-9]{16}$/);
const lure = process.env.LURE === '1';
const tag = [id, skill, width, press ? 'press' : lure ? 'lure' : 'prior', process.env.SAMPLE || 1].join('-');
assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
assert.ok(/^[a-f0-9]{40}$/.test(process.env.EXPECT_SHA));
assert.ok(['shield','rna','survive'].includes(id) && ['dmg','speed','hp'].includes(skill));
assert.ok(!press || (lure && pairedSeed), 'SHIELD_PRESS requires a paired lure trial');
assert.ok([320,390].includes(width) && (!lure || id === 'shield'));
assert.ok(/^[a-z0-9-]+$/.test(tag));

async function check(browser) {
  const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === base.origin && !url.pathname.startsWith('/api/') ?
      route.continue() : route.fulfill({status:503,body:''});
  });
  await page.goto(base.href + '?renderer=canvas');
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  const stamp = await page.evaluate(async () => (await (await fetch('/release.json')).json()).release);
  assert.equal(stamp, process.env.EXPECT_SHA);
  assert.equal(await page.evaluate(() => window.__game.renderer.type), 1);
  const snap = async name => {
    if (process.env.SNAPSHOT_DIR) await page.screenshot({path:process.env.SNAPSHOT_DIR + '/' + tag + '-' + name + '.png'});
  };
  for (const name of ['mission-catalog', 'mission-' + id, 'mission-choice-' + skill]) {
    const point = await page.evaluate(name => {
      const find = obj => obj.name === name ? obj : obj.list?.map(find).find(Boolean);
      const item = window.__game.scene.getScene('Menu').children.list.map(find).find(Boolean);
      if (!item) throw Error(name);
      const box = item.getBounds();
      return [box.centerX,box.centerY];
    }, name);
    if (pairedSeed && name === 'mission-choice-' + skill) {
      await page.evaluate(seed => window.__game.registry.set('runSeedOverride', seed), pairedSeed);
    }
    await page.touchscreen.tap(...point);
    await page.waitForTimeout(180);
  }
  await page.waitForFunction(() => window.__game.scene.isActive('Game') && window.__game.scene.isActive('UI'));
  const read = () => page.evaluate(() => {
    const g = window.__game.scene.getScene('Game'), m = g.shortMission, p = g.player;
    const point = o => o && {x:o.x-p.x,y:o.y-p.y,d:Math.hypot(o.x-p.x,o.y-p.y)};
    const nearest = list => list.map(point).sort((a,b) => a.d-b.d)[0];
    const site = nearest(m.sites.filter(cell => !(m.state.activatedMask & cell.bit)));
    const host = nearest(g.hostCells.snapshot().cells.filter(c => c.active));
    const next = site || host;
    const gem = nearest(g.gems.getChildren().filter(c => c.active));
    const enemy = nearest(g.enemies.getChildren().filter(e => e.active && !m.protectedByShield(e)));
    const near = g.enemies.getChildren().filter(e=>e.active).map(point).filter(t=>t.d<170);
    const stats = g.runState.stage;
    return { near, ...m.state, bonus:m.notice || null, charge:!!m.burstCell,
      trap:point(m.burstCell), inRange:m.inLysisWindow, starter:[stats.damageMul,stats.speedMul,stats.maxHp], saved:m.write, seed:g.runSeed, hp:g.runState.stage.hp, kills:g.runState.run.kills,
      next, enemy, gem, target:point(m.target), exit:point(m.exit) };
  });
  const held = new Set();
  async function move(keys) {
    for (const key of held) if (!keys.includes(key)) { await page.keyboard.up(key); held.delete(key); }
    for (const key of keys) if (!held.has(key)) { await page.keyboard.down(key); held.add(key); }
  }
  const before = await read();
  assert.equal(before.elapsedMs, 0);
  assert.equal(before.missionId, id);
  if (pairedSeed) assert.equal(before.seed, pairedSeed);
  let previous = before;
  let observedLoss = 0;
  let lowHpMs = 0;
  let lowWater = 1;
  let gapMs = 0;
  const start = Date.now();
  if (id === 'survive') await move(['ArrowRight']);
  else await page.touchscreen.tap(width/2, height*0.74);
  let lastPhase, lastBonus, nextSample = 13000;
  while (Date.now()-start < before.remainingMs*1.8 + 10000) {
    const s = await read();
    assert.equal(s.seed, before.seed);
    const phase = s.status !== 'playing' ? s.status : id === 'shield'
      ? s.shieldBroken ? 'broken' : s.target ? 'pursuit' : s.activatedMask ? 'second' : 'first'
      : s.exit ? 'exit' : id === 'rna' ? 'collect' : 'hold';
    // Observe net HP lost between samples, crediting the exact +25 HP starter.
    // Not a hit counter: healing and damage may share a sampling interval.
    const netLoss = previous.hp - s.hp + (s.starter[2] - previous.starter[2]);
    const delta = s.elapsedMs - previous.elapsedMs;
    assert.ok(delta >= 0);
    if (previous.hp < previous.starter[2] * 0.25) lowHpMs += delta;
    gapMs = Math.max(gapMs, delta);
    lowWater = Math.min(lowWater, Math.max(0, s.hp) / s.starter[2]);
    observedLoss += Math.max(0, netLoss);
    previous = s;
    if (lastPhase !== phase || s.elapsedMs >= nextSample || lastBonus !== s.bonus || (pairedSeed && netLoss > 0)) {
      const sample = pairedSeed ? {pairedSeed, observedLoss, lowHpMs, lowWater, gapMs} : {};
      console.log(JSON.stringify({stamp,tag,phase,wallMs:Date.now()-start,...sample,...s}));
      if (s.elapsedMs >= nextSample) nextSample += 15000;
      if (lastPhase !== phase) {
        if (s.status !== 'playing') await page.waitForTimeout(200);
        await snap(phase);
      }
      if (s.bonus && s.bonus !== lastBonus) await snap('earned' + Math.round(s.elapsedMs));
      lastPhase = phase;
      lastBonus = s.bonus;
    }
    if (s.status !== 'playing') {
      assert.equal(s.saved, s.status === 'won' ? 'saved' : null);
      assert.deepEqual(errors, []);
      return;
    }
    if (id !== 'survive') {
      const keys = [];
      let dx = 0, dy = 0;
      if (id === 'rna') {
        const goal = s.exit || s.gem;
        // Select a feasible direction towards the gem/exit while avoiding nearby enemies.
        let best = -Infinity;
        for (const x of [-1,0,1]) for (const y of [-1,0,1]) {
          const scale = 53 / (Math.hypot(x,y) || 1), a=x*scale,b=y*scale;
          let val=goal ? (goal.d-Math.hypot(goal.x-a,goal.y-b)) * (s.exit ? 1.45:1) : -Math.hypot(a,b)*0.1;
          for (const e of s.near) {
            const proj = Math.hypot(e.x-a,e.y-b);
            val -= Math.max(0, 88-proj)**2 / 36;
            val -= Math.max(0, 52-Math.hypot(e.x-a/2,e.y-b/2))**2/18;
          }
          if (val > best) { best=val; dx=a; dy=b; }
        }
      } else if (lure && s.trap && s.target && !s.shieldBroken) {
        // Approach the rim, circle to keep a lead and enter once the pursuer
        // comes into range. All movement uses ordinary keypresses.
        const t = s.trap;
        if (s.inRange || t.d > 105) {
          dx = t.x; dy = t.y;
        } else {
          const theta = Math.atan2(-t.y,-t.x) + 0.63;
          dx = t.x + Math.cos(theta)*89;
          dy = t.y + Math.sin(theta)*89;
        }
      } else if (!s.shieldBroken && s.next) {
        dx = s.next.x; dy = s.next.y;
      } else if (s.shieldBroken && s.target) {
        // Kite through open gaps rather than moving solely away from the target.
        let best=-Infinity;
        for (const x of [-1,0,1]) for (const y of [-1,0,1]) {
          const scale=42/(Math.hypot(x,y)||1), a=x*scale,b=y*scale;
          const target=Math.hypot(s.target.x-a,s.target.y-b);
          // Optional sensitivity check: approach the marked target to reduce
          // interception by nearer enemies at the cost of more contact risk.
          let val = press ? -Math.abs(target - 50) * 2 : -Math.abs(target - 96) * 0.72;
          for (const e of s.near) {
            if (press && Math.abs(e.d-s.target.d)<0.001) continue;
            const proj=Math.hypot(e.x-a,e.y-b);
            val-=Math.max(0,83-proj)**2/27 + Math.max(0,54-Math.hypot(e.x-a/2,e.y-b/2))**2/16;
            if (Math.abs(e.d-s.target.d)>0.5) val-=Math.max(0,target-proj)*0.45;
          }
          if(val>best){ best=val; dx=a; dy=b; }
        }
      }
      const threshold = id === 'rna' ? 12 : s.shieldBroken ? 0 : lure && s.trap ? 15 : 26;
      if (Math.abs(dx)>threshold) keys.push(dx>0?'ArrowRight':'ArrowLeft');
      if (Math.abs(dy)>threshold) keys.push(dy>0?'ArrowDown':'ArrowUp');
      await move(keys);
    }
    await page.waitForTimeout(id === 'survive' ? 180 : id === 'rna' ? 110 : 100);
  }
  throw Error('no terminal state during watchdog interval');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage']});
  try { await check(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
