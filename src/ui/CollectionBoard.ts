import Phaser from 'phaser';
import { SKIN_CATALOG, type AchievementProgress } from '../game/collection/ClientCollection';
import { clientCollection, clientFlags, cosmeticColor } from '../systems/ClientExperience';
import { PlatformBridge } from '../platform';
import { createAtlasPage } from './AtlasPage';
import { fmtInt, toTitleCase } from '../game/UiFormat';
import { VISUAL as C, VISUAL_TEXT as T } from './visualTokens';
import type { MetaDockTarget } from './modal';
import { collectionPageCount } from './collectionPages';
import type { ScrollViewport } from './ScrollViewport';
import type { MenuKeyboard } from './MenuKeyboard';
import { addUiIcon } from './uiIcons';
import { rewardReveal } from './ClientJuice';

// Keep stable control IDs for old links. "lab" inside Collection is the former
// read-only research tab, NOT the purchase and prestige surface.
const tabs = { milestones: 'Вехи', shells: 'Оттенки', lab: 'История' };
type Page = keyof typeof tabs;

function duration(ms: number) {
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${fmtInt(m / 60)} ч ${m % 60} мин` : (m ? m + ' мин ' : '') + Math.floor(ms / 1000) % 60 + ' с';
}

function units(a: AchievementProgress) {
  return a.id === 'ghost_120' || a.id === 'time_10h' ? duration : fmtInt;
}

function progress(a: AchievementProgress) {
  return a.unlocked ? 'Выполнено' : units(a)(a.progress) + ' из ' + units(a)(a.threshold);
}

export class CollectionBoard {
  private readonly collection = clientCollection();
  private readonly root: Phaser.GameObjects.Container;
  private viewport?: ScrollViewport;
  private page: Page = 'milestones';
  private offset = 0;
  private tone = 1;
  private closed = false;

  constructor(
    private scene: Phaser.Scene, private dismissed: () => void,
    private navigate: (target: MetaDockTarget) => void,
    private keyboard?: MenuKeyboard, tones = false,
  ) {
    this.root = scene.add.container(0, 0).setDepth(72).setName('ofeliya-collection');
    if (tones && clientFlags().skins.gallery) {
      this.page = 'shells';
      const { selectedSkinId } = this.collection.snapshot();
      this.tone = Math.max(0, SKIN_CATALOG.findIndex(t => t.id === selectedSkinId));
    }
    this.collection.visit();
    this.render();
    rewardReveal(scene, this.root, { enabled: clientFlags().juice.enhanced });
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    PlatformBridge.setBackHandler(() => this.destroy());
  }

  private render(): void {
    this.viewport?.destroy();
    const { scene: s, root } = this;
    const state = this.collection.snapshot(), goals = state.achievements;
    const done = goals.filter(g => g.unlocked).length;
    const { x, width, left, right, w, h, cx, start, bottom, body, block, label, hit, pin, finish } = createAtlasPage(s, root, {
      id: 'collection', title: 'Коллекция', badge: state.readOnly ? '' : `${done}/${goals.length} вех`,
      tabs, page: this.page, keyboard: this.keyboard,
      enabled: page => !state.readOnly && (page !== 'shells' || clientFlags().skins.gallery),
      select: page => { this.page = page; this.offset = 0; this.render(); },
      dismiss: () => this.destroy(), navigate: this.navigate,
    });
    let y = start + 10;
    const line = (value: string, size = 14, color: string = T.ivory, bold = false) => {
      y += label(x, y, value, size, color, bold).height + 6;
    };
    const orb = (i: number, cy: number, r: number) => {
      const rgb = cosmeticColor(SKIN_CATALOG[i].id);
      body.add(s.add.circle(x + r, cy, r, rgb).setStrokeStyle(2, C.ivory, 0.3));
      body.add(s.add.circle(x + r * 0.8, cy - r * 0.23, r * 0.65, C.ivory, 0.26));
    };
    const bar = (g: AchievementProgress) => {
      block(x, y, width, 5, C.line);
      if (g.unlocked || g.progress > 0) block(x, y, g.unlocked ? width : width * g.progress / g.threshold, 5, C.host);
      if (g.id === 'evo_5') for (let i = 1; i < 5; i++) block(x + width * i / 5 - 2, y, 4, 5, C.panel);
      y += 12;
    };
    const focus = (i: number) => { this.tone = i; this.page = 'shells'; this.render(); };
    let end = bottom;
    if (state.readOnly) {
      line('Коллекция недоступна', 18, T.ivory, true);
      line('Эти данные из более новой версии игры.', 14, T.muted);
    } else if (this.page === 'shells') {
      const skin = SKIN_CATALOG[this.tone];
      const goal = goals.find(g => g.id === skin.earnedBy);
      const owned = state.ownedSkinIds.includes(skin.id);
      const selected = state.selectedSkinId === skin.id;
      const bg = block(left, start, w, 1, C.panelRaised).setOrigin(0.5, 0);
      orb(this.tone, y + 23, 19);
      label(x + 48, y, !goal ? 'Базовый оттенок' : owned ? 'Открыт оттенок' : 'Как открыть', 13, T.host, true);
      y += 21 + label(x + 48, y + 21, goal ? skin.title : 'Исходный', 19, T.ivory, true, width - 48).height + 8;
      if (goal) {
        line(goal.description);
        bar(goal);
        const rowTop = y;
        y += label(x, y, toTitleCase(goal.title), 13, T.muted, false, width - 91).height + 9;
        label(right, rowTop, progress(goal), 13, T.host, true).setOrigin(1, 0);
      }
      if (owned && !selected) {
        block(x, y, width, 44, C.host);
        label(cx, y + 22, 'Выбрать оттенок', 14, '#080f14', true).setOrigin(0.5);
        hit('ofeliya-skin-' + skin.id, 'Выбрать ' + skin.title, x, y, width, 44, () => {
          if (this.collection.selectSkin(skin.id)) this.render();
        });
        y += 53;
      } else {
        hit('ofeliya-skin-' + skin.id, skin.title, x, start, width, 44);
        if (selected) line('Выбран', 13, T.host, true);
      }
      bg.displayHeight = y - start;
      y += 9;
      label(right, y, `${state.ownedSkinIds.length} из ${SKIN_CATALOG.length}`, 13, T.muted, true).setOrigin(1, 0);
      line('Оттенки «Нулевого»', 13, T.muted, true);
      SKIN_CATALOG.forEach((item, i) => {
        if (i === this.tone) return;
        const current = state.selectedSkinId === item.id, available = state.ownedSkinIds.includes(item.id);
        const caption = i ? item.title : 'Исходный';
        const a = goals.find(g => g.id === item.earnedBy);
        const sub = available ? (i ? 'Доступен' : 'Выбрать') : a ? progress(a) : '';
        const rowY = y;
        const name = label(x + 36, y + 7, caption, 14, T.ivory, true, width - (current ? 106 : 58));
        const rowH = Math.max(52, name.height + (current ? 14 : 31));
        if (current) label(right, y + rowH / 2, 'Выбран', 13, T.host, true).setOrigin(1, 0.5);
        else {
          label(x + 36, y + name.height + 9, sub, 12, T.muted);
          body.add(addUiIcon(s, right - 8, y + rowH / 2, 'chevron-right').setDisplaySize(16, 16));
        }
        orb(i, y + rowH / 2, 13);
        hit((available ? 'ofeliya-skin-' : 'ofeliya-view-') + item.id, caption, x, rowY, width, rowH,
          current ? undefined : i ? () => focus(i) : () => { if (this.collection.selectSkin(item.id)) this.render() });
        y += rowH; block(x, y, width, 1, C.line);
      });
      y += 9; line('Оттенки меняют только «Нулевого».', 13, T.muted);
    } else if (this.page === 'lab') {
      line('Последние 7 дней · UTC', 16, T.ivory, true);
      for (let i = 0; i < 7; i++) {
        const day = new Date(Date.now() - (6 - i) * 86400000).toISOString().slice(0, 10);
        const active = state.recentVisitDays.includes(day);
        const dx = x + width * (i + 0.5) / 7;
        label(dx, y + 15, day.slice(-2), 14, active ? T.host : T.muted, active).setOrigin(0.5);
        if (active) block(dx - 9, y + 29, 18, 3, C.host);
      }
      y += 43;
      const c = this.collection.history;
      if (!c.runs) line('Здесь пока нет завершённых забегов.', 14, T.muted);
      const rows: [string, string][] = [
        ['Дней подряд', fmtInt(state.visitStreak)], ['Собрано РНК', fmtInt(c.rnaCollected)],
        ['Время в забегах', duration(c.survivalMs)], ['Завершено забегов', fmtInt(c.runs)],
        ['Рекорд без урона', duration(c.noDamageMs)], ['Заражено клеток', fmtInt(c.hostCells)],
        ['Элитных врагов побеждено', fmtInt(c.elites)]
      ];
      rows.forEach(([name, value]) => {
        block(x, y, width, 1, C.line);
        const t = label(right, y + 10, value, 14, T.host, true).setOrigin(1, 0);
        if (t.width > width - 195) t.y += 23;
        label(x, y + 10, name, 14);
        y = t.y + t.height + 11;
      });
      y += 9; line('Здесь только статистика. Улучшения за РНК в лаборатории.', 14, T.muted);
    } else {
      const count = h < 650 ? 3 : 4;
      const pages = collectionPageCount(goals.length, count);
      const ready = clientFlags().skins.gallery;
      if (this.offset === 0) {
        if (ready) {
          const next = SKIN_CATALOG.findIndex(t => !state.ownedSkinIds.includes(t.id));
          const focusIndex = next < 0 ? 1 : next;
          const t = SKIN_CATALOG[focusIndex];
          block(left, start, w, 63, C.panelRaised);
          orb(focusIndex, start + 31, 15);
          label(x + 40, y, next < 0 ? 'Все оттенки открыты' : 'Следующий оттенок', 13, T.host, true);
          label(x + 40, y + 20, next < 0 ? 'Выбрать оттенок' : t.title, 15, T.ivory, true, width - 61);
          body.add(addUiIcon(s, right - 8, start + 31, 'chevron-right').setDisplaySize(16, 16));
          hit('ofeliya-next-tone', t.title, x, start, width, 62, () => focus(focusIndex));
          y = start + 73;
        }
        line('Уничтожено врагов: ' + fmtInt(state.killsTotal), 13, T.muted);
      }
      goals.slice(this.offset, this.offset + count).forEach(g => {
        const i = SKIN_CATALOG.findIndex(skin => skin.earnedBy === g.id);
        const first = y;
        line(toTitleCase(g.title), 16, g.unlocked ? T.host : T.ivory, true);
        line(g.description);
        label(x, y, progress(g), 13, g.unlocked ? T.host : T.muted);
        if (!g.unlocked && units(g) === fmtInt) label(right, y, 'Осталось: ' + fmtInt(g.threshold - g.progress), 13, T.muted).setOrigin(1, 0);
        y += 25; bar(g);
        if (i > 0 && ready) {
          const name = SKIN_CATALOG[i].title;
          line('Оттенок: ' + name + ' ›', 14, T.host, true);
          hit('ofeliya-reward-' + g.id, name, x, first, width, y - first, () => focus(i));
        }
        y += 10;
      });
      if (pages > 1) {
        pin();
        end -= 52;
        const cy = end + 26;
        for (const d of [-1, 1]) {
          const back = d === -1, dx = back ? x : right - 60, off = this.offset + d * count;
          const ok = off >= 0 && off < goals.length;
          hit('ofeliya-collection-' + (back ? 'prev' : 'next'), back ? 'Назад' : 'Далее', dx, cy - 22, 60, 44, ok ? () => {
            this.offset = off; this.render();
          } : undefined);
          root.add(addUiIcon(s, dx + 30, cy, back ? 'chevron-left' : 'chevron-right').setDisplaySize(20, 20).setAlpha(ok ? 1 : 0.35));
        }
        label(cx, cy, `${1 + this.offset / count} / ${pages}`, 14).setOrigin(0.5);
      }
    }
    this.viewport = finish(y, end);
  }

  destroy(): void {
    if (this.closed) return;
    this.closed = true;
    this.scene.events.off(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    this.scene.tweens.killTweensOf(this.root);
    this.viewport?.destroy();
    this.root.destroy();
    PlatformBridge.setBackHandler(null);
    this.dismissed();
  }
}
