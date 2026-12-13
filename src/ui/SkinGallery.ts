import Phaser from 'phaser';
import { FONT } from '../game/config';
import { BORDER, PANEL, ROLE } from './tokens';
import { VISUAL as C, VISUAL_TEXT } from './visualTokens';
import { PlatformBridge } from '../platform';
import { Sfx } from '../systems/Sfx';
import {
  DEFAULT_SKIN_ID,
  RARITY_LABEL,
  SkinDef,
  getSkinDef,
  listSkins,
  skinTextureKey,
} from '../game/skins/SkinCatalog';
import { ensureSkinTexture } from '../game/skins/SkinArt';
import { equipSkin, getEquippedSkinId, isSkinOwned } from '../game/skins/SkinOwnership';
import { getMetaAchievementDef } from '../game/achievements/MetaAchievements';
import { FeatureFlags } from '../game/FeatureFlags';
import { isStorefrontVisible, STOREFRONT_HIDDEN, STOREFRONT_TELEGRAM } from '../game/shop/Storefront';
import { formatPrice, SHOP_CATALOG } from '../game/shop/products';
import { SKIN_CATALOG as TONES } from '../game/collection/ClientCollection';
import { clientCollection, clientFlags, cosmeticColor } from '../systems/ClientExperience';
import { toTitleCase } from '../game/UiFormat';
import { createAtlasPage } from './AtlasPage';
import type { ScrollViewport } from './ScrollViewport';
import type { MenuKeyboard } from './MenuKeyboard';
import type { MetaDockTarget } from './modal';
import { addUiIcon } from './uiIcons';

/** Preview is local. Only the explicit equip control may change the equipped skin.
 * Some tint IDs match skins: neither availability nor ownership is interchangeable. */
export function showSkinGallery(
  scene: Phaser.Scene,
  onClose: () => void,
  keyboard: MenuKeyboard | undefined,
  navigate: (target: MetaDockTarget) => void,
  openTones: () => void,
): { close: () => void } | null {
  if (!scene.scene.isActive()) return null;
  const root = scene.add.container(0, 0).setDepth(60).setScrollFactor(0);
  const skins = listSkins();
  const flags = clientFlags();
  const tone = flags.skins.gallery ? clientCollection().snapshot().selectedSkinId : DEFAULT_SKIN_ID;
  const variant = FeatureFlags.get('storefront.variant');
  const shop = isStorefrontVisible(variant, { apiBaseUrl: import.meta.env.VITE_PAYMENTS_API_URL ?? '' });
  const T = VISUAL_TEXT;
  let viewport: ScrollViewport;
  let preview = getEquippedSkinId();

  function close() {
    if (!root.active) return;
    PlatformBridge.setBackHandler(null);
    viewport?.destroy();
    scene.tweens.killTweensOf(root);
    root.destroy();
    onClose();
  }

  function render(ready: boolean, error = false) {
    viewport?.destroy();
    const { body, block, label, hit, finish, start, x, cx, width, right, h } = createAtlasPage(scene, root, {
      id: 'strains', title: 'Штаммы', keyboard, navigate,
      badge: skins.filter(d => isSkinOwned(d.id)).length + '/' + skins.length + ' обликов',
      dismiss: () => { Sfx.play('click'); close(); },
    });
    if (!ready) {
      label(cx, start + 42, 'Загружаем облики…', 16).setOrigin(0.5);
      viewport = finish(start + 60);
      return;
    }
    body.setName('ofeliya-skin-gallery-grid');
    const selected = getSkinDef(preview)!;
    const equipped = preview === getEquippedSkinId();
    const owned = isSkinOwned(preview);
    const base = preview === DEFAULT_SKIN_ID;
    const size = Math.min(170, Math.floor(h * 0.22));
    const heroY = start + size / 2 + 11;
    const image = (id: string, px: number, py: number, d: number) => {
      const key = id === DEFAULT_SKIN_ID ? 'virus-player' : skinTextureKey(id);
      if (!scene.textures.exists(key)) return;
      const img = scene.add.image(px, py, key).setDisplaySize(d, d);
      if (id === DEFAULT_SKIN_ID) img.setTint(cosmeticColor(tone));
      body.add(img);
      return img;
    };
    const center = (y: number, text: string, font = 14, color: string = T.ivory, bold = false) =>
      label(cx, y, text, font, color, bold).setAlign('center').setOrigin(0.5, 0);
    if (base) body.add(scene.add.circle(cx, heroY, size / 2 + 4, C.panelRaised).setStrokeStyle(1, C.line));
    else block(cx - size / 2 - 4, heroY - size / 2 - 4, size + 8, size + 8, C.panelRaised).setStrokeStyle(1, C.line);
    const art = image(preview, cx, heroY, size);
    if (art) art.setName('ofeliya-skin-preview');
    else center(heroY - 9, 'Превью не загрузилось', 14, T.muted);
    let y = start + size + 21;
    const short = (d: SkinDef) => d.title.replace(/^Штамм «(.*)»$/, '$1');
    y += center(y, short(selected), 21, T.ivory, true).height + 2;
    const status = error ? 'Не удалось выбрать' : equipped ? 'Выбран' : owned ? 'Получен' : 'Примерка';
    y += center(y, (base ? 'Базовый' : toTitleCase(RARITY_LABEL[selected.rarity])) + ' · ' + status, 14,
      error ? T.danger : T.player, true).height + 12;

    const step = width / skins.length, side = Math.min(60, step - 6);
    skins.forEach((def, i) => {
      const px = x + step * (i + 0.5), current = preview === def.id;
      block(px - side / 2, y, side, side, current ? C.panelRaised : C.ink)
        .setStrokeStyle(current ? 2 : 1, current ? C.player : C.line);
      if (!image(def.id, px, y + side / 2, side - 10))
        label(px, y + side / 2, '?', 18).setOrigin(0.5);
      hit('ofeliya-skin-gallery-' + def.id, short(def) + '. Примерить', px - side / 2, y, side, side, () => {
        preview = def.id;
        render(true);
      });
    });
    y += side + 10;

    const action = (id: string, name: string, fn: () => void) => {
      block(x, y, width, 44, C.host);
      center(y + 22, name, 16, '#080f14', true).setOrigin(0.5);
      hit(id, name, x, y, width, 44, () => { Sfx.play('click'); fn(); });
      y += 47;
    };
    if (owned) {
      if (!equipped) action('ofeliya-skin-equip', 'Выбрать', () => {
        render(true, !equipSkin(preview) || getEquippedSkinId() !== preview);
      });
    } else {
      const bundle = selected.productId === 'bundle.starter-pack';
      const group = SHOP_CATALOG.find(p => p.id === 'bundle.skin-trio');
      const goal = getMetaAchievementDef('stars_500');
      if (bundle) y += center(y, 'Только в стартовом наборе').height + 5;
      else if (group?.bundle?.some(g => g.kind === 'skin' && g.skinId === preview))
        y += center(y, 'Отдельно или в «' + group.title + '»').height + 3;
      if (goal.reward.kind === 'skin' && goal.reward.skinId === preview) {
        // The unlock condition is an accumulated achievement, not a second price.
        y += center(y, '«' + toTitleCase(goal.title) + '»: ' + goal.desc.toLowerCase()).height + 4;
      }
      if (!shop || (bundle && !FeatureFlags.get('monetization.starter-pack'))) {
        y += center(y, shop ? 'Набор сейчас недоступен' : 'Магазин здесь недоступен', 14, T.muted).height + 9;
      } else {
        const item = SHOP_CATALOG.find(p => p.id === preview);
        const stars = variant === STOREFRONT_TELEGRAM || variant === STOREFRONT_HIDDEN;
        const price = item ? stars && item.stars ? item.stars + ' ★' : formatPrice(item.price) : '';
        action('ofeliya-skin-shop', price ? 'В магазин · ' + price : 'В магазин', () => {
          close();
          scene.scene.start('Storefront');
        });
      }
    }
    if (flags.collection.enabled && flags.skins.gallery) {
      const tint = tone === DEFAULT_SKIN_ID ? 'Исходный' : TONES.find(t => t.id === tone)!.title;
      block(x, y, width, 1, C.line);
      body.add(scene.add.circle(x + 13, y + 27, 12, cosmeticColor(tone)));
      label(x + 34, y + 6, 'Оттенок «Нулевого»', 14, T.ivory, true);
      label(x + 34, y + 26, tint, 14, T.muted);
      body.add(addUiIcon(scene, right - 9, y + 26, 'chevron-right').setDisplaySize(16, 16));
      hit('ofeliya-skin-tones', 'Оттенки «Нулевого»', x, y, width, 52, () => { close(); openTones(); });
      y += 53;
    }
    y += center(y, 'Облик не влияет на силу штамма.', 14, T.muted).height;
    viewport = finish(y);
  }

  PlatformBridge.setBackHandler(close);
  render(false);
  root.setAlpha(0);
  scene.tweens.add({ targets: root, alpha: 1, duration: 200 });
  Promise.all(skins.map(d => ensureSkinTexture(scene, d))).then(() => {
    if (root.active && scene.scene.isActive()) render(true);
  });
  return { close };
}

/**
 * Тост выдачи скина (награды достижений/квестов): превью штамма +
 * анимация появления (без Juice — твины сцены).
 */
export function showSkinGrantToast(scene: Phaser.Scene, skinId: string): void {
  if (!scene || !scene.scene.isActive()) return;
  const def: SkinDef | undefined = getSkinDef(skinId);
  if (!def) return;
  const W = scene.scale.width;
  const H = scene.scale.height;

  const render = () => {
    const c = scene.add
      .container(W / 2, Math.max(120, H * 0.2))
      .setScrollFactor(0)
      .setDepth(62);
    const panelW = Math.min(W - 36, 340);
    const bg = scene.add
      .rectangle(0, 0, panelW, 120, ROLE.surface.panel, PANEL.card)
      .setStrokeStyle(BORDER.thin, 0xffd56a, 0.9);
    const texKey = def.id === DEFAULT_SKIN_ID ? 'virus-player' : skinTextureKey(def.id);
    const img = scene.add.image(-panelW / 2 + 56, 0, texKey);
    const tw = scene.textures.get(texKey).getSourceImage() as { width: number };
    img.setScale(72 / tw.width);
    const title = scene.add
      .text(-panelW / 2 + 104, -26, 'Новый штамм!', {
        fontFamily: FONT,
        fontSize: '15px',
        fontStyle: 'bold',
        color: '#ffd56a',
      })
      .setOrigin(0, 0.5)
      .setResolution(2);
    const name = scene.add
      .text(-panelW / 2 + 104, 8, def.title, {
        fontFamily: FONT,
        fontSize: '12px',
        color: VISUAL_TEXT.ivory,
        wordWrap: { width: panelW - 120 },
      })
      .setOrigin(0, 0.5)
      .setResolution(2);
    const hint = scene.add
      .text(-panelW / 2 + 104, 36, 'Выбери его в меню «Штаммы»', {
        fontFamily: FONT,
        fontSize: '10px',
        color: VISUAL_TEXT.muted,
      })
      .setOrigin(0, 0.5)
      .setResolution(2);
    c.add([bg, img, title, name, hint]);
    c.setAlpha(0);
    c.setScale(0.94);
    scene.tweens.add({ targets: c, alpha: 1, duration: 200 });
    scene.tweens.add({ targets: c, scale: 1, duration: 430, ease: 'Back.easeOut' });
    scene.tweens.add({
      targets: c,
      alpha: 0,
      duration: 350,
      delay: 2200,
      onComplete: () => c.destroy(),
    });
  };

  if (def.id === DEFAULT_SKIN_ID) render();
  else
    ensureSkinTexture(scene, def)
      .then(() => {
        if (scene.scene.isActive()) render();
      })
      .catch(() => {
        if (scene.scene.isActive()) render();
      });
}
