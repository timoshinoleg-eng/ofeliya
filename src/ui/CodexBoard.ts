import Phaser from 'phaser';
import { fmtTime } from '../game/config';
import { EVOLUTIONS } from '../game/EvolutionSystem';
import { LEGENDARIES, MAX_LEGENDARIES_PER_RUN } from '../game/LegendarySystem';
import { masteryTracks } from '../game/RunIdentity';
import { CODEX_COPY as copy, META_COPY, masteryModeLine } from '../game/UiCopy';
import { fmtInt, toTitleCase } from '../game/UiFormat';
import { UPGRADES } from '../game/UpgradeSystem';
import { PlatformBridge } from '../platform';
import { SaveSystem } from '../systems/SaveSystem';
import { createAtlasPage } from './AtlasPage';
import type { MenuKeyboard } from './MenuKeyboard';
import type { MetaDockTarget } from './modal';
import type { ScrollViewport } from './ScrollViewport';
import { addUiIcon } from './uiIcons';
import { VISUAL as C, VISUAL_TEXT as T } from './visualTokens';

const tabs = { synergies: 'Синергии', legends: 'Легенды', mastery: 'Мастерство' };

export function codexCount(save = SaveSystem.get()) {
  return new Set([...save.evolutionsSeen, ...save.legendarySeen]).size;
}

export function showCodexBoard(s: Phaser.Scene, dismissed: () => void,
  navigate: (target: MetaDockTarget) => void, keyboard?: MenuKeyboard) {
  const save = SaveSystem.get();
  const root = s.add.container(0, 0).setDepth(40).setName('ofeliya-codex');
  let page: keyof typeof tabs = 'synergies', index = 0;
  let viewport: ScrollViewport;
  const dismiss = () => {
    PlatformBridge.setBackHandler(null);
    root.destroy();
    dismissed();
  };
  const title = (i: number) => {
    const e = EVOLUTIONS[i];
    return save.evolutionsSeen.includes(e.id) ? toTitleCase(e.name) : copy.synergyTitles[i];
  };
  const ingredient = (id: string) => toTitleCase(UPGRADES.find(d => d.id === id)!.shortName).replace('Рнк', 'РНК');

  function render() {
    viewport?.destroy();
    const { x, right, width, left, w, start, body, block, label, hit, finish } = createAtlasPage(s, root, {
      id: 'codex', title: toTitleCase(META_COPY.codex), badge: META_COPY.codexSubtitle(codexCount(save), copy.recordTotal),
      tabs, page, select: key => { page = key; render(); }, keyboard, navigate, dismiss,
    });
    let y = start + 10;
    const line = (value: string, size = 14, color: string = T.ivory, bold = false, max = width) => {
      y += label(x, y, value, size, color, bold, max).height + 6;
    };
    const separator = () => { block(x, y, width, 1, C.line); y += 7; };
    if (page === 'synergies') {
      const selected = EVOLUTIONS[index];
      const image = (key: string, px: number, py: number, size: number) =>
        body.add(s.add.image(px, py, 'mutation-' + key).setDisplaySize(size, size));
      const bg = block(left, start, w, 1, C.panelRaised).setOrigin(0.5, 0);
      image(selected.id, right - 39, start + 47, 78);
      line(save.evolutionsSeen.includes(selected.id) ? 'Открыто' : 'Как открыть', 13, T.warning, true);
      line(title(index), 21, T.ivory, true, width - 82);
      line(selected.effect.split('.')[0], 15, T.warning, true, width - 82);
      y = Math.max(y, start + 96);
      const next = LEGENDARIES.find(l => l.prerequisites.includes('evo:' + selected.id));
      line(next ? 'После выбора может выпасть ' + (save.legendarySeen.includes(next.id)
        ? '«' + toTitleCase(next.title) + '».' : 'легенда.') : 'Защита не меняется.');
      bg.displayHeight = y - start;
      y += 6;
      label(right, y, 'Уровень', 13, T.muted, true).setOrigin(1, 0);
      line(copy.synergySub, 13, T.muted, true);
      const [first, ...other] = copy.synergyRecipes[selected.id];
      const row = (text: string, level: string) => {
        label(right, y, level, 15, T.warning, true).setOrigin(1, 0);
        line(text, 15, T.ivory, false, width - 40);
        separator();
      };
      row(ingredient(first), 'III');
      row(other.map(ingredient).join(' или '), 'II');
      line('Другие синергии', 13, T.muted, true);
      EVOLUTIONS.forEach(({ id }, i) => {
        if (index === i) return;
        const name = title(i);
        image(id, x + 16, y + 23, 32);
        label(x + 42, y + 23, name, 16, T.ivory, true).setOrigin(0, 0.5);
        body.add(addUiIcon(s, right - 8, y + 23, 'chevron-right').setDisplaySize(16, 16));
        hit('ofeliya-codex-' + id, name, x, y, width, 46, () => { index = i; render(); });
        block(x, y + 45, width, 1, C.line);
        y += 46;
      });
    } else if (page === 'legends') {
      const seen = LEGENDARIES.filter(l => save.legendarySeen.includes(l.id));
      if (seen.length < LEGENDARIES.length) {
        line('Открыто: ' + seen.length + ' из ' + LEGENDARIES.length, 18, T.warning, true);
        line('Выбери легендарную мутацию в кампании. После забега здесь появится её описание.', 15);
        line('Ищи легенды при повышении уровня и после первого босса. За забег можно выбрать не больше ' +
          MAX_LEGENDARIES_PER_RUN + ' легенд.', 14, T.muted);
        separator();
      }
      for (const l of seen) {
        line(toTitleCase(l.title), 18, T.warning, true);
        line(l.effect, 15);
        line((l.stage === 'heart' ? 'Только в Сердце. ' : '') + l.desc, 14, T.muted);
        separator();
      }
    } else {
      line('Открытия за все забеги', 14, T.muted, true);
      masteryTracks(save).forEach((track, i) => {
        label(right, y, track.progress + '/' + track.max, 16, T.warning, true).setOrigin(1, 0);
        line(track.label, 16, T.ivory, true, width - 38);
        // Don't reveal a locked legend through its mastery goal.
        line(track.complete ? copy.branchComplete + ': ' + track.objective.split(' + ').map(toTitleCase).join(' + ')
          : save.evolutionsSeen.includes(EVOLUTIONS[i].id) ? 'Дальше: легенда' : track.nextGoal.replace(/^д/, 'Д'), 14, T.muted);
        separator();
      });
      line('Кампания', 16, T.warning, true);
      const mode = (label: string, count: number, ms: number) =>
        line(masteryModeLine(label, count, ms > 0 ? fmtTime(ms) : null));
      mode('Стандарт', save.standardCampaignClears, save.bestCampaignClearMs);
      mode('Напряжение', save.strainedCampaignClears, save.bestStrainedCampaignClearMs);
      line('Забегов: ' + fmtInt(save.runs), 14, T.muted);
    }
    viewport = finish(y);
  }

  const scrollKey = (event: KeyboardEvent) => {
    if (!viewport.scrollLimit || event.defaultPrevented || event.target !== s.game.canvas) return;
    const step = (Math.min(800, s.scale.height) - 148) * 0.8;
    if (event.key === 'PageDown') viewport.scrollTo(viewport.scrollOffset + step);
    else if (event.key === 'PageUp') viewport.scrollTo(viewport.scrollOffset - step);
    else if (event.key === 'Home') viewport.scrollTo(0);
    else if (event.key === 'End') viewport.scrollTo(viewport.scrollLimit);
    else return;
    event.preventDefault();
  };
  s.input.keyboard?.on('keydown', scrollKey);
  root.once(Phaser.GameObjects.Events.DESTROY, () => s.input.keyboard?.off('keydown', scrollKey));
  root.once('dismiss', dismiss);
  PlatformBridge.setBackHandler(dismiss);
  render();
  return root;
}
