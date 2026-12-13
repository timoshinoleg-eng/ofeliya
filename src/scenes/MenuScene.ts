import { CollectionBoard } from '../ui/CollectionBoard';
import { clientCollection, clientFlags } from '../systems/ClientExperience';
import { MISSION_MENU, MISSION_START, MISSIONS_PREVIEW } from '../game/missions/ShortMissionRun';
import { showMissionCatalog } from '../game/missions/ShortMissionPanel';
import { QuestBoard } from '../ui/QuestBoard';
import Phaser from 'phaser';
import { artScale } from '../game/ArtMetrics';
import { parseChallengePayload } from '../game/Challenge';
import { parseDuelStartPayload, type DuelChallengeSnapshot } from '../game/Duel';
import { getCollab, parseCollabStartPayload } from '../game/shop/collabs';
import { COLORS, FONT, UI_FONT, UI_TEXT, fmtTime } from '../game/config';
import { MENU_COPY, platformLabel } from '../game/UiCopy';
import { showCodexBoard, codexCount } from '../ui/CodexBoard';
import { fmtInt, joinSegments, toTitleCase } from '../game/UiFormat';
import { IDENTITY } from '../game/identity';
import { STAGES } from '../game/StageDefinitions';
import {
  controlModeCompactDescription,
  controlModeCompactLabel,
  controlModeDescription,
  controlModeLabel,
  controlModeTinyHint,
  nextControlMode,
  readControlMode,
  writeControlMode,
  type ControlMode,
} from '../game/ControlMode';
import {
  getDifficultyProfile,
  nextDifficultyId,
  readDifficultySelection,
  writeDifficultySelection,
} from '../game/DifficultyProfile';
import { ensureStrainZeroTextures } from '../game/StrainZeroTextures';
import { ensureCinematicTextures } from '../game/CinematicTextures';
import { clearDailyIntent, launchDailyRun } from '../game/DailyRunIntent';
import { FeatureFlags } from '../game/FeatureFlags';
import { isStorefrontVisible } from '../game/shop/Storefront';
import { getDailyStatus } from '../game/daily/DailyCalendar';
import { showDailyModal, showMetaToast } from '../ui/RetentionOverlays';
import { showLabPanel } from '../ui/LabOverlays';
import { showSkinGallery } from '../ui/SkinGallery';
import { showLegalOverlay } from '../legal/LegalOverlay';
import { SocialHub } from '../ui/SocialHub';
import { MenuKeyboard } from '../ui/MenuKeyboard';
import { bindMenuTap } from '../ui/MenuTap';
import { confirmInviteReplacement } from '../ui/InviteReplacement';
import { BORDER, PANEL, ROLE } from '../ui/tokens';
import { CTA } from '../ui/cta';
import { computeMenuLayout, MIN_TOUCH } from '../ui/menuLayout';
import type { MetaDockTarget } from '../ui/modal';
import { VISUAL, VISUAL_TEXT } from '../ui/visualTokens';
import { createSpecimenSurface, drawSpecimenSurface } from '../ui/specimenSurface';
import { FOUNDER_BADGE_LABEL, hasFounderBadge } from '../ui/FounderBadge';
import { PlatformBridge } from '../platform';
import { RELEASE_SHORT } from '../release';
import { SaveSystem } from '../systems/SaveSystem';
import { fetchServerProfile } from '../systems/ProfileClient';
import { RunCheckpoint } from '../systems/RunCheckpoint';
import { MENU_BED, Sfx } from '../systems/Sfx';
import { prefersReducedMotion } from '../systems/MotionPreferences';
import { StartupTrace } from '../systems/StartupTrace';
import { VideoInterstitial } from '../systems/VideoInterstitial';
import { loadDuelChallenge, trackDuelEvent } from '../systems/DuelClient';
import { trackProductEvent } from '../systems/AnalyticsClient';

export class MenuScene extends Phaser.Scene {
  private collectionBoard: CollectionBoard | null = null;
  private questBoard: QuestBoard | null = null;
  private codexOverlay: Phaser.GameObjects.Container | null = null;
  private socialHub: SocialHub | null = null;
  private labPanel: ReturnType<typeof showLabPanel> = null;
  private skinGallery: { close: () => void } | null = null;
  private keyboard: MenuKeyboard | null = null;
  private founderBadge: Phaser.GameObjects.Container | null = null;
  private profileLoadGeneration = 0;

  constructor() {
    super('Menu');
  }

  create(): void {
    // Монетизация v3: коллаб-диплинк (startapp=collab_<id>) открывает
    // витрину сразу, минуя меню. Неизвестный id — обычное меню.
    // Редирект — один раз за сессию (registry-флаг): start_param живёт
    // всю сессию WebApp, без флага возврат в меню из забега снова
    // уводил бы в витрину. При ручном открытии витрины баннер коллаба
    // всё равно показывается (collabId передаётся в chip-обработчике).
    const incomingCollabId = parseCollabStartPayload(PlatformBridge.getStartParam());
    const incomingCollab =
      incomingCollabId !== null ? getCollab(incomingCollabId) ?? null : null;
    if (incomingCollab && !this.registry.get('collabRedirectDone')) {
      this.registry.set('collabRedirectDone', true);
      this.scene.start('Storefront', { collabId: incomingCollab.id });
      return;
    }
    if (clientFlags().collection.enabled) clientCollection().visit();
    StartupTrace.mark('menu.create.start');
    StartupTrace.mark('menu.cinematicTextures.start');
    ensureCinematicTextures(this);
    StartupTrace.mark('menu.cinematicTextures.end');
    StartupTrace.mark('menu.strainTextures.start');
    ensureStrainZeroTextures(this);
    StartupTrace.mark('menu.strainTextures.end');
    const W = this.scale.width;
    const H = this.scale.height;

    // The record strip is known before anything is drawn, so the whole menu geometry
    // can be resolved up front by the layout module.
    const save = SaveSystem.get();
    const displayName = PlatformBridge.getDisplayName();
    const recordParts: string[] = [];
    if (displayName) recordParts.push(`Носитель: ${displayName}`);
    if (save.bestSurvivalMs > 0) recordParts.push(`Рекорд выживания: ${fmtTime(save.bestSurvivalMs)}`);
    if (save.bestKills > 0) recordParts.push(`Рекорд за забег: уничтожено ${fmtInt(save.bestKills)}`);
    const recordText = recordParts.join(' · ');
    this.codexOverlay = null;
    this.socialHub = null;
    this.labPanel = null;
    this.skinGallery = null;
    this.founderBadge?.destroy();
    this.founderBadge = null;
    const profileLoadGeneration = ++this.profileLoadGeneration;
    this.cameras.main.setBackgroundColor(COLORS.bg);
    Sfx.stopMusic();
    PlatformBridge.setBackHandler(null);
    const keyboard = new MenuKeyboard(this, {
      blocked: () => Boolean(this.collectionBoard || this.questBoard || this.codexOverlay || this.socialHub || this.labPanel || this.skinGallery),
      escape: () => {
        if (this.collectionBoard) { this.collectionBoard.destroy(); return true; }
        if (this.questBoard) { this.questBoard.destroy(); return true; }
        if (this.socialHub) { this.socialHub.destroy(); return true; }
        if (this.codexOverlay) {
          this.codexOverlay.emit('dismiss');
          return true;
        }
        if (this.labPanel) { this.labPanel.back(); return true; }
        if (this.skinGallery) { this.skinGallery.close(); return true; }
        return false;
      },
    });
    this.keyboard = keyboard;

    const startParam = PlatformBridge.getStartParam();
    const incomingDuelId = parseDuelStartPayload(startParam);
    const incomingChallenge = incomingDuelId ? null : parseChallengePayload(startParam);
    const resumeCheckpoint = RunCheckpoint.load();
    const offerMissions = MISSIONS_PREVIEW && !incomingDuelId && !incomingChallenge;
    let catalogOpen = false;
    let incomingDuel: DuelChallengeSnapshot | null = null;
    let duelLoading = incomingDuelId !== null;
    let duelUnavailable = false;
    const hasInvite = () => Boolean(incomingChallenge || incomingDuel);
    let selectedDifficulty = incomingDuelId || incomingChallenge ? 'standard' : readDifficultySelection();
    let selectedControlMode: ControlMode = readControlMode();
    this.registry.set('difficultyId', selectedDifficulty);
    this.registry.set('controlMode', selectedControlMode);
    // Legacy social targets remain display-only. Verified fixed-seed duels use a separate
    // immutable server snapshot and explicitly set runSeed/controlMode before Game starts.
    this.registry.set('challengeTarget', incomingChallenge);
    this.registry.set('duelChallenge', null);

    // The run configuration is known before anything is drawn, so the whole menu
    // geometry can be resolved up front by the layout module.
    const layout = computeMenuLayout(W, H, {
      hasCheckpoint: Boolean(resumeCheckpoint),
      hasRecord: recordText.length > 0,
      recordLines: recordText.length > 40 ? 2 : 1,
      hasChallenge: Boolean(incomingChallenge || incomingDuelId),
    });

    const plasma = this.add
      .tileSprite(0, 0, W, H, 'blood-plasma')
      .setOrigin(0)
      .setDepth(-20);
    if (!prefersReducedMotion()) this.tweens.add({
      targets: plasma,
      tilePositionX: -120,
      duration: 9000,
      repeat: -1,
      ease: 'Linear',
    });

    const bloodCells = [
      { x: 0.07, y: 0.22, scale: 1.15, alpha: 0.25 },
      { x: 0.9, y: 0.18, scale: 0.75, alpha: 0.22 },
      { x: 0.82, y: 0.74, scale: 1.35, alpha: 0.2 },
      { x: 0.12, y: 0.82, scale: 0.82, alpha: 0.18 },
      { x: 0.92, y: 0.48, scale: 0.55, alpha: 0.16 },
    ];
    bloodCells.forEach((d, i) => {
      const cell = this.add
        .image(W * d.x, H * d.y, 'erythrocyte')
        .setScale(d.scale)
        .setAlpha(d.alpha)
        .setDepth(-12)
        .setRotation(Phaser.Math.FloatBetween(-Math.PI, Math.PI));
      if (!prefersReducedMotion()) this.tweens.add({
        targets: cell,
        x: cell.x + (i % 2 === 0 ? 28 : -22),
        y: cell.y + Phaser.Math.Between(-10, 10),
        rotation: cell.rotation + (i % 2 === 0 ? 0.25 : -0.2),
        duration: 4200 + i * 520,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.InOut',
      });
    });

    // ---- Hero ------------------------------------------------------------
    // The hero is anchored to the top of the viewport. The layout module owns the
    // geometry, so the art, the statement and the record always land on the same
    // rhythm at every viewport.
    const artCenterY = layout.artTop + layout.artHeight / 2;
    const host = this.add
      .image(W * 0.5, artCenterY + layout.artHeight * 0.16, 'host-cell-shadow')
      .setScale(artScale('host-cell-shadow', (layout.artHeight * 1.25) / 112))
      .setAlpha(0.1)
      .setDepth(-10);
    if (!prefersReducedMotion()) this.tweens.add({
      targets: host,
      scale: host.scaleX * 1.07,
      alpha: 0.14,
      duration: 2600,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.InOut',
    });

    // Retained specimen framing sits below the portrait and all copy/input targets.
    // Only the halo's opacity breathes; no scene objects are spawned by animation.
    const specimenRadius = layout.ringRadius;
    const specimen = this.add.graphics().setPosition(W / 2, artCenterY).setDepth(0);
    specimen.fillStyle(ROLE.surface.panel, PANEL.plate * 0.5);
    specimen.fillCircle(0, 0, specimenRadius);
    specimen.lineStyle(BORDER.hair, VISUAL.immune, 0.36);
    specimen.strokeCircle(0, 0, specimenRadius);
    for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      const inner = specimenRadius - 5;
      const outer = specimenRadius + 5;
      specimen.lineBetween(Math.cos(angle) * inner, Math.sin(angle) * inner,
        Math.cos(angle) * outer, Math.sin(angle) * outer);
    }
    const halo = this.add.graphics().setPosition(W / 2, artCenterY).setDepth(1);
    halo.lineStyle(BORDER.heavyLg, VISUAL.player, 0.1);
    halo.strokeCircle(0, 0, specimenRadius - 11);
    halo.lineStyle(BORDER.hair, VISUAL.player, 0.32);
    halo.strokeCircle(0, 0, specimenRadius - 11);
    halo.setAlpha(0.55);
    if (!prefersReducedMotion()) this.tweens.add({ targets: halo, alpha: 1, duration: 2400, yoyo: true,
      repeat: -1, ease: 'Sine.InOut' });

    const virus = this.add
      .image(W / 2, artCenterY, 'virus-player')
      .setScale(artScale('virus-player', layout.artScale))
      .setDepth(2);
    if (!prefersReducedMotion()) this.tweens.add({
      targets: virus,
      rotation: Math.PI * 2,
      duration: 12000,
      repeat: -1,
      ease: 'Linear',
    });
    if (!prefersReducedMotion()) this.tweens.add({
      targets: virus,
      scale: virus.scaleX * 1.06,
      duration: 1150,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.InOut',
    });

    const title = this.add
      .text(W / 2, layout.titleY, 'OFELIYA', {
        fontFamily: FONT,
        fontSize: `${layout.titleFont}px`,
        fontStyle: 'bold',
        color: VISUAL_TEXT.ivory,
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setName('ofeliya-menu-title')
      .setDepth(5);
    title.setShadow(0, 2, '#080f14', 0, true, true);

    const strainLabel = this.add
      .text(W / 2, layout.strainY, 'STRAIN ZERO', {
        fontFamily: FONT,
        fontSize: layout.compact ? '9px' : '12px',
        fontStyle: 'bold',
        color: VISUAL_TEXT.player,
        letterSpacing: 4,
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setDepth(5);
    // The brand text gives up its room before the hero collapses. The layout
    // decides; the menu only obeys.
    if (!layout.showStrain) strainLabel.setVisible(false);

    // Cosmetic meta is fail-closed: only a strictly parsed, signed server profile can
    // surface the founder entitlement. No local save/registry state can manufacture it.
    void fetchServerProfile(PlatformBridge).then((profile) => {
      if (profileLoadGeneration !== this.profileLoadGeneration || !this.sys.isActive()) return;
      if (!hasFounderBadge(profile)) return;

      const badgeY = layout.badgeY;
      const badgeW = Math.min(layout.contentWidth, 156);
      const badge = this.add.container(0, 0).setDepth(6).setName('ofeliya-menu-founder-badge');
      const plate = this.add
        .rectangle(W / 2, badgeY, badgeW, 24, COLORS.bg, 0.86)
        .setStrokeStyle(1, COLORS.gold, 0.78);
      const label = this.add
        .text(W / 2, badgeY, `◆  ${FOUNDER_BADGE_LABEL}`, {
          fontFamily: FONT,
          fontSize: layout.compact ? '9px' : '10px',
          fontStyle: 'bold',
          color: '#ffe066',
          letterSpacing: 0.6,
        })
        .setOrigin(0.5)
        .setResolution(2);
      badge.add([plate, label]);
      this.founderBadge = badge;
    });

    // ---- Statement, record and run state ---------------------------------
    const hookY = layout.hookY;
    this.add
      .text(W / 2, hookY, MENU_COPY.hook, {
        fontFamily: FONT,
        fontSize: `${layout.hookFont}px`,
        fontStyle: 'bold',
        color: VISUAL_TEXT.ivory,
        align: 'center',
        lineSpacing: 5,
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setName('ofeliya-menu-hook')
      .setDepth(5);

    const tagline = this.add
      .text(W / 2, layout.taglineY, MENU_COPY.tagline, {
        fontFamily: UI_FONT,
        fontSize: `${layout.taglineFont}px`,
        fontStyle: '600',
        color: VISUAL_TEXT.muted,
        align: 'center',
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setName('ofeliya-menu-subtitle')
      .setDepth(5);
    if (!layout.showTagline) tagline.setVisible(false);

    // One compact record line. Every value is a real counter of the product save:
    // the display name of the carrier, the best survival time and the best kills of
    // a single run. A value that does not exist yet removes its own segment.
    const recordLine = this.add
      .text(W / 2, layout.recordY, recordText, {
        fontFamily: UI_FONT,
        fontSize: `${layout.recordFont}px`,
        fontStyle: '700',
        color: '#9deeff',
        align: 'center',
        wordWrap: { width: W - 40, useAdvancedWrap: true },
        maxLines: 2,
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setName('ofeliya-menu-record')
      .setDepth(5);
    if (!recordText) recordLine.setVisible(false);

    let challengeHeadline: Phaser.GameObjects.Text | null = null;
    let challengeTargetText: Phaser.GameObjects.Text | null = null;
    let challengeDetailText: Phaser.GameObjects.Text | null = null;
    if (incomingChallenge || incomingDuelId) {
      const challengeY = layout.challengeY;
      const challengeH = layout.challengeHeight;
      const panelW = Math.min(W - 42, 330);
      this.add
        .rectangle(W / 2, challengeY, panelW, challengeH, 0x251020, 0.9)
        .setStrokeStyle(1.5, COLORS.gold, 0.78)
        .setDepth(4);
      challengeHeadline = this.add
        .text(W / 2, challengeY - challengeH / 2 + 8, incomingDuelId ? 'ДУЭЛЬ · ЗАГРУЗКА' : 'ВЫЗОВ ПОЛУЧЕН', {
          fontFamily: FONT,
          fontSize: H < 650 ? '10px' : '11px',
          fontStyle: 'bold',
          color: '#ffe066',
          letterSpacing: 1,
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-menu-challenge-header')
        .setDepth(5);
      const target = incomingChallenge
        ? incomingChallenge.objective === 'boss1-clear'
          ? `Победи ИММУННОГО ПРАЙМА быстрее ${fmtTime(incomingChallenge.timeMs)}`
          : incomingChallenge.objective === 'campaign-clear'
            ? `Заверши кампанию быстрее ${fmtTime(incomingChallenge.timeMs)}`
            : `Продержись дольше ${fmtTime(incomingChallenge.timeMs)}`
        : 'Загрузка условий дуэли…';
      challengeTargetText = this.add
        .text(W / 2, challengeY + 2, target, {
          fontFamily: FONT,
          fontSize: H < 650 ? '10px' : '11px',
          fontStyle: 'bold',
          color: '#fff4ec',
          align: 'center',
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-menu-challenge-target')
        .setDepth(5);
      const detail = incomingChallenge
        ? `уничтожено ${incomingChallenge.kills} · заражено ${incomingChallenge.hostCellsInfected} · мутация ${incomingChallenge.level}`
        : 'СТАНДАРТ · одинаковые условия и управление';
      challengeDetailText = this.add
        .text(W / 2, challengeY + challengeH / 2 - 9, detail, {
          fontFamily: UI_FONT,
          fontSize: H < 650 ? '10px' : '11px',
          fontStyle: '600',
          color: UI_TEXT.secondary,
          align: 'center',
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-menu-challenge-meta')
        .setDepth(5);
    }

    // ---- Run configuration -------------------------------------------------
    // Two cards side by side: the difficulty the next run will use and the control
    // mode. Both are interactive; both keep the real value of the product state.
    const cardGap = layout.cardGap;
    const cardW = layout.cardWidth;
    const cardH = layout.cardHeight;
    const cardY = layout.cardY;
    const cardLeftX = W / 2 - layout.contentWidth / 2 + cardW / 2;
    const cardRightX = W / 2 - layout.contentWidth / 2 + cardW + cardGap + cardW / 2;

    const createConfigCard = (
      name: string,
      x: number,
      accent: number
    ): {
      bg: Phaser.GameObjects.Rectangle;
      surface: Phaser.GameObjects.Graphics;
      rail: Phaser.GameObjects.Rectangle;
      label: Phaser.GameObjects.Text;
      value: Phaser.GameObjects.Text;
      desc: Phaser.GameObjects.Text;
    } => {
      const left = x - cardW / 2;
      // No stroke on the plate: the specimen surface below owns the frame, so a
      // framed panel never shows two parallel border lines.
      const bg = this.add
        .rectangle(x, cardY, cardW, cardH, VISUAL.panel, 0.97)
        .setDepth(5)
        .setName(name)
        .setInteractive({ useHandCursor: true });
      const surface = createSpecimenSurface(this, x, cardY, cardW, cardH, {
        fill: VISUAL.panel, accent, detail: 'quiet',
      }).setDepth(5);
      const rail = this.add.rectangle(left + 5, cardY, 5, cardH - 10, accent, 0.92).setDepth(6);
      const label = this.add
        .text(left + 14, cardY - cardH / 2 + 11, '', {
          fontFamily: UI_FONT,
          fontSize: layout.compact ? '10px' : '11px',
          fontStyle: '700',
          color: UI_TEXT.secondary,
          letterSpacing: 0.8,
        })
        .setOrigin(0, 0.5)
        .setResolution(2)
        .setName(`${name}-label`)
        .setDepth(6);
      const value = this.add
        .text(left + 14, cardY - cardH / 2 + 28, '', {
          fontFamily: FONT,
          fontSize: layout.compact ? '13px' : '15px',
          fontStyle: 'bold',
          color: UI_TEXT.primary,
        })
        .setOrigin(0, 0.5)
        .setResolution(2)
        .setName(`${name}-value`)
        .setDepth(6);
      const desc = this.add
        .text(left + 14, cardY + cardH / 2 - 11, '', {
          fontFamily: UI_FONT,
          // The readability contract floors the description of a run-configuration
          // card at 11px on a compact viewport and at 13px on a tall one.
          fontSize: layout.compact ? '11px' : '13px',
          fontStyle: '650',
          color: UI_TEXT.secondary,
          wordWrap: { width: cardW - 28, useAdvancedWrap: true },
          // Two lines are allowed everywhere: the one-line variant of the copy
          // is chosen by the fit, not by the viewport, so the text is never cut
          // in the middle of a line.
          maxLines: 2,
        })
        .setOrigin(0, 0.5)
        .setResolution(2)
        .setName(`${name}-desc`)
        .setDepth(6);
      return { bg, surface, rail, label, value, desc };
    };

    const difficultyCard = createConfigCard('ofeliya-menu-difficulty-selector', cardLeftX, COLORS.cyan);
    const controlCard = createConfigCard('ofeliya-menu-control-selector', cardRightX, COLORS.magenta);
    difficultyCard.label.setText('СЛОЖНОСТЬ');
    controlCard.label.setText('УПРАВЛЕНИЕ');

    // The step indicator of the difficulty scale, next to the value of the card.
    const difficultySteps = this.add
      .text(W / 2 - layout.contentWidth / 2 + cardW - 12, cardY - cardH / 2 + 28, '', {
        fontFamily: UI_FONT,
        fontSize: layout.compact ? '11px' : '12px',
        color: VISUAL_TEXT.muted,
      })
      .setOrigin(1, 0.5)
      .setResolution(2)
      .setName('ofeliya-menu-difficulty-selector-steps')
      .setDepth(6);

    // A saved run dims the two run-configuration cards: they configure the next
    // run and must never look like they change the run that is going on.
    const dimmed = Boolean(resumeCheckpoint && !incomingChallenge);
    const cardAlpha = dimmed ? 0.6 : 1;
    const hoverAlpha = dimmed ? 0.72 : 1;
    const applyCardDim = (card: typeof difficultyCard): void => {
      card.bg.setAlpha(cardAlpha);
      card.surface.setAlpha(cardAlpha);
      card.rail.setAlpha(cardAlpha);
      card.label.setAlpha(cardAlpha);
      card.value.setAlpha(cardAlpha);
      card.desc.setAlpha(cardAlpha);
    };


    const renderDifficulty = () => {
      const profile = getDifficultyProfile(selectedDifficulty);
      const duelLocked = incomingDuelId !== null && !duelUnavailable;
      const challengeLocked = Boolean(incomingChallenge) || duelLocked;
      const difficultyAccent =
        challengeLocked || profile.id === 'strained' ? COLORS.gold : COLORS.cyan;
      difficultyCard.value.setText(
        challengeLocked
          ? toTitleCase(getDifficultyProfile('standard').shortLabel)
          : `${toTitleCase(profile.label)} ›`
      );
      difficultyCard.value.setColor(profile.id === 'strained' || challengeLocked ? '#ffe066' : '#fff4ec');
      difficultySteps.setText(MENU_COPY.difficultySteps[profile.id] ?? '');
      // The description of a run-configuration card stays inside the card: the
      // full copy is used when it fits, and the one-line variant of the same
      // fact takes its place when it does not. The readability floor of the
      // description is never lowered to make it fit.
      const difficultyHint =
        profile.id === 'strained' ? 'сложнее' : profile.id === 'easy' ? 'спокойнее' : 'обычный';
      if (challengeLocked) {
        difficultyCard.desc.setText(duelLocked ? 'по условиям дуэли' : 'по условиям вызова');
        if (resumeCheckpoint && difficultyCard.desc.getBounds().bottom > cardY + cardH / 2) {
          difficultyCard.desc.setText(duelLocked ? 'для дуэли' : 'для вызова');
        }
      } else if (resumeCheckpoint) {
        difficultyCard.desc.setText(MENU_COPY.nextRunHint);
      } else {
        difficultyCard.desc.setText(cardW < 170 ? difficultyHint : profile.description);
        if (difficultyCard.desc.getBounds().bottom > cardY + cardH / 2) {
          difficultyCard.desc.setText(difficultyHint);
        }
      }
      difficultyCard.rail.setFillStyle(difficultyAccent, 0.94);
      difficultyCard.bg.setFillStyle(
        profile.id === 'strained' ? 0x29251e : VISUAL.panel,
        0.97
      );
      drawSpecimenSurface(difficultyCard.surface, cardW, cardH, {
        fill: profile.id === 'strained' ? 0x29251e : VISUAL.panel,
        accent: difficultyAccent, detail: 'quiet',
      });
    };
    renderDifficulty();
    applyCardDim(difficultyCard);
    applyCardDim(controlCard);
    const selectDifficulty = () => {
      Sfx.play('click');
      PlatformBridge.haptic('light');
      if (incomingChallenge || (incomingDuelId && !duelUnavailable)) return;
      selectedDifficulty = nextDifficultyId(selectedDifficulty);
      writeDifficultySelection(selectedDifficulty);
      this.registry.set('difficultyId', selectedDifficulty);
      renderDifficulty();
    };
    difficultyCard.bg.on('pointerup', selectDifficulty);
    keyboard.add(difficultyCard.bg, () => `Сложность: ${difficultyCard.value.text}`, selectDifficulty);
    difficultyCard.bg.on('pointerover', () => difficultyCard.bg.setAlpha(hoverAlpha));
    difficultyCard.bg.on('pointerout', () => difficultyCard.bg.setAlpha(0.97));

    const renderControlMode = () => {
      const duelFixed = duelLoading || Boolean(incomingDuel);
      controlCard.value.setText(
        duelLoading
          ? 'ЗАГРУЗКА'
          : duelFixed
            ? toTitleCase(controlModeCompactLabel(selectedControlMode))
            : `${toTitleCase(controlModeCompactLabel(selectedControlMode))} ›`
      );
      // The control card obeys the same rule as the difficulty card: the full
      // copy when it fits, the one-line variant of the same fact when it does
      // not. The hint is the compact copy of the control mode, so it names the
      // same difference as the full description.
      const controlHint = controlModeTinyHint(selectedControlMode);
      if (duelLoading) {
        controlCard.desc.setText('по условиям дуэли');
      } else if (duelFixed) {
        controlCard.desc.setText('по условиям вызова');
      } else if (resumeCheckpoint && !incomingChallenge) {
        controlCard.desc.setText(MENU_COPY.nextRunHint);
      } else {
        controlCard.desc.setText(
          cardW < 170 ? controlHint : controlModeCompactDescription(selectedControlMode)
        );
        if (controlCard.desc.getBounds().bottom > cardY + cardH / 2) {
          controlCard.desc.setText(controlHint);
        }
      }
      const controlAccent =
        selectedControlMode === 'two-hand'
          ? COLORS.cyan
          : selectedControlMode === 'dual-move'
            ? COLORS.purple
            : COLORS.magenta;
      controlCard.rail.setFillStyle(controlAccent, 0.95);

      drawSpecimenSurface(controlCard.surface, cardW, cardH, {
        fill: VISUAL.panel, accent: controlAccent, detail: 'quiet',
      });
    };
    renderControlMode();
    applyCardDim(controlCard);
    const selectControl = () => {
      Sfx.play('click');
      PlatformBridge.haptic('light');
      if (duelLoading || incomingDuel) return;
      selectedControlMode = nextControlMode(selectedControlMode);
      writeControlMode(selectedControlMode);
      this.registry.set('controlMode', selectedControlMode);
      renderControlMode();
    };
    controlCard.bg.on('pointerup', selectControl);
    keyboard.add(controlCard.bg, () => `Управление: ${controlCard.value.text}`, selectControl);
    controlCard.bg.on('pointerover', () => controlCard.bg.setAlpha(hoverAlpha));
    controlCard.bg.on('pointerout', () => controlCard.bg.setAlpha(0.96));

    // ---- Primary action ----------------------------------------------------
    // One shared primary CTA style: a mint plate with dark, high-contrast text.
    // The run configuration is the caption of the primary action. It lives
    // inside the button, so the menu spends no separate band on it and the
    // hero keeps its room.
    const startButtonCaption = this.add
      .text(W / 2, layout.ctaY + 9, '', {
        fontFamily: UI_FONT,
        fontSize: layout.compact ? '11px' : '12px',
        fontStyle: '650',
        color: CTA.caption,
        align: 'center',
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setName('ofeliya-menu-action-caption')
      .setDepth(6);

    const startButtonText = this.add
      .text(W / 2, layout.ctaY - 9, '', {
        fontFamily: FONT,
        fontSize: layout.compact ? '17px' : '21px',
        fontStyle: 'bold',
        color: CTA.text,
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setName('ofeliya-menu-action')
      .setDepth(6);

    const btnBg = this.add
      .rectangle(W / 2, layout.ctaY, layout.ctaWidth, layout.ctaHeight, CTA.fill, 0.97)
      .setStrokeStyle(2, CTA.stroke, 1)
      .setName('ofeliya-menu-action-bg')
      .setDepth(5)
      .setInteractive({ useHandCursor: true });
    this.add
      .rectangle(W / 2, layout.ctaY - layout.ctaHeight / 2 + 3, layout.ctaWidth - 16, 1, CTA.fillHover, 0.72)
      .setDepth(6);

    const renderStartLabel = () => {
      startButtonText.setText(
        incomingDuelId
          ? 'ЗАГРУЗКА ДУЭЛИ…'
          : incomingChallenge
            ? 'ПРИНЯТЬ ВЫЗОВ'
            : resumeCheckpoint
              ? MENU_COPY.resume
              : MENU_COPY.start
      );
    };
    renderStartLabel();

    const renderRunConfiguration = () => {
      if (offerMissions) {
        startButtonCaption.setText(resumeCheckpoint ? 'Продолжить' : 'Два босса');
        return;
      }
      if (incomingDuel) {
        startButtonCaption.setText(`пройди быстрее ${fmtTime(incomingDuel.targetTimeMs)}`);
        return;
      }
      if (resumeCheckpoint && !hasInvite() && !duelLoading) {
        const resumeStage =
          STAGES.find((stage) => stage.id === resumeCheckpoint.director.stageId) ?? STAGES[0];
        // The caption names the run that will be resumed. The configuration
        // cards are marked as belonging to the next run on the cards themselves.
        startButtonCaption.setText(
          joinSegments([
            toTitleCase(resumeStage.name),
            fmtTime(resumeCheckpoint.runState.run.timeMs),
            `Уровень ${resumeCheckpoint.runState.stage.level}`,
            toTitleCase(getDifficultyProfile(resumeCheckpoint.difficultyId).shortLabel),
          ])
        );
        return;
      }
      const stage = STAGES[0];
      startButtonCaption.setText(
        joinSegments([toTitleCase(stage.name), toTitleCase(getDifficultyProfile(selectedDifficulty).shortLabel)])
      );
    };
    renderRunConfiguration();

    let freshRunStarting = false;
    // Start on a completed menu gesture, after the mute and start buttons have run.
    const music = (pointer?: Phaser.Input.Pointer) => {
      // Phaser also emits pointerup on touchcancel; wait for a real gesture.
      if (pointer?.wasCanceled || document.hidden || freshRunStarting) return;
      this.input.off('pointerup', music);
      Sfx.startBed(MENU_BED);
    };
    this.input.on('pointerup', music);
    this.input.keyboard?.once('keydown', music);
    const visibility = () => Sfx.setSuspended(document.hidden);
    document.addEventListener('visibilitychange', visibility);
    const resumeSavedRun = () => {
      if (!resumeCheckpoint || freshRunStarting || duelLoading) return;
      freshRunStarting = true;
      clearDailyIntent(this.registry);
      // An invited seed, social target and duel must never attach to a resumed game.
      this.registry.set('challengeTarget', null);
      this.registry.set('duelChallenge', null);
      this.registry.remove('runSeedOverride');
      this.registry.set('difficultyId', resumeCheckpoint.difficultyId);
      this.registry.set('controlMode', resumeCheckpoint.controlMode);
      this.registry.set('runCheckpointResume', resumeCheckpoint);
      this.scene.start('Game');
    };
    const launchFreshRun = () => {
      if (!freshRunStarting) freshRunStarting = true;
      clearDailyIntent(this.registry);
      RunCheckpoint.clear();
      this.registry.remove('runCheckpointResume');
      this.registry.set('difficultyId', selectedDifficulty);
      this.registry.set('controlMode', selectedControlMode);
      if (incomingDuel) {
        this.registry.set('duelChallenge', incomingDuel);
        this.registry.set('runSeedOverride', incomingDuel.runSeed);
        void trackDuelEvent(incomingDuel.challengeId, 'start', PlatformBridge);
      } else {
        this.registry.set('duelChallenge', null);
        // Preserve the existing deterministic-run contract: GameScene owns and consumes any
        // one-shot runSeedOverride already present in the registry.
      }
      this.scene.start('Game');
    };
    const startFreshRun = () => {
      if (freshRunStarting || duelLoading) return;
      freshRunStarting = true;
      let launched = false;
      const launchOnce = () => {
        if (launched) return;
        launched = true;
        launchFreshRun();
      };
      Sfx.stopMusic();
      const playing = VideoInterstitial.play('startIntro', {
        onComplete: launchOnce,
        onFail: launchOnce,
        maxDurationMs: 3200,
        ariaLabel: 'Пропустить вступление',
      });
      if (!playing) launchOnce();
    };

    btnBg.on('pointerdown', () => {
      if (!resumeCheckpoint) VideoInterstitial.preload('startIntro');
    });
    const activateStart = () => {
      Sfx.play('click');
      PlatformBridge.haptic('medium');
      if (duelLoading || freshRunStarting) return;
      if (!resumeCheckpoint) return startFreshRun();
      if (!hasInvite()) return resumeSavedRun();
      const save = resumeCheckpoint.runState;
      const stage = STAGES.find(item => item.id === save.stage.id);
      confirmInviteReplacement(this, keyboard, layout.ctaY,
        joinSegments([toTitleCase(stage?.name ?? ''), fmtTime(save.run.timeMs), `Уровень ${save.stage.level}`]),
        startFreshRun);
    };
    const canChooseRun = () => !duelLoading && !freshRunStarting;
    bindMenuTap(btnBg, activateStart, canChooseRun);
    keyboard.add(btnBg, () => startButtonText.text, activateStart);
    btnBg.on('pointerover', () => btnBg.setFillStyle(CTA.fillHover, 1));
    btnBg.on('pointerout', () => btnBg.setFillStyle(CTA.fill, 0.97));
    btnBg.on('pointerdown', () => btnBg.setFillStyle(CTA.fillPressed, 1));

    if (offerMissions) {
      const offset = layout.ctaWidth / 4;
      const left = W / 2 - offset, right = W / 2 + offset;
      btnBg.setX(left).setScale(0.48, 1);
      startButtonText.setX(left).setFontSize(14).setText('Кампания');
      startButtonCaption.setX(left).setFontSize(11);
      const hit = this.add.rectangle(right, layout.ctaY, layout.ctaWidth * 0.48, layout.ctaHeight, VISUAL.panelRaised)
        .setDepth(5).setName('mission-catalog').setInteractive({ useHandCursor: true })
        .setStrokeStyle(2, VISUAL.host);
      for (const [value, dy, size] of [['Миссии', -9, 14], ['до 4 мин', 10, 11]] as const) {
        this.add.text(right, layout.ctaY + dy, value, {
          fontFamily: FONT, fontStyle: 'bold', fontSize: size + 'px', color: '#f0eadb',
        }).setOrigin(0.5).setDepth(6).setResolution(2);
      }
      const openCatalog = () => {
        if (catalogOpen || freshRunStarting) return;
        catalogOpen = true;
        const retry = this.registry.get(MISSION_MENU);
        this.registry.remove(MISSION_MENU);
        showMissionCatalog(this, keyboard, request => {
          if (freshRunStarting) return;
          freshRunStarting = true;
          clearDailyIntent(this.registry);
          this.registry.remove('runCheckpointResume');
          this.registry.set('duelChallenge', null);
          this.registry.set('controlMode', selectedControlMode);
          this.registry.set(MISSION_START, request);
          this.scene.start('Game');
        }, () => { catalogOpen = false; }, retry);
      };
      bindMenuTap(hit, openCatalog, canChooseRun);
      keyboard.add(hit, () => 'Миссии, до 4 минут', openCatalog);
      if (this.registry.get(MISSION_MENU)) openCatalog();
    }

    let renderSecondary: (() => void) | undefined;
    if (incomingDuelId) {
      void loadDuelChallenge(incomingDuelId).then((challenge) => {
        if (profileLoadGeneration !== this.profileLoadGeneration || !this.sys.isActive()) return;
        duelLoading = false;
        if (!challenge) {
          duelUnavailable = true;
          this.registry.set('duelChallenge', null);
          challengeHeadline?.setText('ДУЭЛЬ НЕДОСТУПНА').setColor('#ff9b66');
          challengeTargetText?.setText('Ссылка устарела или нет связи');
          challengeDetailText?.setText(resumeCheckpoint ? 'Можно продолжить свой забег' : 'Можно начать обычный забег');
          startButtonText.setText(resumeCheckpoint ? MENU_COPY.resume : 'НАЧАТЬ ОБЫЧНЫЙ ЗАБЕГ');
          renderSecondary?.();
          renderDifficulty();
          renderControlMode();
          renderRunConfiguration();
          return;
        }

        incomingDuel = challenge;
        renderSecondary?.();
        selectedDifficulty = 'standard';
        selectedControlMode = challenge.controlMode;
        this.registry.set('duelChallenge', challenge);
        this.registry.set('difficultyId', 'standard');
        this.registry.set('controlMode', challenge.controlMode);
        challengeHeadline?.setText('ЛИЧНАЯ ДУЭЛЬ').setColor('#ffe066');
        challengeTargetText?.setText(`Пройди кампанию быстрее ${fmtTime(challenge.targetTimeMs)}`);
        // The duel is a head-to-head on one fixed seed. The line says what it
        // is; it never promises a reward and never uses a ranking disclaimer.
        challengeDetailText?.setText(
          `Те же условия · ${controlModeLabel(challenge.controlMode)}`
        );
        startButtonText.setText('ПРИНЯТЬ ДУЭЛЬ');
        renderDifficulty();
        renderControlMode();
        renderRunConfiguration();
        void trackDuelEvent(challenge.challengeId, 'open', PlatformBridge);
      });
    }

    if (resumeCheckpoint) {
      // A proper touch target: the visible label is small, the hit area is not.
      const newRunW = Math.min(layout.contentWidth, 190);
      const newRunHit = this.add
        .rectangle(W / 2, layout.secondaryY, newRunW, layout.secondaryHeight, VISUAL.panelRaised, 0.9)
        .setStrokeStyle(1, COLORS.cyan, 0.45)
        .setDepth(7)
        .setName('ofeliya-menu-new-run')
        .setInteractive({ useHandCursor: true });
      const secondary = this.add
        .text(W / 2, layout.secondaryY, '', {
          fontFamily: FONT,
          fontSize: layout.compact ? '11px' : '12px',
          fontStyle: 'bold',
          color: '#8fe8ff',
          letterSpacing: 1,
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setDepth(8);
      // Do not expose a button that might change from Resume to Replace
      // under a held finger when a pending duel request resolves.
      renderSecondary = () => {
        secondary.setText(hasInvite() ? MENU_COPY.resume : MENU_COPY.newRun).setVisible(!duelLoading);
        newRunHit.setVisible(!duelLoading);
      };
      renderSecondary();
      const activateSecondary = () => {
        Sfx.play('click');
        PlatformBridge.haptic('medium');
        if (hasInvite()) resumeSavedRun();
        else startFreshRun();
      };
      // A pointer released on a newly revealed New Run target must not discard a save.
      bindMenuTap(newRunHit, activateSecondary, canChooseRun);
      keyboard.add(newRunHit, () => secondary.text, activateSecondary);
    }
    // ---- Navigation grid --------------------------------------------------
    // The six meta destinations are a 3x2 grid. A third row was measured first
    // and rejected: it costs 48px the compact menu does not have (resume+record
    // at 320x568 sits exactly at the 64px hero floor with the brand text still
    // visible, so a new row would hide the brand text or break the floor).
    // Three columns cost zero vertical space: the band stays two rows, and the
    // labels fit because the compact font drops to 11px — the readability
    // contract floors compact menu text at 11px — and MobileLayoutGuard
    // trims the longest label, ЛАБОРАТОРИЯ, to the cell width (measured
    // 90.6px at 11px in an 88.7px cell, guard scale 0.85, floor 0.72 intact).
    // A grid keeps the navigation visually apart from the audio row.
    const gridW = layout.gridWidth;
    const colGap = 10;
    const gridCols = 3;
    const cellW = (gridW - colGap * (gridCols - 1)) / gridCols;
    const gridLeft = W / 2 - gridW / 2;
    const codexFound = codexCount();
    const navItems: Array<{ name: string; label: string; badge?: string; onTap: () => void }> = [
      { name: 'ofeliya-menu-nav-rating', label: MENU_COPY.rating, onTap: () => this.showSocialHub() },
      { name: 'ofeliya-menu-nav-tasks', label: MENU_COPY.tasks, onTap: () => this.showQuestBoard() },
      { name: 'ofeliya-menu-nav-codex', label: MENU_COPY.codex, badge: `${codexFound}/9`, onTap: () => this.showCodex() },
      { name: 'ofeliya-menu-nav-collection', label: MENU_COPY.collection, onTap: () => this.showCollectionBoard() },
      { name: 'ofeliya-menu-nav-lab', label: MENU_COPY.lab, onTap: () => this.showLab() },
      { name: 'ofeliya-menu-nav-strains', label: MENU_COPY.strains, onTap: () => this.showSkins() },
    ];
    navItems.forEach((item, index) => {
      const col = index % gridCols;
      const row = Math.floor(index / gridCols);
      const cx = gridLeft + cellW / 2 + col * (cellW + colGap);
      const cy = layout.gridTop + layout.gridRowHeight / 2 +
        row * (layout.gridRowHeight + layout.gridGap);
      const plate = this.add
        .rectangle(cx, cy, cellW, layout.gridRowHeight, VISUAL.panel, 0.92)
        .setStrokeStyle(1, COLORS.stroke, 0.5)
        .setDepth(5)
        .setName(item.name)
        .setInteractive({ useHandCursor: true });
      const label = this.add
        .text(cx, cy, item.label, {
          fontFamily: FONT,
          fontSize: layout.compact ? '11px' : '13px',
          fontStyle: 'bold',
          color: '#c9f6ff',
          letterSpacing: 0.6,
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setDepth(6);
      if (item.badge) {
        const badge = this.add
          .text(cx + cellW / 2 - 10, cy, item.badge, {
            fontFamily: UI_FONT,
            fontSize: layout.compact ? '9px' : '10px',
            fontStyle: '700',
            color: VISUAL_TEXT.muted,
          })
          .setOrigin(1, 0.5)
          .setResolution(2)
          .setDepth(6);
        // In a narrow cell the centred label can reach the badge: shift the
        // label left so at least 4px stay between the label and the badge.
        // (The guard skips a shifted label — it is short and never needs fitting.)
        const labelRight = label.x + label.width / 2;
        const badgeLeft = badge.x - badge.width;
        if (labelRight + 4 > badgeLeft) label.x -= (labelRight + 4 - badgeLeft);
      }
      const activateNavigation = () => {
        Sfx.play('click');
        PlatformBridge.haptic('light');
        item.onTap();
      };
      plate.on('pointerup', activateNavigation);
      keyboard.add(plate, () => item.label, activateNavigation);
      plate.on('pointerover', () => plate.setFillStyle(VISUAL.panelRaised, 0.96));
      plate.on('pointerout', () => plate.setFillStyle(VISUAL.panel, 0.92));
    });

    // ---- Audio row --------------------------------------------------------
    // Three switches and nothing else: the menu says on/off, never a percentage.
    // The stored volume is only written when the player taps a switch.
    let lastMusicVolume = Sfx.getMusicVolume() > 0 ? Sfx.getMusicVolume() : 0.75;
    let lastSfxVolume = Sfx.getSfxVolume() > 0 ? Sfx.getSfxVolume() : 0.75;
    const audioItems: Array<{
      name: string;
      label: string;
      isOn: () => boolean;
      toggle: () => boolean;
    }> = [
      {
        name: 'ofeliya-menu-audio-music',
        label: MENU_COPY.music,
        isOn: () => Sfx.getMusicVolume() > 0,
        toggle: () => {
          const current = Sfx.getMusicVolume();
          if (current > 0) {
            lastMusicVolume = current;
            Sfx.setMusicVolume(0);
          } else {
            Sfx.setMusicVolume(lastMusicVolume);
          }
          return Sfx.getMusicVolume() > 0;
        },
      },
      {
        name: 'ofeliya-menu-audio-sound',
        label: MENU_COPY.sound,
        isOn: () => !Sfx.muted,
        toggle: () => !Sfx.toggle(),
      },
      {
        name: 'ofeliya-menu-audio-effects',
        label: MENU_COPY.effects,
        isOn: () => Sfx.getSfxVolume() > 0,
        toggle: () => {
          const current = Sfx.getSfxVolume();
          if (current > 0) {
            lastSfxVolume = current;
            Sfx.setSfxVolume(0);
          } else {
            Sfx.setSfxVolume(lastSfxVolume);
          }
          return Sfx.getSfxVolume() > 0;
        },
      },
    ];
    const audioGap = 8;
    const audioCellW = (gridW - audioGap * 2) / 3;
    const audioLeft = W / 2 - gridW / 2;
    audioItems.forEach((item, index) => {
      const cx = audioLeft + audioCellW / 2 + index * (audioCellW + audioGap);
      const plate = this.add
        .rectangle(cx, layout.audioY, audioCellW, MIN_TOUCH, VISUAL.panelRaised, 0.55)
        .setStrokeStyle(1, COLORS.stroke, 0.35)
        .setDepth(5)
        .setName(item.name)
        .setInteractive({ useHandCursor: true });
      const label = this.add
        .text(cx, layout.audioY, '', {
          fontFamily: UI_FONT,
          fontSize: layout.compact ? '11px' : '12px',
          fontStyle: '650',
          color: UI_TEXT.secondary,
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setDepth(6);
      const renderAudio = (): void => {
        const on = item.isOn();
        label.setText(`${item.label}: ${on ? MENU_COPY.on : MENU_COPY.off}`);
        label.setColor(on ? '#c89aaf' : UI_TEXT.disabled);
        plate.setFillStyle(on ? VISUAL.panelRaised : VISUAL.panel, on ? 0.75 : 0.4);
      };
      renderAudio();
      const activateAudio = () => {
        const on = item.toggle();
        renderAudio();
        if (on) Sfx.play('click');
      };
      plate.on('pointerup', activateAudio);
      keyboard.add(plate, () => label.text, activateAudio);
      plate.on('pointerover', () => plate.setAlpha(1));
      plate.on('pointerout', () => plate.setAlpha(1));
    });

    // ---- Legal row --------------------------------------------------------
    // The technical release information lives in the About surface, not here.
    const legalWidth = gridW - MIN_TOUCH - 8;
    const legalCenter = gridLeft + legalWidth / 2;
    this.add
      .text(legalCenter, layout.legalY, MENU_COPY.legal, {
        fontFamily: UI_FONT,
        fontSize: layout.compact ? '11px' : '12px',
        fontStyle: '700',
        color: '#c9f6ff',
        align: 'center',
        wordWrap: { width: legalWidth, useAdvancedWrap: true },
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setDepth(6);
    const legalHit = this.add
      .rectangle(legalCenter, layout.legalY, legalWidth, MIN_TOUCH, 0x000000, 0.001)
      .setDepth(5)
      .setName('ofeliya-menu-legal')
      .setInteractive({ useHandCursor: true });
    const activateLegal = () => {
      Sfx.play('click');
      showLegalOverlay();
    };
    legalHit.on('pointerup', activateLegal);
    keyboard.add(legalHit, () => MENU_COPY.legal, activateLegal);

    // ---- Hidden diagnostics gesture ----------------------------------------
    // The visible build information lives in the About surface, so the five-tap
    // gesture keeps a target of its own: it carries the same line, but it is
    // drawn without ink and it never shows a raw host token.
    let diagnosticTapCount = 0;
    let diagnosticTapTimer: number | null = null;
    const diagnosticX = gridLeft + gridW - MIN_TOUCH / 2;
    this.add
      .text(diagnosticX, layout.legalY, `mini-app · ${platformLabel(PlatformBridge.kind)} · ${RELEASE_SHORT}`, {
        fontFamily: FONT,
        fontSize: '9px',
        color: '#654454',
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setAlpha(0.001)
      .setDepth(5);
    const diagnosticTarget = this.add
      .rectangle(diagnosticX, layout.legalY, MIN_TOUCH, MIN_TOUCH, 0x000000, 0.001)
      .setDepth(5)
      .setName('ofeliya-menu-diagnostics')
      .setInteractive({ useHandCursor: true });
    diagnosticTarget.on('pointerup', () => {
      diagnosticTapCount += 1;
      if (diagnosticTapTimer !== null) window.clearTimeout(diagnosticTapTimer);
      diagnosticTapTimer = window.setTimeout(() => {
        diagnosticTapCount = 0;
        diagnosticTapTimer = null;
      }, 2400);
      if (diagnosticTapCount < 5) return;
      diagnosticTapCount = 0;
      if (diagnosticTapTimer !== null) {
        window.clearTimeout(diagnosticTapTimer);
        diagnosticTapTimer = null;
      }
      if (StartupTrace.showDebugOverlay()) PlatformBridge.haptic('light');
    });
    // Точка входа в витрину (storefront, порт партии 3): только когда флаг
    // storefront.variant видим ('mock'/'max'/'telegram' + авто-детект
    // Telegram при сконфигурированном бэкенде); при дефолтном 'hidden'
    // без бэкенда не рисуется — раскладка меню не меняется. Чип в правом
    // верхнем углу, вне измеренных зон меню (заголовок и founder-бейдж
    // центрированы).
    const paymentsApiUrl = (import.meta.env.VITE_PAYMENTS_API_URL as string | undefined) ?? '';
    if (isStorefrontVisible(FeatureFlags.get('storefront.variant'), { apiBaseUrl: paymentsApiUrl })) {
      const shopW = 104;
      const shopH = 40;
      const shopX = W - 12 - shopW / 2;
      const shopY = 30;
      const shopBg = this.add
        .rectangle(shopX, shopY, shopW, shopH, ROLE.surface.panel, PANEL.button)
        .setStrokeStyle(BORDER.thin, ROLE.faction.reward, 0.75)
        .setDepth(7)
        .setName('ofeliya-menu-shop')
        .setInteractive({ useHandCursor: true });
      const shopLabel = this.add
        .text(shopX, shopY, 'МАГАЗИН', {
          fontFamily: FONT,
          fontSize: '12px',
          fontStyle: 'bold',
          color: VISUAL_TEXT.ivory,
          letterSpacing: 1,
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setDepth(8);
      shopBg.on('pointerdown', () => shopBg.setAlpha(0.6));
      shopBg.on('pointerup', () => {
        shopBg.setAlpha(1);
        Sfx.play('click');
        PlatformBridge.haptic('light');
        // Монетизация v3: витрина показывает баннер коллаба, если вход
        // был по коллаб-диплинку (даже после первого авто-редиректа).
        this.scene.start('Storefront', incomingCollab ? { collabId: incomingCollab.id } : undefined);
      });
    }

    this.scale.on('resize', this.onResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', visibility);
      Sfx.stopMusic();
      Sfx.setSuspended(false);
      this.scale.off('resize', this.onResize, this);
      this.collectionBoard?.destroy();this.collectionBoard=null;
      this.questBoard?.destroy();
      this.questBoard = null;
      this.socialHub?.destroy();
      this.socialHub = null;
      this.labPanel?.close();
      this.labPanel = null;
      this.skinGallery?.close();
      this.skinGallery = null;
      this.keyboard = null;
      this.profileLoadGeneration += 1;
      this.founderBadge?.destroy();
      this.founderBadge = null;
    });

    // The result screen can send the player into the codex: the flag is consumed
    // by the menu that opens next.
    if (this.registry.get('openCodexOnMenu') === true) {
      this.registry.remove('openCodexOnMenu');
      this.showCodex();
    }

    // Phase 3 (port): daily reward — auto-show the daily modal when a
    // server-anchored daily run was played today and the reward is unclaimed.
    // The modal re-appears on the next menu entry until claimed; closing it
    // with ✕ only dismisses it for this entry.
    if (FeatureFlags.get('retention.quests') && getDailyStatus().canClaim) {
      this.time.delayedCall(900, () => {
        if (!this.scene.isActive() || catalogOpen) return;
        showDailyModal(
          this,
          (streak, rewardRna) => {
            showMetaToast(this, 'ЕЖЕДНЕВНАЯ НАГРАДА', `+${rewardRna} РНК · ${streak} дн.`);
          },
          () => {
            void this.launchDailyRunFromModal();
          }
        );
      });
    }

    StartupTrace.setMeta('platformFinal', PlatformBridge.kind);
    StartupTrace.setMeta('platformVersionFinal', PlatformBridge.version || '');
    StartupTrace.mark('menu.create.end');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        StartupTrace.finish('menu.visible');
      });
    });
  }

  private showSocialHub(): void {
    if (this.socialHub || this.codexOverlay || this.questBoard || this.collectionBoard) return;
    this.socialHub = new SocialHub(
      this,
      PlatformBridge,
      async () => {
        const status = await launchDailyRun({
          registry: this.registry,
          platform: PlatformBridge,
        });
        if (status === 'ok') {
          void trackProductEvent('daily', PlatformBridge, { action: 'launch' });
          this.socialHub?.destroy();
          this.scene.start('Game');
        }
        return status;
      },
      () => {
        this.socialHub = null;
      },
      this.keyboard ?? undefined
    );
  }

  /**
   * Daily run launch from the daily modal (mirrors the SocialHub launcher).
   * Used when the modal is opened before today's daily run was played.
   */
  private async launchDailyRunFromModal(): Promise<void> {
    const status = await launchDailyRun({
      registry: this.registry,
      platform: PlatformBridge,
    });
    if (status === 'ok') {
      void trackProductEvent('daily', PlatformBridge, { action: 'launch' });
      this.scene.start('Game');
    }
  }

  /**
   * Open an Atlas surface or daily tasks.
   *
   * The surfaces replace each other: a dock inside one of them opens the next,
   * so the player never has to close a modal before opening another one.
   */
  private openMetaSurface(target: MetaDockTarget): void {
    if (target === 'tasks') this.showQuestBoard();
    else if (target === 'codex') this.showCodex();
    else if (target === 'lab') this.showLab();
    else if (target === 'strains') this.showSkins();
    else this.showCollectionBoard();
  }

  private showQuestBoard(): void {
    if (this.questBoard || this.codexOverlay || this.socialHub || this.collectionBoard) return;
    this.questBoard = new QuestBoard(
      this,
      () => { this.questBoard = null; },
      (target) => this.openMetaSurface(target)
    );
  }

  private showCollectionBoard(tones = false): void {
    if (this.collectionBoard || this.codexOverlay || this.socialHub || this.questBoard) return;
    if (!clientFlags().collection.enabled) return;
    this.collectionBoard = new CollectionBoard(
      this,
      () => { this.collectionBoard = null; },
      (target) => this.openMetaSurface(target),
      this.keyboard ?? undefined, tones
    );
  }

  /**
   * The lab panel (Phase 4) finally has a menu entry. Gated by economy.lab
   * like the collection entry is gated by its flag: a disabled flag leaves a
   * visible cell whose tap does nothing.
   */
  private showLab(): void {
    if (this.labPanel || this.codexOverlay || this.socialHub || this.questBoard || this.collectionBoard || this.skinGallery) return;
    if (!FeatureFlags.get('economy.lab')) return;
    this.labPanel = showLabPanel(this, () => { this.labPanel = null; }, target => this.openMetaSurface(target), this.keyboard ?? undefined);
  }

  /**
   * The strains gallery (Phase 5) in the Task 1 grid cell: the stub is
   * replaced by the real gallery, the cell, the name and the layout are
   * untouched. Gated by skins.gallery like the lab is gated by economy.lab.
   */
  private showSkins(): void {
    if (this.skinGallery || this.codexOverlay || this.socialHub || this.questBoard || this.collectionBoard || this.labPanel) return;
    if (!FeatureFlags.get('skins.gallery')) return;
    this.skinGallery = showSkinGallery(this, () => { this.skinGallery = null; }, this.keyboard ?? undefined,
      target => this.openMetaSurface(target), () => this.showCollectionBoard(true));
  }

  private showCodex(): void {
    if (this.codexOverlay || this.socialHub || this.questBoard || this.collectionBoard || this.labPanel || this.skinGallery) return;
    this.codexOverlay = showCodexBoard(this, () => { this.codexOverlay = null; },
      target => this.openMetaSurface(target), this.keyboard ?? undefined);
  }

  private onResize(): void {
    this.scene.restart();
  }
}
