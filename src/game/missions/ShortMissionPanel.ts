import Phaser from 'phaser';
import { FONT, UI_FONT, fmtTime } from '../config';
import { PlatformBridge } from '../../platform';
import { VISUAL, VISUAL_TEXT } from '../../ui/visualTokens';
import { MenuKeyboard, type MenuKeyboardControl } from '../../ui/MenuKeyboard';
import { SHORT_MISSIONS, type ShortMissionId } from './ShortMission';
import { ShortMissionStore } from './ShortMissionStore';
import { START_CHOICES, type MissionStart, type ShortMissionRun } from './ShortMissionRun';

type Option = { name: string; title: string; detail?: string; tap: () => void };
type Definition = typeof SHORT_MISSIONS[number];

function objective(m: Definition): string {
  switch (m.id) {
    case 'survive': return 'Останьтесь в живых до конца волны.';
    case 'rna': return 'Соберите ' + m.rnaTarget + ' РНК и войдите в зону выхода.';
    case 'shield': return 'Активируйте две клетки, сломайте щит и добейте цель.';
  }
}

export function missionProgress(run: ShortMissionRun): string {
  const s = run.state, m = run.controller.definition;
  const feedback = run.notice && !run.waiting ? '\n' + run.notice : '';
  if (m.id === 'rna') {
    const goal = s.rna >= m.rnaTarget ? 'Войдите в зону выхода' : 'Соберите РНК: ' + s.rna + ' / ' + m.rnaTarget;
    return goal + feedback;
  }
  if (m.id === 'shield') {
    if (s.activatedMask !== 3) return 'Задержитесь в клетке · ' + (s.activatedMask ? 1 : 0) + '/2';
    if (s.shieldBroken) return 'Добейте отмеченную цель' + feedback;
    if (run.insideBurstCell) return run.inLysisWindow ? 'Щит в круге · не выходите' : 'Рано! Выйдите и подведите цель';
    return (run.inLysisWindow ? 'Щит в круге · займите клетку' : 'Заманите цель со щитом в круг') + feedback;
  }
  return 'Продержитесь до конца волны';
}

// All controls belong to one Phaser layer and one keyboard scope. A release
// from an underlying screen or an already consumed pointer cannot pick a card.
function showPanel(
  scene: Phaser.Scene, keyboard: MenuKeyboard, title: string, subtitle: string,
  options: Option[], back: () => void,
  extra?: { name: 'mission-optional' | 'mission-mastery'; text: string },
): () => void {
  const { width: w, height: h } = scene.scale;
  const width = Math.min(w - 32, 384);
  const layer = scene.add.container(0, 0).setDepth(84).setName('mission-panel');
  const scope = keyboard.createScope({ escape: () => { back(); return true; } });
  const controls: MenuKeyboardControl[] = [];
  const spacing = Math.min(90, Math.floor((h - 164) / options.length));
  const first = h / 2 - (options.length - 1) * spacing / 2 + 52;
  layer.add(scene.add.rectangle(w / 2, h / 2, w, h, VISUAL.ink, 0.98).setInteractive());

  function text(y: number, value: string, size: number, color: string, bold = false) {
    const label = scene.add.text(w / 2, y, value, {
      fontFamily: bold ? FONT : UI_FONT, fontSize: size + 'px', fontStyle: bold ? 'bold' : 'normal',
      color, align: 'center', wordWrap: { width: width - 16 },
    }).setOrigin(0.5).setResolution(2);
    layer.add(label);
    return label;
  }

  // Keep the optional line visually separate from the first upgrade card.
  const headerY = first - (extra && options.length === 4 ? 6 : 0);
  text(headerY - 119, title, w < 360 ? 20 : 23, VISUAL_TEXT.ivory, true);
  text(headerY - (extra ? 80 : 69), subtitle, 13, VISUAL_TEXT.host);
  if (extra) text(headerY - 53, extra.text, 12, VISUAL_TEXT.warning).setName(extra.name);
  options.forEach((option, i) => {
    const y = first + i * spacing;
    const height = option.detail ? spacing - 7 : Math.min(55, spacing - 8);
    const hit = scene.add.rectangle(w / 2, y, width, height, VISUAL.panelRaised)
      .setName(option.name).setStrokeStyle(1, i === 0 ? VISUAL.host : VISUAL.line)
      .setInteractive({ useHandCursor: true });
    layer.add(hit);
    text(y - (option.detail ? 17 : 0), option.title, w < 360 ? 14 : 16, VISUAL_TEXT.ivory, true);
    if (option.detail) text(y + 10, option.detail, 12, VISUAL_TEXT.host);
    let pressed: number | null = null;
    hit.on('pointerdown', (p: Phaser.Input.Pointer) => { pressed = p.id; });
    hit.on('pointerout', () => { pressed = null; });
    hit.on('pointerup', (p: Phaser.Input.Pointer) => {
      if (pressed !== p.id) return;
      pressed = null;
      option.tap();
    });
    controls.push({ object: hit, label: () => option.title, activate: option.tap });
  });
  scope.setControls(controls);
  PlatformBridge.setBackHandler(back);
  const close = () => {
    scope.destroy();
    layer.destroy(true);
    PlatformBridge.setBackHandler(null);
    scene.events.off(Phaser.Scenes.Events.SHUTDOWN, close);
  };
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, close);
  return close;
}

export function showMissionCatalog(
  scene: Phaser.Scene, keyboard: MenuKeyboard, start: (request: MissionStart) => void,
  dismissed: () => void, retry?: ShortMissionId,
): void {
  const store = new ShortMissionStore();
  let close: (() => void) | undefined;
  const dismiss = () => { close?.(); dismissed(); };
  const choices = (m: Definition) => {
    close?.();
    const prompt = m.id === 'rna' ? 'При ' + Math.ceil(m.rnaTarget / 2) + ' РНК бонус сработает ещё раз.' :
      m.id === 'shield' ? 'Лопните 2 клетки. Ведите цель в круг.' : objective(m);
    const optional = m.id === 'rna' ? 'По желанию: от ' + m.rnaTarget + ' РНК до выхода без урона'
      : m.id === 'shield' ? 'По желанию: сбить щит с первой попытки' : '';
    close = showPanel(scene, keyboard, m.title, prompt + '\nВыберите одно улучшение.', [
      ...START_CHOICES.map(item => ({
        name: 'mission-choice-' + item.id, title: item.shortName, detail: item.name,
        tap: () => start({ id: m.id, upgrade: item.id }),
      })),
      { name: 'mission-back', title: 'Другие миссии', tap: catalog },
    ], catalog, optional ? { name: 'mission-optional', text: optional } : undefined);
  };
  const catalog = () => {
    close?.();
    close = showPanel(scene, keyboard, 'Короткие миссии', 'Выберите цель. Время идёт только в бою.\nПрогресс кампании не изменится.', [
      ...SHORT_MISSIONS.map(m => {
        const history = store.read(m.id);
        const record = history ? ' · ' + (m.id === 'survive' ? 'Выполнено' : 'Лучшее: ' + (history.bestTimeMs < 1000 ? 'меньше секунды' : fmtTime(history.bestTimeMs))) : '';
        return {
          name: 'mission-' + m.id, title: m.title + ' · ' + fmtTime(m.limitMs),
          detail: objective(m) + record, tap: () => choices(m),
        };
      }),
      { name: 'mission-close', title: 'В меню', tap: dismiss },
    ], dismiss);
  };
  const prior = SHORT_MISSIONS.find(m => m.id === retry);
  if (prior) choices(prior);
  else catalog();
}

export function showMissionResult(
  scene: Phaser.Scene, run: ShortMissionRun, leave: (next: ShortMissionId | 'catalog' | null) => void,
): void {
  const state = run.state;
  const m = run.controller.definition;
  const won = state.status === 'won';
  const why = won ? (run.write === 'saved' || run.write === 'duplicate'
    ? 'Результат сохранён на устройстве.' : 'Не удалось сохранить результат.')
    : state.reason === 'timeout' ? 'Время вышло.' : 'Прочность исчерпана.';
  const progress = m.id === 'rna' ? 'РНК: ' + state.rna + ' / ' + m.rnaTarget + (won ? ' · Выход достигнут' : state.rna < m.rnaTarget ? '' : ' · Выход не достигнут')
    : m.id === 'shield' ? (state.activatedMask !== 3 ? 'Клетки: ' + (state.activatedMask ? 1 : 0) + ' / 2'
      : won ? 'Цель уничтожена' : state.shieldBroken ? 'Щит разрушен' : 'Щит цел')
    : 'Продержались ' + fmtTime(state.elapsedMs) + ' из ' + fmtTime(m.limitMs);
  const back = () => leave(null);
  const keyboard = new MenuKeyboard(scene, { blocked: () => false, escape: () => { back(); return true; } });
  showPanel(scene, keyboard, won ? 'Миссия выполнена' : 'Миссия не выполнена',
    progress + '\n' + why, [
      { name: 'mission-retry', title: 'Повторить', tap: () => leave(m.id) },
      { name: 'mission-again', title: 'Выбрать другую', tap: () => leave('catalog') },
      { name: 'mission-done', title: 'В меню', tap: back },
    ], back, run.masteryEarned ? {
      name: 'mission-mastery',
      text: m.id === 'rna' ? 'Мастерство · выход без урона' : 'Мастерство · щит с первой попытки',
    } : undefined);
}
