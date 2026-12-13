import Phaser from 'phaser';
import { addUiIcon } from './uiIcons';
import { bindMenuTap } from './MenuTap';
import type { UiIconFrame } from './generated/iconFrames';
import type { MenuKeyboardControl } from './MenuKeyboard';
import { clientFlags } from '../systems/ClientExperience';
import { FeatureFlags } from '../game/FeatureFlags';
import { FONT, UI_FONT } from '../game/config';
import { TOUCH } from './tokens';
import { VISUAL, VISUAL_TEXT } from './visualTokens';
import { createSpecimenSurface } from './specimenSurface';

/**
 * OFELIYA — shared modal chrome and the internal meta dock.
 *
 * Tasks keep their legacy shortcuts; the four Atlas destinations share a dock.
 * Their existing frames are independent of this control.
 */

/** Shared modal frame metrics. */
export const MODAL = {
  /** Horizontal padding between the panel edge and the content. */
  padX: 16,
  /** Distance from the panel top edge to the title baseline. */
  titleTop: 22,
  /** Distance from the panel top edge to the first content row. */
  bodyTop: 56,
  /** Side length of the close control's hit area. Never below {@link TOUCH.min}. */
  closeHit: TOUCH.min,
  closeInset: 12,
  /** Height of the internal dock row. */
  dockHeight: TOUCH.min,
  radius: 18,
} as const;

export type MetaDockTarget = 'tasks' | 'codex' | 'collection' | 'lab' | 'strains';

type DockItem = { id: MetaDockTarget; label: string; icon?: UiIconFrame; weight?: number };
const ATLAS: readonly DockItem[] = [
  { id: 'codex', label: 'Кодекс', icon: 'book', weight: .20 },
  { id: 'collection', label: 'Коллекция', icon: 'cell-nuclei', weight: .26 },
  { id: 'lab', label: 'Лаборатория', icon: 'microscope', weight: .30 },
  { id: 'strains', label: 'Штаммы', icon: 'virus', weight: .24 },
];

export const META_DOCK_ITEMS: readonly DockItem[] = [
  { id: 'tasks', label: 'ЗАДАЧИ ДНЯ' },
  { id: 'codex', label: 'КОДЕКС' },
  { id: 'collection', label: 'КОЛЛЕКЦИЯ' },
];

export interface ModalFrame {
  dim: Phaser.GameObjects.Rectangle;
  panel: Phaser.GameObjects.Rectangle;
  title: Phaser.GameObjects.Text;
  closeHit: Phaser.GameObjects.Rectangle;
  closeGlyph: Phaser.GameObjects.Text;
  /** Y of the first content row below the title. */
  bodyTop: number;
  /** Y of the dock row, measured from the panel top edge. */
  dockTop: number;
}

export interface ModalFrameOptions {
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  accent?: number;
  compact?: boolean;
  onClose: () => void;
  /** Reserve the bottom band for the internal dock. */
  withDock?: boolean;
}

/**
 * Build the shared modal frame: scrim, panel, centered title and a top-right close
 * control whose hit area is at least {@link MODAL.closeHit} on both axes.
 */
export function createModalFrame(
  scene: Phaser.Scene,
  parent: Phaser.GameObjects.Container,
  options: ModalFrameOptions
): ModalFrame {
  const { x, y, width, height } = options;
  const accent = options.accent ?? VISUAL.host;
  const compact = options.compact ?? false;

  const dim = scene.add
    .rectangle(scene.scale.width / 2, scene.scale.height / 2, scene.scale.width, scene.scale.height, VISUAL.ink, 0.96)
    .setInteractive()
    .setName('ofeliya-modal-dim');
  // The panel carries no stroke of its own: the membrane surface below owns the
  // frame, so a framed panel never shows two parallel border lines.
  const panel = scene.add.rectangle(x, y, width, height, VISUAL.panel, 0.995);
  const membrane = createSpecimenSurface(scene, x, y, width, height, {
    accent,
    fill: VISUAL.panel,
    alpha: 0.995,
    detail: 'quiet',
  });

  const title = scene.add
    .text(x, y - height / 2 + MODAL.titleTop, options.title, {
      fontFamily: FONT,
      fontSize: compact ? '18px' : '21px',
      fontStyle: 'bold',
      color: VISUAL_TEXT.ivory,
      letterSpacing: 1,
    })
    .setOrigin(0.5, 0)
    .setResolution(2)
    .setName('ofeliya-modal-title');

  // The close hit area stays fully inside the frame: the control is a target, not
  // a decoration that may hang over the edge of the panel.
  const closeX = x + width / 2 - MODAL.closeInset - MODAL.closeHit / 2;
  const closeY = y - height / 2 + MODAL.titleTop + 10;
  const closeHit = scene.add
    .rectangle(closeX, closeY, MODAL.closeHit, MODAL.closeHit, 0x000000, 0.001)
    .setInteractive({ useHandCursor: true })
    .setName('ofeliya-modal-close-hit');
  const closeGlyph = scene.add
    .text(closeX, closeY, '×', {
      fontFamily: FONT,
      fontSize: '26px',
      color: VISUAL_TEXT.muted,
    })
    .setOrigin(0.5)
    .setResolution(2)
    .setName('ofeliya-modal-close-label');
  closeHit.on('pointerup', () => options.onClose());

  parent.add([dim, panel, membrane, title, closeHit, closeGlyph]);

  return {
    dim,
    panel,
    title,
    closeHit,
    closeGlyph,
    bodyTop: y - height / 2 + MODAL.bodyTop,
    dockTop: options.withDock ? y + height / 2 - MODAL.dockHeight - 8 : 0,
  };
}

export interface MetaDockOptions {
  x: number;
  y: number;
  width: number;
  active: MetaDockTarget;
  shortcutY?: number;
  compact?: boolean;
  onSelect: (target: MetaDockTarget) => void;
}

/** The three legacy task shortcuts stay with QuestBoard; the four Atlas entries
 * share one navigation bar. A calendar shortcut keeps Codex → Tasks available. */
export function createMetaDock(
  scene: Phaser.Scene, parent: Phaser.GameObjects.Container, options: MetaDockOptions,
): MenuKeyboardControl[] {
  const { active, x, y, width } = options;
  const bar = scene.add.container(0, 0).setName('ofeliya-meta-dock');
  parent.add(bar);
  const controls: MenuKeyboardControl[] = [];
  const taskBar = active === 'tasks';
  const items = taskBar ? META_DOCK_ITEMS : ATLAS;
  const enabled = {
    tasks: true, codex: true, collection: clientFlags().collection.enabled,
    lab: FeatureFlags.get('economy.lab'), strains: FeatureFlags.get('skins.gallery'),
  };

  function item(id: MetaDockTarget, label: string, cx: number, cy: number, w: number, icon?: UiIconFrame) {
    const current = active === id;
    const name = `ofeliya-meta-dock-${id}`;
    const hit = scene.add.rectangle(cx, cy, w, 44, current ? VISUAL.panelRaised : VISUAL.ink).setName(name);
    bar.add(hit);
    if (current) bar.add(scene.add.rectangle(cx, cy - 21, w, 2, VISUAL.host));
    if (icon) bar.add(addUiIcon(scene, cx, cy + (taskBar || id === 'tasks' ? 0 : -6), icon, current ? 'host' : 'default')
      .setDisplaySize(18,18).setAlpha(enabled[id] ? 1 : 0.4));
    if (taskBar || id !== 'tasks') {
      const t = scene.add.text(cx, cy + (taskBar ? 0 : 11), label, {
        fontFamily: UI_FONT, fontSize: taskBar ? '11px' : '12px',
        color: current ? VISUAL_TEXT.host : VISUAL_TEXT.muted,
      }).setName(name + '-label').setOrigin(0.5).setResolution(2);
      t.setScale(Math.min(1, (w - 3) / t.width)).setAlpha(enabled[id] ? 1 : 0.55);
      bar.add(t);
    }
    if (!current && enabled[id]) {
      const activate = () => options.onSelect(id);
      hit.setInteractive({ useHandCursor: true });
      bindMenuTap(hit, activate);
      controls.push({ object: hit, label: () => label, activate });
    }
  }

  let left = x - width / 2;
  items.forEach(({ id, label, icon, weight }) => {
    const w = width * (weight ?? 1 / 3);
    item(id, label, left + w / 2, y, w - 1, icon);
    left += w;
  });
  if (active === 'codex' && options.shortcutY) item('tasks', 'Задачи дня', x + width / 2 - 24, options.shortcutY, 44, 'calendar');
  return controls;
}
