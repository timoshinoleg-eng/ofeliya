// Local-only QA for mission interruptions; no production URLs, accounts or bot API.
// Use the exact QA-enabled build. Only the labelled boundary fixture jumps time.
const assert = require('node:assert/strict');
const base = new URL(process.env.OFELIYA_URL);
const renderer = process.env.RENDERER || 'canvas';
assert.ok(base.protocol === 'http:' && base.hostname === '127.0.0.1');
assert.ok(['canvas','webgl'].includes(renderer));
assert.match(process.env.EXPECT_SHA,/^[a-f0-9]{40}$/);
const failures = [];
const { chromium } = require('playwright-core');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
// A disposable local process, and only its profile and debugger.
// Regular Playwright contexts force focus emulation and can hide visibility changes.
async function disposable(verify) {
  const profile = await mkdtemp(join(tmpdir(),'ofeliya-lifecycle-'));
  const child = spawn(process.env.CHROMIUM_PATH, [
    '--no-sandbox','--disable-dev-shm-usage','--headless','--no-first-run','--disable-extensions',
    '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','about:blank'
  ],{stdio:['ignore','ignore','pipe']});
  let b;
  try {
    const endpoint = await new Promise((resolve,reject) => {
      const timer=setTimeout(()=>reject(Error('No local Chromium debugger')),10000);
      child.once('error',reject);
      child.once('exit',()=>{clearTimeout(timer);reject(Error('Early browser exit'));});
      let data='';
      child.stderr.on('data',bytes=>{
        data+=bytes;
        const m=data.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)\s/);
        if (m) {clearTimeout(timer);resolve(m[1]);data='';}
      });
    });
    b = await chromium.connectOverCDP(endpoint,{noDefaults:true});
    const ctx=b.contexts()[0], page=ctx.pages()[0] || await ctx.newPage();
    const cdp=await ctx.newCDPSession(page);
    await verify(ctx,page,cdp);
  } finally {
    if (b) await b.close();
    if (child.exitCode===null && !child.signalCode) {
      const exit=once(child,'exit');child.kill();await exit;
    }
    await rm(profile,{recursive:true,force:true,maxRetries:3});
  }
}

async function test(width,ctx,page,cdp) {
  const height = width === 320 ? 568 : 844;
  page.setDefaultTimeout(12000);
  const log = (label,value) => console.log(JSON.stringify({width,renderer,label,value}));
  const expect = (label,ok,evidence) => {
    log(label,{ok,evidence});
    if(!ok) failures.push([width,renderer,label]);
  };
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
  const errors=[], requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*', route => {
    const u=new URL(route.request().url());
    if(u.pathname.startsWith('/api/')) requests.push(u.pathname);
    return u.origin===base.origin && !u.pathname.startsWith('/api/') ?
      route.continue() : route.fulfill({status:503,body:''});
  });
  await page.addInitScript(() => {
    window.events=[];
    for(const type of ['blur','focus','pageshow','pagehide','freeze','resume','visibilitychange']) {
      window.addEventListener(type,e=>{
        if (e.target!==window && e.target!==document) return;
        const m=window.__game?.scene?.getScene('Game')?.shortMission;
        window.events.push({type:e.type,trusted:e.isTrusted,hidden:document.hidden,focus:document.hasFocus(),
          ms:m?.state.elapsedMs,hp:window.__game?.scene?.getScene('Game')?.runState?.stage?.hp});
      },true);
    }
    window.findButton = (key,name) => {
      const find=o=>o.name===name && o.visible && o.input?.enabled ? o : o.list?.map(find).find(Boolean);
      return window.__game?.scene.getScene(key)?.children.list.map(find).find(Boolean);
    };
    window.localWrites=[];
    for(const method of ['setItem','removeItem']) {
      const f=Storage.prototype[method];
      Storage.prototype[method]=function(key,...rest){
        if(this===localStorage) window.localWrites.push([method,key]);
        return f.call(this,key,...rest);
      };
    }
  });
  const menu=()=>page.waitForFunction(()=>window.__game?.scene.isActive('Menu'));
  const scene=async()=>page.evaluate(()=>{
    const s=window.__game.scene, m=s.getScene('Game')?.shortMission;
    if(s.isActive('Menu')) return window.findButton('Menu','mission-choice-dmg')?'choices':
      window.findButton('Menu','mission-shield')?'catalog':'menu';
    return window.findButton('UI','mission-retry')?'result':s.isPaused('Game')?'paused':
      m?.waiting?'waiting':m?.state.status || 'unknown';
  });
  const reset=async()=>{
    await page.goto(base.href+'?renderer='+renderer);
    await menu();
    await page.waitForTimeout(190);
    const stamp=await page.evaluate(async()=>[(await (await fetch('/release.json')).json()).release,
      innerWidth,innerHeight,window.__game.renderer.type]);
    assert.deepEqual(stamp,[process.env.EXPECT_SHA,width,height,renderer==='webgl'?2:1]);
    const openEvents=await page.evaluate(()=>window.events.filter(e=>e.type==='pageshow'));
    assert.ok(openEvents.some(e=>e.trusted && !e.hidden),'no visible pageshow');
    return openEvents;
  };
  const read=async()=>page.evaluate(()=>{
    const g=window.__game, ui=g.scene.getScene('UI'),s=g.scene.getScene('Game'),m=s.shortMission;
    return {ms:m.state.elapsedMs,waiting:m.waiting,hp:s.runState.stage.hp,paused:g.scene.isPaused('Game'),
      x:s.player.x,y:s.player.y,held:ui.joystick?.active,joy:g.registry.get('joy'),
      note:ui.muteText.style.color,pausedAt:[ui.pauseHit.x,ui.pauseHit.y],
      status:m.state.status,reason:m.state.reason,id:m.state.missionId,save:m.write};
  });
  const events=()=>page.evaluate(()=>window.events.splice(0));
  const saved=()=>page.evaluate(()=>({
    writes:window.localWrites.filter(([,k])=>k.startsWith('ofeliya.short-mission.')),
    wins:JSON.parse(localStorage.getItem('ofeliya.short-mission.survive.v1') || '{"runIds":[]}').runIds.length,
    campaign:window.localWrites.filter(([,k])=>/^ofeliya[._]/.test(k) && !k.startsWith('ofeliya.short-mission.') &&
      k!=='ofeliya_startup_trace_history_v1')
  }));
  const clear=()=>page.evaluate(()=>{window.localWrites=[];});
  const touch=(type,pt)=>cdp.send('Input.dispatchTouchEvent',
    {type,touchPoints:pt?[{x:pt[0],y:pt[1],id:1}]:[]});
  const down=pt=>touch('touchStart',pt),move=pt=>touch('touchMove',pt),up=()=>touch('touchEnd');
  const tap=async(pt,ms=240)=>{await down(pt);await up();await sleep(ms);};
  const point=async(name,key='Menu')=>{
    await page.waitForFunction(([key,name])=>!!window.findButton(key,name),[key,name]);
    return page.evaluate(([key,name])=>{
      const b=window.findButton(key,name).getBounds();return [b.centerX,b.centerY];
    },[key,name]);
  };
  const button=async(name,key)=>tap(await point(name,key));
  const open=async(id)=>{
    await clear();
    await button('mission-catalog');
    await button('mission-'+id);
    await button('mission-choice-dmg');
    await page.waitForFunction(()=>window.__game.scene.isActive('UI'));
    const s=await read();
    assert.ok(s.id===id && s.waiting && s.ms===0);
    return s;
  };
  const start=[width/2,height*.72],right=[width/2+42,height*.72];
  const run=async(t=0)=>page.waitForFunction(t=>window.__game.scene.getScene('Game').shortMission.state.elapsedMs>t,t);
  const checkpoint=async()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>
    /^ofeliya[._]/.test(k) && !k.startsWith('ofeliya.short-mission.') && k!=='ofeliya_startup_trace_history_v1')));
  log('launch',await reset());
  const before=await checkpoint();
  await open('rna');
  await down(start);await move(right);await run();
  assert.ok((await read()).held,'stick must be engaged before background');
  await events();
  await cdp.send('Page.setWebLifecycleState',{state:'frozen'});
  await sleep(600);
  await cdp.send('Page.setWebLifecycleState',{state:'active'});
  await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await sleep(250);
  const resumed=await read(),life=await events();
  const hit=life.find(e=>e.type==='visibilitychange' && e.hidden);
  const actual=life.filter(e=>['visibilitychange','freeze','resume'].includes(e.type));
  assert.deepEqual(actual.map(e=>[e.type,e.trusted,e.hidden]),[
    ['visibilitychange',true,true],['freeze',true,true],['resume',true,true],['visibilitychange',true,false]]);
  await up();await sleep(250);
  const released=await read();
  expect('held-gesture-hidden-frozen-return',resumed.waiting && !resumed.held && !resumed.joy.x &&
    !resumed.joy.y && resumed.ms===hit.ms && resumed.hp===hit.hp && released.ms===hit.ms && released.waiting &&
    released.x===resumed.x && released.y===resumed.y,{life,resumed,released});
  await tap(start);
  await run(released.ms);
  const after=await read();
  expect('fresh-gesture',!after.waiting && after.ms>released.ms,after.ms);
  // A real focus transfer to a same-page empty frame, not a hidden tab.
  await events();
  await down([width-16,65]);
  const blur=()=>page.evaluate(()=>{
    const frame=document.createElement('iframe');
    frame.style.cssText='position:fixed;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    document.body.append(frame);
    frame.focus();
    frame.remove();
    window.focus();
  });
  await blur();
  await up();await sleep(165);
  const focus=await events(), postBlur=await read();
  expect('blur-disarms-note',focus.some(e=>e.type==='blur' && e.trusted && !e.hidden) &&
    focus.some(e=>e.type==='focus' && e.trusted && !e.hidden) && postBlur.note===after.note,{focus,postBlur});
  await tap(after.pausedAt);
  const paused=await read();
  assert.ok(paused.paused);
  await events();
  const cycle=async()=>{
    await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:false});
    await sleep(460);
    await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
    await sleep(180);
    const v=(await events()).filter(e=>e.type==='visibilitychange');
    assert.deepEqual(v.map(e=>[e.hidden,e.trusted]),[[true,true],[false,true]]);
    return v;
  };
  const pausedLife=await cycle();
  expect('manual-pause-remains',await scene()==='paused' && (await read()).ms===paused.ms,pausedLife);
  await tap([width/2,height*.53]);
  const rearmed=await read();
  expect('resume-requires-touch',rearmed.waiting && !rearmed.paused && rearmed.ms===paused.ms,rearmed);
  await tap(start);await run(paused.ms);
  await tap(paused.pausedAt);
  await tap([width/2,height*.63]);
  await menu();
  const left=await saved();
  expect('abort-no-save',!left.wins && !left.writes.length && !left.campaign.length,left);
  assert.deepEqual(await checkpoint(),before);

  // The only game-state fixture: jump the controller to one millisecond
  // before the active limit. The real next combat tick determines the result.
  // These are boundary and interaction tests, not real-time duration measurements.
  const atLimit=async (id)=>{
    await open(id);
    await down(start);
    await move([width/2,height/2-38]);
    await run();
    assert.ok((await read()).held);
    await page.evaluate(()=>{
      const m=window.__game.scene.getScene('Game').shortMission;
      m.controller.advance({activeDeltaMs:m.state.remainingMs-1,hp:1});
    });
    const retry=await point('mission-retry','UI');
    // Release the same active finger directly over retry, without a new touch.
    await move(retry);
    await up();await sleep(330);
    const state=await scene();
    expect(id+'-finger-release-over-retry',state==='result',state);
    assert.equal(state,'result');
    const terminal=await read(), record=await saved();
    const expected={rna:180000,shield:240000,survive:120000}[id];
    const win=id==='survive';
    const text=await page.evaluate(()=>window.__game.scene.getScene('UI').children.list.find(o=>
      o.name==='mission-panel').list.filter(o=>o.text).map(o=>o.text).slice(0,2));
    expect(id+'-boundary',terminal.ms===expected &&
      terminal.status===(win?'won':'lost') && terminal.reason===(win?'completed':'timeout') &&
      text[1].includes(win?'Результат сохранён на устройстве.':'Время вышло.') &&
      record.writes.length===Number(win) && !record.campaign.length,{terminal,record,text});
    return retry;
  };
  const resetIfNeeded=async()=>{
    if(await scene()!=='menu') await reset();
    assert.equal(await scene(),'menu');
  };
  const rnaRetry=await atLimit('rna');
  await events();
  const timeoutEvents=await cycle();
  expect('timeout-stable-after-visibility',await scene()==='result' && !(await saved()).writes.length,timeoutEvents);
  await down(rnaRetry);await sleep(120);await touch('touchCancel');await sleep(380);
  let destination=await scene();
  expect('cancelled-retry-stays-on-result',destination==='result',destination);
  if(destination==='result') await tap(rnaRetry);
  if(await scene()==='choices'){
    await button('mission-choice-hp');
    await page.waitForFunction(()=>window.__game.scene.isActive('UI'));
    const initial=await read();
    expect('retry-fresh-clock',initial.ms===0 && initial.waiting && initial.id==='rna',initial);
    await tap(initial.pausedAt);await tap([width/2,height*.63]);await menu();
    assert.deepEqual((await saved()).writes,[]);
  }
  await resetIfNeeded();
  const shieldRetry=await atLimit('shield');
  await tap(shieldRetry,65);await tap(shieldRetry,450);
  destination=await scene();
  expect('retry-double-tap-requires-choice',destination==='choices' && !(await saved()).writes.length,destination);
  await resetIfNeeded();
  const surviveRetry=await atLimit('survive');
  const winStorage=await saved();
  await events();
  await cycle();
  expect('win-no-rewrite-after-return',await scene()==='result' &&
    JSON.stringify(await saved())===JSON.stringify(winStorage),await saved());
  // A press begun before interruption must not select a result action on release.
  await down(surviveRetry);
  const oldPress=await cycle();
  await up();await sleep(390);
  destination=await scene();
  expect('interrupted-press-on-retry',destination==='result',{destination,oldPress});
  const endStorage=await saved();
  expect('single-write',endStorage.wins===1 && endStorage.writes.length===1 && !endStorage.campaign.length,endStorage);
  await reset();
  assert.equal((await saved()).wins,1,'survival record lost or duplicated');
  assert.deepEqual(await checkpoint(),before,'campaign profile changed');
  // These isolated taps are browser-level cancellations, not a game pause or an ordinary tap.
  await clear();
  const cancelOn=async name=>{
    await down(await point(name));await sleep(85);
    await touch('touchCancel');await sleep(410);
    return scene();
  };
  // Monitor the separate MenuScene entry control. It is outside the panel change.
  // Log it separately so a pre-existing issue is not hidden by the panel result.
  destination=await cancelOn('mission-catalog');
  log('outside-panel-menu-entry-after-cancel',{destination,expected:'menu'});
  if(destination==='menu') await button('mission-catalog');
  destination=await cancelOn('mission-shield');
  expect('cancelled-card-stays-in-catalog',destination==='catalog',destination);
  if(destination==='catalog') await button('mission-shield');
  destination=await cancelOn('mission-choice-dmg');
  expect('cancelled-bonus-stays-on-choice',destination==='choices',destination);
  const cancelled=await saved();
  expect('cancel-no-save',!cancelled.writes.length && !cancelled.campaign.length,cancelled);

  // A separate focus change without hiding the document.
  await reset();
  await clear();
  await button('mission-catalog');
  const card=await point('mission-rna');
  await events();
  await down(card);await blur();await up();await sleep(250);
  const trace=await events();
  destination=await scene();
  expect('blur-cancels-card',destination==='catalog' && trace.some(e=>e.trusted && e.type==='blur'),{destination,trace});
  const key=async key=>{await page.keyboard.press(key);await sleep(170);};
  if(destination==='choices') await key('Escape');
  assert.equal(await scene(),'catalog');
  const other=await point('mission-shield');
  await down(card);await move(other);await up();await sleep(160);
  expect('release-on-different-card',await scene()==='catalog',await scene());
  await down(card);await move(other);await move(card);await up();await sleep(160);
  expect('move-off-and-back-is-not-tap',await scene()==='catalog',await scene());
  // Keyboard still uses MenuKeyboard, not synthetic pointer callbacks.
  await key('ArrowDown');await key('Enter');
  expect('keyboard-enter',await scene()==='choices',await scene());
  await key('Escape');
  expect('keyboard-back',await scene()==='catalog',await scene());
  await key('ArrowDown');await key('ArrowDown');await key('Space');
  await key('ArrowDown');await key('Enter');
  await page.waitForFunction(()=>window.__game.scene.isActive('UI'));
  const armed=await read();
  expect('keyboard-space-bonus',armed.waiting && !armed.ms && armed.id==='rna',armed);
  await key('ArrowRight');
  await run();
  const playing=await read();
  expect('keyboard-resume',!playing.waiting && playing.ms>0 && !(await saved()).writes.length,playing.ms);

  assert.deepEqual(errors,[]);
  assert.deepEqual(requests.filter(url=>/score|quest|season|grant|run-token/.test(url)),[]);
}
(async()=>{
  for(const width of [320,390]) await disposable((...args)=>test(width,...args));
  console.log('Unexpected outcomes: '+JSON.stringify(failures));
  if (failures.length) process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});
