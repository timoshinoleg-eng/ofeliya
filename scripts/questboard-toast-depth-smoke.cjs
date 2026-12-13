/**
 * QuestBoard toast depth smoke (CR4).
 *
 * Тост о награде за сезонную миссию должен быть ВИДЕН поверх QuestBoard
 * (root depth 70 + дим): showMetaToast вызывается из claim с depth > 70.
 * Проверяет в headless Chromium (dev-сервер на 127.0.0.1:5173):
 *  - фиксированные месяцы UTC: обычная миссия 10 забегов и декабрьская на 25;
 *  - открытие доски заданий, тап «ЗАБРАТЬ»;
 *  - точная награда (+200 или +300 РНК) над доской (depth > 70).
 *
 * Запуск: NODE_PATH=<worktree>/node_modules node scripts/questboard-toast-depth-smoke.cjs
 * (dev-сервер должен быть уже поднят: npx vite --port 5173 --strictPort).
 */
const fs = require('fs');
const { chromium } = require('playwright-core');

const chrome = [
  process.env.OFELIYA_CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  chromium.executablePath(),
].filter(Boolean).find(fs.existsSync);
if (!chrome) throw new Error('Chrome not found');

const BASE = process.env.OFELIYA_DEV_URL || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function touchAt(ctx, page, point) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: point.x, y: point.y, radiusX: 8, radiusY: 8, force: 1, id: 1 }],
  });
  await sleep(45);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

(async () => {
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const failures = [];
  async function checkSeason(seasonId, runs, mission, expected) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
      hasTouch: true,
      isMobile: true,
    });
    await ctx.route('https://st.max.ru/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
    );
    // Pin a real catalog month before boot, not the CI runner's current date.
    await ctx.addInitScript(({ seasonId, runs }) => {
      localStorage.setItem(
        'ofeliya.season-quests.v1',
        JSON.stringify({ version: 1, seasonId, progress: { runs }, claimed: [] })
      );
    }, { seasonId, runs });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date(`${seasonId}-15T12:00:00Z`));
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__game && window.__game.scene, null, { timeout: 15000 });
    await page.waitForFunction(() => window.__game?.scene.isActive('Menu'), null, { timeout: 15000 });
    await sleep(500);

    // Открыть доску заданий.
    await page.evaluate(() => window.__game.scene.getScene('Menu').showQuestBoard());
    await sleep(500);
    const boardOpen = await page.evaluate(
      () => !!window.__game.scene.getScene('Menu').questBoard?.root
    );
    if (!boardOpen) {
      failures.push('доска заданий не открылась');
    } else {
      // Кнопка «ЗАБРАТЬ» миссии (текст — центр кнопки).
      const btn = await page.evaluate(() => {
        const menu = window.__game.scene.getScene('Menu');
        let found = null;
        const visit = (o) => {
          if (found) return;
          if (o?.type === 'Text' && o.text === 'ЗАБРАТЬ') found = o;
          if (Array.isArray(o?.list)) o.list.forEach(visit);
        };
        visit(menu.questBoard.root);
        if (!found) return { found: false };
        const b = found.getBounds();
        return { found: true, x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
      });
      if (!btn.found) {
        failures.push('кнопка «ЗАБРАТЬ» не найдена (миссия не claimable?)');
      } else {
        await touchAt(ctx, page, { x: btn.x, y: btn.y });
        // Тост живёт ~1.4 с — читаем depth сразу после тапа.
        await sleep(150);
        const toast = await page.evaluate(expected => {
          const menu = window.__game.scene.getScene('Menu');
          const boardDepth = menu.questBoard?.root?.depth ?? null;
          let toastDepth = null;
          let toastTexts = null;
          for (const o of menu.children.list) {
            if (o?.type !== 'Container') continue;
            const texts = (o.list ?? []).filter((c) => c?.type === 'Text').map((c) => c.text);
            if (texts.includes(expected)) {
              toastDepth = o.depth;
              toastTexts = texts.join(' | ');
            }
          }
          const state = JSON.parse(localStorage.getItem('ofeliya.season-quests.v1'));
          return { boardDepth, toastDepth, toastTexts, state };
        }, expected);
        if (toast.state?.seasonId !== seasonId || toast.state?.claimed?.length !== 1 ||
            toast.state.claimed[0] !== mission) {
          failures.push(`${seasonId}: ожидалась только награда ${mission}`);
        }
        if (toast.toastDepth == null) {
          failures.push(`${seasonId}: тост о награде (${expected}) не создан после claim`);
        } else if (toast.boardDepth !== 70 || !(toast.toastDepth > toast.boardDepth)) {
          failures.push(
            `${seasonId}: depth доски ${toast.boardDepth}, тоста ${toast.toastDepth}; ожидалось 70 и > 70`
          );
        } else {
          console.log(`  ${seasonId}: toast depth ${toast.toastDepth} > board depth ${toast.boardDepth} (${toast.toastTexts})`);
        }
      }
    }
    if (errors.length) failures.push(`page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }
  try {
    await checkSeason('2026-11', 10, 'season.runs-10', '+200 РНК');
    await checkSeason('2026-12', 25, 'season.runs-25', '+300 РНК');
  } finally {
    await browser.close();
  }
  if (failures.length) {
    for (const f of failures) console.error('  FAIL ' + f);
    console.log('questboard toast depth smoke: FAILED');
    process.exit(1);
  }
  console.log('questboard toast depth smoke: ok');
})().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
