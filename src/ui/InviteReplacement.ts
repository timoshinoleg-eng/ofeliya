import Phaser from 'phaser';
import { COLORS, UI_FONT, UI_TEXT } from '../game/config';
import { PlatformBridge } from '../platform';
import { type MenuKeyboard } from './MenuKeyboard';
import { bindMenuTap } from './MenuTap';
import { createModalFrame } from './modal';
import { VISUAL } from './visualTokens';

/** A fixed-seed invitation starts a fresh run, never a continuation. */
export function confirmInviteReplacement(
  scene: Phaser.Scene,
  keyboard: MenuKeyboard,
  openerY: number,
  progress: string,
  onConfirm: () => void,
): void {
  const { width, height } = scene.scale;
  const x = width / 2;
  // Put Cancel, not Replace, under a second tap on the invitation CTA.
  const y = Phaser.Math.Clamp(openerY - 87, 145, height - 145);
  const w = Math.min(width - 28, 346);
  const root = scene.add.container(0, 0).setDepth(80).setName('ofeliya-invite-confirm');
  const close = () => {
    if (!root.active) return;
    root.destroy();
  };
  const scope = keyboard.createScope({ escape: () => { close(); return true; } });
  const frame = createModalFrame(scene, root, {
    x, y, width: w, height: 270, title: 'Твой забег', compact: true, onClose: close,
  });
  const warning = 'Если примешь приглашение, сохранённый забег будет потерян.';
  root.add(scene.add.text(x, frame.bodyTop + 26, progress + '\n' + warning, {
    fontFamily: UI_FONT, fontSize: '14px', align: 'center', color: UI_TEXT.primary,
    lineSpacing: 4, wordWrap: { width: w - 32, useAdvancedWrap: true },
  }).setOrigin(0.5).setResolution(2).setName('ofeliya-invite-warning'));

  const choice = (id: string, cy: number, label: string, accept: boolean) => {
    const object = scene.add.rectangle(x, cy, w - 38, 48, VISUAL.panelRaised)
      .setStrokeStyle(1.5, accept ? COLORS.orange : COLORS.cyan)
      .setInteractive({ useHandCursor: true }).setName('ofeliya-invite-' + id);
    const text = scene.add.text(x, cy, label, {
      fontFamily: UI_FONT, fontSize: '14px', fontStyle: 'bold', color: accept ? '#ffbd90' : '#a9f3ff',
    }).setOrigin(0.5).setResolution(2);
    const activate = () => {
      if (!root.active) return;
      close();
      if (accept) onConfirm();
    };
    // An up from the opener or a drag from Cancel is never confirmation.
    bindMenuTap(object, activate);
    root.add([object, text]);
    return { id, object, label: () => label, activate };
  };
  scope.setControls([
    choice('cancel', y + 87, 'Отмена', false),
    choice('replace', y + 21, 'Заменить забег и принять', true),
  ]);
  scope.focus('cancel');
  PlatformBridge.setBackHandler(close);
  root.once(Phaser.GameObjects.Events.DESTROY, () => {
    scope.destroy();
    PlatformBridge.setBackHandler(null);
  });
}
