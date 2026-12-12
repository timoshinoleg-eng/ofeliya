import type Phaser from 'phaser';
import { Enemy, type EnemyDamageSource } from '../Enemy';
import { generateRunSeed } from '../RunRng';
import { UPGRADES } from '../UpgradeSystem';
import type { GameScene } from '../../scenes/GameScene';
import { SHORT_MISSIONS, ShortMission, type ShortMissionId } from './ShortMission';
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
  private label?: Phaser.GameObjects.Text;
  rnaGained = 0;
  waiting = true;
  write: MissionWrite | null = null;

  constructor(readonly request: MissionStart) {
    this.controller = new ShortMission(request.id);
  }

  get state() { return this.controller.state; }

  begin(scene: GameScene, enemies: Phaser.Physics.Arcade.Group): void {
    START_CHOICES.find(item => item.id === this.request.upgrade)!.apply(scene.runState);
    if (this.request.id === 'shield') {
      const { x, y } = scene.player;
      const target = new ShieldTarget(scene, x, y - 115);
      enemies.add(target);
      target.activate(scene, 'swarm', x, y - 115, {
        elite: false, hpScale: 1, dmgScale: 1, speedScale: 0.75, textureKey: 'immune-macrophage',
      });
      target.hp = target.maxHp = TARGET_HP;
      this.target = target;
    }
    if (this.request.id !== 'survive') {
      this.marker = scene.add.graphics().setDepth(19);
      this.label = scene.add.text(0, 0, '', { fontSize: '12px', color: '#fff5be',
        backgroundColor: '#071621', padding: { x: 5, y: 2 } })
        .setResolution(2).setOrigin(0.5).setDepth(20);
      this.drawMarker(scene);
    }
    this.awaitGesture(scene);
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
      markedShieldBroken: this.target?.broken, markedTargetDefeated: this.target?.defeated,
    });
    this.rnaGained = 0;
    if (state.status !== 'playing') {
      if (state.status === 'won') this.write = new ShortMissionStore().recordWin(this.runId, state);
      return true;
    }
    const def = this.controller.definition;
    if (def.id === 'rna' && state.rna >= def.rnaTarget && !this.exit) {
      this.exit = { x: player.x, y: player.y - 115 };
    }
    this.drawMarker(scene);
    return false;
  }

  private drawMarker(scene: GameScene): void {
    const focus = this.target ?? this.exit;
    if (!focus || !this.marker || !this.label) return;
    const { x, y } = focus;
    const radius = this.exit ? EXIT_RADIUS : 25;
    const color = this.exit ? 0x86ffaa : this.target?.broken ? 0xff905c : 0xffdf70;
    this.marker.clear().lineStyle(3, color, 0.95).strokeCircle(x, y, radius);
    const camera = scene.cameras.main;
    const left = camera.scrollX + 44;
    const top = camera.scrollY + 136;
    const labelX = Math.min(Math.max(left, x), left + camera.width - 88);
    const labelY = Math.min(Math.max(top, y - radius - 15), camera.scrollY + camera.height - 38);
    const name = this.exit ? 'ВЫХОД' : this.target?.broken ? 'ЦЕЛЬ' : 'ЩИТ';
    const dx = x - labelX, dy = y - labelY;
    const direction = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? '←' : '→') : (dy < 0 ? '↑' : '↓');
    this.label.setPosition(labelX, labelY).setText(Math.hypot(dx, dy) > 80 ? name + ' ' + direction : name);
  }
}
