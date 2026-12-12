import type Phaser from 'phaser';
import { Enemy, type EnemyDamageSource } from '../Enemy';
import { generateRunSeed } from '../RunRng';
import { UPGRADES } from '../UpgradeSystem';
import type { GameScene } from '../../scenes/GameScene';
import type { HostCellSystem } from '../../systems/HostCellSystem';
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
    if (!this.active) return 0;
    if (!this.broken) {
      if (source === 'lysis' && amount > 0) this.broken = true;
      return 0;
    }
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
  private nearHost?: { x: number; y: number };
  private nextHostCheck = 0;
  rnaGained = 0;
  waiting = true;
  write: MissionWrite | null = null;

  constructor(readonly request: MissionStart) {
    this.controller = new ShortMission(request.id);
  }

  get state() { return this.controller.state; }

  begin(scene: GameScene, enemies: Phaser.Physics.Arcade.Group, hosts: HostCellSystem): void {
    START_CHOICES.find(item => item.id === this.request.upgrade)!.apply(scene.runState);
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

  onHostLysis(interactionId: number): void {
    if (!this.hosts || this.waiting || this.state.status !== 'playing') return;
    const site = this.sites.find(entry => entry.id === interactionId);
    if (site && !(this.state.activatedMask & site.bit)) this.pendingSite = site.bit;
    this.nextHostCheck = 0;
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
    this.hosts.ensureOpportunityNearPlayer();
  }

  release(): void {
    this.hosts?.releaseObjectiveCells();
    this.hosts = undefined;
    this.enemies = undefined;
    this.pendingSite = undefined;
  }

  awaitGesture(scene: GameScene): void {
    if (this.state.status !== 'playing') return;
    this.waiting = true;
    scene.physics.world.pause();
  }

  startMoving(scene: GameScene): void {
    if (!this.waiting || !scene.sys.isActive() || document.hidden || this.state.status !== 'playing') return;
    this.waiting = false;
    scene.physics.world.resume();
  }

  protectedByShield(enemy: Enemy): boolean {
    return enemy === this.target && !this.target.broken;
  }

  advance(scene: GameScene, activeDeltaMs: number): boolean {
    if (this.waiting || this.state.status !== 'playing' || activeDeltaMs <= 0) return false;
    const { player } = scene;
    const exitReached = !!this.exit &&
      Math.hypot(player.x - this.exit.x, player.y - this.exit.y) <= EXIT_RADIUS;
    const state = this.controller.advance({
      activeDeltaMs, hp: scene.runState.stage.hp, rnaGained: this.rnaGained, exitReached,
      activatedSite: this.pendingSite,
      markedShieldBroken: this.target?.broken, markedTargetDefeated: this.target?.defeated,
    });
    this.rnaGained = 0;
    this.pendingSite = undefined;
    if (state.status !== 'playing') {
      this.release();
      if (state.status === 'won') this.write = new ShortMissionStore().recordWin(this.runId, state);
      return true;
    }
    const def = this.controller.definition;
    if (def.id === 'rna' && state.rna >= def.rnaTarget && !this.exit) {
      const body = player.body as Phaser.Physics.Arcade.Body;
      this.exit = exitPoint(player, body.velocity, scene.runSeed);
    }
    if (def.id === 'shield' && state.activatedMask === 3) {
      if (!this.target) this.spawnPursuer(scene);
      if (this.hosts && !this.target?.broken && state.elapsedMs >= this.nextHostCheck) {
        this.nextHostCheck = state.elapsedMs + 500;
        // The extra locator is purely visual and only runs in the shield phase.
        const distance = (cell: { x: number; y: number }) => Math.hypot(cell.x-player.x, cell.y-player.y);
        this.nearHost = this.hosts.snapshot().cells.filter(cell => cell.active)
          .sort((a, b) => distance(a)-distance(b))[0];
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
      if (this.nearHost && !this.target.broken) {
        this.locate(scene, 1, this.nearHost, 'КЛЕТКА', 46, 0x86ffaa);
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
    const caption = offscreen ? name + ' ' + arrow : name;
    this.labels[i].setPosition(labelX, labelY).setText(caption).setVisible(true);
  }
}
