// Run against local Vite. Real menu touch, synthetic hand/finish fixtures, no remote calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const url = new URL(process.env.OFELIYA_BASE_URL || 'http://127.0.0.1:5173/');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
const out = process.env.OFELIYA_PROOF_DIR;
if (out) fs.mkdirSync(out, { recursive: true });

async function check(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.pathname.startsWith('/api/')) return r.fulfill({ status: 503, body: '{}' });
    if (u.origin !== url.origin) return r.fulfill({ contentType: 'application/javascript', body: '' });
    return r.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem('ofeliya_save_v1', JSON.stringify({ muted: true, runs: 1, tutorialDone: true }));
    localStorage.setItem('ofeliya_control_mode_v1', 'one-hand');
  });
  await page.goto(url + '?renderer=canvas', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  const start = await page.evaluate(() => {
    const b = window.__game.scene.getScene('Menu').children.list.find(o => o.name === 'ofeliya-menu-action').getBounds();
    return [b.centerX, b.centerY];
  });
  await page.touchscreen.tap(...start);
  await page.waitForFunction(() => window.__game.scene.isActive('UI') &&
    window.__game.scene.getScene('Game').runState.run.timeMs > 0);
  await page.evaluate(async () => {
    const { UPGRADES, rollChoices } = await import('/src/game/UpgradeSystem.ts');
    const { RunState } = await import('/src/game/RunState.ts');
    const { RunRng } = await import('/src/game/RunRng.ts');
    const { rollRunChoices } = await import('/src/game/EvolutionSystem.ts');
    const { guaranteedLegendaryChoices } = await import('/src/game/LegendarySystem.ts');
    const gs = window.__game.scene.getScene('Game'), ui = window.__game.scene.getScene('UI');
    const rng = new RunRng('clarity');
    const state = () => new RunState({ id: 'bloodstream', order: 1 });
    const full = state(), almost = state();
    for (const d of UPGRADES) {
      for (let i = 0; i < d.max; i++) {
        d.apply(full); full.bump(d.id);
        if (i < d.max - 1) { d.apply(almost); almost.bump(d.id); }
      }
    }
    const evos = rollRunChoices(full, 3, rng);
    const [heal] = rollChoices(full, 1, rng);
    const heart = new RunState({id:'heart', order:2});
    heart.addEvolution('prism'); heart.addEvolution('singularity');
    const legends = guaranteedLegendaryChoices(heart, 6, rng);
    const hands = [UPGRADES, [heal, evos[0]], UPGRADES, evos.slice(1), legends].flat();
    window.fixture = { gs, ui, state, full, almost, hands };
    window.deal = i => {
      ui.hideModal();
      gs.runState = i < 15 ? state() : almost;
      gs.pendingChoices = hands.slice(i, i + 3);
      gs.awaitingChoice = true;
      ui.showLevelUp();
    };
  });
  const shots = async name => { if (out) await page.screenshot({ path: out + '/' + name + '-' + width + '.png' }); };
  const observed = [];
  for (let i = 0; i < 36; i += 3) {
    await page.evaluate(i => window.deal(i), i);
    await page.waitForFunction(() => {
      const cards = window.fixture.ui.modal.list.filter(o => o.list?.some(c => c.input?.enabled));
      return cards.length === 3 && cards.every(c => c.alpha === 1 && c.scaleX === 1);
    });
    const rows = await page.evaluate(() => {
      const { ui, gs } = window.fixture;
      return ui.modal.list.filter(o => o.list?.some(c => c.input?.enabled)).map((card, n) => {
        const texts = card.list.filter(o => o.type === 'Text');
        const issues = [];
        for (const [i, t] of texts.entries()) {
          const b = t.getBounds(), lines = t.getWrappedText(t.text).length;
          if (t.style.maxLines && lines > t.style.maxLines) issues.push('clipped: ' + t.text);
          if (b.left < 0 || b.right > ui.scale.width || b.top < 0 || b.bottom > ui.scale.height)
            issues.push('overflow: ' + t.text);
          if (i && texts[i-1].getBounds().bottom > b.top + 0.5) issues.push('overlap: ' + t.text);
        }
        const icon = card.list.find(o => o.type === 'Image' && (o.texture.key.startsWith('mutation-') || o.texture.key.startsWith('up-')));
        if (icon) {
          const slot = card.list.find(o => o.type === 'Rectangle' && o.width === o.height).getBounds();
          const b = icon.getBounds();
          if (b.left < slot.left - 0.5 || b.right > slot.right + 0.5 ||
              b.top < slot.top - 0.5 || b.bottom > slot.bottom + 0.5) issues.push('icon outside slot');
        }
        const plate = card.list.find(o => o.type === 'Rectangle' && o.width > 100 && o.height < 50).getBounds();
        const effect = texts[3].getBounds();
        if (effect.top < plate.top || effect.bottom > plate.bottom) issues.push('outside plate: ' + texts[3].text);
        return { id: gs.pendingChoices[n].id, issues };
      });
    });
    observed.push(...rows);
    if ([0, 12, 24, 27, 30, 33].includes(i)) await shots('hand-' + i);
  }
  const result = await page.evaluate(() => {
    const { ui, gs, state, full } = window.fixture;
    gs.awaitingChoice = false;
    ui.hideModal();
    gs.runState = state();
    Object.assign(gs.runState.run, { timeMs: 160000, kills: 90, hostCellsInfected: 5, highestLevel: 7 });
    Object.assign(gs.runState.stage, { level: 7, stacks: { regen: 3, factory: 1, orbit: 2 } });
    gs.finish(false);
    ui.update();
    window.dense = () => {
      const r = window.__game.registry.get('runResult');
      ui.resultOverlay.destroy();
      const build = { stacks: full.stage.stacks, level: 57, evolutions: ['prism','halo','singularity'] };
      ui.renderGameOver({ ...r, win: true, stageId: 'heart', stageBuilds: { bloodstream: build, heart: build },
        stacks: build.stacks, evolutions: build.evolutions, legendaryIds: ['split-geometry', 'myocardial-rhythm'] });
    };
    return window.__game.registry.get('runResult')?.stageId;
  });
  assert.equal(result, 'bloodstream');
  await page.waitForFunction(() => window.fixture.ui.resultOverlay?.getByName('ofeliya-result-report'));
  for (const dense of [false, true]) {
    if (dense) await page.evaluate(() => window.dense());
    await page.waitForTimeout(240);
    const detail = await page.evaluate(() => {
      const overlay = window.fixture.ui.resultOverlay;
      const item = name => overlay.getByName('ofeliya-result-' + name);
      const rows = item('report').list;
      const ctas = ['retry', 'share', 'menu'].map(key => {
        const target = item(key + '-bg'), b = target.getBounds(), label = item(key + '-label').getBounds();
        return { enabled: target.input?.enabled, top: b.top, bottom: b.bottom, fits: label.left >= b.left &&
          label.right <= b.right && label.top >= b.top && label.bottom <= b.bottom };
      });
      const hit = item('report-hit').getBounds();
      return { copy: rows.map(t => t.text).join('\n').replaceAll('\u00a0', ' '),
        fits: rows.every(t => t.getBounds().left >= hit.left && t.getBounds().right <= hit.right),
        reportBottom: hit.bottom, reportTop: hit.top, offset: item('report').y, ctas, scrollable: !!item('report-hit').input?.enabled };
    });
    assert.ok(detail.fits && detail.reportBottom < detail.ctas[0].top, JSON.stringify(detail));
    assert.ok(detail.ctas.every((t, i) => t.enabled && t.fits && t.bottom <= height &&
      t.top >= (i ? detail.ctas[i - 1].bottom : 0)), JSON.stringify(detail.ctas));
    if (!dense) assert.match(detail.copy, /Базовый гибрид\nКровоток: Регенерация III · Спутники II · Фабрика I/);
    else assert.ok(detail.copy.includes('Сердце:') && detail.copy.includes('Кровоток:') && detail.scrollable);
    await shots(dense ? 'dense' : 'result');
    if (dense) {
      const client = await page.context().newCDPSession(page);
      const point = y => [{ x: width / 2, y }];
      const touch = (type, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
      await touch('touchStart', point(detail.reportBottom - 12));
      await touch('touchMove', point(detail.reportTop + 12));
      await touch('touchEnd', []);
      await page.waitForFunction(top => {
        const overlay = window.fixture.ui.resultOverlay;
        return overlay.getByName('ofeliya-result-report').y < top - 2;
      }, detail.offset);
      await shots('scrolled');
    }
  }
  const failed = observed.filter(x => x.issues.length);
  console.log(JSON.stringify({width, height, cards: observed.length, ids: new Set(observed.map(x => x.id)).size, failed, errors}));
  await page.close();
  return failed.length === 0 && observed.length === 36 && new Set(observed.map(x => x.id)).size === 23 && !errors.length;
}

(async () => {
  const executablePath = process.env.OFELIYA_CHROME_PATH;
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox','--disable-dev-shm-usage'] });
  try {
    const narrow = await check(browser, 320, 568), tall = await check(browser, 390, 844);
    assert.ok(narrow && tall);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
