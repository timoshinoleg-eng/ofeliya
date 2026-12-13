// Browser integration on local QA builds only. Shortcuts below are fixtures,
// not evidence of wall-clock difficulty, phone frame time or physical input.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const base = new URL(process.env.OFELIYA_URL || 'http://127.0.0.1:5911/');
if (!['localhost','127.0.0.1'].includes(base.hostname)) throw Error('Use a local QA server');
const baseline = process.env.MISSIONS_OFF === '1';
const render = process.env.RENDERER || 'canvas';
const checkpoint = 'ofeliya_run_checkpoint_v1';

async function check(browser, width, height) {
  const ctx = await browser.newContext({ viewport: {width,height}, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [], requests = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  await page.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.pathname.startsWith('/api/')) {
      requests.push(url.pathname);
      return r.fulfill({status:503,body:'{}'});
    }
    if (url.origin !== base.origin) return r.fulfill({status:200,contentType:'application/javascript',body:''});
    return r.continue();
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('ofeliya_save_v1')) localStorage.setItem('ofeliya_save_v1', JSON.stringify({runs:1, muted:true}));
    window.writes = [];
    for (const method of ['setItem','removeItem']) {
      const native = Storage.prototype[method];
      Storage.prototype[method] = function (key, ...args) {
        if (this === localStorage) {
          window.writes.push(key);
          if (method === 'setItem' && window.missionDenied && key.startsWith('ofeliya.short-mission.')) {
            throw new DOMException('simulated quota error', 'QuotaExceededError');
          }
        }
        return native.call(this, key, ...args);
      };
    }
    window.find = (key,name) => {
      const flat = [];
      const visit = obj => { flat.push(obj); if (obj.list) obj.list.forEach(visit); };
      window.__game.scene.getScene(key).children.list.forEach(visit);
      return flat.find(obj => obj.name === name && obj.visible);
    };
  });
  const snap = async name => {
    if (!process.env.SNAPSHOT_DIR) return;
    await page.waitForTimeout(90);
    await page.screenshot({path:process.env.SNAPSHOT_DIR + '/' + width + '-' + render + '-' + name + '.png'});
  };
  const menu = () => page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  async function tap(name, key='Menu') {
    await page.waitForFunction(({name,key}) => window.find(key,name)?.input?.enabled, {name,key});
    const point = await page.evaluate(({name,key}) => {
      const rect = window.find(key,name).getBounds();
      return [rect.centerX,rect.centerY];
    }, {name,key});
    assert.ok(point[0] >= 0 && point[0] < width && point[1] >= 0 && point[1] < height, name+' out of bounds');
    await page.touchscreen.tap(...point);
  }
  await page.goto(base.href + '?renderer=' + render);
  await menu();
  if (process.env.EXPECT_SHA) {
    const stamp = await page.evaluate(async () => (await (await fetch('/release.json')).json()).release);
    assert.equal(stamp, process.env.EXPECT_SHA);
  }
  assert.equal(await page.evaluate(() => window.__game.renderer.type), render === 'webgl' ? 2 : 1, 'wrong renderer');
  assert.equal(await page.evaluate(() => !!window.find('Menu','mission-catalog')), !baseline, 'preview gate');
  const startCampaign = async () => {
    await tap('ofeliya-menu-action-bg');
    await page.waitForFunction(() => window.__game.scene.isActive('Game') && window.__game.scene.isActive('UI'));
    assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').shortMission), null);
  };
  const pressPause = async () => {
    const pause = await page.evaluate(() => {
      const p = window.__game.scene.getScene('UI').pauseHit;
      return [p.x,p.y];
    });
    await page.touchscreen.tap(...pause);
    await page.waitForFunction(() => window.__game.scene.isPaused('Game'));
  };
  const normalLoss = async () => {
    await page.evaluate(() => {
      const s = window.__game.scene.getScene('Game');
      s.player.hurtUntil = 0;
      s.runState.stage.hp = 1;
      s.spawnEnemy('swarm',s.player.x,s.player.y,false);
    });
    await page.waitForFunction(() => window.__game.registry.get('runResult')?.win === false);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.ofeliya_save_v1).runs), 2);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), checkpoint), null);
  };
  await snap("menu");
  await startCampaign();
  if (!baseline) {
    // Preserve a real active campaign checkpoint while testing unrelated short runs.
    await pressPause();
    await page.touchscreen.tap(width/2,height*0.63);
    await menu();
    assert.ok(await page.evaluate(key => localStorage.getItem(key), checkpoint), 'no campaign checkpoint');
    const fingerprint = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) =>
      /^ofeliya[._]/.test(k) && !k.startsWith('ofeliya.short-mission.') && k !== 'ofeliya_startup_trace_history_v1')));
    const before = await fingerprint();
    const missionData = id => page.evaluate(id => {
      const m = window.__game.scene.getScene('Game').shortMission;
      return m ? { ...m.state, waiting:m.waiting, save:m.write } : null;
    }, id);
    const clean = async () => {
      requests.length = 0;
      await page.evaluate(() => { window.writes = []; });
    };
    const isolated = async () => {
      assert.deepEqual(await fingerprint(), before, 'campaign state changed');
      assert.deepEqual(requests.filter(url => /score|quest|season|grant|run-token/.test(url)), []);
      const writes = await page.evaluate(() => window.writes.filter(k =>
        /^ofeliya[._]/.test(k) && !k.startsWith('ofeliya.short-mission.') && k !== 'ofeliya_startup_trace_history_v1'));
      assert.deepEqual(writes, [], 'campaign or other persistent changes during mission');
    };
    const checkExtra = async (scene, expected) => {
      const result = await page.evaluate(scene => {
        const items = window.find(scene,'mission-panel').list;
        const extra = items.find(o => o.name === (scene === 'UI' ? 'mission-mastery' : 'mission-optional'));
        if (!extra) return null;
        const b = extra.getBounds();
        const subtitle = items[2].getBounds();
        const title = items[1].getBounds();
        const btn = items.find(o => o.input && o.name.startsWith('mission-')).getBounds();
        return {text:extra.text, inBounds:b.left >= 4 && b.right <= innerWidth-4 &&
          title.bottom + 2 <= subtitle.top && subtitle.bottom + 2 <= b.top && b.bottom + 7 <= btn.top};
      }, scene);
      assert.deepEqual(result, expected ? {text:expected, inBounds:true} : null, 'optional challenge bounds and copy');
    };
    const open = async (id, from = 'menu') => {
      await clean();
      if (from === 'menu') await tap('mission-catalog');
      if (from === 'menu') await snap('catalog');
      if (from !== 'retry') await tap('mission-' + id);
      await checkExtra('Menu', id === 'rna' ? 'По желанию: от 50 РНК до выхода без урона'
        : id === 'shield' ? 'По желанию: сбить щит с первой попытки' : null);
      if (id !== 'survive' && from !== 'retry') await snap('choices-' + id);
      if (from === 'menu') await snap('choices');
      await page.evaluate(() => window.__game.registry.set('runSeedOverride','short-mission-qa-20261213'));
      await tap('mission-choice-dmg');
      await page.waitForFunction(id => window.__game.scene.isActive('UI') &&
        window.__game.scene.getScene('Game').shortMission?.state.missionId === id, id);
      await page.waitForTimeout(125);
      await snap('start-' + id);
      const hint = await page.evaluate(() => {
        const label = window.find('UI','mission-objective');
        return { w: label.width, text: label.text };
      });
      assert.ok(hint.w <= width - 8 && hint.text.includes('\n'), 'pre-start hint clipped: ' + JSON.stringify(hint));
      const data = await missionData(id);
      assert.equal(data.elapsedMs, 0, 'stale tap started combat');
      assert.equal(data.waiting, true);
      assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').runSeed), 'short-mission-qa-20261213');
      assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').runState.stage.damageMul), 1.25);
      await page.touchscreen.tap(width/2,height*0.72);
      await page.waitForFunction(() => window.__game.scene.getScene('Game').shortMission.state.elapsedMs > 0);
    };
    const finish = async (id, outcome, saved = outcome === 'won' ? 'saved' : null, skill = null) => {
      await page.waitForFunction(() => window.find('UI','mission-retry')?.input?.enabled);
      await snap('result-' + id + '-' + outcome + (saved === 'unavailable' ? '-denied' : ''));
      const result = await missionData(id);
      assert.equal(result.status, outcome, id+' terminal');
      assert.equal(result.save, saved);
      if (id === 'shield') assert.equal(await page.evaluate(() => {
        const m = window.__game.scene.getScene('Game').shortMission;
        return m.labels.some(x => x.visible) || m.marker.visible || !!m.notice ||
          !!window.find('UI','mission-objective');
      }),false,'shield readout over result');
      const count = await page.evaluate(() => window.writes.filter(key => key.startsWith('ofeliya.short-mission.')).length);
      assert.equal(count, outcome === 'won' ? 1 : 0, 'unexpected repeated or missing mission write');
      assert.equal(await page.evaluate(() => !!window.__game.registry.get('runResult')),false);
      await isolated();
      await checkExtra('UI', skill ? 'Мастерство · ' + skill : null);
      console.log(width,id,outcome,result.reason,result.elapsedMs);
    };
    const nearlyOutOfTime = () => page.evaluate(() => {
      // Clock boundary fixture only. Let the real next combat frame evaluate
      // the player's live HP, objectives, terminal UI and all writes.
      const m = window.__game.scene.getScene('Game').shortMission;
      m.controller.advance({ activeDeltaMs: m.state.remainingMs - 1, hp: 1 });
    });
    await open('survive');
    await pressPause();
    const paused = (await missionData()).elapsedMs;
    await page.waitForTimeout(150);
    assert.equal((await missionData()).elapsedMs, paused);
    await page.touchscreen.tap(width/2,height*0.53);
    await page.waitForFunction(() => window.__game.scene.isActive('Game'));
    await page.waitForTimeout(120);
    assert.equal((await missionData()).elapsedMs, paused);
    await page.touchscreen.tap(width/2,height*0.74);
    await page.waitForFunction(t => window.__game.scene.getScene('Game').shortMission.state.elapsedMs > t, paused);
    await page.evaluate(() => {
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
    });
    const background = (await missionData()).elapsedMs;
    await page.waitForTimeout(160);
    assert.equal((await missionData()).elapsedMs, background);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(t => window.__game.scene.getScene('Game').shortMission.state.elapsedMs > t, background);
    await nearlyOutOfTime();
    await finish('survive','won');
    await tap('mission-retry','UI');
    await menu();
    await open('survive','retry');
    await page.evaluate(() => {
      const s = window.__game.scene.getScene('Game');
      s.player.hurtUntil=0;
      s.runState.stage.hp=1;
      s.spawnEnemy('swarm',s.player.x,s.player.y,false);
    });
    await finish('survive','lost');
    await tap('mission-again','UI');
    await menu();
    const phase = async value => page.waitForFunction(value => {
      const label = window.find('UI','mission-objective');
      return label && label.width <= window.innerWidth - 8 && label.text.includes(value);
    }, value);
    const dmg = () => page.evaluate(() => window.__game.scene.getScene('Game').runState.stage.damageMul);
    await open('rna','catalog');
    // Isolate the clean-exit fixture. The same seed does not guarantee
    // identical contacts under different browser frame timings. No teleport:
    // keep the original keyboard maneuver and check unchanged HP explicitly.
    const cleanHp = await page.evaluate(() => {
      const s = window.__game.scene.getScene('Game');
      s.player.hurtUntil=s.time.now + 30000;
      s.spawnGem(s.player.x,s.player.y,50);
      return s.runState.stage.hp;
    });
    await page.waitForFunction(() => window.__game.scene.getScene('Game').shortMission.exit);
    assert.equal((await missionData()).status,'playing');
    assert.equal((await missionData()).rna,50);
    await phase('Урон снарядов +25%');
    assert.equal(await dmg(),1.25**2);
    assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').awaitingChoice), false);
    const turn = await page.evaluate(() => {
      const g = window.__game.scene.getScene('Game');
      const exit = g.shortMission.exit;
      const x = exit.x - g.player.x, y = exit.y - g.player.y;
      return { length: Math.hypot(x,y), key: Math.abs(x) > Math.abs(y)
        ? (x > 0 ? 'ArrowRight':'ArrowLeft') : (y > 0 ? 'ArrowDown':'ArrowUp') };
    });
    assert.ok(turn.length >= 450 && turn.length <= 600, 'requires a distinct short maneuver');
    await snap('rna-exit');
    await page.keyboard.down(turn.key);
    await finish('rna','won','saved','выход без урона');
    await page.keyboard.up(turn.key);
    assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').runState.stage.hp),cleanHp);
    await tap('mission-retry','UI');
    await menu();
    await open('rna','retry');
    const pickup = async (amount,total) => {
      await page.evaluate(amount => {
        const s = window.__game.scene.getScene('Game');
        s.spawnGem(s.player.x,s.player.y,amount);
      },amount);
      await page.waitForFunction(n => window.__game.scene.getScene('Game').shortMission.state.rna >= n,total);
    };
    // A genuine contact in the final section costs the distinction, never
    // the primary objective. Reject storage so the original local record stays.
    await pickup(50,50);
    await page.waitForFunction(() => window.__game.scene.getScene('Game').shortMission.exit);
    const full = await page.evaluate(() => {
      const g = window.__game.scene.getScene('Game');
      window.missionDenied = true;
      g.player.hurtUntil = 0;
      g.spawnEnemy('swarm',g.player.x,g.player.y,false);
      return g.runState.stage.hp;
    });
    await page.waitForFunction(h => window.__game.scene.getScene('Game').runState.stage.hp < h,full);
    await page.evaluate(() => {
      const g = window.__game.scene.getScene('Game'), exit=g.shortMission.exit;
      g.player.body.reset(exit.x,exit.y);
    });
    await finish('rna','won','unavailable');
    assert.ok((await page.evaluate(() => window.__game.scene.getScene('Game').runState.stage.hp)) < full);
    await page.evaluate(() => { window.missionDenied = false; });
    await tap('mission-retry','UI');
    await menu();
    await open('rna','retry');
    await pickup(24,24);
    assert.equal(await dmg(),1.25);
    await pickup(2,26);
    await phase('Урон снарядов +25%');
    await snap('rna-boost');
    assert.equal(await dmg(),1.25**2);
    const earned = await missionData();
    await pickup(1,27);
    assert.equal(await dmg(),1.25**2);
    assert.ok((await missionData()).elapsedMs > earned.elapsedMs);
    assert.equal((await missionData()).waiting,false);
    await nearlyOutOfTime();
    await finish('rna','lost');
    await tap('mission-again','UI');
    await menu();
    await open('shield','catalog');
    await phase('0/2');
    const arrive = async bit => {
      const before = (await missionData()).activatedMask;
      const cells = await page.evaluate(bit => {
        const g = window.__game.scene.getScene('Game'), m = g.shortMission;
        const site = m.sites.find(mark => mark.bit === bit);
        if (m.target) throw new Error('target appeared before both sites');
        if (!site || !g.hostCells.objectiveIds.has(site.id)) throw new Error('missing host reservation');
        g.player.body.reset(site.x,site.y);
        return g.hostCells.objectiveIds.size;
      },bit);
      assert.equal(cells, before ? 1:2);
      await page.waitForFunction(mask => window.__game.scene.getScene('Game').shortMission.state.activatedMask === mask, before | bit);
      assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').hostCells.objectiveIds.size), before ? 1 : cells-1);
      if (!before) {
        await page.evaluate(bit => {
          const g = window.__game.scene.getScene('Game'), m = g.shortMission;
          const already = m.sites.find(mark => mark.bit === bit);
          m.onHostLysis({interactionId:already.id, damage:26});
          m.onHostLysis({interactionId:-1, damage:26});
        },bit);
        await page.waitForTimeout(130);
        assert.equal((await missionData()).activatedMask, bit);
      }
      await phase(before ? 'Взрыв усилен' : '1/2');
      await snap('shield-' + (before ? 'target':'second'));
    };
    await arrive(2);
    await arrive(1);
    await page.evaluate(() => {
      const s = window.__game.scene.getScene('Game');
      const target = s.shortMission.target;
      const initial = target.hp;
      target.takeDamage(999);
      if (!target.active || target.hp !== initial) throw Error('unbroken marked target was damaged');
      // Only position the actors. Actual host infection, lysis, bullets and kill
      // must flow through HostCellSystem and the normal player fire loop.
      const host = s.shortMission.burstCell;
      if (!s.hostCells.objectiveIds.has(host.id)) throw Error('no marked charge');
      window.firstTrap = host.id;
      s.player.body.reset(host.x,host.y);
      target.body.reset(host.x + 420, host.y);
    });
    await phase('При взрыве цель должна быть в круге');
    await snap('shield-early');
    await phase('Мимо! Заряд сохранён');
    assert.equal((await missionData()).shieldBroken,false);
    await snap('shield-miss');
    await page.evaluate(() => {
      const s = window.__game.scene.getScene('Game'), m = s.shortMission, host = m.burstCell;
      if (host.id===window.firstTrap || !s.hostCells.objectiveIds.has(host.id) || s.hostCells.objectiveIds.size !== 1)
        throw Error('charge not rearmed');
      if (m.target.hp !== 85 || m.target.broken) throw Error('wrong burst broke the shield');
      s.player.body.reset(host.x,host.y);
      m.target.body.reset(host.x + 130, host.y);
    });
    await phase('Цель в круге · оставайся в клетке');
    assert.equal(await page.evaluate(() => window.find('UI','mission-objective').text.includes('Мимо')),false);
    assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').shortMission.labels[1].text),'СТОЙ');
    await snap('shield-window');
    await page.waitForFunction(() => {
      const s=window.__game.scene.getScene('Game');
      return s.shortMission.state.shieldBroken && s.hostCells.objectiveIds.size===0;
    });
    await page.evaluate(() => {
      const s=window.__game.scene.getScene('Game');
      if (s.shortMission.burstCell || s.shortMission.waiting) throw Error('spurious pause or retained charge');
    });
    await page.waitForFunction(() => window.__game.scene.getScene('Game').shortMission.state.shieldBroken);
    await phase('Добей отмеченную цель');
    await snap('shield-broken');
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(800);
    await page.keyboard.up('ArrowLeft');
    // Isolate the target kill from random swarm positioning, especially on
    // slow WebGL workers. Use real projectiles, no HP / outcome changes.
    await page.waitForFunction(() => {
      const g = window.__game.scene.getScene('Game'), m = g.shortMission;
      if (m.state.status !== 'playing') return true;
      for (const e of g.enemies.getChildren()) {
        if (!e.active) continue;
        const d = Math.hypot(e.x-g.player.x, e.y-g.player.y);
        if (e === m.target) {
          if (d < 88 || d > 160) e.body.reset(g.player.x+115, g.player.y);
        } else if (d < 320) e.body.reset(g.player.x+620, g.player.y);
      }
      return false;
    }, undefined, { timeout: 30000 });
    await finish('shield','won');
    assert.equal((await missionData()).shieldBroken, true);
    await tap('mission-retry','UI');
    await menu();
    await open('shield','retry');
    assert.equal((await missionData()).activatedMask, 0);
    await arrive(1);
    await arrive(2);
    await page.evaluate(() => {
      const g = window.__game.scene.getScene('Game'), m = g.shortMission, host = m.burstCell;
      g.player.body.reset(host.x,host.y);
      m.target.body.reset(host.x + 125,host.y);
    });
    await page.waitForFunction(() => window.__game.scene.getScene('Game').shortMission.state.shieldBroken);
    // Visual fixture, not pacing evidence. A real marked HP change,
    // a staged crowd and a temporary gap in shooting isolate the readout.
    await page.evaluate(() => {
      const g = window.__game.scene.getScene('Game'), m = g.shortMission;
      g.player.hurtUntil = g.time.now + 30000;
      g.nextFireAt = g.time.now + 30000;
      for (let i=0;i<36;i++) {
        const angle = i*Math.PI/6 + Math.floor(i/12)*0.15;
        const r = 62 + Math.floor(i/12)*40;
        g.spawnEnemy('swarm',g.player.x+r*Math.cos(angle),g.player.y+r*Math.sin(angle),false);
      }
      window.readoutPose = () => m.target.body.reset(g.player.x,g.player.y+40);
      g.events.on('preupdate',window.readoutPose);
      m.target.takeDamage(12.5);
    });
    await page.waitForFunction(() => {
      const m=window.__game.scene.getScene('Game').shortMission;
      return m.labels[0].visible && m.labels[0].text.startsWith('ЦЕЛЬ · ') &&
        m.labels[0].text.includes('/85') && m.target.hp <= 72.5;
    });
    await page.evaluate(() => {
      const g=window.__game.scene.getScene('Game');
      g.shortMission.controller.advance({activeDeltaMs:6100,hp:g.runState.stage.hp});
    });
    await phase('Автоогонь: цель — ближайший враг');
    const readout = await page.evaluate(() => {
      const g = window.__game.scene.getScene('Game'), m = g.shortMission;
      const header = window.find('UI','mission-objective').getBounds();
      const label=m.labels[0], b=label.getBounds(), cam=g.cameras.main;
      const clear = o => b.left>o.x+14 || b.right<o.x-14 || b.top>o.y+14 || b.bottom<o.y-14;
      return {hp:m.target.hp,text:label.text,alive:g.enemies.countActive(true),
        clear:clear(g.player) && clear(m.target),
        inside:b.left-cam.scrollX>=4 && b.right-cam.scrollX<=cam.width-4 &&
          b.top-cam.scrollY>header.bottom+3 && b.bottom-cam.scrollY<cam.height &&
          header.left>=4 && header.right<=cam.width-4};
    });
    assert.ok(readout.alive>=30 && readout.clear && readout.inside,JSON.stringify(readout));
    assert.equal(readout.text,'ЦЕЛЬ · ' + String(Math.round(readout.hp*10)/10).replace('.',',') + '/85');
    console.log('shield-readout',width,render,JSON.stringify(readout));
    await snap('shield-crowd');
    await page.evaluate(() => {
      const g=window.__game.scene.getScene('Game');
      g.events.off('preupdate',window.readoutPose);
      g.shortMission.target.takeDamage(1);
    });
    await page.waitForFunction(() => !window.find('UI','mission-objective').text.includes('Автоогонь'));
    // Lose the fight after the clean first break. No extra result is stored.
    await page.evaluate(() => { window.__game.scene.getScene('Game').runState.stage.hp = 0; });
    await finish('shield','lost',null,'щит с первой попытки');
    await tap('mission-retry','UI');
    await menu();
    await open('shield','retry');
    assert.equal((await missionData()).activatedMask, 0);
    await page.evaluate(() => {
      const game = window.__game.scene.getScene('Game');
      window.oldHost = game.hostCells;
      if (game.shortMission.target || window.oldHost.objectiveIds.size !== 2 ||
        game.shortMission.notice || game.shortMission.labels.some(l => l.text.includes('/85'))) throw Error('retry leaked');
    });
    await pressPause();
    await page.touchscreen.tap(width/2,height*0.63);
    await menu();
    assert.equal(await page.evaluate(() => window.oldHost.objectiveIds.size),0,'aborted reservations not released');
    await isolated();
    await open('survive');
    await page.evaluate(() => { window.missionDenied = true; });
    await nearlyOutOfTime();
    await finish('survive','won','unavailable');
    assert.ok(await page.evaluate(() => window.find('UI','mission-panel').list.some(
      obj => obj.text?.includes('Не удалось сохранить результат.'))));
    // A same-id replacement object or a reused Phaser pointer slot must
    // not close the result. The ordinary repeated-tap control follows.
    await page.evaluate(() => {
      const btn = window.find('UI','mission-done');
      const p = { id: 4, downTime: 100 };
      btn.emit('pointerdown', p);
      btn.emit('pointerup', { ...p });
      btn.emit('pointerdown', p);
      p.downTime += 1;
      btn.emit('pointerup', p);
    });
    await page.waitForTimeout(180);
    assert.ok(await page.evaluate(() => window.__game.scene.isActive('UI') &&
      !!window.find('UI','mission-done')?.input?.enabled), 'unpaired release closed the result');
    // Deliver one repeated result action synchronously. No second mission launch
    // or write is permitted before the scene transition completes.
    await page.evaluate(() => {
      const btn = window.find('UI','mission-done');
      for (let i = 0; i < 2; i++) {
        const p = { id: 4, downTime: 102 + i };
        btn.emit('pointerdown', p);
        btn.emit('pointerup', p);
      }
    });
    await menu();
    await isolated();
    await page.reload();
    await menu();
    await tap('mission-catalog');
    for (const id of ['survive','rna','shield']) {
      const record = await page.evaluate(id => JSON.parse(localStorage.getItem('ofeliya.short-mission.' + id + '.v1')), id);
      assert.equal(record.runIds.length,1);
      assert.ok(record.bestTimeMs > 0);
    }
    const after = await fingerprint();
    assert.deepEqual([...new Set([...Object.keys(before),...Object.keys(after)])].filter(key => before[key] !== after[key]), [], 'campaign keys after reload');
    await snap('reopened');
    await tap('mission-close');
    await startCampaign();
    assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').resumed),true);
  }
  await normalLoss();

  assert.deepEqual(errors, []);
  console.log(width, height, render, baseline ? 'OFF' : 'ON', 'PASS');
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox','--disable-dev-shm-usage','--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader'],
  });
  try {
    await check(browser, 320, 568);
    await check(browser, 390, 844);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
