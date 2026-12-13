import type Phaser from 'phaser';

/** Phaser sends pointerup even for touchcancel, and reuses its Pointer objects. */
export function bindMenuTap(
  target: Phaser.GameObjects.Rectangle,
  activate: () => void,
  enabled: () => boolean = () => true,
): void {
  let press: { pointer: Phaser.Input.Pointer; time: number } | null = null;
  const disarm = () => { press = null; };
  target.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
    press = pointer && !document.hidden && enabled() ? { pointer, time: pointer.downTime } : null;
  });
  target.on('pointerout', disarm);
  target.on('pointerup', (pointer: Phaser.Input.Pointer) => {
    const start = press;
    disarm();
    if (!start || start.pointer !== pointer || start.time !== pointer.downTime) return;
    if (!pointer.wasCanceled && !document.hidden && enabled()) activate();
  });

  // Leave the old press invalid even when the page is visible again before release.
  window.addEventListener('blur', disarm);
  window.addEventListener('pagehide', disarm);
  document.addEventListener('visibilitychange', disarm);
  target.once('destroy', () => {
    window.removeEventListener('blur', disarm);
    window.removeEventListener('pagehide', disarm);
    document.removeEventListener('visibilitychange', disarm);
    disarm();
  });
}
