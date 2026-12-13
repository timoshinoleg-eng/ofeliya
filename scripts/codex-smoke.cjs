const press = require('../tests/atlas-press.cjs');
const fs = require('fs');
const path = require('path');

function browserDriver() {
  if (process.platform === 'win32') {
    return { chromium: require('playwright').chromium, executablePath: undefined };
  }
  const { chromium } = require('playwright-core');
  const executablePath = [process.env.OFELIYA_CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find(p => p && fs.existsSync(p));
  if (!executablePath) throw new Error('Chrome not found');
  return { chromium, executablePath };
}

(async () => {
  const { chromium, executablePath } = browserDriver();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: process.platform === 'win32' ? [] : ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
  });

  await ctx.route('https://st.max.ru/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
  );

  await ctx.addInitScript(() => {
    localStorage.setItem(
      'ofeliya_save_v1',
      JSON.stringify({
        bestTimeMs: 430000,
        bestSurvivalMs: 430000,
        bestWinTimeMs: 312000,
        bestBoss1ClearMs: 312000,
        bestCampaignClearMs: 555000,
        bestKills: 640,
        bestLevel: 18,
        runs: 7,
        muted: true,
        totalKills: 2110,
        achievements: ['first-contact', 'continuous-flow'],
        evolutionsSeen: ['prism', 'halo'],
        legendarySeen: ['zero-point', 'last-carrier'],
        standardCampaignClears: 2,
        strainedCampaignClears: 1,
        bestStrainedCampaignClearMs: 605000,
      })
    );
    window.WebApp = {
      platform: 'android',
      version: '26.20.0',
      initData: 'signed-codex-smoke',
      initDataUnsafe: { user: { id: 42, first_name: 'Codex', last_name: 'QA' } },
      getViewportSize: async () => ({ width: '390', height: '844' }),
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
      HapticFeedback: { impactOccurred() {}, notificationOccurred() {} },
    };
  });

  const captureDir = process.platform === 'win32'
    ? path.join(process.cwd(), '.tmp-browser-smoke')
    : '/tmp/browser-smoke';
  fs.mkdirSync(captureDir, { recursive: true });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));

  // The codex entry is a cell of the navigation grid, and its discovery badge is a
  // separate object next to the label.
  const menuSummary = await page.evaluate(() => {
    const menu = window.__game.scene.getScene('Menu');
    const cell = menu.children.getByName('ofeliya-menu-nav-codex');
    const label = menu.children.list.find(
      (obj) => typeof obj.text === 'string' && obj.text === 'КОДЕКС'
    );
    const badge = menu.children.list.find(
      (obj) => typeof obj.text === 'string' && /^\d+\/\d+$/.test(obj.text)
    );
    return {
      text: label?.text ?? null,
      badge: badge?.text ?? null,
      interactive: Boolean(cell?.input?.enabled),
    };
  });
  if (menuSummary.text !== 'КОДЕКС' || !menuSummary.badge || !menuSummary.interactive) {
    throw new Error('Codex menu entry contract failed: ' + JSON.stringify(menuSummary));
  }

  await press(page, 'ofeliya-menu-nav-codex');

  const textSnapshot = () => page.evaluate(() => {
    const menu = window.__game.scene.getScene('Menu');
    const root = menu.codexOverlay;
    const flat = [];
    const visit = (obj) => {
      flat.push(obj);
      if (Array.isArray(obj?.list)) obj.list.forEach(visit);
    };
    if (root) visit(root);
    return {
      open: Boolean(root),
      texts: flat.filter((obj) => typeof obj.text === 'string').map((obj) => obj.text),
      gameActive: window.__game.scene.isActive('Game'),
    };
  });

  let snapshot = await textSnapshot();
  const check = (expected, forbidden = []) => {
    for (const text of expected) if (!snapshot.texts.some(t => t.includes(text)))
      throw Error('Codex missing ' + text + ': ' + JSON.stringify(snapshot));
    for (const text of forbidden) if (snapshot.texts.some(t => t.includes(text)))
      throw Error('Codex exposed ' + text + ': ' + JSON.stringify(snapshot));
    if (!snapshot.open || snapshot.gameActive) throw Error('Unexpected scene: ' + JSON.stringify(snapshot));
  };
  const secret = ['Геометрия раскола', 'Цепь лизиса', 'Хищник ядра', 'Ритм миокарда', '???', 'ДОСТИЖЕНИЯ'];
  check(['Кодекс', 'Синергии', '4/9 записей', 'Гипершип', 'Сверхкапсид', 'Синергия III',
    'Собери на одном этапе', 'Белковые шипы', 'Проникновение', 'Пробивание +1'], [...secret,'НЕ ОТКРЫТО']);
  await press(page, 'ofeliya-codex-singularity');
  snapshot = await textSnapshot();
  check(['Синергия III', 'Как открыть', 'Мембранный импульс', 'РНК-аффинитет', 'III', 'II'], secret);

  await press(page, 'ofeliya-codex-legends');
  snapshot = await textSnapshot();
  check(['Нулевая точка', 'Последний носитель', 'Открыто: 2 из 6', '2,5 с', '25% РНК'], secret);

  await press(page, 'ofeliya-codex-mastery');
  snapshot = await textSnapshot();
  check(['Стандарт · побед: 2 · рекорд: 09:15', 'Напряжение · побед: 1 · рекорд: 10:05',
    'Снарядный штамм', '1/2', 'Дальше: легенда', 'Орбитальный контроль', '2/2',
    'Выполнено: Сверхкапсид + Нулевая точка', 'Инфекция / Лизис', '0/2', 'Дальше: Сингулярность',
    'Забегов: 7'], [...secret, 'Уничтожено клеток']);

  await page.locator('#game').screenshot({
    path: path.join(captureDir, '09-codex-mastery.png'),
  });

  await press(page, 'ofeliya-modal-close-hit');

  const closed = await page.evaluate(() => {
    const game = window.__game;
    const menu = game.scene.getScene('Menu');
    return {
      overlay: Boolean(menu.codexOverlay),
      menuActive: game.scene.isActive('Menu'),
      gameActive: game.scene.isActive('Game'),
    };
  });
  if (closed.overlay || !closed.menuActive || closed.gameActive) {
    throw new Error('Codex did not close back to menu safely: ' + JSON.stringify(closed));
  }

  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
  await browser.close();
  console.log('Codex + mastery browser smoke: ok');

  const { execFileSync } = require('child_process');
  execFileSync(process.execPath, ['scripts/ui-readability-smoke.cjs'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
})().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
