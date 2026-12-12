// Real-clock scripted playtest on an isolated local QA build only.
// EXPECT_SHA=<full sha> MISSION=shield WIDTH=320 UPGRADE=dmg OFELIYA_URL=http://127.0.0.1:5930/ node tests/short-mission-pacing.cjs
// Reads world coordinates via the QA adapter; uses only menu taps and keyboard
// input. No seed, health, actor, clock, score, progression or storage overrides.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const base = new URL(process.env.OFELIYA_URL || 'http://127.0.0.1:5930/');
const id = process.env.MISSION || 'shield', skill = process.env.UPGRADE || 'dmg';
const width = Number(process.env.WIDTH || 390), height = width === 320 ? 568 : 844;
const legacy = process.env.OLD_ROUTE === '1';
const tag = [id, skill, width, legacy ? 'prior' : 'current', process.env.SAMPLE || 1].join('-');
assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
assert.ok(/^[a-f0-9]{40}$/.test(process.env.EXPECT_SHA));
assert.ok(['shield','rna','survive'].includes(id) && ['dmg','speed','hp'].includes(skill));
assert.ok([320,390].includes(width) && (!legacy || id === 'shield'));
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
    await page.touchscreen.tap(...point);
    await page.waitForTimeout(180);
  }
  await page.waitForFunction(() => window.__game.scene.isActive('Game') && window.__game.scene.isActive('UI'));
  const read = () => page.evaluate(legacy => {
    const g = window.__game.scene.getScene('Game'), m = g.shortMission, p = g.player;
    const point = o => o && {x:o.x-p.x,y:o.y-p.y,d:Math.hypot(o.x-p.x,o.y-p.y)};
    const nearest = list => list.map(point).sort((a,b) => a.d-b.d)[0];
    const site = nearest(m.sites.filter(cell => !(m.state.activatedMask & cell.bit)));
    const host = nearest(g.hostCells.snapshot().cells.filter(c => c.active));
    const next = !legacy && site ? site : host;
    const gem = nearest(g.gems.getChildren().filter(c => c.active));
    const enemy = nearest(g.enemies.getChildren().filter(e => e.active && !m.protectedByShield(e)));
    return { ...m.state, saved:m.write, seed:g.runSeed, hp:g.runState.stage.hp, kills:g.runState.run.kills,
      next, enemy, gem, target:point(m.target), exit:point(m.exit) };
  }, legacy);
  const held = new Set();
  async function move(keys) {
    for (const key of held) if (!keys.includes(key)) { await page.keyboard.up(key); held.delete(key); }
    for (const key of keys) if (!held.has(key)) { await page.keyboard.down(key); held.add(key); }
  }
  const before = await read();
  assert.equal(before.elapsedMs, 0);
  assert.equal(before.missionId, id);
  const start = Date.now();
  if (id === 'survive') await move(['ArrowRight']);
  else await page.touchscreen.tap(width/2, height*0.74);
  let lastPhase, nextSample = 13000;
  while (Date.now()-start < before.remainingMs*1.8 + 10000) {
    const s = await read();
    assert.equal(s.seed, before.seed);
    const phase = s.status !== 'playing' ? s.status : id === 'shield'
      ? s.shieldBroken ? 'broken' : s.target ? 'pursuit' : s.activatedMask ? 'second' : 'first'
      : s.exit ? 'exit' : id === 'rna' ? 'collect' : 'hold';
    if (lastPhase !== phase || s.elapsedMs >= nextSample) {
      console.log(JSON.stringify({stamp,tag,phase,wallMs:Date.now()-start,...s}));
      if (s.elapsedMs >= nextSample) nextSample += 15000;
      if (lastPhase !== phase) {
        if (s.status !== 'playing') await page.waitForTimeout(200);
        await snap(phase);
      }
      lastPhase = phase;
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
        if (!s.exit && s.enemy?.d < 58) { dx = -s.enemy.x; dy = -s.enemy.y; }
        else if (goal) { dx = goal.x; dy = goal.y; }
      } else if (!s.shieldBroken && s.next) {
        dx = s.next.x; dy = s.next.y;
      } else if (s.target?.d < 76) {
        if (Math.abs(s.target.x)>Math.abs(s.target.y)) dx = -s.target.x;
        else dy = -s.target.y;
      }
      const threshold = id === 'rna' ? 12 : s.shieldBroken ? 0 : 26;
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
