// Run with DIST=<QA export> EXPECT_SHA=<commit> CHROMIUM_PATH=<browser>.
// Screens are opened by touch; only the RNA pickups and the boss boundary are staged.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(process.env.DIST);
const release = require(path.join(root, 'release.json'));
const expected = process.env.EXPECT_SHA;
assert.ok(expected && release.release === expected);
assert.equal(crypto.createHash('sha256').update(fs.readFileSync(root + '/index.html')).digest('hex'), release.indexSha256);
const base = 'http://127.0.0.1:5858';
const output = process.env.SNAPSHOT_DIR;
if (output) fs.mkdirSync(output, { recursive: true });
const renderer = process.env.RENDERER || 'canvas';

async function check(browser, width, height, route) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, offline: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(14500);
  const failed = [], errors = [], steps = [];
  const key = [width+'x'+height, renderer, route].join('-');
  const checkThat = (ok, message) => { if (!ok) failed.push(message); };
  const snapshot = async (label, data) => {
    steps.push({label, data});
    if (output) await page.screenshot({ path: path.join(output, key+'-'+label+'.png'), scale:'css' });
  };
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.origin !== base) return r.fulfill({ status:200, contentType:'application/javascript', body:'' });
    if (url.pathname.startsWith('/api/')) return r.fulfill({status:503, body:'{}'});
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root+'/') || !fs.existsSync(file)) return r.fulfill({status:404});
    return r.fulfill({path:file});
  });
  await page.addInitScript(() => {
    localStorage.setItem('ofeliya_save_v1',JSON.stringify({ muted:true, runs:1, tutorialDone:true }));
    localStorage.setItem('ofeliya_control_mode_v1','one-hand');
    window.scene = key => window.__game.scene.getScene(key);
    window.findLabel = (sceneKey, name) => {
      const walk = o => !o.visible ? null : o.name === name ? o : o.list?.map(walk).find(Boolean);
      return window.scene(sceneKey).children.list.map(walk).find(Boolean);
    };
  });
  async function tap(name, sceneKey = 'Menu') {
    const args = { name, sceneKey };
    await page.waitForFunction(x => window.findLabel(x.sceneKey,x.name)?.input?.enabled, args);
    const [x,y] = await page.evaluate(x => {
      const b = window.findLabel(x.sceneKey,x.name).getBounds();
      return [b.centerX,b.centerY];
    }, args);
    assert(x>0 && x<width && y>0 && y<height);
    await page.touchscreen.tap(x,y);
    await page.waitForTimeout(240);
  }

  try {
    await page.goto(base+'/?renderer='+renderer+'&video=0', {waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
    assert.equal(await page.evaluate(()=>window.__game.renderer.type), renderer === 'webgl' ? 2 : 1);
    await page.waitForTimeout(550);
    await page.evaluate(() => window.__game.registry.set('runSeedOverride','field-clarity-standard-613'));
    if (route === 'rna') {
      await tap('mission-catalog'); await tap('mission-rna'); await tap('mission-choice-dmg');
      await page.waitForFunction(() => window.findLabel('UI','mission-objective')?.text);
      await page.waitForTimeout(300);
      await page.touchscreen.tap(width/2, height*.72);
      await page.waitForFunction(() => window.scene('Game').shortMission?.state.elapsedMs > 0);
      // Keep incidental enemy drops from changing a threshold under test.
      await page.evaluate(() => { window.scene('Game').nextFireAt = Number.MAX_SAFE_INTEGER; });
      for (const total of [0,24,25,49,50,51]) {
        if (total) await page.evaluate(n => {
          const gs = window.scene('Game');
          gs.spawnGem(gs.player.x,gs.player.y,n-gs.shortMission.state.rna);
        }, total);
        await page.waitForFunction(n => window.scene('Game').shortMission.state.rna>=n,total);
        await page.waitForTimeout(90);
        const a = await page.evaluate(() => {
          const gs = window.scene('Game'), ui = window.scene('UI'), m = gs.shortMission;
          const pos = t => {const b=t.getBounds();return [b.left,b.top,b.right,b.bottom];};
          return { rna:m.state.rna, exit:!!m.exit, objective:ui.missionHint.text, head:ui.levelText.text,
            status:m.state.status, timer:m.state.remainingMs, boost:gs.runState.stage.damageMul,
            title:pos(ui.levelText), hint:pos(ui.missionHint), clock:pos(ui.timerText) };
        });
        assert.equal(a.rna, total);
        assert.equal(a.exit, total>=50);
        assert.equal(a.status,'playing');
        assert.equal(a.boost, total>=25 ? 1.25**2 : 1.25);
        checkThat(a.head === (a.exit?'ВЫХОД':'СБОР'), 'title@'+total+': '+a.head);
        checkThat(a.objective.split('\n')[0] === (a.exit?'Войди в зелёное кольцо':'Собери РНК: '+total+' / 50'), 'goal@'+total);
        checkThat(a.title[2]<a.clock[0] && a.title[0]>=0 && a.hint[0]>0 && a.hint[2]<width, 'HUD bounds@'+total);
        await snapshot('rna'+total, a);
      }
    } else {
      await tap('ofeliya-menu-action-bg');
      await page.waitForFunction(() => window.__game.scene.isActive('UI') && window.scene('Game').runState?.run.timeMs>0);
      if (route==='trophy') {
        // Exercise actual stage transition and guaranteedLegendaryChoices, not hand-written cards.
        await page.evaluate(() => {
          const s=window.scene('Game');
          s.runState.stage.timeMs=s.stageDirector.currentStage.durationMs;
          s.handleStageEvents(s.stageDirector.update(s.runState.stage.timeMs));
          s.wave.boss.takeDamage(Number.MAX_SAFE_INTEGER);
        });
        await page.waitForFunction(()=>window.scene('Game').legendaryRewardPending);
      }
      await page.waitForFunction(() => window.scene('UI').modalOpen && window.scene('Game').awaitingChoice, null, {timeout:28000});
      await page.waitForTimeout(850);
      const offer = await page.evaluate(() => {
        const ui = window.scene('UI'), gs=window.scene('Game');
        const cards=ui.modal.list.filter(c=>c.type==='Container');
        const subtitle=ui.modal.list.find(o=>o.text?.includes('выбери'));
        const items=cards.map((card,i)=>{
          const def=gs.pendingChoices[i];
          const label=card.list.find(o=>o.text===def.desc);
          const plate=card.list.find(o=>o.type==='Rectangle' && o.width>170 && [30,32,42].includes(o.height));
          const effect=card.list[card.list.indexOf(plate)+1];
          const bg=card.list[0].getBounds(), text=label.getBounds(), badge=plate.getBounds();
          return { id:def.id, kind:def.kind, y:bg.centerY, top:bg.top, bottom:bg.bottom,
            height:bg.height, gap:badge.top-text.bottom, name:def.shortName, desc:label.text,
            descSize:parseFloat(label.style.fontSize), effectSize:parseFloat(effect.style.fontSize),
            descLines:label.getWrappedText(label.text).length, maxDesc:label.style.maxLines,
            effectLines:effect.getWrappedText(effect.text).length, maxEffect:effect.style.maxLines };
        });
        return {items, header:subtitle.getBounds().bottom, stage:gs.stageDirector.currentStage.id};
      });
      await snapshot('offer',offer);
      const legendary=route==='trophy';
      assert.equal(offer.items.length,legendary?2:3);
      if (legendary) assert(offer.stage==='heart' && offer.items.every(c=>c.kind==='legendary'));
      let last=offer.header;
      for (const card of offer.items) {
        checkThat(card.top-last>=8.5 && card.bottom<=height-8.5,'stack@'+card.id);
        checkThat(card.gap>=2.5,'gap@'+card.id+': '+card.gap);
        checkThat(card.descSize>=(height<650?11:12) && card.descSize===card.effectSize,'font@'+card.id);
        checkThat(card.descLines<=card.maxDesc && card.effectLines<=card.maxEffect,'text lines@'+card.id);
        last=card.bottom;
      }
      const card=offer.items.at(-1);
      await page.touchscreen.tap(width/2,card.y);
      await page.waitForFunction(() => !window.scene('Game').awaitingChoice);
      if (legendary) assert(await page.evaluate(id=>window.scene('Game').runState.hasLegendary(id),card.id.split(':')[1]));
    }
    assert.deepEqual(errors,[]);
  } catch (e) {
    failed.push(e.message);
    if (output) await snapshot('failure',{});
  } finally {
    if (output) fs.writeFileSync(path.join(output,key+'.json'),JSON.stringify({release,steps,failed,errors}));
    await context.close();
  }
  console.log(key,failed.length ? failed : 'PASS');
  return failed.length;
}
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage']});
  try {
    let failed=0;
    for (const [w,h] of [[320,520],[320,568],[390,844]]) {
      for(const kind of ['rna','mutation','trophy']) failed+=await check(browser,w,h,kind);
    }
    if (failed) process.exitCode=1;
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
