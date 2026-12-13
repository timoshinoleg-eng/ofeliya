// node --test tests/short-mission-isolation.mjs
// Probe real scene methods with no campaign services installed. A crossed boundary
// fails immediately; the separate touch smoke exercises the complete scene lifecycle.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

function probe(scene, names) {
  const path = 'src/scenes/' + scene + '.ts';
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2020, true);
  const body = file.statements.find(n => ts.isClassDeclaration(n) && n.name.text === scene);
  const methods = names.map(name => body.members.find(m => m.name?.getText() === name).getText(file));
  const js = ts.transpileModule('class Probe { ' + methods.join('\n') + ' }', {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  return new (new Function(js + '; return Probe;')())();
}

const game = probe('GameScene', [
  'saveCheckpointNow', 'finish', 'trackComprehensionOnce', 'captureAchievements', 'onGemCollected',
]);
game.shortMission = { rnaGained: 0 };

test('campaign checkpoint save is disabled even for lifecycle, manual exit and autosave', () => {
  assert.equal(game.saveCheckpointNow(), false);
});

test('even a premature campaign win or death callback cannot finish a mission as a campaign', () => {
  game.finish(true);
  game.finish(false);
});

test('mission kills do not touch achievement storage or campaign telemetry', () => {
  game.captureAchievements(false, true);
  game.trackComprehensionOnce('first_enemy_kill');
});

test('pickup counts toward the mission only, without opening upgrades or recording quest events', () => {
  // Supply only the existing shared audiovisual calls, never a quest or a campaign XP API.
  globalThis.Sfx = { playPickupVariant() {} };
  try {
    game.vfx = { pickup() {} };
    game.player = { x: 10, y: 20 };
    game.getUiScene = () => null;
    game.onGemCollected(6);
    assert.equal(game.shortMission.rnaGained, 6);
  } finally {
    delete globalThis.Sfx;
  }
});

test('mission entry cannot mark the campaign tutorial as shown', () => {
  const ui = probe('UIScene', ['armOnboarding']);
  ui.gs = game;
  ui.onboardingArmed = false;
  ui.armOnboarding({});
  assert.equal(ui.onboardingArmed, false);
});

test('shield does not monopolize auto-fire or consume a stray shot before lysis', () => {
  const game = probe('GameScene', ['preferredEnemy', 'nearestEnemy', 'onBulletHit']);
  const shield = { active: true, x: 3, y: 0 }, ordinary = { active: true, x: 30, y: 2 };
  game.player = { x: 0, y: 0 };
  game.enemies = { getChildren: () => [shield, ordinary] };
  game.registry = { get: () => ({ x: 1, y: 0 }) };
  game.shortMission = { protectedByShield: enemy => enemy === shield };
  assert.equal(game.nearestEnemy(100), ordinary);
  assert.equal(game.preferredEnemy(100), ordinary);
  const bullet = { active: true };
  game.onBulletHit(bullet, shield);
  assert.deepEqual(bullet, { active: true });
  game.shortMission = null;
  assert.equal(game.nearestEnemy(100), shield);
});
