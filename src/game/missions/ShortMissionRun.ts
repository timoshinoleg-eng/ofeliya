import type Phaser from 'phaser';
import { Sfx } from '../../systems/Sfx';
import { UI_FONT } from '../config';
import { Enemy, type EnemyDamageSource } from '../Enemy';
import { echoIntersectsPocket, type DangerEcho } from '../DangerEcho';
import { generateRunSeed } from '../RunRng';
import { UPGRADES } from '../UpgradeSystem';
import type { GameScene } from '../../scenes/GameScene';
import type { HostCellLysisEvent, HostCellSystem } from '../../systems/HostCellSystem';
import { exitPoint, shieldSites, SHORT_MISSIONS, ShortMission, type ShortMissionId } from './ShortMission';
import { ShortMissionStore, type MissionWrite } from './ShortMissionStore';

// Build-time opt-in. No production URL parameter or persisted flag can turn this on.
export const MISSIONS_PREVIEW = import.meta.env.VITE_SHORT_MISSIONS === '1';
export const MISSION_START = 'shortMissionStart';
export const MISSION_MENU = 'openShortMissions';
export const START_CHOICES = UPGRADES.filter(item => ['dmg', 'speed', 'hp'].includes(item.id));

export interface MissionStart {
  id: ShortMissionId;
  upgrade: string;
}

export function takeMissionStart(registry: Phaser.Data.DataManager): ShortMissionRun | null {
  if (!MISSIONS_PREVIEW) return null;
  const request = registry.get(MISSION_START) as MissionStart | undefined;
  registry.remove(MISSION_START);
  if (!request || !SHORT_MISSIONS.some(m => m.id === request.id) ||
      !START_CHOICES.some(item => item.id === request.upgrade)) return null;
  return new ShortMissionRun(request);
}

// Only this marked opponent has a shield. Ordinary enemies and bosses are unmodified.
class ShieldTarget extends Enemy {
  broken = false;
  defeated = false;

  override takeDamage(amount: number, kx = 0, ky = 0, source: EnemyDamageSource = 'standard'): number {
    // Damage alone cannot identify *which* host ruptured. The marked
    // cell consumes its burst at the end of the active frame instead.
    if (!this.active || !this.broken) return 0;
    const damage = super.takeDamage(amount, kx, ky, source);
    if (this.hp <= 0) this.defeated = true;
    return damage;
  }
}

const EXIT_RADIUS = 36;
const TARGET_HP = 85; // Provisional, not a campaign enemy stat.

const AIM_HINT = 'Автоогонь: цель — ближайший враг';
const AIM_DELAY_MS = 6000;

export class ShortMissionRun {
  readonly controller: ShortMission;
  private readonly runId = generateRunSeed();
  private target?: ShieldTarget;
  private exit?: { x: number; y: number };
  private marker?: Phaser.GameObjects.Graphics;
  private stopFollowing?: () => void;
  private readonly warnings: DangerEcho[] = [];
  private labels: Phaser.GameObjects.Text[] = [];
  private sites: { x: number; y: number; bit: 1 | 2; id: number }[] = [];
  private pendingSite?: 1 | 2;
  private hosts?: HostCellSystem;
  private enemies?: Phaser.Physics.Arcade.Group;
  private burstCell?: { x: number; y: number; id: number; radius: number };
  private pendingBurst?: 'hit' | 'miss';
  private inside = false;
  private message = '';
  private messageUntil = 0;
  // Cosmetic and attempt-local. Never part of the objective, store or save.
  private exitHp?: number;
  private missedMastery = false;
  private lastTargetHp = TARGET_HP;
  private aimHintAt = 0;
  private aimHintShown = false;
  rnaGained = 0;
  waiting = true;
  write: MissionWrite | null = null;

  constructor(readonly request: MissionStart) {
    this.controller = new ShortMission(request.id);
  }

  get state() { return this.controller.state; }

  get masteryEarned(): boolean {
    if (this.state.status === 'playing' || this.missedMastery) return false;
    // A first-try break counts even if the following fight was lost.
    if (this.request.id === 'shield') return this.state.shieldBroken;
    return this.request.id === 'rna' && !!this.exit && this.state.status === 'won';
  }

  get notice(): string {
    return this.state.status === 'playing' && this.state.elapsedMs < this.messageUntil ? this.message : '';
  }

  private notify(text: string): void {
    this.message = text;
    this.messageUntil = this.state.elapsedMs + 4000;
  }

  get insideBurstCell(): boolean {
    return !!this.burstCell && this.inside;
  }

  get inLysisWindow(): boolean {
    const cell = this.burstCell, target = this.target;
    return !!cell && !!target?.active && !target.broken &&
      Math.hypot(target.x - cell.x, target.y - cell.y) <= cell.radius;
  }

  private applyStarter(scene: GameScene): void {
    START_CHOICES.find(item => item.id === this.request.upgrade)!.apply(scene.runState);
  }

  begin(scene: GameScene, enemies: Phaser.Physics.Arcade.Group, hosts: HostCellSystem): void {
    this.applyStarter(scene);
    if (this.request.id === 'shield') {
      this.hosts = hosts;
      this.sites = shieldSites(scene.player, scene.runSeed).map((point, i) => ({
        ...point, bit: i === 0 ? 1 : 2, id: hosts.reserveObjectiveCell(point),
      }));
    }
    if (this.request.id !== 'survive') {
      this.enemies = enemies;
      this.marker = scene.add.graphics().setDepth(19);
      for (let i = 0; i < (this.request.id === 'shield' ? 2 : 1); i++) {
        this.labels.push(scene.add.text(0, 0, '', {
          fontFamily: UI_FONT, fontStyle: 'bold', fontSize: '13px',
          color: '#eef9db', backgroundColor: '#071621', padding: { x: 6, y: 3 },
        }).setResolution(2).setOrigin(0.5).setDepth(20).setVisible(false));
      }
      // Arcade syncs the player at POST_UPDATE. Phaser then updates the camera
      // before culling. Lay out the markers there using both final positions.
      const camera = scene.cameras.main;
      const paint = () => this.paintMarkers(scene);
      camera.on('followupdate', paint);
      this.stopFollowing = () => camera.off('followupdate', paint);
      this.drawMarker(scene);
    }
    this.awaitGesture(scene);
  }

  onHostLysis(event: HostCellLysisEvent): void {
    if (!this.hosts || this.waiting || this.state.status !== 'playing' || !(event.damage > 0)) return;
    const site = this.sites.find(entry => entry.id === event.interactionId);
    if (site && !(this.state.activatedMask & site.bit)) this.pendingSite = site.bit;

    // Sample at the actual rupture, not at entry, collision, or the next draw.
    // A duplicate signal for the same cell cannot turn a miss into a hit.
    if (!this.pendingBurst && this.burstCell?.id === event.interactionId && this.target) {
      const distance = Math.hypot(this.target.x - event.x, this.target.y - event.y);
      this.pendingBurst = this.inLysisWindow && distance <= event.radius ? 'hit' : 'miss';
    }
  }

  private markBurstCell(scene: GameScene): void {
    if (!this.hosts || !this.target) return;
    const { x, y } = scene.player;
    const angle = Math.atan2(y - this.target.y, x - this.target.x);
    const point = { x: x + 330 * Math.cos(angle), y: y + 330 * Math.sin(angle) };
    // Both the last preparation and a missed burst just vacated a pool
    // slot. Reserve it after the host update loop, never inside that loop.
    this.burstCell = {
      ...point, id: this.hosts.reserveObjectiveCell(point),
      radius: scene.runState.hostLysisRadius,
    };
  }

  private spawnPursuer(scene: GameScene): void {
    if (!this.hosts || !this.enemies || this.target) return;
    const { x, y } = scene.player;
    const target = new ShieldTarget(scene, x, y - 115);
    this.enemies.add(target);
    target.activate(scene, 'swarm', x, y - 115, {
      elite: false, hpScale: 1, dmgScale: 1, speedScale: 0.75, textureKey: 'immune-macrophage',
    });
    target.hp = target.maxHp = TARGET_HP;
    this.target = target;
    this.markBurstCell(scene);
    this.notify('Взрыв усилен · 1 заряд');
  }

  // Read-only feedback, driven by active mission time. A pressed right
  // stick follows GameScene.preferredEnemy's directional selection instead.
  private observeTarget(scene: GameScene, target: ShieldTarget): void {
    if (this.aimHintShown && !this.notice) return;
    const stick = scene.registry.get('aimJoy') as { x: number; y: number } | undefined;
    const manual = stick && Math.hypot(stick.x, stick.y) >= 0.18;
    const now = this.state.elapsedMs;
    if (manual || target.hp < this.lastTargetHp) {
      this.aimHintAt = now + AIM_DELAY_MS;
      if (this.message === AIM_HINT) this.messageUntil = 0;
    } else if (!this.aimHintShown && now >= this.aimHintAt) {
      this.aimHintShown = true;
      this.notify(AIM_HINT);
    }
    this.lastTargetHp = target.hp;
  }

  release(): void {
    this.stopFollowing?.();
    this.stopFollowing = undefined;
    if (this.target?.broken) {
      this.messageUntil = 0;
      this.marker?.setVisible(false);
      for (const label of this.labels) label.setVisible(false);
    }
    this.hosts?.releaseObjectiveCells();
    this.hosts = undefined;
    this.enemies = undefined;
    this.warnings.length = 0;
    this.burstCell = undefined;
    this.pendingBurst = undefined;
    this.pendingSite = undefined;
  }

  awaitGesture(scene: GameScene): void {
    if (this.state.status !== 'playing') return;
    this.waiting = true;
    scene.physics.world.pause();
  }

  startMoving(scene: GameScene): void {
    if (!this.waiting || !scene.sys.isActive() || document.hidden || this.state.status !== 'playing') return;
    if (this.exit) this.exitHp = scene.runState.stage.hp;
    this.waiting = false;
    scene.physics.world.resume();
  }

  protectedByShield(enemy: Enemy): boolean {
    return enemy === this.target && !this.target.broken;
  }

  advance(scene: GameScene, activeDeltaMs: number): boolean {
    if (this.state.status !== 'playing') return false;
    const hp = scene.runState.stage.hp;
    const active = !this.waiting && Number.isFinite(activeDeltaMs) && activeDeltaMs > 0;
    if (this.exit && Number.isFinite(hp)) {
      // Compare real HP on every active step, including the one reaching the
      // exit. Contact during i-frames and inactive intervals are not damage.
      if (active && this.exitHp !== undefined && hp < this.exitHp) this.missedMastery = true;
      this.exitHp = hp;
    }
    if (!active) return false;
    const { player } = scene;
    const exitReached = !!this.exit &&
      Math.hypot(player.x - this.exit.x, player.y - this.exit.y) <= EXIT_RADIUS;
    const previousRNA = this.state.rna;
    const burst = this.pendingBurst;
    this.pendingBurst = undefined;
    const state = this.controller.advance({
      activeDeltaMs, hp, rnaGained: this.rnaGained, exitReached,
      activatedSite: this.pendingSite,
      markedShieldBroken: burst === 'hit', markedTargetDefeated: this.target?.defeated,
    });
    this.rnaGained = 0;
    this.pendingSite = undefined;
    if (state.status !== 'playing') {
      this.release();
      if (state.status === 'won') this.write = new ShortMissionStore().recordWin(this.runId, state);
      return true;
    }
    const def = this.controller.definition;
    if (def.id === 'rna') {
      const halfway = Math.ceil(def.rnaTarget / 2);
      if (previousRNA < halfway && state.rna >= halfway) {
        this.applyStarter(scene);
        if (state.rna < def.rnaTarget) Sfx.play('levelup');
        this.notify(this.request.upgrade === 'hp' ? 'Прочность и её предел +25' :
          this.request.upgrade === 'speed' ? 'Скорость +8%' : 'Урон снарядов +25%');
      }
      if (state.rna >= def.rnaTarget && !this.exit) {
        const body = player.body as Phaser.Physics.Arcade.Body;
        this.exit = exitPoint(player, body.velocity, scene.runSeed);
        Sfx.play('exit');
        this.exitHp = scene.runState.stage.hp; // after any same-frame HP reinforcement
      }
    }
    if (def.id === 'shield' && state.activatedMask === 3) {
      if (!this.target) this.spawnPursuer(scene);
      else if (burst === 'hit' && state.shieldBroken) {
        this.target.broken = true;
        this.burstCell = undefined;
        this.aimHintAt = state.elapsedMs + AIM_DELAY_MS;
        this.lastTargetHp = this.target.hp;
        this.notify('Щит разрушен');
      } else if (this.target.broken) {
        this.observeTarget(scene, this.target);
      } else if (burst === 'miss') {
        this.missedMastery = true;
        this.markBurstCell(scene);
        this.notify('Мимо! Заряд сохранён');
      }
    }
    this.updateBurstCue(scene);
    return false;
  }

  // The burst flag belongs to the simulation, not the camera callback.
  private updateBurstCue(scene: GameScene): void {
    const cell = this.burstCell;
    if (!cell) return;
    this.inside = Math.hypot(scene.player.x - cell.x, scene.player.y - cell.y) <= scene.runState.infectionRadius;
    if (this.inLysisWindow || this.inside) this.messageUntil = 0;
  }

  drawMarker(scene: GameScene): void {
    this.updateBurstCue(scene);
    this.paintMarkers(scene);
  }

  private paintMarkers(scene: GameScene): void {
    if (!this.marker || this.state.status !== 'playing') return;
    this.marker.clear();
    for (const label of this.labels) label.setVisible(false);
    // One scan for both labels, and none before an exit exists. Enemy scratch
    // references are read only during this paint; no new telegraph allocations.
    this.warnings.length = 0;
    if (this.enemies && (this.exit || this.sites.length)) {
      for (const actor of this.enemies.getChildren() as Enemy[]) {
        if (!actor.active || actor.kind === 'swarm') continue;
        const cue = actor.getDangerEcho(scene.time.now);
        if (cue) this.warnings.push(cue);
      }
    }
    if (this.exit) {
      this.locate(scene, 0, this.exit, 'ВЫХОД', EXIT_RADIUS, 0x86ffaa);
    } else if (!this.target) {
      for (const site of this.sites) {
        if (this.state.activatedMask & site.bit) continue;
        this.locate(scene, site.bit - 1, site, 'КЛЕТКА ' + site.bit, 46, 0x86ffaa);
      }
    } else {
      let caption = 'ЩИТ';
      if (this.target.broken) {
        // A living opponent with fractional health must never read as zero.
        const hp = Math.max(0.1, Math.round(this.target.hp * 10) / 10);
        caption = 'ЦЕЛЬ · ' + String(hp).replace('.', ',') + '/' + this.target.maxHp;
      }
      this.locate(scene, 0, this.target, caption, 25, this.target.broken ? 0xff905c : 0xffdf70);
      if (this.burstCell) {
        const cell = this.burstCell;
        const ready = this.inLysisWindow;
        const reach = scene.runState.infectionRadius;
        this.marker.lineStyle(ready ? 4 : 2, ready ? 0x86ffaa : 0xffdf70, 0.88)
          .strokeCircle(cell.x, cell.y, cell.radius);
        const cue = this.inside ? (ready ? 'СТОЙ' : 'ВЗРЫВ') : (ready ? 'ВОЙДИ' : 'ВЗРЫВ');
        this.locate(scene, 1, cell, cue, reach, 0x86ffaa);
      }
    }
  }

  private obscuresWarning(x: number, y: number, reach: number): boolean {
    for (const cue of this.warnings) {
      if (echoIntersectsPocket(cue, x, y, reach)) return true;
    }
    return false;
  }

  private locate(scene: GameScene, i: number, point: { x: number; y: number },
                 name: string, radius: number, color: number): void {
    const { x, y } = point;
    const { scrollX, scrollY, width, height } = scene.cameras.main;
    const marker = this.marker!;
    marker.lineStyle(3, color, 0.95).strokeCircle(x, y, radius);
    const top = scrollY + 158, bottom = scrollY + height - 38;
    const offscreen = x < scrollX + 62 || x > scrollX + width - 62 || y < scrollY + 152 || y > bottom;
    const arrow = offscreen && !(point === this.burstCell && this.inside);
    const label = this.labels[i].setText(name);
    const half = label.width / 2, tail = arrow ? 18 : 0;
    const labelX = Math.min(scrollX + width - half - tail - 5, Math.max(scrollX + half + 5, x));
    const player = scene.player, other = this.labels[0];

    // Prefer above, then below the ring. At a clipped edge step back inward a row at a time.
    // Two labels at most. The octant belongs to the goal, never the displaced caption.
    let choice: number | undefined;
    for (let row = 0; row < 12; row++) {
      const side = row % 2 ? 1 : -1;
      const anchor = Math.min(bottom, Math.max(top, y + side * (radius + 16)));
      const labelY = anchor + side * (row >> 1) * 26;
      if (labelY < top || labelY > bottom || Math.abs(labelY - y) < radius + 12) continue;
      if (player.x > labelX - half - 30 && player.x < labelX + half + tail + 30 &&
          Math.abs(labelY - player.y) < 42) continue;
      if (i && other.visible && Math.abs(other.x - labelX) < half + other.width / 2 + 22 &&
          Math.abs(other.y - labelY) < 25) continue;
      // Try at most two legal placements. If neither is clear, retain the
      // preferred one instead of pushing the caption out of the playfield.
      const covered = this.obscuresWarning(labelX + tail / 2, labelY, half + tail / 2 + 3);
      if (choice !== undefined || !covered) {
        if (!covered) choice = labelY;
        break;
      }
      choice = labelY;
    }
    if (choice === undefined) return;
    const labelY = choice;
    label.setPosition(labelX, labelY).setVisible(true);
    if (arrow) {
      // Courier (and some WebViews) lack diagonal glyphs. Reuse the cleared marker graphics.
      const angle = Math.round(Math.atan2(y - player.y, x - player.x) * 4 / Math.PI) * Math.PI / 4;
      const u = Math.cos(angle), v = Math.sin(angle), cx = labelX + half + 9;
      const bx = cx - 4 * u, by = labelY - 4 * v;
      marker.fillStyle(0x071621).fillRect(cx - 9, labelY - label.height / 2, 18, label.height);
      marker.fillStyle(0xb3f3cd).fillTriangle(cx + 7 * u, labelY + 7 * v,
        bx - 6 * v, by + 6 * u, bx + 6 * v, by - 6 * u);
    }
  }
}
