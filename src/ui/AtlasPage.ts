import type Phaser from 'phaser';
import { UI_FONT } from '../game/config';
import { VISUAL as C, VISUAL_TEXT as T } from './visualTokens';
import { createMetaDock, type MetaDockTarget } from './modal';
import { ScrollViewport, SCROLL_TAP_THRESHOLD_PX } from './ScrollViewport';
import { bindMenuTap } from './MenuTap';
import type { MenuKeyboard, MenuKeyboardControl } from './MenuKeyboard';
import { addUiIcon } from './uiIcons';

type AtlasOptions<Page extends string> = {
  title: string;
  badge: string;
  dismiss: () => void;
  navigate: (target: MetaDockTarget) => void;
  keyboard?: MenuKeyboard;
} & ({ id: 'strains' } | {
  id: 'collection' | 'codex';
  tabs: Record<Page, string>;
  page: Page;
  enabled?: (page: Page) => boolean;
  select: (page: Page) => void;
});

/** A single clipping, tab and keyboard lifecycle for Atlas sections. */
export function createAtlasPage<Page extends string>(
  s: Phaser.Scene, root: Phaser.GameObjects.Container, opts: AtlasOptions<Page>
) {
  const { id, title, badge, dismiss, navigate, keyboard } = opts;
  const skins = id === 'strains';
  const name = skins ? 'ofeliya-skin-gallery' : 'ofeliya-' + id;
  const codex = id === 'codex';
  const accent = codex ? C.warning : C.host, accentText = codex ? T.warning : skins ? T.player : T.host;
  root.removeAll(true);
  const { width: W, height: H } = s.scale;
  const w = Math.min(432, W), h = Math.min(H, 800);
  const cx = W / 2, left = cx - w / 2, top = (H - h) / 2;
  const x = left + 14, width = w - 28, right = x + width;
  const start = top + (skins ? 52 : 96), bottom = top + h - 52;
  const controls: MenuKeyboardControl[] = [];
  const body = s.add.container(0, 0).setName(name + '-body');
  let parent = root;
  const block = (px: number, py: number, bw: number, bh: number, color: number) => {
    const rect = s.add.rectangle(px + bw / 2, py + bh / 2, bw, bh, color);
    parent.add(rect);
    return rect;
  };
  const label = (px: number, py: number, value: string, size = 14, color: string = T.ivory, bold = false, max = width) => {
    const t = s.add.text(px, py, value, {
      fontFamily: UI_FONT, fontSize: size, fontStyle: bold ? 'bold' : '',
      lineSpacing: 2, color, wordWrap: { width: max }
    }).setResolution(2);
    parent.add(t);
    return t;
  };
  const hit = (id: string, title: string, px: number, py: number, bw: number, bh: number, action?: () => void) => {
    const object = block(px, py, bw, bh, C.panel).setAlpha(0.001).setName(id);
    if (action) {
      object.setInteractive({ useHandCursor: true });
      bindMenuTap(object, () => { if (s.input.activePointer.getDistance() < SCROLL_TAP_THRESHOLD_PX) action(); });
      controls.push({ id: parent === body ? id : undefined, object, label: () => title, activate: action });
    }
  };
  block(0, 0, W, H, C.ink).setInteractive();
  block(left, top, w, h, C.panel);
  hit(skins ? name + '-close-hit' : 'ofeliya-modal-close-hit',
    skins ? 'Закрыть штаммы' : 'Закрыть', left, top + 4, 44, 44, dismiss);
  root.add(addUiIcon(s, left + 23, top + 26, 'chevron-left').setDisplaySize(20, 20));
  label(left + 46, top + 26, title, 22, T.ivory, true).setOrigin(0, 0.5);
  if (badge) label(right - (codex ? 38 : 0), top + 26, badge, 13, accentText, true).setOrigin(1, 0.5);
  if (opts.id !== 'strains') {
    const { tabs, page } = opts;
    const tabW = w / 3;
    (Object.keys(tabs) as Page[]).forEach((key, i) => {
      const active = page === key, px = left + i * tabW;
      const enabled = !opts.enabled || opts.enabled(key);
      hit(name + '-' + key, tabs[key], px, top + 52, tabW - 1, 44, enabled ? () => opts.select(key) : undefined);
      label(px + tabW / 2, top + 73, tabs[key], 14, active ? accentText : T.muted, active).setOrigin(0.5).setAlpha(enabled ? 1 : 0.5);
      if (active) block(px + 4, top + 93, tabW - 8, 3, accent);
    });
  }
  root.add(body);
  parent = body;
  const pin = () => { parent = root; };
  function finish(y: number, end = bottom) {
    const dock = createMetaDock(s, root, {
      x: cx, y: bottom + 26, width: w, active: id, shortcutY: top + 26,
      onSelect: t => { dismiss(); navigate(t); }
    });
    pin();
    const thumb = block(right + 9, start, 2, 28, accent).setOrigin(0.5, 0);
    const viewport = new ScrollViewport(s, {
      parent: root, content: body, bounds: { x: left, y: start, width: w, height: end - start }, contentHeight: y + 4,
      onChange: (offset, limit) => { thumb.setVisible(limit > 0).y = start + (end - start - 28) * offset / (limit || 1) },
      name, keyboard, escape: () => { dismiss(); return true; }
    });
    viewport.setFocusTargets([...controls, ...dock]);
    return viewport;
  }

  return { x, width, left, right, w, h, cx, start, bottom, body, block, label, hit, pin, finish };
}
