import { MISSION_MENU } from '../game/missions/ShortMissionRun';
import { missionProgress, rnaExitReady, showMissionResult } from '../game/missions/ShortMissionPanel';
import { PreparedShare } from '../platform/ResultFileShare';
import Phaser from 'phaser';
import {
  createChallengePayload,
  encodeChallengePayload,
  isChallengeBeaten,
  type ChallengePayload,
} from '../game/Challenge';
import {
  encodeDuelStartPayload,
  isDuelBeaten,
  type DuelChallengeSnapshot,
} from '../game/Duel';
import { COLORS, COMBO, FONT, JUICE, SIGNAL, UI_FONT, UI_TEXT, fmtTime } from '../game/config';
import { BORDER, BUTTON, ROLE, SCRIM } from '../ui/tokens';
import { HUD } from '../ui/hudTokens';
import { artScale, CORE_ART } from '../game/ArtMetrics';
import { Juice } from '../game/Juice';
import { VISUAL, VISUAL_TEXT } from '../ui/visualTokens';
import { createSpecimenSurface, drawSpecimenSurface } from '../ui/specimenSurface';
import { createResultReport } from '../ui/ResultReport';
import { createMutationCardSheens, type MutationSheenCard } from '../ui/MutationCardSheen';
import { createMutationCardIcon } from '../ui/MutationCardSurface';
import { getEvolutionDef } from '../game/EvolutionSystem';
import { IDENTITY } from '../game/identity';
import { phaseTransitionPulse } from '../game/BossPhaseCeremony';
import { prefersReducedMotion } from '../systems/MotionPreferences';
import { assessRunIdentity } from '../game/RunIdentity';
import { Joystick } from '../game/Joystick';
import { DualMoveControls } from '../game/DualMoveControls';
import { getLegendaryDefinition, type LegendaryId } from '../game/LegendarySystem';
import { TwinStickControls } from '../game/TwinStickControls';
import { readControlMode, type ControlMode } from '../game/ControlMode';
import type { RunResult, RunSnapshot } from '../game/RunContracts';
import {
  EVOLUTION_NAMES,
  UPGRADES,
  getUpgradeProgress,
  type EvolutionId,
  type UpgradeDef,
} from '../game/UpgradeSystem';
import { formatUpgradeEffectSuffix } from '../game/upgradeBeforeAfter';
import {
  META_COPY,
  MUTATION_CARD_HEADERS,
  RESULT_COPY,
  resultModeChip,
  shareModeSuffix,
  buildDuelShareText,
  buildShareText,
  formatBuildSummary,
  formatStagePicks,
  mutationCardHeader,
} from '../game/UiCopy';
import { fmtInt } from '../game/UiFormat';
import { PlatformBridge } from '../platform';
import { Sfx } from '../systems/Sfx';
import { VideoInterstitial, type VideoInterstitialId } from '../systems/VideoInterstitial';
import {
  submitDailyRunScoreDetailed,
  submitRunScore,
  type DailySubmitStatus,
  type RunTokenGrant,
} from '../systems/ScoreClient';
import { createFixedSeedDuel, submitDuelAttempt, trackDuelEvent } from '../systems/DuelClient';
import { clearDailyIntent, readDailyIntent, resolveDailyResultBranch } from '../game/DailyRunIntent';
import { OnboardingState, type OnboardingStepId } from '../systems/onboardingState';
import { buildDailyShareSuffix, recordDailyResult } from '../systems/DailyHistory';
import { trackProductEvent } from '../systems/AnalyticsClient';
import { SaveSystem } from '../systems/SaveSystem';
import type { DailyRunTicket } from '../systems/DailyRunClient';
import type { GameScene } from './GameScene';

const DEPTH = 50;

const ONBOARDING_COPY: Record<OnboardingStepId, { title: string; body: string }> = {
  move: { title: 'Шаг 1 / 5 — Движение', body: 'Коснись экрана и веди палец в нужную сторону.' },
  autoAttack: { title: 'Шаг 2 / 5 — Атака', body: 'Штамм стреляет сам. Держи врагов на расстоянии.' },
  pickup: { title: 'Шаг 3 / 5 — РНК', body: 'Собирай РНК с побеждённых врагов, чтобы выбрать мутацию.' },
  levelUp: { title: 'Шаг 4 / 5 — Мутация', body: 'Выбери мутацию, чтобы усилить штамм.' },
  infect: { title: 'Шаг 5 / 5 — Заражение', body: 'Задержись внутри большой клетки. Она заразится и взорвётся.' },
};

// The three control profiles read different touch zones (floating drag anywhere,
// left half vs right aim, two fixed lower pads), so the first tutorial step
// names the zone the active profile actually responds to instead of implying
// any point on screen works everywhere.
const ONBOARDING_MOVE_BODY: Record<ControlMode, string> = {
  'one-hand': 'Коснись экрана и веди палец в нужную сторону.',
  'two-hand': 'Для движения веди пальцем по левой половине экрана.',
  'dual-move': 'Для движения потяни любой из двух стиков внизу экрана.',
};

function compactHudNumber(value: number): string {
  const rounded = Math.max(0, Math.round(value));
  if (rounded >= 1_000_000) return `${Math.round(rounded / 100_000) / 10}M`;
  if (rounded >= 1_000) return `${Math.round(rounded / 100) / 10}K`;
  return String(rounded);
}

type ContextHintOptions = {
  key?: string;
  queueIfVisible?: boolean;
  onComplete?: () => void;
};

type PendingContextHint = {
  key: string;
  message: string;
  duration: number;
  onComplete?: () => void;
};

type TintableEmitter = Phaser.GameObjects.Particles.ParticleEmitter & {
  setParticleTint?: (color: number) => void;
};

type PendingBossReveal = {
  name: string;
  textureKey: string;
  accent: number;
  videoId?: VideoInterstitialId;
};

export class UIScene extends Phaser.Scene {
  private gs: GameScene | null = null;
  private missionHint: Phaser.GameObjects.Text | null = null;
  private juice!: Juice;

  private hudBackdrop!: Phaser.GameObjects.Rectangle;
  private hudMembrane!: Phaser.GameObjects.Graphics;
  private xpBack!: Phaser.GameObjects.Graphics;
  private xpFill!: Phaser.GameObjects.Graphics;
  private hpBack!: Phaser.GameObjects.Graphics;
  private hpFill!: Phaser.GameObjects.Graphics;
  private bossBack!: Phaser.GameObjects.Graphics;
  private bossFill!: Phaser.GameObjects.Graphics;
  private bossFrame!: Phaser.GameObjects.Graphics;
  private bossLabel!: Phaser.GameObjects.Text;
  // B4 ceremony: last observed boss phase + when it changed, so the HUD bar
  // flashes in sync with the world aura on armored -> recovery/broken.
  // Both sides read the same Enemy.getPhaseMode() via GameScene's proxy.
  private bossPhaseLast: 'armored' | 'recovery' | 'broken' | null = null;
  private bossPhaseTransitionAt = -1;
  private timerText!: Phaser.GameObjects.Text;
  private levelText!: Phaser.GameObjects.Text;
  private rnaPickupText!: Phaser.GameObjects.Text;
  private rnaPickupTotal = 0;
  private rnaPickupTimer: Phaser.Time.TimerEvent | null = null;
  private contextHintContainer: Phaser.GameObjects.Container | null = null;
  private contextHintPanel: Phaser.GameObjects.Rectangle | null = null;
  private contextHintText: Phaser.GameObjects.Text | null = null;
  private contextHintTimer: Phaser.Time.TimerEvent | null = null;
  private contextHintKey: string | null = null;
  private contextHintComplete: (() => void) | null = null;
  private pendingContextHints: PendingContextHint[] = [];
  private preVideoScore: ReturnType<typeof submitRunScore> | null = null;
  private preVideoDailyScore: ReturnType<typeof submitDailyRunScoreDetailed> | null = null;
  private preVideoDuelAttempt: ReturnType<typeof submitDuelAttempt> | null = null;
  private killsText!: Phaser.GameObjects.Text;
  private hpText!: Phaser.GameObjects.Text;
  private muteText!: Phaser.GameObjects.Text;
  private pauseHit!: Phaser.GameObjects.Rectangle;
  private readonly missionHudPress = new Map<Phaser.Input.Pointer, {
    button: Phaser.GameObjects.GameObject; time: number;
  }>();
  private pauseText!: Phaser.GameObjects.Text;
  private joystick: Joystick | null = null;
  private twinStick: TwinStickControls | null = null;
  private dualMove: DualMoveControls | null = null;
  private hpWarn!: Phaser.GameObjects.Graphics;
  private fanfare!: Phaser.GameObjects.Particles.ParticleEmitter;
  private comboText!: Phaser.GameObjects.Text;
  private lastCombo = 0;
  private hudBarState: { width: number; xp: number; xpNext: number; hp: number; maxHp: number; bossHp: number; bossMax: number } | null = null;

  private modal: Phaser.GameObjects.Container | null = null;
  private modalViewport: { width: number; height: number } | null = null;
  private resultOverlay: Phaser.GameObjects.Container | null = null;
  private resultViewport: { width: number; height: number } | null = null;
  private transitionOverlay: Phaser.GameObjects.Container | null = null;
  private pauseOverlay: Phaser.GameObjects.Container | null = null;
  private manualPaused = false;
  private mutationResumeHint: Phaser.GameObjects.Text | null = null;
  private modalOpen = false;
  private pendingBossReveal: PendingBossReveal | null = null;
  private activeBossReveals = 0;
  // VideoInterstitial owns one overlay; replacement cancels without a callback.
  private activeBossVideos = 0;
  private bossVideoGeneration = 0;
  private bossVideoPausedGame = false;
  private modalGeneration = 0;
  private overShown = false;
  private uiBlocked = false;
  private onboarding: OnboardingState | null = null;
  private onboardingContainer: Phaser.GameObjects.Container | null = null;
  private onboardingTitle: Phaser.GameObjects.Text | null = null;
  private onboardingBody: Phaser.GameObjects.Text | null = null;
  private onboardingLastXp = 0;
  private onboardingLastHostCells = 0;
  private onboardingArmed = false;

  constructor() {
    super('UI');
  }

  create(): void {
    this.hudBarState = null;
    this.gs = this.scene.get('Game') as GameScene;
    // Juice для модалок/наград (tween.js). UI-сцена без governor — интенсивность 1.
    this.juice = new Juice(this);
    this.modalOpen = false;
    this.pendingBossReveal = null;
    this.activeBossReveals = 0;
    this.activeBossVideos = 0;
    this.bossVideoGeneration += 1;
    this.bossVideoPausedGame = false;
    this.modalGeneration = 0;
    this.overShown = false;
    this.uiBlocked = false;
    this.modal = null;
    this.modalViewport = null;
    this.resultOverlay = null;
    this.resultViewport = null;
    this.transitionOverlay = null;
    this.pauseOverlay = null;
    this.manualPaused = false;
    this.rnaPickupTotal = 0;
    this.rnaPickupTimer = null;
    this.contextHintContainer = null;
    this.contextHintPanel = null;
    this.contextHintText = null;
    this.contextHintTimer = null;
    this.contextHintKey = null;
    this.contextHintComplete = null;
    this.pendingContextHints = [];
    this.onboarding = null;
    this.onboardingContainer = null;
    this.onboardingTitle = null;
    this.onboardingBody = null;
    this.onboardingLastXp = 0;
    this.onboardingLastHostCells = 0;
    this.onboardingArmed = false;

    const W = this.scale.width;

    // No stroke on the plate: the membrane below owns the frame, so the HUD strip
    // never shows two parallel border lines.
    this.hudBackdrop = this.add
      .rectangle(W / 2, 50, W - 12, 90, VISUAL.ink, HUD.plateAlpha)
      .setDepth(DEPTH - 2);
    this.hudMembrane = createSpecimenSurface(this, W / 2, 50, W - 12, 90, {
      accent: VISUAL.player, fill: VISUAL.ink, alpha: 0, detail: 'quiet',
    }).setDepth(DEPTH - 1);
    this.xpBack = this.add.graphics().setDepth(DEPTH);
    this.xpFill = this.add.graphics().setDepth(DEPTH + 1);
    this.hpBack = this.add.graphics().setDepth(DEPTH);
    this.hpFill = this.add.graphics().setDepth(DEPTH + 1);
    this.bossBack = this.add.graphics().setDepth(DEPTH);
    this.bossFill = this.add.graphics().setDepth(DEPTH + 1);
    this.bossFrame = this.add.graphics().setDepth(DEPTH + 1);

    const text = (
      x: number,
      y: number,
      s: string,
      size: number,
      color: string,
      ox = 0.5
    ): Phaser.GameObjects.Text =>
      this.add
        .text(x, y, s, { fontFamily: FONT, fontSize: `${size}px`, color })
        .setOrigin(ox, 0)
        .setResolution(2)
        .setDepth(DEPTH + 1);

    this.timerText = text(W / 2, HUD.row.timerY, '00:00', HUD.type.timer, VISUAL_TEXT.ivory)
      .setFontStyle('bold')
      .setShadow(0, 1, '#02030a', 4, true, true);
    this.levelText = text(16, HUD.row.levelY, 'МУТАЦИЯ 1', HUD.type.level, VISUAL_TEXT.player, 0)
      .setFontStyle('bold')
      .setStroke('#2a0a1e', 2)
      .setShadow(0, 1, '#02030a', 3, true, true);
    // A2: RNA feedback uses the reserved RNA signal color (SIGNAL.rna = 0x86ffaa,
    // the baked rna-fragment stroke), not a nearby pale green.
    this.rnaPickupText = text(0, 0, '', 11, '#86ffaa', 0)
      .setFontStyle('bold')
      .setShadow(0, 1, '#02030a', 3, true, true)
      .setVisible(false);
    this.contextHintPanel = this.add
      .rectangle(0, 0, Math.min(W - 28, 360), 34, 0x071410, 0.88)
      .setStrokeStyle(1, COLORS.green, 0.68);
    this.contextHintText = this.add
      .text(0, 0, '', {
        fontFamily: UI_FONT,
        fontSize: W < 370 ? '11px' : '12px',
        fontStyle: '700',
        color: '#eafff1',
        align: 'center',
        wordWrap: { width: Math.min(W - 52, 332), useAdvancedWrap: true },
      })
      .setOrigin(0.5)
      .setResolution(2);
    this.contextHintContainer = this.add
      .container(W / 2, 116, [this.contextHintPanel, this.contextHintText])
      .setDepth(DEPTH + 8)
      .setVisible(false);
    this.killsText = text(W - 16, HUD.row.killsY, 'УНИЧТОЖЕНО 0', HUD.type.kills, VISUAL_TEXT.muted, 1)
      .setFontStyle('bold')
      .setShadow(0, 1, '#02030a', 3, true, true);
    this.hpText = text(W / 2, HUD.row.hpTextY, '', HUD.type.hp, VISUAL_TEXT.ivory)
      .setFontStyle('bold')
      .setShadow(0, 1, '#02030a', 3, true, true);
    this.bossLabel = text(W / 2, HUD.row.bossLabelY, IDENTITY.boss, 12, '#ff5472')
      .setFontStyle('bold')
      .setShadow(0, 1, '#02030a', 3, true, true);
    this.muteText = this.add
      .text(W - 16, 54, '♪', { fontFamily: FONT, fontSize: '16px', color: Sfx.muted ? '#5a6480' : '#35e0ff' })
      .setOrigin(1, 0)
      .setResolution(2)
      .setDepth(DEPTH + 1);
    this.muteText
      .setInteractive({
        hitArea: new Phaser.Geom.Rectangle(
          this.muteText.width - 14,
          -14,
          HUD.hit.secondary,
          HUD.hit.secondaryH
        ),
        hitAreaCallback: Phaser.Geom.Rectangle.Contains,
        useHandCursor: true,
      });
    this.bindHudTap(this.muteText, () => {
      const muted = Sfx.toggle();
      this.muteText.setText('♪').setColor(muted ? '#5a6480' : '#35e0ff');
    });

    this.pauseHit = this.add
      .rectangle(W - 52, 65, 34, 30, 0x141a2e, 0.92)
      .setStrokeStyle(1, COLORS.cyan, 0.72)
      .setDepth(DEPTH + 2)
      .setInteractive({
        hitArea: new Phaser.Geom.Rectangle(
          (34 - HUD.hit.primary) / 2,
          (30 - HUD.hit.primary) / 2,
          HUD.hit.primary,
          HUD.hit.primary
        ),
        hitAreaCallback: Phaser.Geom.Rectangle.Contains,
        useHandCursor: true,
      });
    this.bindHudTap(this.pauseHit, () => this.showPauseMenu());
    this.pauseText = this.add
      .text(W - 52, 65, 'II', {
        fontFamily: FONT,
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#35e0ff',
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setDepth(DEPTH + 3);

    this.hpWarn = this.add.graphics().setDepth(DEPTH - 1);
    this.fanfare = this.add
      .particles(0, 0, 'spark', {
        speed: { min: 140, max: 330 },
        lifespan: { min: 320, max: 620 },
        scale: { start: 1, end: 0 },
        blendMode: 'ADD',
        tint: COLORS.cyan,
        emitting: false,
      })
      .setDepth(101);

    this.lastCombo = 0;
    this.comboText = this.add
      .text(16, 54, '', {
        fontFamily: FONT,
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#ffe066',
      })
      .setResolution(2)
      .setDepth(DEPTH + 1)
      .setVisible(false);

    const controlMode =
      (this.registry.get('controlMode') as ControlMode | undefined) ?? readControlMode();
    this.registry.set('controlMode', controlMode);
    // Run before the sticks: the very same new press must also begin movement.
    this.input.on(Phaser.Input.Events.POINTER_DOWN, this.onMutationPointer, this);
    window.addEventListener('keydown', this.onMutationKey, true);
    this.joystick = null;
    this.twinStick = null;
    this.dualMove = null;
    if (controlMode === 'two-hand') {
      this.twinStick = new TwinStickControls(this, () => this.uiBlocked);
    } else if (controlMode === 'dual-move') {
      this.dualMove = new DualMoveControls(this, () => this.uiBlocked);
    } else {
      // Preserve the established one-thumb control path exactly as-is.
      this.joystick = new Joystick(this, () => this.uiBlocked);
    }

    this.missionHint = null;
    if (this.gs.shortMission) {
      this.missionHint = this.add.text(W / 2, 114, '', {
        fontFamily: UI_FONT, fontSize: '13px', color: VISUAL_TEXT.host,
        backgroundColor: '#080f14', padding: { x: 9, y: 6 }, align: 'center',
      }).setOrigin(0.5).setDepth(DEPTH + 1).setResolution(2).setName('mission-objective');
      const start = () => {
        if (!this.uiBlocked && !this.overShown && this.gs) this.gs.shortMission?.startMoving(this.gs);
      };
      const pointer = (p: Phaser.Input.Pointer) => {
        if (p.y > Math.max(104, this.scale.height * 0.135)) start();
      };
      const key = (e: KeyboardEvent) => {
        if (!e.repeat && /^(Key[WASD]|Arrow(Left|Right|Up|Down))$/.test(e.code)) start();
      };
      const reset = () => this.resetControls();
      const disarm = () => this.missionHudPress.clear();
      window.addEventListener('blur', disarm);
      this.input.on('pointerdown', pointer);
      this.input.keyboard?.on('keydown', key);
      document.addEventListener('visibilitychange', reset);
      this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
        disarm();
        window.removeEventListener('blur', disarm);
        this.input.off('pointerdown', pointer);
        this.input.keyboard?.off('keydown', key);
        document.removeEventListener('visibilitychange', reset);
      });
    }
    this.scale.on('resize', this.onUiResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off('resize', this.onUiResize, this);
      this.input.off(Phaser.Input.Events.POINTER_DOWN, this.onMutationPointer, this);
      window.removeEventListener('keydown', this.onMutationKey, true);
      this.mutationResumeHint = null;
      this.rnaPickupTimer = null;
      this.contextHintTimer = null;
      this.contextHintKey = null;
      this.contextHintComplete = null;
      this.pendingContextHints = [];
      this.contextHintContainer = null;
      this.contextHintPanel = null;
      this.onboardingContainer = null;
      this.onboardingTitle = null;
      this.onboardingBody = null;
      this.onboarding = null;
      this.contextHintText = null;
      this.pauseOverlay = null;
      this.manualPaused = false;
      this.activeBossReveals = 0;
      this.activeBossVideos = 0;
      this.bossVideoGeneration += 1;
      this.bossVideoPausedGame = false;
      VideoInterstitial.cancelActive();
    });
    this.layout();
  }

  update(): void {
    this.juice.update();
    this.gs?.notificationRegion.setBlocked(this.uiBlocked || this.modalOpen || this.overShown ||
      this.isBossPresentationActive() || this.contextHintKey !== null || this.pendingContextHints.length > 0 || document.visibilityState === 'hidden' || !this.scene.isActive('Game'));
    const mission = this.gs?.shortMission;
    if (mission && mission.state.status !== 'playing') {
      if (!this.overShown) {
        this.overShown = true;
        this.uiBlocked = true;
        this.resetControls();
        this.setHudHidden(true);
        this.missionHint?.setVisible(false);
        let leaving = false;
        showMissionResult(this, mission, next => {
          if (leaving) return;
          leaving = true;
          if (next) this.registry.set(MISSION_MENU, next);
          this.scene.stop('Game');
          this.scene.start('Menu');
        });
      }
      return;
    }
    let run = this.registry.get('run') as RunSnapshot | undefined;
    const W = this.scale.width;
    const H = this.scale.height;
    if (run && mission) {
      const def = mission.controller.definition;
      const s = mission.state;
      const shieldSteps = (s.activatedMask === 3 ? 2 : s.activatedMask ? 1 : 0) + Number(s.shieldBroken);
      const xp = def.id === 'rna' ? s.rna : def.id === 'shield' ? shieldSteps : s.elapsedMs;
      const xpNext = def.id === 'rna' ? def.rnaTarget : def.id === 'shield' ? 4 : def.limitMs;
      run = { ...run, xp, xpNext };
      this.missionHint?.setX(W / 2).setText(missionProgress(mission) +
        (mission.waiting ? '\nКоснись поля или нажми стрелку' : ''));
    }
    if (run) {
      this.armOnboarding(run);
      this.tickOnboarding(run);
      const m = this.hudMetrics(W);
      const previous = this.hudBarState;
      const geometryDirty = !previous || previous.width !== W;
      const xpDirty = geometryDirty || previous?.xp !== run.xp || previous?.xpNext !== run.xpNext;
      const hpDirty = geometryDirty || previous?.hp !== run.hp || previous?.maxHp !== run.maxHp;
      const bossDirty = geometryDirty || previous?.bossHp !== run.bossHp || previous?.bossMax !== run.bossMax;
      if (geometryDirty) {
        this.xpBack.clear();
        this.xpBack.fillStyle(VISUAL.panelRaised, 0.9);
        this.xpBack.fillRoundedRect(m.xpX, HUD.row.xpY, m.xpW, HUD.row.xpH, 5);
        this.xpBack.lineStyle(1, VISUAL.line, 0.55);
        this.xpBack.strokeRoundedRect(m.xpX, HUD.row.xpY, m.xpW, HUD.row.xpH, 5);
      }
      if (xpDirty) {
        this.xpFill.clear();
        const xf = Phaser.Math.Clamp(run.xp / run.xpNext, 0, 1);
        if (xf > 0) {
          this.xpFill.fillStyle(VISUAL.player, 1);
          this.xpFill.fillRoundedRect(m.xpX, HUD.row.xpY, Math.max(m.xpW * xf, 10), HUD.row.xpH, 5);
          this.drawBarHighlight(this.xpFill, m.xpX, HUD.row.xpY, Math.max(m.xpW * xf, 10));
        }
      }

      this.timerText.setText(fmtTime(mission ? Math.ceil(mission.state.remainingMs / 1000) * 1000 : run.timeMs));
      if (mission) {
        this.levelText.setText(mission.state.missionId === 'rna'
          ? (rnaExitReady(mission) ? 'ВЫХОД' : 'СБОР')
          : mission.state.missionId === 'survive' ? 'ВОЛНА' : 'ЗАЩИТА');
      } else {
        const causalLabel = `РНК ${run.xp}/${run.xpNext} → МУТАЦИЯ`;
        this.levelText.setText(causalLabel);
        const availableLabelWidth =
          this.timerText.x - this.timerText.width / 2 - this.levelText.x - 8;
        if (this.levelText.width > availableLabelWidth) {
          this.levelText.setText(`РНК ${run.xp}/${run.xpNext}`);
        }
        if (this.levelText.width > availableLabelWidth) {
          this.levelText.setText(
            `РНК ${compactHudNumber(run.xp)}/${compactHudNumber(run.xpNext)}`
          );
        }
      }
      this.layoutRnaPickupFeedback();
      this.killsText.setText(`УНИЧТОЖЕНО ${run.kills}`);

      const showCombo = run.combo >= COMBO.showFrom;
      this.comboText.setVisible(!this.qaHudHidden && showCombo);
      if (showCombo && run.combo !== this.lastCombo) {
        this.lastCombo = run.combo;
        this.comboText.setText(`×${compactHudNumber(run.combo)}`);
        this.tweens.killTweensOf(this.comboText);
        // The pulse must fit left of HP even at its peak on a 320px viewport.
        const available = Math.max(1, m.hpX - HUD.row.comboX - 8);
        const restingScale = Math.min(1, available / Math.max(1, this.comboText.width));
        this.comboText.setScale(Math.min(1.4, available / Math.max(1, this.comboText.width)));
        this.tweens.add({ targets: this.comboText, scale: restingScale, duration: 200, ease: 'Quad.Out' });
      } else if (!showCombo) {
        this.lastCombo = 0;
      }

      const bw = m.hpW;
      const bx = m.hpX;
      if (geometryDirty) {
        this.hpBack.clear();
        this.hpBack.fillStyle(VISUAL.panelRaised, 0.9);
        this.hpBack.fillRoundedRect(bx, HUD.row.hpY, bw, HUD.row.hpH, 6);
      }
      const hf = Phaser.Math.Clamp(run.hp / run.maxHp, 0, 1);
      if (hpDirty) {
        this.hpFill.clear();
        if (hf > 0) {
          this.hpFill.fillStyle(hf > 0.35 ? VISUAL.host : HUD.lowHp, 1);
          this.hpFill.fillRoundedRect(bx, HUD.row.hpY, Math.max(bw * hf, 10), HUD.row.hpH, 6);
          this.drawBarHighlight(this.hpFill, bx, HUD.row.hpY, Math.max(bw * hf, 10));
        }
      }
      this.hpText.setText(`${Math.ceil(Math.max(0, run.hp))} / ${run.maxHp}`);

      this.hpWarn.clear();
      if (run.hp > 0 && hf <= JUICE.lowHpFraction) {
        const a = prefersReducedMotion() ? 0.22 : 0.22 + 0.22 * Math.sin(this.time.now / 120);
        this.hpWarn.lineStyle(16, SIGNAL.danger, a);
        this.hpWarn.strokeRect(8, 8, W - 16, H - 16);
      }

      const boss = run.bossMax > 0;
      this.bossBack.setVisible(boss && !this.qaHudHidden);
      this.bossFill.setVisible(boss && !this.qaHudHidden);
      this.bossFrame.setVisible(boss && !this.qaHudHidden);
      this.bossLabel.setVisible(boss && !this.qaHudHidden);
      if (!boss) {
        this.bossPhaseLast = null;
        this.bossPhaseTransitionAt = -1;
      }
      if (boss) {
        this.bossLabel.setText(run.bossName);
        if (geometryDirty || !previous || previous.bossMax <= 0) {
          this.bossBack.clear();
          this.bossBack.fillStyle(HUD.barBack, 0.9);
          this.bossBack.fillRoundedRect(m.bossX, HUD.row.bossBarY, m.bossW, HUD.row.bossBarH, 4);
        }
        if (bossDirty) {
          this.bossFill.clear();
          this.bossFill.fillStyle(SIGNAL.danger, 1);
          this.bossFill.fillRoundedRect(
            m.bossX,
            HUD.row.bossBarY,
            Math.max(m.bossW * Phaser.Math.Clamp(run.bossHp / run.bossMax, 0, 1), 8),
            HUD.row.bossBarH,
            4
          );
          this.drawBarHighlight(this.bossFill, m.bossX, HUD.row.bossBarY,
            Math.max(m.bossW * Phaser.Math.Clamp(run.bossHp / run.bossMax, 0, 1), 8));
        }
        // One identity system with the boss aura: hairline frame, six segment
        // ticks and a diamond emblem, tinted by the boss phase so the HUD
        // echoes the world ceremony (armored=white, recovery=gold, broken=green).
        // A short pulse fires on every phase transition, synchronized with the
        // expanding ring the world aura draws from the same getPhaseMode source.
        // A null phase means "no live boss" (dead/dying reference between HP
        // zero and pool cleanup) — it is NOT a transition to armored, so no
        // ceremony pulse may fire while the bar is still draining away.
        const liveMode = this.gs?.getBossPhaseMode?.() ?? null;
        const mode = liveMode ?? 'armored';
        if (liveMode !== null && mode !== this.bossPhaseLast) {
          this.bossPhaseLast = mode;
          this.bossPhaseTransitionAt = this.time.now;
        }
        const bossPulse =
          liveMode !== null && !prefersReducedMotion()
            ? phaseTransitionPulse(this.time.now - this.bossPhaseTransitionAt)
            : 0;
        this.drawBossIdentityFrame(m, mode, bossPulse);
      }
      this.hudBarState = { width: W, xp: run.xp, xpNext: run.xpNext, hp: run.hp, maxHp: run.maxHp, bossHp: run.bossHp, bossMax: run.bossMax };
    }

    if (this.gs && this.gs.awaitingChoice && !this.modalOpen && !this.overShown) {
      this.showLevelUp();
    }

    const res = this.registry.get('runResult') as RunResult | undefined | null;
    if (res && !this.overShown) {
      this.overShown = true;
      this.hideModal();
      this.hideStageTransition();
      this.showGameOver(res);
    }
  }

  notifyRnaPickup(value: number): void {
    if (!Number.isFinite(value) || value <= 0 || !this.rnaPickupText) return;
    this.rnaPickupTotal += value;
    this.rnaPickupTimer?.remove(false);
    this.rnaPickupTimer = this.time.delayedCall(150, () => {
      const total = this.rnaPickupTotal;
      this.rnaPickupTotal = 0;
      this.rnaPickupTimer = null;
      this.rnaPickupText
        .setText(`+${total} РНК`)
        .setVisible(true)
        .setAlpha(1)
        .setPosition(this.rnaPickupText.x, HUD.row.levelY);
      this.layoutRnaPickupFeedback();
      this.tweens.killTweensOf(this.rnaPickupText);
      this.rnaPickupText.y += 3;
      this.tweens.add({
        targets: this.rnaPickupText,
        y: this.rnaPickupText.y - 5,
        alpha: 0,
        duration: 680,
        ease: 'Quad.Out',
        onComplete: () => this.rnaPickupText.setVisible(false),
      });
      this.tweens.killTweensOf(this.xpFill);
      this.xpFill.setAlpha(1);
      this.tweens.add({
        targets: this.xpFill,
        alpha: 0.55,
        duration: 85,
        yoyo: true,
        repeat: 1,
        ease: 'Sine.InOut',
        onComplete: () => this.xpFill.setAlpha(1),
      });
    });
  }

  showContextHint(message: string, duration = 1800, options: ContextHintOptions = {}): void {
    if (!message || !this.contextHintContainer || !this.contextHintText) return;
    const next: PendingContextHint = {
      key: options.key ?? message,
      message,
      duration,
      onComplete: options.onComplete,
    };
    if (this.modalOpen || this.uiBlocked || this.transitionOverlay || this.overShown || this.isBossPresentationActive()) {
      if (!this.pendingContextHints.some((pending) => pending.key === next.key)) {
        this.pendingContextHints.push(next);
      }
      return;
    }
    if (options.queueIfVisible && this.contextHintContainer.visible) {
      if (!this.pendingContextHints.some((pending) => pending.key === next.key)) {
        this.pendingContextHints.push(next);
      }
      return;
    }
    this.renderContextHint(next);
  }

  private renderContextHint(hint: PendingContextHint): void {
    const container = this.contextHintContainer;
    const label = this.contextHintText;
    if (!container || !label) return;
    this.contextHintTimer?.remove(false);
    this.contextHintTimer = null;
    this.contextHintComplete = null;
    this.tweens.killTweensOf(container);
    label.setText(hint.message);
    this.contextHintKey = hint.key;
    this.contextHintComplete = hint.onComplete ?? null;
    container.setVisible(true).setAlpha(0).setY(124);
    this.tweens.add({ targets: container, alpha: 1, y: 116, duration: 140, ease: 'Quad.Out' });
    this.contextHintTimer = this.time.delayedCall(hint.duration, () => {
      this.tweens.add({
        targets: container,
        alpha: 0,
        y: 110,
        duration: 170,
        ease: 'Quad.In',
      });
      // Complete the hint on the scene clock: tween completion can be skipped
      // when a WebView throttles or cancels an animation during resume.
      this.contextHintTimer = this.time.delayedCall(170, () => {
        this.contextHintTimer = null;
        this.tweens.killTweensOf(container);
        container.setVisible(false);
        this.contextHintKey = null;
        const complete = this.contextHintComplete;
        this.contextHintComplete = null;
        complete?.();
        this.flushContextHint();
      });
    });
  }

  private suspendContextHint(): void {
    const container = this.contextHintContainer;
    const label = this.contextHintText;
    if (container && label?.text && (container.visible || this.contextHintKey !== null)) {
      if (!this.pendingContextHints.some((pending) => pending.key === (this.contextHintKey ?? label.text))) {
        this.pendingContextHints.unshift({
          key: this.contextHintKey ?? label.text,
          message: label.text,
          duration: this.contextHintKey !== null && this.contextHintTimer?.paused ? Math.max(1, this.contextHintTimer.getRemaining()) : 1200,
          onComplete: this.contextHintComplete ?? undefined,
        });
      }
      this.contextHintTimer?.remove(false);
      this.contextHintTimer = null;
      this.contextHintKey = null;
      this.contextHintComplete = null;
      this.tweens.killTweensOf(container);
      container.setVisible(false).setAlpha(1).setY(116);
    }
  }

  private flushContextHint(): void {
    if (
      this.pendingContextHints.length === 0 ||
      this.contextHintKey !== null ||
      this.modalOpen ||
      this.uiBlocked ||
      this.transitionOverlay ||
      this.isBossPresentationActive() ||
      this.overShown
    ) {
      return;
    }
    const pending = this.pendingContextHints.shift();
    if (pending) this.renderContextHint(pending);
  }

  discardContextHint(): void {
    this.pendingContextHints = [];
    this.contextHintTimer?.remove(false);
    this.contextHintTimer = null;
    this.contextHintKey = null;
    this.contextHintComplete = null;
    const container = this.contextHintContainer;
    if (!container) return;
    this.tweens.killTweensOf(container);
    container.setVisible(false).setAlpha(1).setY(116);
  }

  private layoutRnaPickupFeedback(): void {
    if (!this.levelText || !this.rnaPickupText) return;
    const timerLeft = this.timerText.x - this.timerText.width / 2;
    const maxRight = timerLeft - 4;
    this.rnaPickupText
      .setFontSize(11)
      .setPosition(this.levelText.x + this.levelText.width + 6, HUD.row.levelY);
    if (this.rnaPickupText.x + this.rnaPickupText.width > maxRight) {
      this.rnaPickupText.setFontSize(10);
    }
    if (this.rnaPickupText.x + this.rnaPickupText.width > maxRight) {
      this.rnaPickupText.setVisible(false);
    }
  }

  showStageTransition(
    fromName: string,
    toName: string,
    accent: number,
    onSkip: () => void,
    videoId?: VideoInterstitialId
  ): boolean {
    this.suspendContextHint();
    this.hideModal();
    this.hideStageTransition(false);
    this.uiBlocked = true;
    this.resetControls();

    const W = this.scale.width;
    const H = this.scale.height;
    const compact = H < 620;
    const c = this.add.container(0, 0).setDepth(160);
    this.transitionOverlay = c;

    const dim = this.add.rectangle(W / 2, H / 2, W, H, SCRIM.transition.color, SCRIM.transition.alpha).setInteractive();
    dim.on('pointerup', onSkip);
    c.add(dim);

    if (this.textures.exists('cinematic-heart')) {
      const keyArt = this.add
        .image(W / 2, H * 0.47, 'cinematic-heart')
        .setDisplaySize(Math.min(W * 1.04, 520), Math.min(H * 0.38, 260))
        .setAlpha(0.58);
      c.add(keyArt);
      keyArt.setScale(keyArt.scaleX * 1.04, keyArt.scaleY * 1.04);
      this.tweens.add({
        targets: keyArt,
        scaleX: keyArt.scaleX * 0.97,
        scaleY: keyArt.scaleY * 0.97,
        alpha: 0.72,
        duration: 1800,
        ease: 'Sine.InOut',
      });
    }

    // Lightweight 2.5D cinematic layer: existing procedural textures, no video payload.
    if (this.textures.exists('heart-plasma')) {
      const flow = this.add
        .tileSprite(0, 0, W, H, 'heart-plasma')
        .setOrigin(0)
        .setAlpha(0.28)
        .setBlendMode(Phaser.BlendModes.ADD);
      c.add(flow);
      this.tweens.add({
        targets: flow,
        tilePositionX: 150,
        tilePositionY: -50,
        duration: 2600,
        ease: 'Sine.InOut',
      });
    }
    if (this.textures.exists('cardiac-fiber')) {
      const fibers = this.add
        .image(W / 2, H / 2, 'cardiac-fiber')
        .setDisplaySize(W * 1.2, H * 1.05)
        .setAlpha(0.15)
        .setBlendMode(Phaser.BlendModes.ADD);
      c.add(fibers);
      this.tweens.add({
        targets: fibers,
        scaleX: fibers.scaleX * 1.05,
        scaleY: fibers.scaleY * 1.05,
        alpha: 0.25,
        duration: 850,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.InOut',
      });
    }
    c.add([
      this.add.rectangle(W / 2, H * 0.055, W, H * 0.11, 0x020204, 0.96),
      this.add.rectangle(W / 2, H * 0.945, W, H * 0.11, 0x020204, 0.96),
    ]);

    const outerPulse = this.add
      .circle(W / 2, H * 0.47, compact ? 38 : 46)
      .setStrokeStyle(2.4, accent, 0.72);
    const innerPulse = this.add
      .circle(W / 2, H * 0.47, compact ? 18 : 22, accent, 0.055)
      .setStrokeStyle(1.4, COLORS.white, 0.48);
    c.add([outerPulse, innerPulse]);

    c.add(
      this.add
        .text(W / 2, H * 0.34, 'ПУТЬ К СЕРДЦУ ОТКРЫТ', {
          fontFamily: FONT,
          fontSize: compact ? '13px' : '15px',
          fontStyle: 'bold',
          color: '#aab4d4',
          letterSpacing: 2,
        })
        .setOrigin(0.5)
        .setResolution(2)
    );
    c.add(
      this.add
        .text(W / 2, H * 0.45, toName.toUpperCase(), {
          fontFamily: FONT,
          fontSize: compact ? '32px' : '40px',
          fontStyle: 'bold',
          color: `#${accent.toString(16).padStart(6, '0')}`,
          align: 'center',
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setShadow(0, 0, `#${accent.toString(16).padStart(6, '0')}`, 16, true, true)
    );
    c.add(
      this.add
        .text(W / 2, H * 0.56, `${fromName}  →  ${toName}`, {
          fontFamily: FONT,
          fontSize: compact ? '12px' : '14px',
          color: '#fff4ec',
        })
        .setOrigin(0.5)
        .setResolution(2)
    );
    c.add(
      this.add
        .text(W / 2, H * 0.64, 'ШТАММ ПЕРЕСТРАИВАЕТСЯ\nнажми, чтобы ускорить', {
          fontFamily: FONT,
          fontSize: compact ? '10px' : '12px',
          color: '#aab4d4',
          align: 'center',
          lineSpacing: 5,
        })
        .setOrigin(0.5)
        .setResolution(2)
    );

    const line = this.add.rectangle(W / 2, H * 0.515, Math.min(W - 72, 250), 3, accent, 0.9);
    c.add(line);
    c.setAlpha(0);
    this.tweens.add({ targets: c, alpha: 1, duration: 180, ease: 'Quad.Out' });
    this.tweens.add({ targets: line, scaleX: 0.38, alpha: 0.38, yoyo: true, repeat: -1, duration: 420 });
    this.tweens.add({
      targets: outerPulse,
      scale: 1.55,
      alpha: 0.12,
      duration: 760,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.InOut',
    });
    this.tweens.add({
      targets: innerPulse,
      scale: 0.78,
      alpha: 0.72,
      duration: 360,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.InOut',
    });

    if (!videoId) return false;
    const attemptStartedAt = this.time.now;
    const playing = VideoInterstitial.play(videoId, {
      onComplete: onSkip,
      onFail: () => {
        // Preserve the established 2.4 s procedural transition when media is unavailable.
        const remaining = Math.max(0, 2400 - (this.time.now - attemptStartedAt));
        if (remaining <= 0) onSkip();
        else window.setTimeout(onSkip, remaining);
      },
      maxDurationMs: 8200,
      ariaLabel: 'Пропустить переход',
    });
    return playing;
  }

  private isBossPresentationActive(): boolean {
    return this.activeBossReveals > 0 || this.activeBossVideos > 0;
  }

  private pauseBossContextHint(): void {
    this.contextHintContainer?.setVisible(false);
    if (this.contextHintKey === null) return;
    if (this.contextHintTimer) this.contextHintTimer.paused = true;
    if (this.contextHintContainer) {
      for (const tween of this.tweens.getTweensOf(this.contextHintContainer)) tween.pause();
    }
  }

  private finishBossPresentation(flushPending = true): void {
    if (this.isBossPresentationActive()) return;
    this.setHudCinematicAlpha(1);
    if (this.contextHintKey !== null && !this.modalOpen && !this.uiBlocked && !this.overShown && !this.transitionOverlay) {
      this.contextHintContainer?.setVisible(true);
      if (this.contextHintContainer) {
        for (const tween of this.tweens.getTweensOf(this.contextHintContainer)) tween.resume();
      }
      if (this.contextHintTimer) this.contextHintTimer.paused = false;
    } else if (flushPending) {
      this.flushContextHint();
    }
    this.renderOnboarding();
  }

  private resumeBossVideoGame(): void {
    if (!this.bossVideoPausedGame) return;
    this.bossVideoPausedGame = false;
    if (!this.manualPaused && !this.modalOpen && !this.uiBlocked && !this.transitionOverlay &&
        !this.overShown && this.scene.isPaused('Game')) this.scene.resume('Game');
  }

  showBossReveal(
    name: string,
    textureKey: string,
    accent: number,
    videoId?: VideoInterstitialId
  ): boolean {
    if (this.transitionOverlay) return false;
    if (this.modalOpen) {
      this.pendingBossReveal = { name, textureKey, accent, videoId };
      return true;
    }
    const W = this.scale.width;
    const H = this.scale.height;
    const compact = H < 620;
    this.activeBossReveals += 1;
    this.setHudCinematicAlpha(0.12);
    // Full-field dim guarantees the title zone stays legible over any boss art
    // or live combat behind the reveal; the HUD itself is already faded above.
    const dim = this.add
      .rectangle(W / 2, H / 2, W, H, 0x030208, 0.62)
      .setDepth(149);
    this.pauseBossContextHint();
    this.onboardingContainer?.setVisible(false);
    const c = this.add.container(0, 0).setDepth(150).setAlpha(0);

    const bandH = compact ? 156 : 184;
    const band = this.add
      .rectangle(W / 2, H / 2, W, bandH, 0x040308, 0.9)
      .setStrokeStyle(1, accent, 0.4);
    const lineTop = this.add.rectangle(W / 2, H / 2 - bandH / 2, W, 2, accent, 0.82);
    const lineBottom = this.add.rectangle(W / 2, H / 2 + bandH / 2, W, 2, accent, 0.5);
    c.add([band, createSpecimenSurface(this, W / 2, H / 2, W - 12, bandH, {
      accent, fill: VISUAL.ink, alpha: 0.85, detail: 'quiet',
    }), lineTop, lineBottom]);

    const cinematicKey =
      textureKey === 'immune-prime'
        ? 'cinematic-immune-prime'
        : textureKey === 'cardiac-titan'
          ? 'cinematic-cardiac-titan'
          : null;
    if (cinematicKey && this.textures.exists(cinematicKey)) {
      const art = this.add
        .image(W / 2, H / 2, cinematicKey)
        .setDisplaySize(W, bandH)
        .setAlpha(0.5);
      c.add(art);
      const fittedScaleX = art.scaleX;
      const fittedScaleY = art.scaleY;
      art.setScale(fittedScaleX * 1.04, fittedScaleY * 1.04);
      this.tweens.add({
        targets: art,
        scaleX: fittedScaleX,
        scaleY: fittedScaleY,
        alpha: 0.64,
        duration: 760,
        ease: 'Quad.Out',
      });
    }

    if (this.textures.exists(textureKey)) {
      const logical = CORE_ART[textureKey as keyof typeof CORE_ART];
      const texture = this.textures.getFrame(textureKey);
      // Reserve room for the 1.08 entrance growth inside the left copy-free column.
      const portraitMaxW = W * 0.42;
      const portraitMaxH = bandH - 20;
      const portraitScale = logical
        ? artScale(textureKey, Math.min(portraitMaxW / logical.width, portraitMaxH / logical.height) / 1.08)
        : Math.min(portraitMaxW / texture.width, portraitMaxH / texture.height) / 1.08;
      const portrait = this.add
        .image(W * 0.26, H / 2, textureKey)
        .setScale(portraitScale)
        .setAlpha(0.92);
      c.add(portrait);
      portrait.setX(W * 0.24);
      this.tweens.add({
        targets: portrait,
        x: W * 0.26,
        scale: portrait.scaleX * 1.08,
        duration: 760,
        ease: 'Quad.Out',
      });
    }

    // Solid backplate behind the title block: the boss body and cinematic art
    // stay visible elsewhere, but the copy zone never competes with them.
    c.add(
      this.add
        .rectangle(W * 0.52 + W * 0.225, H / 2 + 6, W * 0.47, 96, 0x030208, 0.78)
        .setStrokeStyle(1, accent, 0.22)
    );
    c.add(
      this.add
        .text(W * 0.52, H / 2 - 31, 'ПОЯВЛЯЕТСЯ БОСС', {
          fontFamily: FONT,
          fontSize: compact ? '10px' : '11px',
          fontStyle: 'bold',
          color: '#cdd6f0',
          letterSpacing: 2,
        })
        .setOrigin(0, 0.5)
        .setResolution(2)
    );
    c.add(
      this.add
        .text(W * 0.52, H / 2 + 3, name, {
          fontFamily: FONT,
          fontSize: compact ? '19px' : '22px',
          fontStyle: 'bold',
          color: `#${accent.toString(16).padStart(6, '0')}`,
          wordWrap: { width: W * 0.45 },
        })
        .setOrigin(0, 0.5)
        .setResolution(2)
        .setShadow(0, 2, '#080f14', 2, true, true)
    );
    c.add(
      this.add
        .text(W * 0.52, H / 2 + 40, 'АДАПТАЦИЯ НАЧАЛАСЬ', {
          fontFamily: FONT,
          fontSize: compact ? '9px' : '10px',
          color: '#fff4ec',
        })
        .setOrigin(0, 0.5)
        .setResolution(2)
    );

    let revealComplete = false;
    this.tweens.add({
      targets: c,
      alpha: 1,
      duration: 120,
      yoyo: true,
      hold: 700,
      ease: 'Quad.Out',
      onComplete: () => {
        if (revealComplete) return;
        revealComplete = true;
        c.destroy(true);
        dim.destroy();
        this.activeBossReveals = Math.max(0, this.activeBossReveals - 1);
        this.finishBossPresentation();
      },
    });

    if (!videoId) return false;
    // A new boss video replaces the old one (cancelActive has no callbacks).
    // Claim the gate before play so even a synchronous failure is safe.
    const generation = ++this.bossVideoGeneration;
    this.activeBossVideos = 1;
    let settled = false;
    const finishVideo = () => {
      if (settled || generation !== this.bossVideoGeneration) return;
      settled = true;
      this.activeBossVideos = 0;
      this.resumeBossVideoGame();
      this.finishBossPresentation();
    };
    const playing = VideoInterstitial.play(videoId, {
      onVisible: () => {
        if (settled || generation !== this.bossVideoGeneration ||
            !this.scene.isActive('Game') || this.scene.isPaused('Game')) return;
        this.bossVideoPausedGame = true;
        this.resetControls();
        this.scene.pause('Game');
      },
      onComplete: finishVideo,
      onFail: finishVideo,
      maxDurationMs: 5000,
      ariaLabel: 'Пропустить появление босса',
    });
    if (!playing) finishVideo();
    return playing;
  }

  hideStageTransition(flushPending = true): void {
    VideoInterstitial.cancelActive();
    const cancelledBossVideo = this.activeBossVideos > 0;
    this.activeBossVideos = 0;
    this.bossVideoGeneration += 1;
    if (!this.transitionOverlay) {
      this.uiBlocked = false;
      if (cancelledBossVideo) {
        this.resumeBossVideoGame();
        this.finishBossPresentation(flushPending);
      } else if (flushPending) this.flushContextHint();
      return;
    }
    this.tweens.killTweensOf(this.transitionOverlay);
    this.transitionOverlay.destroy(true);
    this.transitionOverlay = null;
    this.uiBlocked = false;
    if (cancelledBossVideo) {
      this.resumeBossVideoGame();
      this.finishBossPresentation(flushPending);
    } else if (flushPending) this.flushContextHint();
  }

  dismissProgressionForStageBoundary(): void {
    this.modalGeneration += 1;
    const modal = this.modal;
    if (modal) {
      this.tweens.killTweensOf(modal);
      for (const child of modal.list) this.tweens.killTweensOf(child);
    }
    this.hideModal();
    if (this.scene.isPaused('Game')) this.scene.resume('Game');
  }

  // Reuse each retained fill Graphics so highlights inherit its visibility,
  // RNA pulse and cinematic fades. Authoritative bar/text updates stay immediate.
  private drawBarHighlight(fill: Phaser.GameObjects.Graphics, x: number, y: number, width: number): void {
    fill.fillStyle(ROLE.faction.neutral, 0.32);
    fill.fillRoundedRect(x + 3, y + 2, width - 6, 2, 1);
  }

  /**
   * Boss-bar identity: hairline frame, six phase-tinted segment ticks and a
   * red diamond emblem — one visual system with the world aura. `pulse` (0..1)
   * is the shared phase-transition envelope: ticks thicken and brighten, the
   * hairline frame lifts and the emblem outline flashes in the phase color,
   * so armored -> recovery/broken reads as an event, not a quiet recolor.
   */
  private drawBossIdentityFrame(
    m: { bossX: number; bossW: number },
    mode: 'armored' | 'recovery' | 'broken',
    pulse: number
  ): void {
    const phaseColor =
      mode === 'broken' ? COLORS.green : mode === 'recovery' ? COLORS.gold : COLORS.white;
    const phaseAlpha = mode === 'armored' ? 0.38 : 0.85;
    const p = Number.isFinite(pulse) ? Math.min(1, Math.max(0, pulse)) : 0;
    const tickAlpha = Math.min(1, phaseAlpha + 0.45 * p);
    const tickWidth = 1.4 + 1.2 * p;
    this.bossFrame.clear();
    this.bossFrame.lineStyle(1, COLORS.white, 0.32 + 0.5 * p);
    this.bossFrame.strokeRoundedRect(m.bossX - 1, HUD.row.bossBarY - 1, m.bossW + 2, HUD.row.bossBarH + 2, 4);
    this.bossFrame.lineStyle(tickWidth, phaseColor, tickAlpha);
    for (let i = 1; i < 6; i++) {
      const x = m.bossX + (m.bossW / 6) * i;
      this.bossFrame.lineBetween(x, HUD.row.bossBarY - 5, x, HUD.row.bossBarY - 1);
    }
    // Red diamond emblem at the bar's left: two triangles, matching the
    // "prime" mark vocabulary (was a single triangle before this pass).
    const midY = HUD.row.bossBarY + HUD.row.bossBarH / 2;
    const tipX = m.bossX - 11;
    const coreX = m.bossX - 6;
    const rightX = m.bossX - 1;
    const topY = HUD.row.bossBarY + 1;
    const bottomY = HUD.row.bossBarY + HUD.row.bossBarH - 1;
    this.bossFrame.fillStyle(SIGNAL.danger, 0.95);
    this.bossFrame.fillTriangle(tipX, midY, coreX, topY, rightX, midY);
    this.bossFrame.fillTriangle(tipX, midY, rightX, midY, coreX, bottomY);
    if (p > 0.01) {
      this.bossFrame.lineStyle(1.2, phaseColor, 0.85 * p);
      this.bossFrame.lineBetween(tipX, midY, coreX, topY);
      this.bossFrame.lineBetween(coreX, topY, rightX, midY);
      this.bossFrame.lineBetween(rightX, midY, coreX, bottomY);
      this.bossFrame.lineBetween(coreX, bottomY, tipX, midY);
    }
  }

  /**
   * Hide the gameplay HUD while a full-screen surface owns the screen.
   *
   * The always-present HUD parts are made invisible, the conditional ones are
   * faded out. The HUD comes back when the surface that hid it is gone.
   */
  private setHudHidden(hidden: boolean): void {
    this.setHudCinematicAlpha(hidden ? 0 : 1);
    for (const obj of [
      this.hudBackdrop,
      this.hudMembrane,
      this.xpBack,
      this.xpFill,
      this.hpBack,
      this.hpFill,
      this.timerText,
      this.levelText,
      this.killsText,
      this.hpText,
      this.muteText,
      this.pauseHit,
      this.pauseText,
    ]) {
      obj?.setVisible(!hidden);
    }
  }

  /**
   * QA render-split v2: hide ONLY the persistent HUD elements (visibility).
   * Unlike setHudHidden, this deliberately does NOT touch cinematic alpha
   * (so it cannot fight real cinematic fades) and does NOT hide the
   * level-up modal, result/transition/pause overlays, transient toasts or
   * tutorial hints — a ui-hidden run still shows the mutation choice.
   * Boss/combo visibility is re-derived every frame in update(), guarded
   * by qaHudHidden, so restoring them here self-corrects on the next
   * frame; hpWarn is cleared and redrawn per HP state, so its visibility
   * needs no guard. Called only from the QA-gated path in GameScene.
   * The flag persists on this UI instance; GameScene re-applies the hide
   * on the first active frame if the UI scene booted after GameScene.
   */
  public qaHudHidden = false;

  public setQaHudHidden(hidden: boolean): void {
    this.qaHudHidden = hidden;
    const list = [
      this.hudBackdrop,
      this.hudMembrane,
      this.xpBack,
      this.xpFill,
      this.hpBack,
      this.hpFill,
      this.timerText,
      this.levelText,
      this.killsText,
      this.hpText,
      this.muteText,
      this.pauseHit,
      this.pauseText,
      this.comboText,
      this.bossBack,
      this.bossFill,
      this.bossFrame,
      this.bossLabel,
      this.hpWarn,
    ];
    for (const obj of list) {
      // Defensive: GameScene may call this before UIScene.create finished.
      if (obj) obj.setVisible(!hidden);
    }
  }

  private setHudCinematicAlpha(alpha: number): void {
    const value = Phaser.Math.Clamp(alpha, 0, 1);
    for (const obj of [
      this.hudBackdrop,
      this.hudMembrane,
      this.xpBack,
      this.xpFill,
      this.hpBack,
      this.hpFill,
      this.bossBack,
      this.bossFill,
      this.bossFrame,
      this.bossLabel,
      this.timerText,
      this.levelText,
      this.rnaPickupText,
      this.killsText,
      this.hpText,
      this.muteText,
      this.pauseHit,
      this.pauseText,
      this.comboText,
    ]) {
      obj?.setAlpha(value);
    }
  }

  /** Single writer for the HUD strip geometry (X + Y) and the HUD type floors. */
  private layout(): void {
    this.hudBarState = null;
    const W = this.scale.width;
    this.hudBackdrop
      .setPosition(W / 2, HUD.plate.top + HUD.plate.height / 2)
      .setDisplaySize(W - 12, HUD.plate.height);
    this.hudMembrane.setPosition(W / 2, HUD.plate.top + HUD.plate.height / 2);
    drawSpecimenSurface(this.hudMembrane, W - 12, HUD.plate.height, {
      accent: VISUAL.player, fill: VISUAL.ink, alpha: 0, detail: 'quiet',
    });
    this.timerText.setPosition(W / 2, HUD.row.timerY).setFontSize(HUD.type.timer);
    this.levelText.setPosition(HUD.row.levelX, HUD.row.levelY).setFontSize(HUD.type.level);
    const metrics = this.hudMetrics(W);
    this.layoutRnaPickupFeedback();
    this.killsText.setPosition(W - HUD.row.killsPadX, HUD.row.killsY).setFontSize(HUD.type.kills);
    this.hpText.setPosition(W / 2, HUD.row.hpTextY).setFontSize(HUD.type.hp);
    this.bossLabel.setPosition(W / 2, HUD.row.bossLabelY).setFontSize(HUD.type.boss);
    this.muteText.setPosition(W - HUD.row.mutePadX, HUD.row.muteY);
    this.pauseHit.setPosition(W - HUD.pauseVisual.x, HUD.pauseVisual.y);
    this.pauseText.setPosition(W - HUD.pauseVisual.x, HUD.pauseVisual.y);
    this.comboText.setPosition(HUD.row.comboX, HUD.row.comboY).setFontSize(HUD.type.combo);
    this.lastCombo = 0; // Refit an unchanged combo after orientation/viewport changes.
    this.contextHintContainer?.setPosition(W / 2, 116);
    this.mutationResumeHint?.setPosition(W / 2, 116);
    this.contextHintPanel?.setSize(Math.min(W - 28, 360), 34);
    this.contextHintText
      ?.setFontSize(W < 370 ? 11 : 12)
      .setWordWrapWidth(Math.min(W - 52, 332));
  }

  private onUiResize(): void {
    this.layout();
    this.fitBlockingOverlay(this.modal, this.modalViewport, 'ofeliya-levelup-scrim');
    this.fitBlockingOverlay(this.resultOverlay, this.resultViewport, 'ofeliya-result-scrim');
  }

  private fitBlockingOverlay(
    container: Phaser.GameObjects.Container | null,
    source: { width: number; height: number } | null,
    scrimName: string
  ): void {
    if (!container?.active || !source || source.width <= 0 || source.height <= 0) return;
    const W = this.scale.width;
    const H = this.scale.height;
    const scale = Math.min(W / source.width, H / source.height);
    const offsetX = (W - source.width * scale) / 2;
    const offsetY = (H - source.height * scale) / 2;
    container.setPosition(offsetX, offsetY).setScale(scale);

    const scrim = container.getByName(scrimName) as Phaser.GameObjects.Rectangle | null;
    if (!scrim) return;
    const localW = W / scale;
    const localH = H / scale;
    scrim
      .setPosition((W / 2 - offsetX) / scale, (H / 2 - offsetY) / scale)
      .setSize(localW, localH)
      .setDisplaySize(localW, localH);
    if (scrim.input) scrim.setInteractive();
  }

  private hudMetrics(W: number): {
    xpX: number;
    xpW: number;
    xpH: number;
    hpX: number;
    hpW: number;
    bossX: number;
    bossW: number;
  } {
    const xpW = W - HUD.bar.xpPadX - HUD.bar.xpReserveRight;
    const hpW = Math.min(W - HUD.bar.hpPad, HUD.bar.hpMaxW);
    const bossW = Math.min(W - HUD.bar.bossPad, HUD.bar.bossMaxW);
    return {
      xpX: HUD.bar.xpPadX,
      xpW,
      xpH: HUD.row.xpH,
      hpX: W / 2 - hpW / 2,
      hpW,
      bossX: W / 2 - bossW / 2,
      bossW,
    };
  }

  private bindHudTap(button: Phaser.GameObjects.GameObject, activate: () => void): void {
    if (!this.gs?.shortMission) {
      button.on('pointerup', activate);
      return;
    }

    // Phaser also dispatches pointerup on touchcancel and on a stick drag
    // ending over a button. Pointer slots can be reused between touches.
    button.on('pointerdown', (p: Phaser.Input.Pointer) => {
      if (!this.uiBlocked && !this.overShown) this.missionHudPress.set(p, { button, time: p.downTime });
    });
    button.on('pointerout', (p: Phaser.Input.Pointer) => {
      if (this.missionHudPress.get(p)?.button === button) this.missionHudPress.delete(p);
    });
    button.on('pointerup', (p: Phaser.Input.Pointer) => {
      const press = this.missionHudPress.get(p);
      this.missionHudPress.delete(p);
      if (press?.button !== button || press.time !== p.downTime || p.wasCanceled) return;
      if (!this.uiBlocked && !this.overShown) activate();
    });
  }

  private resetControls(): void {
    this.missionHudPress.clear();
    this.joystick?.reset();
    this.twinStick?.reset();
    this.dualMove?.reset();
    this.registry.set('joy', { x: 0, y: 0 });
    if (this.twinStick) this.registry.set('aimJoy', { x: 0, y: 0 });
    else this.registry.remove('aimJoy');
  }

  private armOnboarding(run: RunSnapshot): void {
    if (this.gs?.shortMission) return;
    if (this.onboardingArmed) return;
    this.onboardingArmed = true;
    if (SaveSystem.get().tutorialDone) return;
    if (readDailyIntent(this.registry) !== null) return;
    if (this.registry.get('duelChallenge')) return;
    this.onboarding = new OnboardingState((step) => {
      const currentRun = this.registry.get('run') as RunSnapshot | undefined;
      void trackProductEvent('onboarding_step', PlatformBridge, {
        step,
        outcome: 'completed',
        runTimeMs: Math.round(currentRun?.timeMs ?? 0),
      });
    });
    this.onboarding.start();
    this.onboardingLastXp = run.xp;
    this.onboardingLastHostCells = run.hostCellsInfected;
  }

  private tickOnboarding(run: RunSnapshot): void {
    const ob = this.onboarding;
    if (!ob || !ob.active) return;
    if (run.xp > this.onboardingLastXp) {
      ob.notifyPickup();
      this.onboardingLastXp = run.xp;
    }
    if (run.hostCellsInfected > this.onboardingLastHostCells) {
      ob.notifyInfection();
      this.onboardingLastHostCells = run.hostCellsInfected;
    }
    const gameLive = this.scene.isActive('Game') && !this.scene.isPaused('Game');
    if (gameLive) {
      const dt = Math.min(0.05, Math.max(0, this.game.loop.delta / 1000));
      const joy = this.registry.get('joy') as { x: number; y: number } | undefined;
      ob.tick(dt, joy);
    }
    if (ob.completed) {
      this.persistOnboarding();
      return;
    }
    this.renderOnboarding();
  }

  private renderOnboarding(): void {
    const ob = this.onboarding;
    if (!ob || !ob.active) return;
    const step = ob.currentStep;
    if (!step) return;
    const copy = ONBOARDING_COPY[step.id];
    const W = this.scale.width;
    const hidden =
      Boolean(this.gs?.notificationRegion.occupied) || this.contextHintKey !== null || this.pendingContextHints.length > 0 || this.overShown || this.modalOpen || Boolean(this.mutationResumeHint) || this.isBossPresentationActive();
    if (!this.onboardingContainer) {
      const panelW = Math.min(W - 28, 380);
      const panel = this.add
        .rectangle(0, 0, panelW, 64, 0x071410, 0.88)
        .setStrokeStyle(1, COLORS.green, 0.68);
      const title = this.add
        .text(0, -18, '', { fontFamily: FONT, fontSize: '13px', fontStyle: '700', color: '#ff8fd0', align: 'center' })
        .setOrigin(0.5)
        .setResolution(2);
      const body = this.add
        .text(0, 6, '', {
          fontFamily: UI_FONT,
          fontSize: W < 370 ? '11px' : '12px',
          color: '#eafff1',
          align: 'center',
          wordWrap: { width: panelW - 20, useAdvancedWrap: true },
        })
        .setOrigin(0.5)
        .setResolution(2);
      const skip = this.add
        .text(0, 24, 'Пропустить', {
          fontFamily: UI_FONT,
          fontSize: '10px',
          color: '#5a6480',
          align: 'center',
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setInteractive({ useHandCursor: true });
      skip.on('pointerup', () => {
        const step = this.onboarding?.currentStep?.id ?? 'unknown';
        const run = this.registry.get('run') as RunSnapshot | undefined;
        void trackProductEvent('onboarding_exit', PlatformBridge, {
          reason: 'skip',
          step,
          runTimeMs: Math.round(run?.timeMs ?? 0),
        });
        this.onboarding?.skip();
        this.persistOnboarding();
      });
      this.onboardingTitle = title;
      this.onboardingBody = body;
      this.onboardingContainer = this.add
        .container(W / 2, 158, [panel, title, body, skip])
        .setDepth(DEPTH + 8);
    }
    const c = this.onboardingContainer;
    if (!c || !this.onboardingTitle || !this.onboardingBody) return;
    this.onboardingTitle.setText(copy.title);
    // Registry values are untrusted at runtime; a TypeScript cast does not
    // validate persisted or externally supplied control profile strings.
    const rawControlMode = this.registry.get('controlMode');
    const controlMode: ControlMode =
      rawControlMode === 'two-hand' || rawControlMode === 'dual-move'
        ? rawControlMode
        : 'one-hand';
    this.onboardingBody.setText(
      step.id === 'move' ? ONBOARDING_MOVE_BODY[controlMode] : copy.body
    );
    c.setVisible(!hidden);
  }

  private persistOnboarding(): void {
    SaveSystem.update({ tutorialDone: true });
    this.onboardingContainer?.destroy();
    this.onboardingContainer = null;
    this.onboardingTitle = null;
    this.onboardingBody = null;
    this.onboarding = null;
  }

  canResumeFromHost(): boolean {
    return !this.manualPaused && !this.modalOpen && !this.transitionOverlay &&
      !this.overShown && !this.uiBlocked && !this.isBossPresentationActive();
  }

  private showPauseMenu(): void {
    if (
      this.manualPaused ||
      this.modalOpen ||
      this.transitionOverlay ||
      this.overShown ||
      this.uiBlocked ||
      !this.scene.isActive('Game')
    ) {
      return;
    }

    this.manualPaused = true;
    this.uiBlocked = true;
    this.suspendContextHint();
    this.resetControls();
    this.scene.pause('Game');
    PlatformBridge.haptic('light');

    const W = this.scale.width;
    const H = this.scale.height;
    const compact = H < 650;
    const c = this.add.container(0, 0).setDepth(220);
    this.pauseOverlay = c;

    c.add(this.add.rectangle(W / 2, H / 2, W, H, SCRIM.pause.color, SCRIM.pause.alpha).setInteractive());
    c.add(
      this.add
        .text(W / 2, H * 0.34, 'ПАУЗА', {
          fontFamily: FONT,
          fontSize: compact ? '32px' : '38px',
          fontStyle: 'bold',
          color: VISUAL_TEXT.ivory,
          letterSpacing: 3,
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setShadow(0, 2, '#080f14', 2, true, true)
    );
    c.add(
      this.add
        .text(W / 2, H * 0.41, this.gs?.shortMission ? 'При выходе миссия прервётся' : 'забег остановлен', {
          fontFamily: UI_FONT,
          fontSize: compact ? '12px' : '14px',
          fontStyle: '650',
          color: VISUAL_TEXT.muted,
        })
        .setOrigin(0.5)
        .setResolution(2)
    );

    this.button(c, 'ПРОДОЛЖИТЬ', W / 2, H * 0.53, true, () => this.closePauseMenu(true));
    this.button(c, 'В МЕНЮ', W / 2, H * 0.63, false, () => {
      this.closePauseMenu(false);
      this.gs?.saveCheckpointNow();
      Sfx.stopMusic();
      if (this.scene.isActive('Game') || this.scene.isPaused('Game')) this.scene.stop('Game');
      this.scene.start('Menu');
    });
  }

  private closePauseMenu(resumeGame: boolean): void {
    this.pauseOverlay?.destroy(true);
    this.pauseOverlay = null;
    this.manualPaused = false;
    this.uiBlocked = false;
    this.resetControls();
    if (resumeGame && this.scene.isPaused('Game')) this.scene.resume('Game');
    if (resumeGame) this.flushContextHint();
    else this.pendingContextHints = [];
  }

  private showLevelUp(): void {
    const gs = this.gs;
    if (!gs) return;
    this.modalOpen = true;
    gs.notificationRegion.setBlocked(true);
    this.onboardingContainer?.setVisible(false);
    this.onboarding?.notifyLevelUp();
    this.uiBlocked = true;
    this.suspendContextHint();
    this.resetControls();
    this.scene.pause('Game');
    Sfx.play('levelup');
    PlatformBridge.notify('success');
    PlatformBridge.haptic('medium');

    const W = this.scale.width;
    const H = this.scale.height;
    const compact = H < 650;
    const legendaryReward = gs.legendaryRewardPending;
    const c = this.add.container(0, 0).setDepth(100);
    this.modal = c;
    this.modalViewport = { width: W, height: H };

    const dim = this.add.rectangle(W / 2, H / 2, W, H, SCRIM.levelUp.color, SCRIM.levelUp.alpha).setName('ofeliya-levelup-scrim').setInteractive();
    c.add(dim);

    const ring = this.add
      .circle(W / 2, H / 2, 20)
      .setStrokeStyle(2, legendaryReward ? VISUAL.warning : VISUAL.player, 0.28)
      .setDepth(101);
    this.tweens.add({
      targets: ring,
      scale: 7,
      alpha: 0,
      duration: 520,
      ease: 'Quad.Out',
      onComplete: () => ring.destroy(),
    });
    this.fanfare.emitParticleAt(W / 2, H / 2, 22);

    const titleY = compact ? H * 0.09 : H * 0.115;
    const titleT = this.add
      .text(W / 2, titleY, legendaryReward ? 'ЛЕГЕНДАРНЫЙ ТРОФЕЙ' : IDENTITY.levelUp, {
        fontFamily: FONT,
        fontSize: compact ? '23px' : '27px',
        fontStyle: 'bold',
        color: legendaryReward ? VISUAL_TEXT.warning : VISUAL_TEXT.ivory,
        align: 'center',
        wordWrap: { width: W - 24 },
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setShadow(0, 2, '#080f14', 2, true, true);
    c.add(titleT);
    titleT.setScale(0.7);
    this.tweens.add({ targets: titleT, scale: 1, duration: 260, ease: 'Back.Out' });
    // Subtitle hangs from the measured title bottom (title may wrap on narrow
    // screens), so the header band keeps its separation however the copy wraps.
    // Text.height is already unscaled — dividing by the entrance-tween scaleY
    // would push the subtitle ~40% too low at creation time.
    const subtitleGap = compact ? 12 : 14;
    const subtitle = this.add
      .text(
        W / 2,
        titleY + titleT.height / 2 + subtitleGap,
        legendaryReward
          ? 'ИММУННЫЙ ПРАЙМ побеждён · выбери мутацию для боя в сердце'
          : 'МУТАЦИЯ ' + gs.runState.stage.level + ' · выбери карту',
        {
          fontFamily: UI_FONT,
          fontSize: compact ? '13px' : '15px',
          fontStyle: '650',
          color: UI_TEXT.primary,
          align: 'center',
          wordWrap: { width: W - 44, useAdvancedWrap: true },
          lineSpacing: 2,
        }
      )
      .setOrigin(0.5, 0)
      .setResolution(2);
    c.add(subtitle);

    const cards = gs.pendingChoices;
    const cw = Math.min(W - 16, 374);
    const gap = compact ? 9 : 11;
    // Cards never collide with the header, even when the subtitle wraps to two lines.
    const minTop = subtitle.getBounds().bottom + gap;
    let blockCenter = compact ? H * 0.59 : H * 0.57;
    const expandedCardHeight = 136;
    const expandedTotalH = cards.length * expandedCardHeight + (cards.length - 1) * gap;
    const expandedTop = blockCenter - expandedTotalH / 2;
    const expandedBottom = blockCenter + expandedTotalH / 2;
    const expandedStackFits =
      compact &&
      legendaryReward &&
      expandedTop >= minTop &&
      expandedBottom <= H - gap;
    // Leave 3 px between a two-line description and its badge. Retain the
    // short fallback when even a packed stack would clip the header or footer.
    const compactHeight = minTop + cards.length * (130 + gap) <= H ? 130 : 124;
    const ch = compact ? (expandedStackFits ? expandedCardHeight : compactHeight) : 148;
    const totalH = cards.length * ch + (cards.length - 1) * gap;
    if (blockCenter - totalH / 2 < minTop) blockCenter = minTop + totalH / 2;
    // The push-down guarantees header clearance but can shove the last card past the
    // bottom edge on short viewports; clamp the stack inside the screen (bottom wins —
    // a cut-off footer is worse than a tight header gap in the impossible-fit corner).
    if (blockCenter + totalH / 2 > H - gap) blockCenter = H - gap - totalH / 2;
    let y = blockCenter - totalH / 2 + ch / 2;
    const sheenCards: MutationSheenCard[] = [];

    // One press per finger and per offer. Phaser reuses pointers and emits
    // pointerup even for touchcancel. Another held finger must not steal the first tap.
    const presses = new Map<Phaser.Input.Pointer, { card: number; time: number }>();
    const disarm = () => presses.clear();
    window.addEventListener('blur', disarm);
    window.addEventListener('pagehide', disarm);
    document.addEventListener('visibilitychange', disarm);
    c.once('destroy', () => {
      window.removeEventListener('blur', disarm);
      window.removeEventListener('pagehide', disarm);
      document.removeEventListener('visibilitychange', disarm);
      disarm();
    });

    cards.forEach((def: UpgradeDef, cardIndex: number) => {
      const card = this.add.container(W / 2, y);
      const evolution = def.kind === 'evolution';
      const legendary = def.kind === 'legendary';
      const accent = legendary || evolution
        ? VISUAL.warning
        : def.rarity === 'rare' ? VISUAL.rare : VISUAL.host;
      const progress = getUpgradeProgress(gs.runState, def);
      // C2: the effect plate gains the absolute «было → стало» values for one
      // stack plus the synergy tag («Путь: ГИПЕРШИП» etc.) when the card carries
      // an evolutionHint. Ceremony cards (evolution/legendary) and unknown
      // ids get no suffix, so their plates render exactly as before.
      const effectSuffix = formatUpgradeEffectSuffix(gs.runState, def);
      const effectLabel = effectSuffix ? `${def.name} · ${effectSuffix.replace(/ → /g, '→')}` : def.name;
      const special = evolution || legendary;
      const bg = this.add
        .rectangle(0, 0, cw, ch, VISUAL.panel, 0);
      const membrane = createSpecimenSurface(this, 0, 0, cw, ch, { accent });
      card.add([bg, membrane]);

      // Visual-impact pass: cards read as biological modules instead of neon-outlined tables.
      // The accent rail carries rarity/family identity while the surface border stays quiet.
      const rail = this.add
        .rectangle(-cw / 2 + 5, 0, 3, ch - 26, accent, special ? 0.8 : 0.58)
        .setOrigin(0.5);
      card.add(rail);
      const iconX = -cw / 2 + 39;
      const iconSize = compact ? 46 : 52;

      // Rarity must read before the name does: tier pips in the header band
      // (1=common, 2=rare, 3=legendary/evolution) plus a frame whose strength
      // scales with the tier. Words alone (СТАНДАРТ/РЕДКИЙ in 11-12px) were
      // measured indistinguishable at a glance in the Phase A audit.
      const tier = special ? 3 : def.rarity === 'rare' ? 2 : 1;
      for (let p = 0; p < tier; p++) {
        card.add(
          this.add
            .circle(cw / 2 - 18 - (tier - 1 - p) * 13, -ch / 2 + 13, p === tier - 1 ? 4 : 3.2, accent, special ? 0.95 : 0.45 + tier * 0.12)
            .setStrokeStyle(1, accent, special ? 0.6 : 0.3)
        );
      }
      if (special) {
        card.add(
          this.add
            .rectangle(0, 0, cw - 2, ch - 2)
            .setStrokeStyle(legendary ? 2.2 : 1.6, accent, legendary ? 0.9 : 0.6)
        );
        card.add(
          this.add.rectangle(3, 0, cw - 20, ch - 8, VISUAL.warning, legendary ? 0.07 : 0.035)
        );
      } else if (def.rarity === 'rare') {
        card.add(
          this.add
            .rectangle(0, 0, cw - 2, ch - 2)
            .setStrokeStyle(1.2, accent, 0.5)
        );
      }

      const iconKey = evolution && def.evolutionId ? `mutation-${def.evolutionId}` : `up-${def.id}`;
      const hasIcon = this.textures.exists(iconKey);
      const reserveIconZone = hasIcon || !legendary;
      if (reserveIconZone) {
        const iconPlate = this.add
          .rectangle(iconX, -2, iconSize, iconSize, accent, special ? 0.18 : 0.1)
          .setStrokeStyle(1, accent, special ? 0.56 : 0.38);
        card.add(iconPlate);
      }
      if (hasIcon) {
        card.add(
          createMutationCardIcon(this, def, iconKey, iconX, -2, compact)
        );
      } else if (!legendary) {
        card.add(
          this.add
            .text(iconX, -2, evolution ? '◆' : '•', {
              fontFamily: FONT,
              fontSize: compact ? '22px' : '26px',
              fontStyle: 'bold',
              color: special ? VISUAL_TEXT.warning : def.rarity === 'rare' ? VISUAL_TEXT.rare : VISUAL_TEXT.immune,
            })
            .setOrigin(0.5)
            .setResolution(2)
        );
      }

      const tx = legendary && !hasIcon ? -cw / 2 + 18 : -cw / 2 + 73;
      const right = cw / 2 - 14;
      const family = mutationCardHeader(def);
      card.add(
        this.add
          .text(tx, -ch / 2 + (compact ? 5 : 8), family, {
            fontFamily: FONT,
            fontSize: compact ? '11px' : '12px',
            fontStyle: 'bold',
            color: legendary || evolution ? VISUAL_TEXT.warning : def.rarity === 'rare' ? VISUAL_TEXT.rare : VISUAL_TEXT.host,
          })
          .setResolution(2)
      );

      card.add(
        this.add
          .text(tx, -ch / 2 + (compact ? 22 : 24), def.shortName, {
            fontFamily: FONT,
            fontSize: legendary || evolution ? (compact ? '17px' : '20px') : compact ? '16px' : '19px',
            fontStyle: 'bold',
            color: VISUAL_TEXT.ivory,
            lineSpacing: -2,
            maxLines: 2,
            wordWrap: { width: Math.max(112, right - tx - 4), useAdvancedWrap: true },
          })
          .setResolution(2)
      );

      const effectW = Math.max(108, right - tx);
      const descY = -ch / 2 + (compact ? 46 : 50);
      card.add(
        this.add
          .text(tx, descY, def.desc, {
            fontFamily: UI_FONT,
            fontSize: compact ? '11px' : '12px',
            fontStyle: '500',
            color: VISUAL_TEXT.muted,
            lineSpacing: 1,
            maxLines: 2,
            wordWrap: { width: effectW, useAdvancedWrap: true },
          })
          .setResolution(2)
      );

      const effectText = this.add.text(tx + 8, 0, effectLabel, {
        fontFamily: UI_FONT,
        fontSize: compact ? '11px' : '12px',
        fontStyle: '700',
        color: legendary || evolution ? VISUAL_TEXT.warning : def.rarity === 'rare' ? VISUAL_TEXT.rare : VISUAL_TEXT.host,
        align: 'left',
        lineSpacing: -1,
        maxLines: legendary && ch === expandedCardHeight ? 3 : 2,
        wordWrap: { width: Math.max(92, effectW - 16), useAdvancedWrap: true },
      });
      const effectNeedsThirdLine =
        compact && legendary && ch === expandedCardHeight && effectText.getWrappedText(effectLabel).length > 2;
      effectText.setMaxLines(effectNeedsThirdLine ? 3 : 2);
      // Keep the third compact Legendary line inside its badge and above the per-card footer.
      const effectY = ch / 2 - (compact ? (effectNeedsThirdLine ? 41 : 37) : 44);
      const effectPlateHeight = compact ? (effectNeedsThirdLine ? 42 : 30) : 32;
      const effectPlate = this.add
        .rectangle(tx + effectW / 2, effectY, effectW, effectPlateHeight, VISUAL.panelRaised, 0.98)
        .setStrokeStyle(1, accent, 0.3);
      card.add(effectPlate);
      card.add(effectText.setPosition(tx + 8, effectY).setOrigin(0, 0.5).setResolution(2));

      if (def.showProgress !== false && def.max <= 8) {
        const pg = this.add.graphics();
        const barX = tx;
        const barY = ch / 2 - 16;
        const available = Math.min(118, Math.max(72, right - tx - 64));
        const segGap = 3;
        const segW = (available - segGap * (def.max - 1)) / def.max;
        for (let i = 0; i < def.max; i++) {
          const x = barX + i * (segW + segGap);
          const completed = i < progress.current;
          const next = i === progress.current;
          pg.fillStyle(accent, completed ? 0.95 : next ? 0.42 : 0.1);
          pg.fillRoundedRect(x, barY, segW, 8, 2);
        }
        card.add(pg);
        card.add(
          this.add
            .text(right, barY - 5, `УРОВЕНЬ ${progress.next}/${progress.max}`, {
              fontFamily: UI_FONT,
              fontSize: compact ? '11px' : '13px',
              fontStyle: '700',
              color: '#d8d1e2',
            })
            .setOrigin(1, 0)
            .setResolution(2)
        );
      } else {
        card.add(
          this.add
            .text(
              right,
              ch / 2 - 19,
              legendary
                ? 'ВЫБРАТЬ МУТАЦИЮ'
                : evolution
                  ? 'ПРИМЕНИТЬ МУТАЦИЮ'
                  : 'РАЗОВАЯ АДАПТАЦИЯ',
              {
              fontFamily: UI_FONT,
              fontSize: compact ? '11px' : '12px',
              fontStyle: legendary || evolution ? '700' : '650',
              color: legendary || evolution ? VISUAL_TEXT.warning : '#98ff8f',
            })
            .setOrigin(1, 0)
            .setResolution(2)
        );
      }

      bg.setInteractive({ useHandCursor: true });
      bg.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        if (pointer && !document.hidden) presses.set(pointer, { card: cardIndex, time: pointer.downTime });
      });
      bg.on('pointerout', (pointer: Phaser.Input.Pointer) => presses.delete(pointer));
      bg.on('pointerup', (pointer: Phaser.Input.Pointer) => {
        const press = presses.get(pointer);
        presses.delete(pointer);
        if (!press || press.card !== cardIndex || press.time !== pointer.downTime ||
            pointer.wasCanceled || document.hidden || this.modal !== c || !gs.acceptChoiceClick(def.id)) return;
        const more = gs.chooseUpgrade(def.id);
        const legendaryId = gs.consumeLegendaryCeremony();
        const evolutionId = gs.consumeEvolutionCeremony();
        if (legendaryId) {
          c.destroy();
          if (this.modal === c) this.modal = null;
          this.showLegendaryCeremony(legendaryId, more);
        } else if (evolutionId) {
          c.destroy();
          if (this.modal === c) this.modal = null;
          this.showEvolutionCeremony(evolutionId, more);
        } else if (more) {
          c.destroy();
          if (this.modal === c) this.modal = null;
          this.modalOpen = false;
          this.showLevelUp();
        } else {
          this.waitForMutationInput();
        }
      });
      bg.on('pointerover', () => drawSpecimenSurface(membrane, cw, ch, { accent, fill: VISUAL.panelRaised }));
      bg.on('pointerout', () => drawSpecimenSurface(membrane, cw, ch, { accent }));

      if (!evolution && (legendary || def.rarity === 'rare')) {
        sheenCards.push({ card, width: cw, height: ch, accent });
      }
      c.add(card);
      card.setScale(0.94).setAlpha(0);
      this.tweens.add({
        targets: card,
        scale: 1,
        alpha: 1,
        duration: 170,
        delay: cardIndex * 35,
        ease: 'Back.Out',
      });

      y += ch + gap;
    });
    if (sheenCards.length > 0) createMutationCardSheens(this, c, sheenCards);
  }

  private showLegendaryCeremony(id: LegendaryId, moreChoices: boolean): void {
    const ceremonyGeneration = ++this.modalGeneration;
    const W = this.scale.width;
    const H = this.scale.height;
    const compact = H < 650;
    const def = getLegendaryDefinition(id);
    this.modalOpen = true;
    this.uiBlocked = true;

    const c = this.add.container(0, 0).setDepth(108);
    this.modal = c;
    const dim = this.add
      .rectangle(W / 2, H / 2, W, H, SCRIM.legendary.color, SCRIM.legendary.alpha)
      .setInteractive({ useHandCursor: true });
    c.add(dim);

    const bandH = compact ? 250 : 292;
    const band = this.add
      .rectangle(W / 2, H / 2, W, bandH, 0x171008, 0.86)
      .setStrokeStyle(1, COLORS.gold, 0.36);
    const topLine = this.add.rectangle(W / 2, H / 2 - bandH / 2, W, 2, COLORS.gold, 0.78);
    const bottomLine = this.add.rectangle(W / 2, H / 2 + bandH / 2, W, 2, COLORS.gold, 0.48);
    c.add([band, topLine, bottomLine]);

    const halo = this.add.graphics();
    halo.lineStyle(2.4, COLORS.gold, 0.72);
    halo.strokeCircle(0, 0, compact ? 52 : 62);
    halo.lineStyle(1.2, COLORS.white, 0.38);
    halo.strokeCircle(0, 0, compact ? 68 : 80);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const inner = compact ? 58 : 69;
      const outer = i % 2 === 0 ? (compact ? 79 : 93) : (compact ? 72 : 85);
      halo.lineStyle(i % 2 === 0 ? 2.4 : 1.2, i % 2 === 0 ? COLORS.gold : COLORS.white, 0.68);
      halo.beginPath();
      halo.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
      halo.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
      halo.strokePath();
    }
    halo.setPosition(W / 2, H * 0.43).setAlpha(0);
    c.add(halo);

    const emblem = this.add.graphics().setPosition(W / 2, H * 0.43);
    const drawEmblem = () => {
      emblem.clear();
      emblem.lineStyle(3, COLORS.gold, 0.96);
      emblem.fillStyle(COLORS.gold, 0.08);
      if (def.archetype === 'projectile') {
        emblem.beginPath();
        emblem.moveTo(-28, 18);
        emblem.lineTo(0, -28);
        emblem.lineTo(28, 18);
        emblem.moveTo(0, -20);
        emblem.lineTo(-18, 27);
        emblem.moveTo(0, -20);
        emblem.lineTo(18, 27);
        emblem.strokePath();
      } else if (def.archetype === 'lysis') {
        emblem.strokeCircle(0, 0, 28);
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          emblem.beginPath();
          emblem.moveTo(Math.cos(a) * 18, Math.sin(a) * 18);
          emblem.lineTo(Math.cos(a) * 39, Math.sin(a) * 39);
          emblem.strokePath();
        }
      } else if (def.archetype === 'control') {
        emblem.strokeCircle(0, 0, 30);
        emblem.strokeCircle(0, 0, 13);
        emblem.fillStyle(COLORS.white, 0.9);
        emblem.fillCircle(0, 0, 4);
      } else if (def.archetype === 'boss') {
        emblem.beginPath();
        emblem.moveTo(0, -32);
        emblem.lineTo(29, 0);
        emblem.lineTo(0, 32);
        emblem.lineTo(-29, 0);
        emblem.closePath();
        emblem.fillPath();
        emblem.strokePath();
        emblem.fillStyle(COLORS.white, 0.88);
        emblem.fillCircle(0, 0, 5);
      } else if (def.archetype === 'heartbeat') {
        emblem.beginPath();
        emblem.moveTo(-36, 4);
        emblem.lineTo(-18, 4);
        emblem.lineTo(-10, -16);
        emblem.lineTo(0, 24);
        emblem.lineTo(11, -26);
        emblem.lineTo(20, 4);
        emblem.lineTo(36, 4);
        emblem.strokePath();
      } else {
        emblem.beginPath();
        emblem.moveTo(0, -32);
        emblem.lineTo(28, -12);
        emblem.lineTo(22, 24);
        emblem.lineTo(0, 34);
        emblem.lineTo(-22, 24);
        emblem.lineTo(-28, -12);
        emblem.closePath();
        emblem.fillPath();
        emblem.strokePath();
      }
    };
    drawEmblem();
    emblem.setScale(0.52).setAlpha(0);
    c.add(emblem);

    const label = this.add
      .text(W / 2, H * 0.2, MUTATION_CARD_HEADERS.legendary, {
        fontFamily: FONT,
        fontSize: compact ? '15px' : '18px',
        fontStyle: 'bold',
        color: '#fff1ac',
        letterSpacing: 2,
      })
      .setOrigin(0.5)
      .setResolution(2);
    const name = this.add
      .text(W / 2, H * 0.29, def.title, {
        fontFamily: FONT,
        fontSize: compact ? '27px' : '34px',
        fontStyle: 'bold',
        color: '#ffe066',
        align: 'center',
        wordWrap: { width: W - 40 },
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setShadow(0, 0, 'rgba(255,224,102,0.58)', 10, true, true);
    const effect = this.add
      .text(W / 2, H * 0.63, def.effect, {
        fontFamily: FONT,
        fontSize: compact ? '12px' : '14px',
        fontStyle: 'bold',
        color: '#fff4ec',
        align: 'center',
        wordWrap: { width: Math.min(W - 48, 360) },
      })
      .setOrigin(0.5)
      .setResolution(2);
    const footer = this.add
      .text(W / 2, H * 0.74, 'МУТАЦИЯ ПРИМЕНЕНА · НАЖМИ, ЧТОБЫ ПРОДОЛЖИТЬ', {
        fontFamily: FONT,
        fontSize: compact ? '8px' : '9px',
        fontStyle: 'bold',
        color: '#b9a56a',
        align: 'center',
        wordWrap: { width: W - 44 },
      })
      .setOrigin(0.5)
      .setResolution(2);
    c.add([label, name, effect, footer]);

    c.setAlpha(0);
    name.setScale(0.72);
    this.tweens.add({ targets: c, alpha: 1, duration: 140, ease: 'Quad.Out' });
    this.tweens.add({ targets: name, scale: 1, duration: 360, ease: 'Back.Out' });
    // Появление эмблемы награды — через единый Juice (tween.js, Back.Out).
    // Визуально идентично прежнему твину scale 0.52→1 / alpha 0→1 за 430 мс.
    this.juice.rewardReveal(emblem, { from: 0.52, durationMs: 430 });
    this.tweens.add({
      targets: halo,
      alpha: 0.86,
      rotation: Math.PI * 0.16,
      scale: 1.08,
      duration: 560,
      ease: 'Sine.Out',
    });
    this.tweens.add({
      targets: [topLine, bottomLine],
      scaleX: 0.54,
      alpha: 0.42,
      duration: 520,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.InOut',
    });

    (this.fanfare as TintableEmitter).setParticleTint?.(COLORS.gold);
    this.fanfare.emitParticleAt(W / 2, H * 0.43, 46);
    Sfx.play('levelup');
    this.time.delayedCall(120, () => Sfx.play('elite'));
    PlatformBridge.haptic('heavy');

    let finished = false;
    let autoDismissTimer: number | null = null;
    const canSkipAt = performance.now() + 260;
    const finish = () => {
      if (
        finished ||
        this.modalGeneration !== ceremonyGeneration ||
        this.modal !== c
      ) {
        return;
      }
      finished = true;
      if (autoDismissTimer !== null) {
        window.clearTimeout(autoDismissTimer);
        autoDismissTimer = null;
      }
      this.tweens.killTweensOf(c);
      this.tweens.add({
        targets: c,
        alpha: 0,
        duration: 190,
        onComplete: () => {
          c.destroy();
          if (this.modal === c) this.modal = null;
          this.modalOpen = false;
          this.uiBlocked = false;
          (this.fanfare as TintableEmitter).setParticleTint?.(COLORS.cyan);
          if (moreChoices) this.showLevelUp();
          else this.waitForMutationInput();
        },
      });
    };

    dim.on('pointerup', () => {
      if (performance.now() >= canSkipAt) finish();
    });
    autoDismissTimer = window.setTimeout(finish, 1_350);
  }

  private showEvolutionCeremony(id: EvolutionId, moreChoices: boolean): void {
    const ceremonyGeneration = ++this.modalGeneration;
    const W = this.scale.width;
    const H = this.scale.height;
    const def = getEvolutionDef(id);
    this.modalOpen = true;
    this.uiBlocked = true;

    const c = this.add.container(0, 0).setDepth(106);
    this.modal = c;
    c.add(this.add.rectangle(W / 2, H / 2, W, H, SCRIM.evolution.color, SCRIM.evolution.alpha).setInteractive());

    const outer = this.add
      .circle(W / 2, H * 0.43, 58)
      .setStrokeStyle(3, COLORS.gold, 0.9)
      .setBlendMode(Phaser.BlendModes.ADD);
    const inner = this.add
      .circle(W / 2, H * 0.43, 30)
      .setStrokeStyle(2, COLORS.white, 0.7)
      .setBlendMode(Phaser.BlendModes.ADD);
    const emblem = this.add
      .image(W / 2, H * 0.43, `mutation-${id}`)
      .setScale(1.18)
      .setAlpha(0.96)
      .setBlendMode(Phaser.BlendModes.ADD);
    c.add([outer, inner, emblem]);
    this.tweens.add({ targets: outer, scale: 1.75, alpha: 0.08, duration: 760, ease: 'Quad.Out' });
    this.tweens.add({ targets: inner, scale: 0.55, alpha: 1, duration: 300, yoyo: true, ease: 'Sine.InOut' });
    emblem.setScale(0.62);
    this.tweens.add({ targets: emblem, scale: 1.18, duration: 420, ease: 'Back.Out' });

    (this.fanfare as TintableEmitter).setParticleTint?.(COLORS.gold);
    this.fanfare.emitParticleAt(W / 2, H * 0.43, 38);

    c.add(
      this.add
        .text(W / 2, H * 0.21, MUTATION_CARD_HEADERS.evolution, {
          fontFamily: FONT,
          fontSize: '18px',
          fontStyle: 'bold',
          color: '#fff1ac',
          letterSpacing: 2,
        })
        .setOrigin(0.5)
        .setResolution(2)
    );

    const name = this.add
      .text(W / 2, H * 0.31, def.name, {
        fontFamily: FONT,
        fontSize: H < 620 ? '30px' : '38px',
        fontStyle: 'bold',
        color: '#ffe066',
        align: 'center',
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setShadow(0, 0, 'rgba(255,224,102,0.85)', 20, true, true);
    c.add(name);
    name.setScale(0.6);
    this.tweens.add({ targets: name, scale: 1, duration: 380, ease: 'Back.Out' });

    c.add(
      this.add
        .text(W / 2, H * 0.61, def.effect, {
          fontFamily: FONT,
          fontSize: '13px',
          color: '#e8f4ff',
          align: 'center',
          wordWrap: { width: Math.min(W - 48, 360) },
        })
        .setOrigin(0.5)
        .setResolution(2)
    );
    c.add(
      this.add
        .text(W / 2, H * 0.69, 'ШТАММ ИЗМЕНИЛСЯ', {
          fontFamily: FONT,
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#ffe066',
        })
        .setOrigin(0.5)
        .setResolution(2)
    );

    Sfx.play('levelup');
    this.time.delayedCall(130, () => Sfx.play(id === 'singularity' ? 'nova' : 'elite'));
    PlatformBridge.haptic('heavy');

    this.time.delayedCall(1050, () => {
      if (this.modalGeneration !== ceremonyGeneration || this.modal !== c) return;
      this.tweens.add({
        targets: c,
        alpha: 0,
        duration: 240,
        onComplete: () => {
          c.destroy();
          if (this.modal === c) this.modal = null;
          this.modalOpen = false;
          this.uiBlocked = false;
          (this.fanfare as TintableEmitter).setParticleTint?.(COLORS.cyan);
          if (moreChoices) this.showLevelUp();
          else this.waitForMutationInput();
        },
      });
    });
  }

  private waitForMutationInput(): void {
    this.hideModal();
    this.uiBlocked = true;
    const message = this.dualMove ? 'Коснись стика или нажми стрелку'
      : 'Коснись поля или нажми стрелку';
    this.mutationResumeHint = this.add.text(this.scale.width / 2, 116, message, {
      fontFamily: UI_FONT, fontSize: '12px', fontStyle: '700', color: VISUAL_TEXT.ivory,
      backgroundColor: '#071410', padding: { x: 10, y: 7 },
    }).setOrigin(0.5).setResolution(2).setDepth(DEPTH + 8).setName('ofeliya-mutation-resume');
  }

  private onMutationPointer(pointer: Phaser.Input.Pointer, targets: Phaser.GameObjects.GameObject[]): void {
    if (!this.mutationResumeHint || targets.length || !pointer.isDown) return;
    // Match the existing stick zones; never mistake the HUD or a card release for input.
    const h = this.scale.height;
    if (this.dualMove ? pointer.y < h * 0.76 : pointer.y <= Math.max(104, h * 0.135)) return;
    this.resumeMutation();
  }

  private readonly onMutationKey = (event: KeyboardEvent): void => {
    if (!this.mutationResumeHint || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
        event.isComposing || event.defaultPrevented || !this.scene.isActive()) return;
    if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,button,[contenteditable]')) return;
    if (/^(?:Arrow(?:Up|Down|Left|Right)|Key[WASD]|Space|Enter)$/.test(event.code)) this.resumeMutation();
  };

  private resumeMutation(): void {
    const gs = this.gs;
    if (!this.mutationResumeHint || !gs || gs.awaitingChoice || this.manualPaused || this.modalOpen ||
        this.transitionOverlay || this.isBossPresentationActive() || this.overShown ||
        document.hidden || !this.scene.isPaused('Game')) return;
    this.mutationResumeHint.destroy();
    this.mutationResumeHint = null;
    this.uiBlocked = false;
    // Both scene clocks receive Phaser's absolute frame time. While Game was paused
    // only UI advanced. Rebase an existing hit window before the first Arcade step.
    const remaining = gs.player.hurtUntil - gs.time.now;
    if (remaining > 0) gs.player.hurtUntil = this.time.now + remaining;
    // Synchronous so the keyboard plugin can receive this same keydown.
    this.game.scene.resume('Game');
    this.flushContextHint();
  }

  private hideModal(): void {
    this.mutationResumeHint?.destroy();
    this.mutationResumeHint = null;
    this.modal?.destroy();
    this.modal = null;
    this.modalViewport = null;
    this.modalOpen = false;
    this.uiBlocked = false;
    this.flushPendingBossReveal();
  }

  private flushPendingBossReveal(): void {
    if (this.modalOpen || this.transitionOverlay || !this.pendingBossReveal) return;
    const pending = this.pendingBossReveal;
    this.pendingBossReveal = null;
    this.discardContextHint();
    this.showBossReveal(pending.name, pending.textureKey, pending.accent, pending.videoId);
  }

  private showGameOver(res: RunResult): void {
    this.onboardingContainer?.setVisible(false);
    this.pendingContextHints = [];
    this.contextHintTimer?.remove(false);
    this.contextHintTimer = null;
    this.contextHintContainer?.setVisible(false);
    this.uiBlocked = true;
    const dailyIntent = readDailyIntent(this.registry);
    const dailyTicket = (this.registry.get('dailyTicket') as DailyRunTicket | null | undefined) ?? null;
    const dailyBranch = resolveDailyResultBranch({
      resumed: res.resumed,
      dailyIntent,
      ticket: dailyTicket,
      runSeed: res.runSeed,
      now: Date.now(),
    });
    const duelChallenge = this.registry.get('duelChallenge') as DuelChallengeSnapshot | null | undefined;
    const runGrant =
      (this.registry.get('runTokenGrant') as RunTokenGrant | null | undefined) ?? null;
    if (dailyBranch === 'daily' && dailyTicket) {
      this.preVideoDailyScore = submitDailyRunScoreDetailed(res, PlatformBridge, dailyTicket);
    } else if (dailyBranch === 'inactive' && duelChallenge) {
      this.preVideoDuelAttempt = submitDuelAttempt(duelChallenge.challengeId, res, PlatformBridge);
    } else if (dailyBranch === 'inactive' && !duelChallenge) {
      this.preVideoScore = submitRunScore(res, PlatformBridge, runGrant);
    }
    const id: VideoInterstitialId = res.win ? 'victory' : 'defeat';
    let rendered = false;
    const renderOnce = () => {
      if (rendered) return;
      rendered = true;
      this.renderGameOver(res);
    };
    const playing = VideoInterstitial.play(id, {
      onComplete: renderOnce,
      onFail: renderOnce,
      maxDurationMs: res.win ? 8500 : 3200,
      ariaLabel: res.win ? 'Пропустить победный ролик' : 'Пропустить ролик поражения',
    });
    if (!playing) renderOnce();
  }

  private renderDailySubmitStatus(
    status: DailySubmitStatus,
    scoreStatus: Phaser.GameObjects.Text,
    rank: number | null
  ): void {
    switch (status) {
      case 'ok':
        scoreStatus
          .setText(rank ? RESULT_COPY.dailyRank(rank) : RESULT_COPY.dailyStatus.ok)
          .setColor('#8fe8ff');
        break;
      case 'rejected':
        scoreStatus.setText(RESULT_COPY.dailyStatus.rejected).setColor('#ff9b66');
        break;
      case 'closed':
        scoreStatus.setText(RESULT_COPY.dailyStatus.closed).setColor('#ff9b66');
        break;
      case 'expired':
        scoreStatus.setText(RESULT_COPY.dailyStatus.expired).setColor('#ff9b66');
        break;
      case 'denied':
        scoreStatus.setText(RESULT_COPY.dailyStatus.denied).setColor('#ff9b66');
        break;
      case 'http':
        scoreStatus.setText(RESULT_COPY.dailyStatus.http).setColor('#8f9ab7');
        break;
      case 'network':
        scoreStatus.setText(RESULT_COPY.dailyStatus.network).setColor('#8f9ab7');
        break;
      case 'unavailable':
        scoreStatus.setText(RESULT_COPY.dailyStatus.unavailable).setColor('#8f9ab7');
        break;
    }
  }

  private renderGameOver(res: RunResult): void {
    this.uiBlocked = true;
    const duelChallenge = this.registry.get('duelChallenge') as DuelChallengeSnapshot | null | undefined;
    const dailyIntent = readDailyIntent(this.registry);
    const dailyTicket =
      (this.registry.get('dailyTicket') as DailyRunTicket | null | undefined) ?? null;
    const dailyBranch = resolveDailyResultBranch({
      resumed: res.resumed,
      dailyIntent,
      ticket: dailyTicket,
      runSeed: res.runSeed,
      now: Date.now(),
    });
    const standardFresh = res.difficultyId === 'standard' && !res.resumed;
    // A daily-launched run must never render global-ranking semantics.
    const ranked = standardFresh && !duelChallenge && dailyIntent === null;
    const duelCreatable = standardFresh && res.win;
    const W = this.scale.width;
    const H = this.scale.height;
    const compact = H < 650;
    const c = this.add.container(0, 0).setName('ofeliya-result').setDepth(110);
    this.resultOverlay = c;
    // The result owns the screen: the gameplay HUD (HP, RNA, timer, pause) is
    // hidden so nothing competes with the run summary.
    this.setHudHidden(true);
    this.resultViewport = { width: W, height: H };

    c.add(
      this.add
        .rectangle(W / 2, H / 2, W, H, VISUAL.ink, 0.95)
        .setName('ofeliya-result-scrim')
        .setInteractive()
    );
    if (res.win && this.textures.exists('cinematic-victory')) {
      c.add(
        this.add
          .image(W / 2, H * 0.25, 'cinematic-victory')
          .setDisplaySize(Math.min(W * 0.96, 440), Math.min(H * 0.3, 230))
          .setAlpha(0.3)
      );
    }

    const titleY = compact ? H * 0.1 : H * 0.13;
    const summarySurface = createSpecimenSurface(this, W / 2, titleY + (compact ? 74 : 96), W - 28, compact ? 168 : 206, {
      accent: res.win ? VISUAL.host : VISUAL.player, alpha: 0.72,
    });
    c.add(summarySurface);
    const resultBrand = this.add.text(W / 2, titleY - (compact ? 25 : 30), RESULT_COPY.header, {
      fontFamily: FONT, fontSize: '10px', letterSpacing: 2, color: VISUAL_TEXT.muted,
    }).setOrigin(0.5).setResolution(2);
    c.add(resultBrand);
    const resultTitle = this.add
        .text(W / 2, titleY, res.win ? RESULT_COPY.victory : RESULT_COPY.defeat, {
          fontFamily: FONT,
          fontSize: res.win ? (compact ? '22px' : '27px') : compact ? '27px' : '32px',
          fontStyle: 'bold',
          color: VISUAL_TEXT.ivory,
          align: 'center',
          wordWrap: { width: W - 40 },
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-result-title')
        .setShadow(0, 2, '#080f14', 2, true, true);
    c.add(resultTitle);
    resultBrand.setY(resultTitle.getBounds().top - 6 - resultBrand.height / 2);
    let timeY = Math.max(
      titleY + (compact ? 42 : 54),
      resultTitle.getBounds().bottom + (compact ? 24 : 28),
    );

    c.add(
      this.add
        .text(W / 2, timeY, fmtTime(res.timeMs), {
          fontFamily: FONT,
          fontSize: compact ? '38px' : '46px',
          fontStyle: 'bold',
          color: '#e8f4ff',
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-result-time')
    );

    const timeText = c.getByName('ofeliya-result-time') as Phaser.GameObjects.Text;
    timeY += Math.max(0, resultTitle.getBounds().bottom + 8 - timeText.getBounds().top);
    timeText.setY(timeY);
    let statY = timeY + (compact ? 37 : 46);
    c.add(
      this.add
        .text(
          W / 2,
          statY,
          `Уничтожено: ${fmtInt(res.kills)} · Заражено клеток: ${fmtInt(res.hostCellsInfected)}\nУровень мутации: ${res.highestLevel} · Комбо ×${fmtInt(res.comboBest)}`,
          {
            fontFamily: FONT,
            fontSize: compact ? '11px' : '13px',
            color: VISUAL_TEXT.muted,
            align: 'center',
            wordWrap: { width: W - 40 },
            lineSpacing: 2,
          }
        )
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-result-stats')
    );

    const statsText = c.getByName('ofeliya-result-stats') as Phaser.GameObjects.Text;
    statY += Math.max(0, timeText.getBounds().bottom + 8 - statsText.getBounds().top);
    statsText.setY(statY);
    const reportStart = c.list.length;
    let detailY = statY + 35;
    // A critical or legendary mutation that did not happen renders nothing: an
    // empty "КРИТ. МУТАЦИИ: нет" line is noise, not information.
    if (res.evolutions.length > 0) {
      c.add(
        this.add
          .text(W / 2, detailY, `◆ ${RESULT_COPY.critical}: ${res.evolutions.map((id) => EVOLUTION_NAMES[id]).join(' · ')}`, {
            fontFamily: FONT,
            fontSize: compact ? '10px' : '11px',
            fontStyle: 'bold',
            color: '#ffe066',
            align: 'center',
            wordWrap: { width: W - 42 },
          })
          .setOrigin(0.5)
          .setResolution(2)
      );
      detailY += compact ? 24 : 28;
    }

    if (res.legendaryIds.length > 0) {
      c.add(
        this.add
          .text(W / 2, detailY, `◆ ${MUTATION_CARD_HEADERS.legendary}: ${res.legendaryIds.map((id) => getLegendaryDefinition(id).title).join(' · ')}`, {
            fontFamily: FONT,
            fontSize: compact ? '9px' : '10px',
            fontStyle: 'bold',
            color: '#ffe066',
            align: 'center',
            wordWrap: { width: W - 42 },
          })
          .setOrigin(0.5)
          .setResolution(2)
      );
      detailY += compact ? 23 : 27;
    }
    // The archetype is a deterministic classification of the build that actually
    // emerged, so it can be named. The tags are only meaningful for a focused
    // build; a hybrid build has no single set of signals.
    const runIdentity = assessRunIdentity(res);
    const picks = formatStagePicks(res);
    const identityTags =
      runIdentity.focused && runIdentity.signals.length > 0
        ? ` (${runIdentity.signals.join(' · ')})`
        : '';
    c.add(
      this.add
        .text(
          W / 2,
          detailY,
          [`Твой стиль: ${runIdentity.label}${identityTags}`, picks].filter(Boolean).join('\n'),
          {
            fontFamily: FONT,
            fontSize: compact ? '9px' : '10px',
            fontStyle: runIdentity.focused ? 'bold' : 'normal',
            color: runIdentity.focused ? '#b8f3ff' : '#8f9ab7',
            align: 'center',
            wordWrap: { width: W - 42 },
          }
        )
        .setOrigin(0.5)
        .setResolution(2)
    );

    detailY += compact ? 22 : 25;
    c.add(
      this.add
        .text(
          W / 2,
          detailY,
          resultModeChip({
            resumed: res.resumed,
            daily: dailyIntent !== null,
            duel: duelChallenge !== null,
            difficultyId: res.difficultyId,
            platform: PlatformBridge.kind,
            ranked,
          }),
          {
            fontFamily: FONT,
            fontSize: compact ? '9px' : '10px',
            fontStyle: 'bold',
            color: ranked ? '#8fe8ff' : '#ffe066',
          }
        )
        .setOrigin(0.5)
        .setResolution(2)
    );

    detailY += compact ? 20 : 23;
    const scoreStatus = this.add
      .text(W / 2, detailY, duelChallenge ? RESULT_COPY.duelSubmitting : RESULT_COPY.submitting, {
        fontFamily: FONT,
        fontSize: compact ? '9px' : '10px',
        fontStyle: 'bold',
        color: '#8f9ab7',
        align: 'center',
      })
      .setOrigin(0.5)
      .setResolution(2);
    c.add(scoreStatus);

    if (dailyBranch === 'resumed') {
      scoreStatus.setText(RESULT_COPY.resumed).setColor('#ffe066');
    } else if (dailyBranch === 'daily' && dailyTicket) {
      // Keep Daily identity through the interstitial so the result screen renders the
      // correct branch, then settle the intent before awaiting network synchronization.
      // ScoreClient's outbox owns retry after this point.
      clearDailyIntent(this.registry);
      const submission = this.preVideoDailyScore ?? submitDailyRunScoreDetailed(res, PlatformBridge, dailyTicket);
      this.preVideoDailyScore = null;
      void submission.then(
        ({ response, status }) => {
          if (!scoreStatus.active) return;
          this.renderDailySubmitStatus(status, scoreStatus, response?.rank ?? null);
        }
      );

      // The run factually happened on the ticket's launch day; record it into the
      // local streak history regardless of the network submission outcome below
      // (ScoreClient's outbox owns retry). blocked/resumed/inactive never reach here.
      recordDailyResult({
        date: dailyTicket.dateKey,
        timeMs: res.timeMs,
        kills: res.kills,
        level: res.highestLevel,
        win: res.win,
        savedAt: Date.now(),
      });
    } else if (dailyBranch === 'blocked') {
      // Fail-closed: a daily intent with a missing/mismatched/expired ticket submits NOTHING.
      clearDailyIntent(this.registry);
      scoreStatus
        .setText(RESULT_COPY.dailyBlocked)
        .setColor('#ff9b66');
    } else if (duelChallenge) {
      const submission = this.preVideoDuelAttempt ?? submitDuelAttempt(duelChallenge.challengeId, res, PlatformBridge);
      this.preVideoDuelAttempt = null;
      void submission.then((attempt) => {
        if (!scoreStatus.active) return;
        if (!attempt) {
          scoreStatus.setText(RESULT_COPY.duelUnconfirmed).setColor('#ff9b66');
          return;
        }
        if (attempt.beaten) {
          scoreStatus
            .setText(
              `ДУЭЛЬ ВЫИГРАНА · ${fmtTime(res.timeMs)} < ${fmtTime(attempt.targetTimeMs)} · попытка ${attempt.attemptCount}`
            )
            .setColor('#7fffa1');
        } else {
          const verdict = res.win
            ? `НУЖНО БЫСТРЕЕ ${fmtTime(attempt.targetTimeMs)}`
            : 'ПОПЫТКА НЕ ЗАВЕРШЕНА';
          scoreStatus
            .setText(`ДУЭЛЬ · ${verdict} · попытка ${attempt.attemptCount}`)
            .setColor('#ffe066');
        }
      });
    } else {
      const runGrant =
        (this.registry.get('runTokenGrant') as RunTokenGrant | null | undefined) ?? null;
      const submission = this.preVideoScore ?? submitRunScore(res, PlatformBridge, runGrant);
      this.preVideoScore = null;
      void submission.then((score) => {
        if (!scoreStatus.active) return;
        if (!score) {
          scoreStatus.setVisible(false);
          return;
        }
        if (score.ranked) {
          scoreStatus
            .setText(score.rank ? `РЕЙТИНГ · МЕСТО #${score.rank}` : 'РЕЙТИНГ · РЕЗУЛЬТАТ СОХРАНЁН')
            .setColor('#8fe8ff');
        } else if (PlatformBridge.kind === 'browser') {
          scoreStatus.setText('ТЕСТОВЫЙ РЕЗУЛЬТАТ').setColor('#8f9ab7');
        } else {
          scoreStatus.setText('РЕЗУЛЬТАТ СОХРАНЁН').setColor('#ffe066');
        }
      });
    }

    const rec: string[] = [];
    if (res.records.timeRecord && res.timeMs > 0) rec.push(res.win ? 'время' : 'время');
    if (res.records.killsRecord) rec.push('враги');
    if (res.records.levelRecord) rec.push('уровень');
    if (rec.length > 0) {
      detailY += compact ? 24 : 28;
      c.add(
        this.add
          .text(W / 2, detailY, META_COPY.newRecords(rec), {
            fontFamily: FONT,
            fontSize: compact ? '10px' : '11px',
            fontStyle: 'bold',
            color: '#73eaff',
          })
          .setOrigin(0.5)
          .setResolution(2)
      );
    }

    if (res.newAchievements.length > 0) {
      detailY += compact ? 24 : 29;
      // The records the run opened are named once, and the plate is a way into
      // the codex: the player never has to guess where a new record went.
      const codexPlate = this.add
        .text(W / 2, detailY, `${META_COPY.codexEntries(res.newAchievements.length)} ›`, {
          fontFamily: FONT,
          fontSize: compact ? '9px' : '10px',
          fontStyle: 'bold',
          color: '#ffe066',
          align: 'center',
          wordWrap: { width: W - 42 },
        })
        .setOrigin(0.5)
        .setResolution(2)
        .setName('ofeliya-result-codex-entries');
      // ResultReport owns both the scroll surface and its clipped link.
      codexPlate.on('open-codex', () => {
        this.registry.set('openCodexOnMenu', true);
        this.gs?.scene.stop();
        this.scene.start('Menu');
      });
      c.add(codexPlate);
    }

    const challengeTarget = this.registry.get('challengeTarget') as ChallengePayload | null | undefined;
    if (challengeTarget) {
      detailY += compact ? 24 : 29;
      const target =
        challengeTarget.objective === 'boss1-clear'
          ? `ИММУННЫЙ ПРАЙМ быстрее ${fmtTime(challengeTarget.timeMs)}`
          : challengeTarget.objective === 'campaign-clear'
            ? `кампания быстрее ${fmtTime(challengeTarget.timeMs)}`
            : `дольше ${fmtTime(challengeTarget.timeMs)}`;
      const beaten = ranked && isChallengeBeaten(challengeTarget, res);
      const label = ranked
        ? `ВЫЗОВ ${beaten ? 'ВЫПОЛНЕН' : 'НЕ ВЫПОЛНЕН'} · цель: ${target}`
        : 'ВЫЗОВ НЕ ЗАСЧИТАН · требуется СТАНДАРТ';
      c.add(
        this.add
          .text(W / 2, detailY, label, {
            fontFamily: FONT,
            fontSize: compact ? '10px' : '11px',
            fontStyle: 'bold',
            color: ranked ? (beaten ? '#7fffa1' : '#ff9b66') : '#ffe066',
            align: 'center',
            wordWrap: { width: W - 42 },
          })
          .setOrigin(0.5)
          .setResolution(2)
      );
    }

    if (duelChallenge) {
      detailY += compact ? 24 : 29;
      const localBeat = isDuelBeaten(duelChallenge.targetTimeMs, res.win, res.timeMs);
      const label = res.win
        ? localBeat
          ? `ДУЭЛЬ · ЦЕЛЬ ДОСТИГНУТА · ${fmtTime(duelChallenge.targetTimeMs)}`
          : `ДУЭЛЬ · ЦЕЛЬ ${fmtTime(duelChallenge.targetTimeMs)}`
        : `ДУЭЛЬ · ЦЕЛЬ ${fmtTime(duelChallenge.targetTimeMs)} · ЗАВЕРШИ КАМПАНИЮ`;
      c.add(
        this.add
          .text(W / 2, detailY, label, {
            fontFamily: FONT,
            fontSize: compact ? '10px' : '11px',
            fontStyle: 'bold',
            color: localBeat ? '#7fffa1' : '#ffe066',
            align: 'center',
            wordWrap: { width: W - 42 },
          })
          .setOrigin(0.5)
          .setResolution(2)
      );
    }

    const gap = compact ? 50 : 56;
    const desiredY = H * (compact ? 0.71 : 0.73);
    const maxFirstY = H - 24 - gap * 2;
    let y = Math.min(desiredY, maxFirstY);
    const statsBottom = (c.getByName('ofeliya-result-stats') as Phaser.GameObjects.Text).getBounds().bottom;
    const summaryTop = resultTitle.getBounds().top - 10;
    summarySurface.setPosition(W / 2, (summaryTop + statsBottom + 14) / 2);
    drawSpecimenSurface(summarySurface, W - 28, statsBottom + 14 - summaryTop, {accent: res.win ? VISUAL.host : VISUAL.player, alpha:0.72});
    const reportTop = Math.max(statY + 36, statsBottom + 24);
    const reportRows = c.list.slice(reportStart).filter((child): child is Phaser.GameObjects.Text => child instanceof Phaser.GameObjects.Text);
    createResultReport(this, c, reportRows, W / 2, reportTop, W - 32, Math.max(50, y - 55 - reportTop), scoreStatus);
    this.button(c, RESULT_COPY.newRun, W / 2, y, true, () => {
      const gameScene = this.gs;
      if (!gameScene) return;
      void trackProductEvent('replay', PlatformBridge, {
        runSeed: res.runSeed,
        priorResult: res.win ? 'win' : 'death',
        timeMs: Math.round(res.timeMs),
      });
      // Result Game is paused. Treat shutdown as a barrier: only start the fresh run after Phaser
      // has fully completed the old Game teardown. UI stays alive until that point, so the
      // SceneManager always has an active owner for the queued transition.
      gameScene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
        this.registry.set('runResult', null);
        if (duelChallenge) {
          this.registry.set('duelChallenge', duelChallenge);
          this.registry.set('runSeedOverride', duelChallenge.runSeed);
          this.registry.set('difficultyId', 'standard');
          this.registry.set('controlMode', duelChallenge.controlMode);
          void trackDuelEvent(duelChallenge.challengeId, 'rematch', PlatformBridge);
        }
        this.scene.launch('Game');
        this.scene.restart();
      });
      this.scene.stop('Game');
    }, 'ofeliya-result-retry');
    y += gap;
    const legacyChallengeCreatable = ranked && !res.win;
    const shareButtonLabel = challengeTarget || legacyChallengeCreatable
      ? RESULT_COPY.challenge
      : duelCreatable
        ? RESULT_COPY.duel
        : RESULT_COPY.share;
    const challengeCaption =
      challengeTarget || legacyChallengeCreatable
        ? `Побить результат ${fmtTime(res.timeMs)} · ${fmtInt(res.kills)} кл.`
        : undefined;
    // Prepare only on the result screen. File sharing remains optional and must be invoked in a user gesture.
    const preparedShare = new PreparedShare();
    let shareDisposed = false;
    let fileShareBusy = false;
    const cleanupPreparedShare = (): void => {
      if (shareDisposed) return;
      shareDisposed = true;
      preparedShare.dispose();
      this.events.off(Phaser.Scenes.Events.SHUTDOWN, cleanupPreparedShare);
    };
    c.once(Phaser.GameObjects.Events.DESTROY, cleanupPreparedShare);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, cleanupPreparedShare);
    if (PlatformBridge.kind === 'browser' && (!duelCreatable || challengeTarget || legacyChallengeCreatable)) {
      void preparedShare.prepare(import('../ui/runShareCard').then(({ renderRunShareCard }) => renderRunShareCard({
        run: res, platform: PlatformBridge.kind, name: PlatformBridge.getDisplayName(),
        mutations: res.legendaryIds.map(id => getLegendaryDefinition(id).title),
      }))).catch(() => { /* PNG preparation must never block the existing text share action. */ });
    }
    const sharePreparedResult = async (text: string, link?: string): Promise<boolean | null> => {
      if (shareDisposed || fileShareBusy) return null;
      fileShareBusy = true;
      try {
        const file = preparedShare.file;
        if (PlatformBridge.kind === 'browser' && file && PlatformBridge.shareResultFile) {
          const status = await PlatformBridge.shareResultFile(file, link ? text + '\n' + link : text);
          if (shareDisposed || status === 'cancelled') return null;
          if (status === 'shared') return true;
        }
        return shareDisposed ? null : await PlatformBridge.shareResult(text, link);
      } finally {
        fileShareBusy = false;
      }
    };
    this.button(c, shareButtonLabel, W / 2, y, false, () => {
      const mins = fmtTime(res.timeMs);
      // The share text leaves the game: it names the product, states the outcome
      // and never carries the strain code, the build profile, a ranking
      // disclaimer or a same-seed promise.
      const legendaryName =
        res.legendaryIds.length > 0 ? getLegendaryDefinition(res.legendaryIds[0]).title : null;
      const dailySuffix = dailyIntent ? buildDailyShareSuffix({ timeMs: res.timeMs }) : '';
      let shareText = buildShareText({
        win: res.win,
        time: mins,
        kills: res.kills,
        infected: res.hostCellsInfected,
        firstRun: SaveSystem.get().runs <= 1,
        legendaryName: res.win ? legendaryName : null,
        suffix: dailySuffix,
      });
      shareText += shareModeSuffix(res.difficultyId);

      if (challengeTarget || legacyChallengeCreatable) {
        const payload = ranked ? encodeChallengePayload(createChallengePayload(res)) : null;
        const link = payload ? PlatformBridge.buildStartLink(payload) : null;
        const legacyText = buildShareText({
          win: res.win,
          time: mins,
          kills: res.kills,
          infected: res.hostCellsInfected,
          firstRun: SaveSystem.get().runs <= 1,
          legendaryName: res.win ? legendaryName : null,
        });
        void sharePreparedResult(legacyText, link ?? undefined).then((ok) => {
          if (ok === null || shareDisposed) return;
          if (!ok) {
            this.toast(c, 'Здесь нельзя поделиться результатом');
          } else {
            void trackProductEvent('share', PlatformBridge, { kind: 'challenge', runSeed: res.runSeed, daily: Boolean(dailyIntent) });
          }
          if (ok && !link && PlatformBridge.kind === 'max') {
            this.toast(c, 'Ссылка на вызов недоступна');
          }
        });
        return;
      }

      if (!duelCreatable) {
        void sharePreparedResult(shareText).then((ok) => {
          if (ok === null || shareDisposed) return;
          if (!ok) this.toast(c, 'Здесь нельзя поделиться результатом');
          else void trackProductEvent('share', PlatformBridge, { kind: dailyIntent ? 'daily-result' : 'result', runSeed: res.runSeed, daily: Boolean(dailyIntent) });
        });
        return;
      }

      this.toast(c, 'Создаём дуэль…');
      void createFixedSeedDuel(res, PlatformBridge).then((created) => {
        if (!created) {
          this.toast(c, 'Дуэль недоступна. Открой игру в MAX или Telegram.');
          return;
        }
        const payload = encodeDuelStartPayload(created.challengeId);
        const link = payload ? PlatformBridge.buildStartLink(payload) : null;
        if (!link) {
          this.toast(c, 'Ссылка на дуэль здесь недоступна');
          return;
        }
        const duelText = buildDuelShareText(fmtTime(created.targetTimeMs));
        void PlatformBridge.shareResult(duelText, link).then((ok) => {
          this.toast(c, ok ? 'ДУЭЛЬ СОЗДАНА · ссылка готова' : 'Здесь нельзя поделиться результатом');
          if (ok) void trackProductEvent('share', PlatformBridge, { kind: 'duel', runSeed: res.runSeed, daily: false });
        });
      });
    }, 'ofeliya-result-share', challengeCaption);
    y += gap;
    this.button(c, RESULT_COPY.menu, W / 2, y, false, () => {
      this.gs?.scene.stop();
      this.scene.start('Menu');
    }, 'ofeliya-result-menu');
  }

  private buildSummary(stacks: Record<string, number>): string {
    return formatBuildSummary(stacks);
  }

  private button(
    c: Phaser.GameObjects.Container,
    label: string,
    x: number,
    y: number,
    primary: boolean,
    cb: () => void,
    layoutName?: string,
    caption?: string
  ): void {
    const w = 230;
    const h = 46;
    // Keep one named visual/input target so the responsive layout moves it atomically.
    const bg = this.add
      .rectangle(x, y, w, h, primary ? VISUAL.host : VISUAL.panel, primary ? BUTTON.primaryFill : BUTTON.secondaryFill)
      .setStrokeStyle(BUTTON.strokeWidth, primary ? VISUAL.host : VISUAL.line, BUTTON.strokeAlpha);
    if (layoutName) bg.setName(layoutName + '-bg');
    // A captioned button keeps its label above the caption, both inside the
    // touch target: the caption states what the action is about.
    const t = this.add
      .text(x, caption ? y - 9 : y, label, {
        fontFamily: FONT,
        fontSize: '16px',
        fontStyle: 'bold',
        color: primary ? '#080f14' : VISUAL_TEXT.ivory,
      })
      .setOrigin(0.5)
      .setResolution(2);
    if (layoutName) t.setName(layoutName + '-label');
    if (t.width > w - 20) t.setFontSize(14);
    if (t.width > w - 20) t.setFontSize(13);
    let captionText: Phaser.GameObjects.Text | null = null;
    if (caption) {
      captionText = this.add
        .text(x, y + 9, caption, {
          fontFamily: FONT,
          fontSize: '10px',
          fontStyle: 'bold',
          color: primary ? '#080f14' : VISUAL_TEXT.muted,
        })
        .setOrigin(0.5)
        .setResolution(2);
      if (layoutName) captionText.setName(layoutName + '-caption');
    }
    let armedPointer: number | null = null;
    bg.setInteractive({ useHandCursor: true });
    bg.on('pointerdown', (pointer: Phaser.Input.Pointer) => { armedPointer = pointer.id; });
    bg.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (armedPointer !== pointer.id) return;
      armedPointer = null;
      cb();
    });
    bg.on('pointerover', () => bg.setFillStyle(primary ? VISUAL.ivory : VISUAL.panelRaised, 1));
    bg.on('pointerout', () => {
      armedPointer = null;
      bg.setFillStyle(primary ? VISUAL.host : VISUAL.panel, primary ? BUTTON.primaryFill : BUTTON.secondaryFill);
    });
    c.add([bg, t]);
    // The caption is drawn above the plate: it is part of the button.
    if (captionText) c.add(captionText);
  }

  private toast(c: Phaser.GameObjects.Container, msg: string): void {
    const W = this.scale.width;
    const H = this.scale.height;
    const t = this.add
      .text(W / 2, H * 0.9, msg, {
        fontFamily: FONT,
        fontSize: '13px',
        color: '#aab4d4',
        backgroundColor: '#141a2e',
        padding: { x: 10, y: 6 },
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setAlpha(0);
    c.add(t);
    this.tweens.add({
      targets: t,
      alpha: 1,
      duration: 150,
      yoyo: true,
      hold: 1200,
      onComplete: () => t.destroy(),
    });
  }
}
