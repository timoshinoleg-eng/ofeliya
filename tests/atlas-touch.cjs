// Requires a local QA build with VITE_RELEASE_MATRIX_QA=1. Uses only tap, swipe and Escape.
const fs = require('node:fs'), assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const url = process.env.OFELIYA_URL;
assert.equal(new URL(url).hostname, '127.0.0.1');
const sizes = [[320, 520], [320, 568], [390, 844]];
const tint = 'skin.virulent-magenta';
const key = 'ofeliya.collection.v1';
const defs = { new: {}, veteran: { version: 1, unlockedAchievementIds: ['evo_5', 'combo_50', 'stars_500'], ownedSkinIds: ['strain-zero', tint, 'skin.gilded-prime', 'skin.abyssal-teal'], selectedSkinId: 'strain-zero', counters: { kills: 350000, runs: 160, combo: 62, elites: 55, rnaCollected: 183333, survivalMs: 37735013, noDamageMs: 71000 } }, future: { version: 2 } };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-dev-shm-usage', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    for (const [width, height] of sizes) for (const profile of Object.keys(defs)) {
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
      const p = await ctx.newPage(), name = width + 'x' + height + '-' + profile, errors = [];
      await ctx.route(/^https?:/, r => r.request().url().startsWith(url) ? r.continue() : r.abort());
      p.on('pageerror', e => errors.push(String(e)));
      await p.addInitScript(({ key, value }) => { if (value.version && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value)); }, { key, value: defs[profile] });
      const shot = async id => { if (process.env.OUT) await p.screenshot({ path: process.env.OUT + '/' + name + '-' + id + '.png' }) };
      const read = () => p.evaluate(() => {
        const menu = window.__game.scene.getScene('Menu'), list = [];
        function visit(o, root = '') {
          if (!o.visible || !o.alpha) return;
          if (o.list) return o.list.forEach(c => visit(c, root + '/' + o.name));
          if (!o.getBounds || (!o.input && !o.text && !o.name)) return;
          const { x, y, width: w, height: h } = o.getBounds();
          list.push({ root, name: o.name, text: o.text, x, y, w, h, active: !!o.input?.enabled });
        }
        menu.children.list.forEach(o => visit(o)); return list;
      });
      const find = async n => (await read()).find(o => o.name === n);
      const tap = async (n, t = 100) => {
        const item = await find(n); assert(item?.active, name + ' missing active ' + n);
        const { x, y, w, h } = item;
        assert(w >= 44 && h >= 44 && x >= -1 && y >= -1 && x + w <= width + 1 && y + h <= height + 1, JSON.stringify(item));
        await p.touchscreen.tap(x + w / 2, y + h / 2); await p.waitForTimeout(t);
      };
      const dock = ['codex', 'collection', 'lab', 'strains'];
      const checkDock = async () => {
        const ns = await read();
        for (const id of dock) assert.equal(ns.filter(o => o.name === 'ofeliya-meta-dock-' + id).length, 1, 'expected Atlas destination: ' + id);
      };
      const enter = async id => { await tap('ofeliya-menu-nav-' + id, 350); await checkDock() };
      const inner = async id => { await tap('ofeliya-meta-dock-' + id, 300); await checkDock() };
      const tab = async id => { await tap('ofeliya-collection-' + id); await shot(id === 'lab' ? 'history' : id) };
      const back = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(140); assert.equal(await find('ofeliya-meta-dock-lab'), undefined) };
      const text = async () => (await read()).flatMap(x => x.root.includes('ofeliya-collection') && x.text ? [x.text] : []).join('|');
      const data = async () => p.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
      const fromResult = async () => {
        // Keep the existing result contract: even on a compact screen, the legacy
        // plate must land in the actual Codex, not just in an Atlas index.
        await p.evaluate(() => { window.__game.scene.getScene('Menu').scene.start('Game') });
        await p.waitForFunction(() => window.__game.scene.isActive('UI'), null, { timeout: 12000 });
        await p.evaluate(() => {
          const g = window.__game;
          g.scene.getScene('Game').scene.pause();
          g.scene.getScene('UI').renderGameOver({
            win: false, reason: 'defeat', difficultyId: 'standard', runSeed: 'atlas', controlMode: 'one-hand', resumed: false,
            timeMs: 6000, kills: 10, hostCellsInfected: 1, level: 2, highestLevel: 2, comboBest: 2, stageId: 'bloodstream',
            stageOrder: 0, bossesDefeated: 0, boss1ClearMs: 0, stacks: { multi: 1 }, evolutions: [], legendaryIds: [],
            stageBuilds: {}, newAchievements: ['first-contact'], records: { timeRecord: true, killsRecord: true, levelRecord: true },
          });
        });
        await p.waitForTimeout(550);
        const report = () => p.evaluate(() => {
          const root = window.__game.scene.getScene('UI').resultOverlay;
          const link = root.getByName('ofeliya-result-report').getByName('ofeliya-result-codex-entries').getBounds();
          const area = root.getByName('ofeliya-result-report-hit').getBounds();
          return { x:link.centerX, y:link.centerY, top:link.top, bottom:link.bottom, areaTop:area.top, areaEnd:area.bottom };
        });
        const start = await report();
        if(height===520 && start.top > start.areaEnd){
          // The original clipped text opened behind the scrollbar in 320×520.
          await shot('masked');await p.touchscreen.tap(start.x,340.5);await p.waitForTimeout(200);
          assert(await p.evaluate(()=>window.__game.scene.isActive('UI')),'masked text opened Codex');
        }
        if(start.bottom > start.areaEnd){
          await touch('touchStart',width/2,start.areaEnd-22);
          await touch('touchMove',width/2,start.areaTop-90);
          await p.waitForTimeout(100);await touch('touchEnd');await p.waitForTimeout(170);
        }
        const target = await report();
        console.log(name,'link geometry',JSON.stringify({start,target}));
        assert(target.top >= target.areaTop-1 && target.bottom <= target.areaEnd+1, 'link is not visible');
        await shot('result');
        await touch('touchStart',target.x,target.y);
        await touch('touchCancel');
        await p.waitForTimeout(100);
        assert(await p.evaluate(()=>window.__game.scene.isActive('UI')),'cancel opened Codex');
        await touch('touchStart',target.x,target.y);
        await touch('touchMove',target.x,target.y-14);
        await touch('touchEnd');
        await p.waitForTimeout(100);
        assert(await p.evaluate(()=>window.__game.scene.isActive('UI')),'swipe opened Codex');
        await p.touchscreen.tap(target.x,target.areaEnd+4);await p.waitForTimeout(100);
        assert(await p.evaluate(()=>window.__game.scene.isActive('UI')),'outside tap opened Codex');
        await p.touchscreen.tap(target.x,target.y);
        await p.waitForFunction(() => window.__game.scene.isActive('Menu') && Boolean(window.__game.scene.getScene('Menu').codexOverlay), null, { timeout: 2800 });
        await checkDock(); await shot('from-result');
      };
      const trace = [];
      const c = await ctx.newCDPSession(p);
      const touch = (type, x, y) => c.send('Input.dispatchTouchEvent', { type, touchPoints: y == null ? [] : [{ x: Math.round(x), y: Math.round(y), id: 1 }] });
      const drag = async () => {
        const from = height - 126, to = 124;
        await touch('touchStart', width / 2, from);
        for (let i = 1; i <= 6; i++) { await touch('touchMove', width / 2, from + (to - from) * i / 6); await p.waitForTimeout(24) }
        await touch('touchEnd'); await p.waitForTimeout(300);
      };
      const validate = async (mark) => {
        const list = (await read()).filter(o => o.root.includes('ofeliya-collection'));
        const texts = list.filter(o => o.text);
        for (const a of list) {
          if (a.text) assert(a.x >= -1 && a.x + a.w <= width + 1, mark + ': offscreen ' + JSON.stringify(a));
          if (a.active) assert(a.w >= 44 && a.h >= 44 && a.x >= -1 && a.x + a.w <= width + 1 && a.y >= -1 && a.y + a.h <= height + 1, mark + ': undersized ' + JSON.stringify(a));
        }
        const body = texts.filter(o => o.root.endsWith('ofeliya-collection-body'));
        for (const a of body) for (const b of body) if (a !== b) {
          const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;
          assert(!overlap, mark + ': collision ' + JSON.stringify([a, b]));
        }
        const clip = await p.evaluate(() => { const board = window.__game.scene.getScene('Menu').collectionBoard; return { at: board.viewport.scrollOffset, limit: board.viewport.scrollLimit } });
        if (clip.limit > 0) {
          await drag();
          const next = await p.evaluate(() => window.__game.scene.getScene('Menu').collectionBoard.viewport.scrollOffset);
          assert(next > clip.at || next === clip.limit, mark + ': scroll does not move');
        }
        trace.push({ mark, clip, body: body.length });
      };
      const canceled = async n => {
        const item = await find(n); assert(item?.active, 'missing ' + n);
        await touch('touchStart', item.x + item.w / 2, item.y + item.h / 2);
        await p.waitForTimeout(48); await touch('touchCancel'); await p.waitForTimeout(130);
      };
      const pages = async () => {
        let i = 1, total = 0;
        for (; ;) {
          const before = await read();
          total += before.filter(o => o.root.endsWith('ofeliya-collection-body') && (o.text === 'Выполнено' || /^\d.* из /.test(o.text || ''))).length;
          await validate('page' + i);
          const reward = before.find(o => o.name?.startsWith('ofeliya-reward-'));
          if (reward && profile === 'new') {
            const button = await find(reward.name);
            assert(button.active, JSON.stringify(button));
            await tap(reward.name);
            assert.match(await text(), /Как открыть/);
            assert.equal((await data()).selectedSkinId, 'strain-zero');
            await tab('milestones');
            for (let j = 1; j < i; j++)await tap('ofeliya-collection-next');
          }
          if (!(await find('ofeliya-collection-next'))?.active) break;
          assert(++i <= 12); await tap('ofeliya-collection-next');
        }
        assert.equal(total, 24, 'number of goals');
        assert.equal(i, height < 650 ? 8 : 6, 'number of pages');
        await tap('ofeliya-collection-prev'); assert((await find('ofeliya-collection-next')).active);
        await tab('milestones');
      };
      try {
        await p.goto(url + (process.env.RENDERER ? '?renderer=' + process.env.RENDERER : '')); await p.waitForFunction(() => window.__game?.scene.isActive('Menu')); await p.waitForTimeout(420);
        if (process.env.EXPECT_SHA) assert.equal(await p.evaluate(async () => (await (await fetch('release.json')).json()).release), process.env.EXPECT_SHA);
        if (process.env.RENDERER) assert.equal(await p.evaluate(() => window.__game.renderer.type), process.env.RENDERER === 'webgl' ? 2 : 1);
        await enter('collection'); await shot('goals');
        if (profile === 'future') {
          assert.match(await text(), /недоступна/i); assert.deepEqual(await data(), defs.future); await back();
        } else {
          assert.match(await text(), /Оттенки/); assert.match(await text(), /История/);
          await pages();
          await canceled('ofeliya-next-tone');
          assert(await find('ofeliya-next-tone'));
          await tap('ofeliya-next-tone'); assert.match(await text(), /Вирулентная магента/);
          await tab('shells'); assert.match(await text(), /Вирулентная магента/);
          if (profile === 'new') {
            assert.equal((await find('ofeliya-skin-' + tint))?.active, false);
            assert.match(await text(), /5 разных/); assert.equal((await data()).selectedSkinId, 'strain-zero');
          }
          else {
            assert.match(await text(), /Открыт оттенок/); assert.match(await text(), /Выполнено/);
            const before = await data();
            await canceled('ofeliya-skin-' + tint); assert.deepEqual(await data(), before);
            await tap('ofeliya-skin-' + tint); assert.deepEqual(await data(), { ...before, selectedSkinId: tint });
            await tap('ofeliya-skin-strain-zero'); assert.deepEqual(await data(), before);
          }
          await validate('shells'); await shot('tones-end');
          if (profile === 'new') {
            await tap('ofeliya-view-skin.gilded-prime'); assert.match(await text(), /Охотник на элиту/);
            await validate('gold'); await tap('ofeliya-view-skin.abyssal-teal'); assert.match(await text(), /Резня/);
            await shot('long-tone'); await validate('teal');
          }
          await tab('lab'); assert.match(await text(), /UTC/); assert.doesNotMatch(await text(), /ХЕМОТАКСИС/);
          if (profile === 'veteran') {
            assert.match(await text(), /10 ч 28 мин/); assert.match(await text(), /\|55\|/); assert.match(await text(), /\|160\|/);
          } else assert.match(await text(), /Время в забегах\|0 с|0 с\|Время в забегах/);
          await validate('history'); await shot('history-end');
          await inner('lab'); await shot('lab'); await inner('strains'); await shot('strains');
          await inner('codex'); await shot('codex'); await inner('collection'); await back();
          if (profile === 'new') for (const id of ['lab', 'strains', 'codex']) { await enter(id); await inner('collection'); await back() }
        }
        if (profile === 'new') await fromResult();
        assert.deepEqual(errors, []); console.log(name, 'PASS', JSON.stringify(trace));
      } catch (e) { await shot('failure'); throw e } finally { await ctx.close() }
    }
  } finally { await browser.close() }
})().catch(e => { console.error(e); process.exitCode = 1 });
