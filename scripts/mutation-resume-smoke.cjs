// Chromium integration: normal menu and real touch input, deterministic on-field contact.
// Run against a local Vite dev server; no remote identity, scores or game services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const base = new URL(process.env.OFELIYA_BASE_URL || 'http://127.0.0.1:5173/');
assert.ok(['127.0.0.1','localhost','[::1]'].includes(base.hostname), 'local test server only');
const executablePath = process.env.OFELIYA_CHROME_PATH ||
  ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find(fs.existsSync);

async function run(browser, { profile, wait, shield, keyboard, hp, reduced = false, width = 390, height = 844 }) {
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.setDefaultTimeout(12000);
  await page.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.pathname.startsWith('/api/')) return r.fulfill({status: 503, body:'{}'});
    if (url.origin !== base.origin) return r.fulfill({contentType:'application/javascript',body:''});
    return r.continue();
  });
  await page.addInitScript(mode => {
    localStorage.setItem('ofeliya_save_v1', JSON.stringify({muted:true, runs:1, tutorialDone:true}));
    localStorage.setItem('ofeliya_control_mode_v1', mode);
  }, profile);
  await page.goto(base + '?renderer=canvas', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  const start = await page.evaluate(() => {
    const b = window.__game.scene.getScene('Menu').children.list.find(o => o.name === 'ofeliya-menu-action').getBounds();
    return [b.centerX,b.centerY];
  });
  await page.touchscreen.tap(...start);
  await page.waitForFunction(() => {
    const g = window.__game;
    return g.scene.isActive('Game') && g.scene.isActive('UI') && g.scene.getScene('Game').runState.run.timeMs > 0;
  });
  await page.evaluate(() => { window.__game.scene.getScene('Game').queuedLevels = 1; });
  await page.waitForFunction(() => {
    const g = window.__game;
    return g.scene.isPaused('Game') && g.scene.getScene('UI').modalOpen;
  });
  const before = await page.evaluate(({ hp, shield }) => {
    const g = window.__game, gs = g.scene.getScene('Game');
    const enemy = gs.spawnEnemy('swarm',gs.player.x + 3,gs.player.y,false);
    if (!enemy) throw new Error('contact fixture unavailable');
    gs.runState.stage.hp = hp;
    // A partly used window: the next input must NOT renew the full iframe.
    if (shield) gs.player.markHurt(gs.time.now - 180);
    const status = () => ({
      hp: gs.runState.stage.hp, runMs: gs.runState.run.timeMs, now: gs.time.now,
      remaining: Math.max(0, gs.player.hurtUntil - gs.time.now), paused: g.scene.isPaused('Game'),
    });
    window.readStatus = status;
    gs.events.once('postupdate', () => { window.firstTick = status(); });
    gs.events.on('postupdate', () => {
      if (window.contact || gs.runState.stage.hp >= hp) return;
      const flash = gs.cameras.main.flashEffect;
      window.contact = {
        alpha: gs.player.alpha, tintFill: !!gs.player.tintFill,
        cue: !!gs.playerImpactCue?.visible, flash: flash.isRunning ? flash.alpha : 0,
      };
    });
    return { ...status(), dmg: enemy.dmg, mode: g.registry.get('controlMode') };
  }, {hp,shield});
  assert.equal(before.mode, profile);
  await page.waitForFunction(() => {
    const ui = window.__game.scene.getScene('UI');
    const cards = ui.modal.list.filter(o => o.list?.some(c => c.input?.enabled));
    return cards.length && cards.every(o => o.visible && o.alpha >= 0.99);
  });
  await page.waitForTimeout(wait);
  const card = await page.evaluate(() => {
    const g=window.__game, gs=g.scene.getScene('Game'), ui=g.scene.getScene('UI');
    const index = gs.pendingChoices.findIndex(c => !['hp', 'heal', 'regen'].includes(c.id) && c.kind !== 'legendary' && c.kind !== 'evolution');
    const slot = ui.modal.list.filter(o => o.list?.some(c => c.input?.enabled))[index];
    const b = slot.list.find(o => o.input?.enabled).getBounds();
    return [b.centerX,b.centerY];
  });
  await page.touchscreen.tap(...card);
  await page.waitForFunction(() => !window.__game.scene.getScene('UI').modalOpen);
  await page.waitForTimeout(230);
  const held = await page.evaluate(() => ({...window.readStatus(), firstTick:window.firstTick}));
  console.log(JSON.stringify({profile, wait, shield, before, held}));
  assert.equal(held.paused,true,'card release must not resume combat');
  assert.equal(held.remaining,before.remaining);
  assert.equal(held.firstTick,undefined,'not one frame may run');
  assert.equal(held.hp,hp);
  assert.equal(held.runMs,before.runMs);
  await page.touchscreen.tap(width - 15, 60); // HUD
  if (profile === 'dual-move') await page.touchscreen.tap(width / 2, height / 2);
  await page.keyboard.press('x');
  assert.equal(await page.evaluate(() => window.__game.scene.isPaused('Game') &&
    !window.__game.scene.getScene('UI').canResumeFromHost()),true);
  if (keyboard) {
    await page.keyboard.down('ArrowRight');
  } else {
    const session = await page.context().newCDPSession(page);
    const touch = (type, offset) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ id: 2, x: width / 4 + offset, y: height * 0.85 }],
    });
    if (shield) {
      // Capture the first move after the stick listener, in the same event.
      // A natural level-up can reset joy before the next browser round trip.
      await page.evaluate(() => {
        const game = window.__game, ui = game.scene.getScene('UI');
        ui.input.once('pointerdown', down => {
          const id = down.id, startX = down.x;
          ui.input.once('pointermove', move => {
            window.firstStickMove = {
              held: move.isDown && move.id === id,
              dx: move.x - startX,
              x: game.registry.get('joy')?.x,
              blocked: ui.uiBlocked,
            };
          });
        });
      });
    }
    await touch('touchStart', 0);
    if (shield) {
      await touch('touchMove', 30);
      const move = await page.evaluate(() => window.firstStickMove);
      assert.ok(move?.held && move.dx > 0 && move.x > 0 && !move.blocked,
        'first touch owns stick: ' + JSON.stringify(move));
    }
    await touch('touchEnd', 0);
  }
  await page.waitForFunction(() => window.firstTick);
  const first = await page.evaluate(() => window.firstTick);
  console.log(JSON.stringify({profile,first}));
  assert.equal(first.paused,false);
  if (shield) {
    assert.ok(first.hp >= hp,'no loss before remaining iframe expires');
    assert.ok(first.remaining > 0 && first.remaining <= before.remaining,'keep only unspent protection');
  } else {
    await page.waitForFunction(() => !!window.contact);
    const contact = await page.evaluate(() => window.contact);
    console.log(JSON.stringify({ profile, reduced, contact }));
    assert.equal(contact.alpha, 1);
    assert.equal(contact.tintFill, false);
    assert.equal(contact.cue, true);
    assert.ok(reduced ? contact.flash === 0 : contact.flash > 0 && contact.flash <= 0.14);
    if (!reduced) {
      await page.waitForFunction(() => {
        const effect = window.__game.scene.getScene('Game').cameras.main.flashEffect;
        return !effect.isRunning && effect.alpha === 1;
      });
    }
    assert.equal(first.remaining <= 0 || first.hp < hp,true,'no bonus protection');
  }
  if (keyboard) {
    assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').keys.RIGHT.isDown),true);
    await page.keyboard.up('ArrowRight');
  }
  assert.deepEqual(errors,[]);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    for (const spec of [
      {profile:'one-hand', wait:0, shield:true, hp:35},
      {profile:'one-hand', wait:1300, shield:true, hp:35},
      {profile:'two-hand', wait:1300, shield:false, hp:35},
      {profile:'dual-move', wait:120, shield:false, hp:7,width:320,height:568,reduced:true},
      {profile:'one-hand', wait:120, shield:true, keyboard:true, hp:35},
    ]) await run(browser,spec);
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
