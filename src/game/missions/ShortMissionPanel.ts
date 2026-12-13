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
    case 'survive': return 'Продержись до конца волны.';
    case 'rna': return 'Собери ' + m.rnaTarget + ' РНК и доберись до выхода.';
    case 'shield': return 'Зарази клетки 1 и 2, разбей щит и добей цель.';
  }
}

export function rnaExitReady(run: ShortMissionRun): boolean {
  const mission = run.controller.definition;
  return mission.id === 'rna' && run.state.rna >= mission.rnaTarget;
}

export function missionProgress(run: ShortMissionRun): string {
  const s = run.state, m = run.controller.definition;
  const feedback = run.notice && !run.waiting ? '\n' + run.notice : '';
  if (m.id === 'rna') {
    const goal = rnaExitReady(run) ? 'Войди в зелёное кольцо' : 'Собери РНК: ' + s.rna + ' / ' + m.rnaTarget;
    return goal + feedback;
  }
  if (m.id === 'shield') {
    if (s.activatedMask !== 3) return 'Задержись в клетке · ' + (s.activatedMask ? 1 : 0) + '/2';
    if (s.shieldBroken) return 'Добей отмеченную цель' + feedback;
    if (run.insideBurstCell) return run.inLysisWindow ? 'Цель в круге · оставайся в клетке' : 'При взрыве цель должна быть в круге';
    return (run.inLysisWindow ? 'Цель в круге · войди в клетку' : 'Замани цель со щитом в круг') + feedback;
  }
  return 'Продержись до конца волны';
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
  // Phaser also emits pointerup on touch cancellation. A reused slot
  // must be backed by a new press on this panel after an interruption.
  const presses = new Map<Phaser.Input.Pointer, { option: Option; time: number }>();
  const disarm = () => presses.clear();
  window.addEventListener('blur', disarm);
  window.addEventListener('pagehide', disarm);
  document.addEventListener('visibilitychange', disarm);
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
    hit.on('pointerdown', (p: Phaser.Input.Pointer) => {
      if (!document.hidden) presses.set(p, { option, time: p.downTime });
    });
    hit.on('pointerout', (p: Phaser.Input.Pointer) => {
      if (presses.get(p)?.option === option) presses.delete(p);
    });
    hit.on('pointerup', (p: Phaser.Input.Pointer) => {
      const press = presses.get(p);
      presses.delete(p);
      if (press?.option !== option || press.time !== p.downTime || p.wasCanceled || document.hidden) return;
      option.tap();
    });
    controls.push({ object: hit, label: () => option.detail ? `${option.title}. ${option.detail.replace(/\.$/, '')}` : option.title, activate: option.tap });
  });
  scope.setControls(controls);
  PlatformBridge.setBackHandler(back);
  const close = () => {
    window.removeEventListener('blur', disarm);
    window.removeEventListener('pagehide', disarm);
    document.removeEventListener('visibilitychange', disarm);
    disarm();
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
      m.id === 'shield' ? 'Зарази обе клетки. Замани цель в круг.' : objective(m);
    const optional = m.id === 'rna' ? 'По желанию: от ' + m.rnaTarget + ' РНК до выхода без урона'
      : m.id === 'shield' ? 'По желанию: сбить щит с первой попытки' : '';
    close = showPanel(scene, keyboard, m.title, prompt + '\nВыбери одно улучшение.', [
      ...START_CHOICES.map(item => ({
        name: 'mission-choice-' + item.id, title: item.shortName, detail: item.name,
        tap: () => start({ id: m.id, upgrade: item.id }),
      })),
      { name: 'mission-back', title: 'Другие миссии', tap: catalog },
    ], catalog, optional ? { name: 'mission-optional', text: optional } : undefined);
  };
  const catalog = () => {
    close?.();
    close = showPanel(scene, keyboard, 'Короткие миссии', 'Выбери цель. Время идёт только в бою.\nНа кампанию миссии не влияют.', [
      ...SHORT_MISSIONS.map(m => {
        const history = store.read(m.id);
        const record = history ? ' · ' + (m.id === 'survive' ? 'Выполнено' : 'Рекорд: ' + (history.bestTimeMs < 1000 ? 'меньше секунды' : fmtTime(history.bestTimeMs))) : '';
        return {
          name: 'mission-' + m.id, title: m.title + ' · до ' + m.limitMs / 60_000 + ' мин',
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
    : 'Время: ' + fmtTime(state.elapsedMs) + ' из ' + fmtTime(m.limitMs);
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
