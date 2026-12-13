// node tests/role-warning-geometry.mjs
// Check the public graphics commands, independent of the browser's GPU driver.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compile(file, imports = {}) {
  const source = readFileSync(new URL('../src/game/' + file + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, id => {
    assert.ok(Object.hasOwn(imports, id), 'unexpected runtime import: ' + id);
    return imports[id];
  });
  return exports;
}

const language = compile('CombatTelegraphLanguage');
const renderer = compile('CombatTelegraphRenderer', { './CombatTelegraphLanguage': language });
const maxScale = language.COMBAT_TELEGRAPH_PATTERNS.dangerous.scaleMax;

function trace(draw, compact) {
  const commands = [];
  let edges = 0;
  const graphics = new Proxy({}, {
    get: (_, name) => (...args) => {
      if (name === 'fillEllipse' || name === 'strokeEllipse') {
        const [x, y, w, h, n] = args;
        assert.ok(compact, 'Canvas, bosses and echoes must keep native arcs');
        assert.equal(w, h);
        assert.equal(n % 4, 0, 'all cardinal points must be present');
        assert.ok(n >= 12 && n <= 40);
        assert.ok(maxScale * w / 2 * (1 - Math.cos(Math.PI / n)) < 0.2);
        edges += n;
        commands.push([name.replace('Ellipse', 'Circle'), x, y, w / 2]);
      } else {
        if (name === 'fillCircle' || name === 'strokeCircle') edges += 100;
        commands.push([name, ...args]);
      }
      return graphics;
    },
  });
  draw(graphics, compact);
  return { commands, edges };
}

function compare(draw) {
  const before = trace(draw, false);
  const after = trace(draw, true);
  assert.deepEqual(after.commands, before.commands, 'geometry, colors, alpha and order must agree');
  assert.ok(after.edges <= before.edges * 0.4);
}

// Plain and elite radii, non-axis-aligned directions, and multiple headings.
for (const radius of [19, 21]) {
  for (const [dx, dy] of [[1, 0], [0, -1], [-3, 4]]) {
    compare((g, compact) => {
      renderer.drawDirectionalCombatTelegraph(g, dx, dy, 18, 154, 'dangerous', 0x8fe8ff, compact);
      renderer.drawRoleCircle(g, 0, 0, radius, false, compact);
    });
  }
}
compare((g, compact) => renderer.drawRadialCombatTelegraph(g, 58, 'dangerous', 0xff6600, 0.035, compact));
for (const r of [4, 5, 19, 21, 47, 58, 60]) {
  compare((g, compact) => renderer.drawRoleCircle(g, 0, 0, r, false, compact));
}
const fallback = trace(g => renderer.drawRoleCircle(g, 0, 0, 61, false, true), true);
assert.deepEqual(fallback.commands, [['strokeCircle', 0, 0, 61]]);
trace(g => renderer.drawRadialCombatTelegraph(g, 58, 'critical', 0xff6600, 0.05), false);
trace(g => renderer.drawDirectionalCombatTelegraph(g, 1, 0, 18, 154, 'dangerous', 0x8fe8ff), false);
console.log('PASS unchanged warning semantics; bounded WebGL tessellation; native fallback');
