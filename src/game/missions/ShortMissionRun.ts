import type Phaser from 'phaser';
import { Enemy, type EnemyDamageSource } from '../Enemy';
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

export class ShortMissionRun {
  readonly controller: ShortMission;
  private readonly runId = generateRunSeed();
  private target?: ShieldTarget;
  private exit?: { x: number; y: number };
  private marker?: Phaser.GameObjects.Graphics;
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
      this.enemies = enemies;
      this.sites = shieldSites(scene.player, scene.runSeed).map((point, i) => ({
        ...point, bit: i === 0 ? 1 : 2, id: hosts.reserveObjectiveCell(point),
      }));
    }
    if (this.request.id !== 'survive') {
      this.marker = scene.add.graphics().setDepth(19);
      for (let i = 0; i < (this.request.id === 'shield' ? 2 : 1); i++) {
        this.labels.push(scene.add.text(0, 0, '', {
          fontSize: '12px', color: '#fff5be', backgroundColor: '#071621', padding: { x: 5, y: 2 },
        }).setResolution(2).setOrigin(0.5).setDepth(20).setVisible(false));
      }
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
    this.notify('Лизис усилен · 1 заряд');
  }

  release(): void {
    this.hosts?.releaseObjectiveCells();
    this.hosts = undefined;
    this.enemies = undefined;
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
        this.notify(this.request.upgrade === 'hp' ? 'Прочность и её предел +25' :
          this.request.upgrade === 'speed' ? 'Скорость +8%' : 'Урон снарядов +25%');
      }
      if (state.rna >= def.rnaTarget && !this.exit) {
        const body = player.body as Phaser.Physics.Arcade.Body;
        this.exit = exitPoint(player, body.velocity, scene.runSeed);
        this.exitHp = scene.runState.stage.hp; // after any same-frame HP reinforcement
      }
    }
    if (def.id === 'shield' && state.activatedMask === 3) {
      if (!this.target) this.spawnPursuer(scene);
      else if (burst === 'hit' && state.shieldBroken) {
        this.target.broken = true;
        this.burstCell = undefined;
        this.notify('Щит разрушен');
      } else if (burst === 'miss') {
        this.missedMastery = true;
        this.markBurstCell(scene);
        this.notify('Мимо! Заряд сохранён');
      }
    }
    this.drawMarker(scene);
    return false;
  }

  drawMarker(scene: GameScene): void {
    if (!this.marker) return;
    this.marker.clear();
    for (const label of this.labels) label.setVisible(false);
    if (this.exit) {
      this.locate(scene, 0, this.exit, 'ВЫХОД', EXIT_RADIUS, 0x86ffaa);
    } else if (!this.target) {
      for (const site of this.sites) {
        if (this.state.activatedMask & site.bit) continue;
        this.locate(scene, site.bit - 1, site, 'КЛЕТКА ' + site.bit, 46, 0x86ffaa);
      }
    } else {
      this.locate(scene, 0, this.target, this.target.broken ? 'ЦЕЛЬ' : 'ЩИТ', 25,
        this.target.broken ? 0xff905c : 0xffdf70);
      if (this.burstCell) {
        const cell = this.burstCell;
        const ready = this.inLysisWindow;
        const reach = scene.runState.infectionRadius;
        this.inside = Math.hypot(scene.player.x - cell.x, scene.player.y - cell.y) <= reach;
        if (ready || this.inside) this.messageUntil = 0;
        this.marker.lineStyle(ready ? 4 : 2, ready ? 0x86ffaa : 0xffdf70, 0.88)
          .strokeCircle(cell.x, cell.y, cell.radius);
        const cue = this.inside ? (ready ? 'СТОЙТЕ' : 'ВЫЙДИТЕ') : (ready ? 'ВОЙДИТЕ' : 'ЛИЗИС');
        this.locate(scene, 1, cell, cue, reach, 0x86ffaa);
      }
    }
  }

  private locate(scene: GameScene, i: number, point: { x: number; y: number },
                 name: string, radius: number, color: number): void {
    const { x, y } = point;
    const camera = scene.cameras.main;
    this.marker!.lineStyle(3, color, 0.95).strokeCircle(x, y, radius);
    const left = camera.scrollX + 62, right = camera.scrollX + camera.width - 62;
    const top = camera.scrollY + 152, bottom = camera.scrollY + camera.height - 38;
    const labelX = Math.min(Math.max(left, x), right);
    let labelY = Math.min(Math.max(top, y - radius - 15), bottom);
    const other = this.labels[0];
    if (i && other.visible && Math.abs(other.x - labelX) < 115 && Math.abs(other.y - labelY) < 23) {
      labelY = other.y + (other.y + 25 <= bottom ? 25 : -25);
    }
    const dx = x - scene.player.x, dy = y - scene.player.y;
    const offscreen = x < left || x > right || y < top || y > bottom;
    const octant = Math.round(Math.atan2(dy, dx) * 4 / Math.PI);
    const arrow = ['→','↘','↓','↙','←','↖','↑','↗'][(octant + 8) % 8];
    const caption = offscreen && !(point === this.burstCell && this.inside) ? name + ' ' + arrow : name;
    this.labels[i].setPosition(labelX, labelY).setText(caption).setVisible(true);
  }
}
