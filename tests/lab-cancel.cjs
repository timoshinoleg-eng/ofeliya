// Chromium integration on a local production build, no debug API or real profile.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const url = new URL(process.env.OFELIYA_URL || 'http://127.0.0.1:6194/');
assert.ok(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
const meta = 'ofeliya.meta.v1', lab = 'ofeliya.lab.v1';

// The purchase and confirmation hits are centered relative to the panel.
// These menu y coordinates are for a new campaign on the short-missions build.
for (const [width, height, labY] of [[320, 568, 446], [390, 844, 703]]) {
  test('lab gestures ' + width, { timeout: 100000 }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-dev-shm-usage'] });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
      reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    const errors = [];
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === url.origin && !u.pathname.startsWith('/api/')) return route.continue();
      return route.fulfill({status: 503, body: ''});
    });
    await page.addInitScript(({ meta, lab }) => {
      localStorage.setItem(meta, JSON.stringify({ rna: 1000, rnaEarned: 1400 }));
      localStorage.setItem(lab, JSON.stringify({ levels: { chitin: 12 }, prestigeCount: 0 }));
      const original = Storage.prototype.setItem;
      window.writes = [];
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && (key === meta || key === lab)) window.writes.push(key);
        return original.call(this, key, value);
      };
    }, { meta, lab });
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    const canvas = page.locator('canvas').first();
    await page.locator('canvas[aria-label*="Меню"]').first().waitFor({ timeout: 12000 });
    const sha = await page.evaluate(async () => (await (await fetch('/release.json')).json()).release);
    if (process.env.EXPECT_SHA) assert.equal(sha, process.env.EXPECT_SHA);
    const snapshot = () => page.evaluate(({ meta, lab }) => ({
      rna: JSON.parse(localStorage.getItem(meta)).rna,
      lab: JSON.parse(localStorage.getItem(lab)), writes: window.writes,
    }), { meta, lab });
    const cdp = await page.context().newCDPSession(page);
    const points = (type, list = []) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: list.map(([x, y, id = 1]) => ({ x, y, id })),
    });
    const down = p => points('touchStart', [p]);
    const up = () => points('touchEnd');
    const tap = async p => { await page.touchscreen.tap(...p); await page.waitForTimeout(100); };
    const click = async p => { await page.mouse.click(...p); await page.waitForTimeout(100); };
    const x = width / 2, y = height / 2;
    const open = [x, labY], buy = [width - 94, y - 125], prestige = [x, y + 239];
    const yes = [x + 72, y + 72], no = [x - 72, y + 72];
    const still = async (state, why) => {
      await page.waitForTimeout(45);
      assert.deepEqual(await snapshot(), state, why);
    };
    async function reject(p, state) {
      const [x, y] = p;
      await down(p); await still(state, 'down alone');
      await points('touchCancel'); await still(state, 'touchcancel');
      await down([x - 95, y]); await points('touchMove', [p]); await up();
      await still(state, 'release from another control');
      await down(p); await points('touchMove', [[x, y + 14]]); await points('touchMove', [p]); await up();
      await still(state, 'drag out and back within hit bounds');
      await down(p); await points('touchMove', [[x, y - 57]]); await points('touchMove', [p]); await up();
      await still(state, 'leave and return');
      for (const event of ['blur', 'pagehide', 'visibilitychange', 'scroll']) {
        await down(p);
        await page.evaluate(name => (name === 'visibilitychange' ? document : window).dispatchEvent(new Event(name)), event);
        await up(); await still(state, event);
      }
      await page.mouse.move(x, y);
      await page.mouse.down(); await page.mouse.wheel(0, 80);
      await page.waitForTimeout(120); await page.mouse.up(); await still(state, 'mouse wheel');
      await page.mouse.click(x, y, {button:'right'}); await still(state, 'secondary button');
      // Finger 1 stays on the button while 2 starts elsewhere and releases over it.
      await down(p);
      await points('touchStart', [[x, y, 1], [x - 95, y, 2]]);
      await points('touchMove', [[x, y, 1], [x + 3, y, 2]]);
      await points('touchEnd', [[x + 3, y, 2]]);
      await still(state, 'another finger');
      await points('touchCancel'); await still(state, 'cancel remaining finger');
    }
    await page.waitForTimeout(600);
    const initial = await snapshot();
    assert.equal(initial.rna, 1000);
    await tap(open);
    await reject(buy, initial);
    await tap(buy);
    const bought = { rna: 900, lab: { levels: { chitin: 12, metabolism: 1 }, prestigeCount: 0 },
      writes: [...initial.writes, meta, lab] };
    await still(bought, 'first fresh tap buys once');
    await down(prestige); await points('touchCancel'); await tap(yes);
    await still(bought, 'cancel opener cannot leave a live confirmation');
    await page.keyboard.press('Escape'); await tap(open);
    await tap(prestige); await reject(yes, bought);
    await tap(no); await tap(yes); await still(bought, 'cancel dismisses the dialog');
    await page.keyboard.press('Escape'); await tap(open);
    // Local host doubles: only callbacks, never a live SDK or a valid identity.
    for (const host of ['max', 'telegram']) {
      await page.keyboard.press('Escape');
      await page.evaluate(host => {
        const callbacks = new Set();
        let visible = false;
        const wa = { initData: 'fixture', BackButton: {
          show() { visible = true; }, hide() { visible = false; },
          onClick(fn) { callbacks.add(fn); }, offClick(fn) { callbacks.delete(fn); },
        } };
        if (host === 'max') window.WebApp = wa;
        else { delete window.WebApp; window.Telegram = { WebApp: wa }; }
        window.pressBack = () => [...callbacks].forEach(fn => fn());
        window.backState = () => [visible, callbacks.size];
      }, host);
      const state = () => page.evaluate(() => window.backState());
      await tap(open);
      assert.deepEqual(await state(), [true, 1], host + ' lab owns one handler');
      await tap(prestige); await down(yes); await page.keyboard.press('Escape'); await up();
      await still(bought, 'Escape disarms confirmation');
      assert.deepEqual(await state(), [true, 1], 'first Escape keeps lab');
      // A second Back must now dismiss the lab, not a stale confirmation.
      await page.evaluate(() => window.pressBack());
      assert.deepEqual(await state(), [false, 0], 'host handler removed on close');
      await tap(open); await tap(prestige); await down(yes);
      await page.evaluate(() => window.pressBack()); await up();
      await still(bought, host + ' back disarms confirmation');
      assert.deepEqual(await state(), [true, 1], 'first back keeps lab');
      await page.keyboard.press('Escape');
      assert.deepEqual(await state(), [false, 0], 'Escape removes host handler');
      await still(bought, 'second exit was safe');
      await tap(open);
    }
    await page.keyboard.press('Escape');
    // A stale dialog would block the subsequent keyboard re-entry and mouse purchase.
    // Enter the lab by keyboard. Tab and Enter cannot spend while this canvas modal owns the menu.
    for (let n = 0; n < 20; n++) {
      await page.keyboard.press('Tab');
      if (/лаборатория/i.test(await canvas.getAttribute('aria-label'))) break;
    }
    assert.match(await canvas.getAttribute('aria-label'), /лаборатория/i);
    await page.keyboard.press('Enter'); await page.waitForTimeout(160);
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
    await still(bought, 'no underlying menu activation');
    // MenuKeyboard must not take Escape/Enter from a native DOM field.
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'native-test-input';
      document.body.append(input); input.focus();
    });
    await page.keyboard.press('Escape'); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'native-test-input');
    await page.evaluate(() => document.getElementById('native-test-input').remove());
    await click(buy);
    const twice = {rna: 700, lab: { levels: { chitin: 12, metabolism: 2 }, prestigeCount: 0 },
      writes: [...bought.writes, meta, lab]};
    await still(twice, 'one mouse purchase');
    await click(prestige); await still(twice, 'explicit confirmation is required');
    await down(yes); await points('touchCancel'); await still(twice, 'cancel before fresh tap');
    await tap(yes);
    const end = {rna: 0, lab: { levels: {}, prestigeCount: 1 }, writes: [...twice.writes, meta, lab]};
    await still(end, 'confirmed reset exactly once');
    await tap(yes); await still(end, 'repeat release cannot reset twice');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ sha, width, height, initial, bought, twice, end }));
  });
}
