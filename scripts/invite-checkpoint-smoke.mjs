// Regression harness: a real local app, MAX-like launch bridge, fixture-only
// challenge service. No external traffic, user identity or real save is used.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';

const raw = readFileSync('tests/pre-wave-checkpoint.fixture.json', 'utf8');
const old = JSON.parse(raw);
const id = 'AbCdEf0123_-xyZ9';
const duel = 'd3_' + id;
const resume = 'ПРОДОЛЖИТЬ ЗАБЕГ', fresh = 'НОВЫЙ ЗАБЕГ';
const accept = 'ПРИНЯТЬ ДУЭЛЬ', social = 'ПРИНЯТЬ ВЫЗОВ';
const replace = 'Заменить забег и принять';
const server = await createServer({
  logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, open: false },
});
const output = '.tmp-browser-smoke/invite-checkpoint';
mkdirSync(output, { recursive: true });
const cases = [
  { name: 'ordinary', start: '', action: resume },
  { name: 'expired', start: duel, action: resume, unavailable: true },
  { name: 'held-410', start: duel, action: resume, unavailable: true },
  { name: 'network', start: duel, action: resume, unavailable: true },
  { name: 'cancel', start: duel, action: accept, cancel: true },
  { name: 'leave', start: duel, action: accept, leave: true },
  { name: 'keyboard-cancel', start: duel, action: accept, keyboard: true, cancel: true },
  { name: 'keyboard-accept', start: duel, action: accept, keyboard: true },
  { name: 'accept', start: duel, action: accept },
  { name: 'expired-explicit-new', start: duel, action: fresh, unavailable: true },
  { name: 'ordinary-explicit-new', start: '', action: fresh },
  { name: 'no-save', start: duel, action: accept, empty: true },
  { name: 'expired-no-save', start: duel, action: 'НАЧАТЬ ОБЫЧНЫЙ ЗАБЕГ', unavailable: true, empty: true },
  { name: 'legacy-cancel', start: 'sz1_c_6nbu_1_1_1_1', action: social, cancel: true },
  { name: 'legacy-accept', start: 'sz2_c_cuyo_1_1_1_1', action: social },
];

let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const chrome = [process.env.OFELIYA_CHROME_PATH, chromium.executablePath(), '/usr/bin/chromium']
    .find(x => x && existsSync(x));
  browser = await chromium.launch({
    executablePath: chrome, args: ['--disable-dev-shm-usage', '--disable-gpu', '--disable-accelerated-2d-canvas'],
  });
  for (const [width, height] of [[320, 568], [390, 844]]) {
    for (const { name, start, action, unavailable, cancel, empty, leave, keyboard } of cases) {
      const page = await browser.newPage({
        viewport: { width, height }, hasTouch: true, isMobile: true, serviceWorkers: 'block',
      });
      const errors = [], events = [];
      let releaseResponse;
      const gate = new Promise(resolve => { releaseResponse = resolve; });
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', async route => {
        const r = route.request(), u = new URL(r.url());
        if (u.origin !== origin) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
        if (u.pathname.startsWith('/api/')) {
          if (u.pathname === '/api/duel/' + id + '/event' && r.method() === 'POST') {
            events.push(r.postDataJSON().event);
          }
          if (u.pathname === '/api/duel/' + id) {
            if (name === 'held-410') await gate;
            if (name === 'network') return route.abort('connectionfailed');
            if (unavailable) return route.fulfill({ status: 410, json: { ok: false, error: 'duel expired' } });
            return route.fulfill({ json: { ok: true, ranked: false, challenge: {
              challengeId: id, rulesetVersion: 3, campaignVersion: 2,
              runSeed: 'fixed-duel-seed', difficultyId: 'standard', controlMode: 'dual-move',
              targetTimeMs: 600000, createdAt: Date.now() - 5000, expiresAt: Date.now() + 600000,
            } } });
          }
          return route.fulfill({ json: { ok: true, ranked: false } });
        }
        if (u.pathname.endsWith('.mp4')) return route.fulfill({ status: 404, body: '' });
        return route.continue();
      });
      await page.addInitScript(({ save, start }) => {
        const key = 'ofeliya_run_checkpoint_v1';
        if (!sessionStorage.getItem('fixture-initialized')) {
          localStorage.setItem('ofeliya_save_v1', JSON.stringify({ muted: true, runs: 1, bestSurvivalMs: 675000, bestKills: 2020 }));
          if (save) localStorage.setItem(key, save);
          sessionStorage.setItem('fixture-initialized', '1');
        } else start = '';
        // Record mutations, not just final bytes: clear + restore must fail too.
        window.slotOps = () => JSON.parse(sessionStorage.getItem('ops') ?? '[]');
        for (const op of ['setItem', 'removeItem', 'clear']) {
          const original = Storage.prototype[op];
          Storage.prototype[op] = function (...args) {
            if (this === localStorage && (op === 'clear' || args[0] === key)) {
              sessionStorage.setItem('ops', JSON.stringify([...window.slotOps(), op]));
            }
            return original.apply(this, args);
          };
        }
        window.readSlot = () => localStorage.getItem(key);
        window.WebApp = {
          platform: 'android', version: '26.20.0', initData: 'lab-no-identity', initDataUnsafe: { start_param: start },
          BackButton: {
            show() {}, hide() {}, onClick(fn) { window.back = fn; }, offClick(fn) { if (window.back === fn) window.back = null; },
          },
          HapticFeedback: { impactOccurred() {}, notificationOccurred() {} },
        };
        window.cta = label => {
          const menu = window.__game?.scene.getScene('Menu');
          if (!menu?.sys?.isActive()) return null;
          const items = [];
          function visit(o) {
            if (!o.visible) return;
            if (o.text === label || o.name === label) items.push(o);
            if (Array.isArray(o.list)) o.list.forEach(visit);
          }
          menu.children.list.forEach(visit);
          if (!items.length) return null;
          const b = items[0].getBounds();
          return { x: b.centerX, y: b.centerY, w: b.width, h: b.height };
        };
      }, { save: empty ? null : raw, start });
      const find = label => page.evaluate(l => window.cta(l), label);
      const wait = label => page.waitForFunction(l => window.cta(l), label, { timeout: 8000 });
      const tap = async label => {
        const b = await find(label);
        assert.ok(b && b.x >= b.w / 2 && b.x + b.w / 2 <= width && b.y >= b.h / 2 && b.y + b.h / 2 <= height, label);
        await page.touchscreen.tap(b.x, b.y);
      };
      const unchanged = async () => {
        assert.equal(await page.evaluate(() => window.readSlot()), empty ? null : raw, 'slot changed before explicit intent');
        assert.deepEqual(await page.evaluate(() => window.slotOps()), []);
        assert.ok(!events.includes('start'));
      };
      try {
        await page.goto(origin + '/?renderer=canvas', { waitUntil: 'domcontentloaded' });
        if (name === 'held-410') {
          await wait('ЗАГРУЗКА ДУЭЛИ…');
          assert.equal(await find(fresh), null);
          const { x, y } = await page.evaluate(() => {
            const hidden = window.__game.scene.getScene('Menu').children.getByName('ofeliya-menu-new-run');
            return { x: hidden.x, y: hidden.y };
          });
          const input = await page.context().newCDPSession(page);
          await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          releaseResponse();
          await wait(fresh);
          await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await page.evaluate(() => new Promise(resolve => window.__game.events.once('poststep', () => resolve())));
          await unchanged();
        }
        await wait(action);
        assert.equal(!!await find(resume), !empty);
        assert.equal(!!await find(fresh), !empty && (!start || !!unavailable));
        await unchanged();
        if (name === 'cancel' || name === 'expired') {
          await page.screenshot({ path: output + '/' + width + '-' + name + '.png' });
        }
        if (keyboard) {
          await page.locator('canvas').focus();
          for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
          assert.ok((await page.locator('canvas').getAttribute('aria-label'))?.includes(action));
          await page.keyboard.press('Enter');
        } else await tap(action);
        if (!empty && (action === accept || action === social)) {
          await wait(replace);
          await unchanged();
          if (name === 'cancel') {
            await page.screenshot({ path: output + '/' + width + '-confirm.png' });
            const opener = await find('ofeliya-menu-action-bg');
            const target = await find('ofeliya-invite-replace');
            assert.ok(target.y + target.h / 2 < opener.y - opener.h / 2);
            const text = await find('ofeliya-invite-warning');
            assert.ok(text.y + text.h / 2 < target.y - target.h / 2);
          }
          if (leave) {
            await page.goto(origin + '/?renderer=canvas&reentry=1', { waitUntil: 'domcontentloaded' });
            await wait(resume);
            assert.equal(await find(accept), null);
            await unchanged();
            await tap(resume);
          } else if (keyboard) {
            const aria = () => page.locator('canvas').getAttribute('aria-label');
            assert.ok((await aria())?.startsWith('Отмена'));
            if (!cancel) {
              await page.keyboard.press('Tab');
              assert.ok((await aria())?.startsWith(replace));
            }
            await page.keyboard.press('Enter');
            if (cancel) {
              await page.waitForFunction(l => !window.cta(l), replace, { timeout: 3000 });
              await unchanged();
              await page.keyboard.press('Tab');
              assert.ok((await aria())?.startsWith(resume));
              await page.keyboard.press('Enter');
            }
          } else if (cancel) {
            for (const method of ['double-tap', 'escape', 'back', 'cancel']) {
              if (method === 'double-tap') await tap(action);
              if (method === 'escape') await page.keyboard.press('Escape');
              if (method === 'back') await page.evaluate(() => window.back());
              if (method === 'cancel') await tap('Отмена');
              await page.waitForFunction(l => !window.cta(l), replace, { timeout: 3000 });
              await unchanged();
              if (method !== 'cancel') {
                await tap(action);
                await wait(replace);
              }
            }
            await tap(resume);
          } else await tap(replace);
        }
        await page.waitForFunction(() => window.__game.scene.isActive('Game') && window.readSlot(), undefined, { timeout: 10000 });
        const result = await page.evaluate(() => {
          const game = window.__game.scene.getScene('Game');
          return {
            resumed: game.resumed, seed: game.runSeed, saved: JSON.parse(window.readSlot()).runSeed,
            control: game.controlMode, elapsed: game.runState.run.timeMs,
            duel: game.registry.get('duelChallenge')?.challengeId ?? null,
            social: !!game.registry.get('challengeTarget'),
          };
        });
        assert.equal(result.seed, result.saved);
        if (action === resume || cancel || leave) {
          assert.deepEqual([result.resumed, result.seed, result.control, result.duel, result.social],
            [true, old.runSeed, old.controlMode, null, false]);
          assert.ok(result.elapsed >= old.runState.run.timeMs);
        } else {
          assert.equal(result.resumed, false);
          assert.ok((await page.evaluate(() => window.slotOps())).includes('setItem'));
          assert.notEqual(result.seed, old.runSeed);
          assert.equal(result.social, action === social);
          assert.equal(result.duel, action === accept ? id : null);
          if (action === accept) assert.deepEqual([result.seed, result.control], ['fixed-duel-seed', 'dual-move']);
        }
        const validDuel = start === duel && !unavailable;
        assert.deepEqual(events, validDuel ? (cancel || leave ? ['open'] : ['open', 'start']) : []);
        assert.deepEqual(errors, []);
        console.log('PASS', width, name, result.resumed ? 'resumed' : 'new', events);
      } catch (e) {
        await page.screenshot({ path: output + '/' + width + '-failure.png' });
        console.error(name, errors, await page.evaluate(() => window.__game?.scene.getScene('Menu')?.children.list.filter(i => i.text).map(i => i.text).slice(-14)));
        throw e;
      } finally { releaseResponse(); await page.close(); }
    }
  }
} finally { await browser?.close(); await server.close(); }
