// Local QA only. No forced game state or speed-up. Campaign control is
// entered on a fresh test origin with its initial tutorial already completed.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const base = new URL(process.env.OFELIYA_URL);
const renderer = process.env.RENDERER || 'canvas';
assert.ok(['localhost','127.0.0.1'].includes(base.hostname));
assert.ok(['canvas','webgl'].includes(renderer));
assert.match(process.env.EXPECT_SHA, /^[a-f0-9]{40}$/);

async function check(browser, width, campaign) {
  const height = width === 320 ? 568 : 844;
  const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    return u.origin === base.origin && !u.pathname.startsWith('/api/')
      ? route.continue() : route.fulfill({status:503,body:''});
  });
  if (campaign) await page.addInitScript(() =>
    localStorage.setItem('ofeliya_save_v1',JSON.stringify({runs:1,muted:true,tutorialDone:true})));
  await page.goto(base.href+'?renderer='+renderer);
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  const sha = await page.evaluate(async () => (await (await fetch('/release.json')).json()).release);
  assert.equal(sha,process.env.EXPECT_SHA);
  for (const name of campaign ? ['ofeliya-menu-action-bg'] :
    ['mission-catalog','mission-survive','mission-choice-hp']) {
    const point = await page.evaluate(name => {
      const find = o => o.name === name && o.visible ? o : o.list?.map(find).find(Boolean);
      const b = window.__game.scene.getScene('Menu').children.list.map(find).find(Boolean).getBounds();
      return [b.centerX,b.centerY];
    },name);
    await page.touchscreen.tap(...point);
    if (!campaign) await page.waitForTimeout(270);
  }
  await page.waitForFunction(() => window.__game.scene.isActive('UI'));
  const read = () => page.evaluate(() => {
    const game = window.__game, g = game.scene.getScene('Game'), ui = game.scene.getScene('UI');
    return {renderer:game.renderer.type, mode:game.registry.get('controlMode'),paused:game.scene.isPaused('Game'),
      waiting:g.shortMission?.waiting, ms:g.shortMission?.state.elapsedMs, x:g.player.x,
      joy:game.registry.get('joy'), held:ui.joystick?.active, note:ui.muteText.style.color,
      muted:!!JSON.parse(localStorage.getItem('ofeliya_save_v1') || '{}').muted,
      px:ui.pauseHit.x,py:ui.pauseHit.y};
  });
  const start = await read();
  assert.equal(start.renderer,renderer === 'canvas' ? 1 : 2);
  assert.equal(start.mode,'one-hand');
  assert.equal(start.ms,campaign ? undefined : 0);
  const cdp = await page.context().newCDPSession(page);
  const wait = () => page.waitForTimeout(campaign ? 55 : 180);
  const touch = (type,x,y) => cdp.send('Input.dispatchTouchEvent',
    {type,touchPoints:x === undefined ? [] : [{x,y,id:1}]});
  const tap = async (x,y) => { await page.touchscreen.tap(x,y); await wait(); };
  const resume = async () => {
    await tap(width/2,height*.53);
    assert.equal((await read()).paused,false);
  };
  const pause = [start.px,start.py], mute = [width-16,65];
  const first = width === 320 ? 126 : 136;
  const diagnostic = {};
  if (campaign) {
    // Inspect the existing campaign handlers before any contextual modal.
    // Only normal taps are acceptance criteria here, not a campaign bug.
    await tap(...mute);
    assert.notEqual((await read()).note,start.note,'campaign mute tap');
    await tap(...mute);
    assert.equal((await read()).note,start.note,'campaign restore tap');
    await tap(...pause);
    assert.ok((await read()).paused,'campaign pause');
    await resume();
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({sha,width,renderer,campaign,normalTaps:true}));
    await page.close();
    return;
  }
  // Real taps, including replay after a pause.
  await tap(...pause);
  const frozen = await read();
  assert.equal(frozen.paused,true,'short pause tap');
  await wait();
  assert.equal((await read()).ms,frozen.ms);
  await resume();
  assert.equal((await read()).waiting,true);
  assert.equal((await read()).ms,0);
  await tap(...mute);
  assert.notEqual((await read()).note,start.note,'short mute tap');
  assert.equal((await read()).muted,!start.muted,'mute preference');
  await tap(...mute);
  assert.equal((await read()).note,start.note,'restore sound');
  assert.equal((await read()).muted,start.muted,'restore preference');
  await page.keyboard.down('ArrowRight');
  await page.waitForFunction(x => window.__game.scene.getScene('Game').player.x > x+4,start.x);
  await page.keyboard.up('ArrowRight');
  assert.ok((await read()).ms>0,'keyboard movement');
  await touch('touchStart',110,height-110);
  await touch('touchMove',170,height-110);
  await wait();
  const moving = await read();
  assert.ok(moving.held && moving.joy.x>.95);
  await touch('touchCancel');
  await wait();
  const stopped = await read();
  assert.ok(!stopped.held && !stopped.joy.x && !stopped.joy.y,'stuck movement');
  const attempt = async (name,from,to,cancel=false,clear=false) => {
    const before = await read();
    assert.equal(before.paused,false);
    await touch('touchStart',...from);
    if (to) await touch('touchMove',...to);
    if (clear) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await wait();
    const moving = await read();
    if (from[1] === first) assert.ok(moving.held && moving.joy.y<-.9,'drag was not gameplay');
    await touch(cancel ? 'touchCancel':'touchEnd');
    await wait();
    const after = await read();
    diagnostic[name] = {paused:after.paused, toggled:after.note!==before.note || after.muted!==before.muted};
    if (after.paused) await resume();
    assert.ok(!after.held && !after.joy.x && !after.joy.y,'stuck release');
  };
  await attempt('dragPause',[pause[0],first],pause);
  await attempt('dragMute',[mute[0],first],mute);
  await attempt('muteToPause',mute,pause);
  await attempt('pauseToMute',pause,mute);
  await attempt('cancelPause',pause,null,true);
  await attempt('cancelMute',mute,null,true);
  await attempt('focusLoss',mute,null,false,true);
  // Check pointer identity and reused pointer slots separately from the real touch paths.
  diagnostic.wrongPointer = await page.evaluate(() => {
    const ui=window.__game.scene.getScene('UI'), ink=ui.muteText.style.color;
    const a={id:11,downTime:50}, b={id:12,downTime:50};
    ui.muteText.emit('pointerdown',a);
    ui.muteText.emit('pointerup',b);
    return {paused:window.__game.scene.isPaused('Game'),toggled:ui.muteText.style.color!==ink};
  });
  diagnostic.stalePointer = await page.evaluate(() => {
    const ui=window.__game.scene.getScene('UI'), ink=ui.muteText.style.color;
    const a={id:14,downTime:56};
    ui.muteText.emit('pointerdown',a);
    a.downTime+=4;
    ui.muteText.emit('pointerup',a);
    return {paused:window.__game.scene.isPaused('Game'),toggled:ui.muteText.style.color!==ink};
  });
  // Correct tap must still work after all negative paths.
  await tap(...pause);
  assert.ok((await read()).paused,'pause after cancel');
  await resume();
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({sha,width,renderer,campaign,diagnostic}));
  await page.close();
  return diagnostic;
}
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const results=[];
    for (const width of [320,390]) {
      await check(browser,width,true);
      const missions = await check(browser,width,false);
      results.push({width,missions});
    }
    for(const {width,missions} of results) {
      for (const [caseName,result] of Object.entries(missions))
        assert.deepEqual(result,{paused:false,toggled:false},width+' '+caseName);
    }
    console.log('HUD gesture '+renderer+' PASS');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error);process.exitCode=1; });
