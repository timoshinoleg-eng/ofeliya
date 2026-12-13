import { resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
// Only browser I/O, saved mute and Vite metadata are replaced. Production Sfx/math execute.
function load(path, globals = {}, cache = new Map()) {
  path = resolve(path);
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} };
  const source = readFileSync(path, 'utf8').replace('import.meta.env.BASE_URL', "'./'");
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const require = name => name === './SaveSystem'
    ? { SaveSystem: { get: () => ({ muted: false, musicVolume: 1, sfxVolume: 1 }), update() {} } }
    : name === '../release' ? { RELEASE_SHA: 'audio-test' }
    // The ZzFX bridge imports the bare 'zzfx' package; the loader only
    // resolves relative .ts files, so stub the sample builder (its output
    // length is irrelevant here — playback is faked by the Context below).
    : name === 'zzfx' ? { ZZFX: { buildSamples: () => new Float32Array(1024) } }
    : load(resolve(dirname(path), `${name}.ts`), globals, cache);
  new Function('require', 'module', 'exports', ...Object.keys(globals), code)
    (require, module, module.exports, ...Object.values(globals));
  cache.set(path, module.exports); return module.exports;
}
const deferred = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
function buffer(channels = [[.1, -.25], [.5, -.2]]) {
  return { numberOfChannels: channels.length, scans: 0,
    getChannelData(i) { this.scans++; return new Float32Array(channels[i]); } };
}
function fixture({ hidden = false, state = 'running', resumeBlocked = false, resumeDeferred, fetcher, decoder } = {}) {
  const contexts = [], listeners = new Map(), requests = [], warnings = [];
  const document = { hidden };
  const param = value => ({ value, calls: [], cancelScheduledValues(t) { this.calls.push(['cancel', t]); },
    setValueAtTime(v, t) { this.value = v; this.calls.push(['set', v, t]); },
    setTargetAtTime(v, t, tau) { this.calls.push(['target', v, t, tau]); },
    exponentialRampToValueAtTime(v, t) { this.calls.push(['ramp', v, t]); } });
  class Context {
    constructor() { this.state = state; this.currentTime = 10; this.nodes = []; this.resumeCalls = 0; this.suspendCalls = 0; this.resumeBlocked = resumeBlocked; this.destination = { kind: 'destination' }; contexts.push(this); }
    node(kind) { const n = { kind, connections: [], disconnected: false, started: false, stopped: false,
      connect(to) { this.connections.push(to); }, disconnect() { this.disconnected = true; this.connections = []; },
      start() { assert(!this.started); this.started = true; }, stop(at) {
        if (at !== undefined) { this.scheduledStop = at; return; }
        this.stopped = true; this.onended?.();
      } };
      this.nodes.push(n); return n; }
    createGain() { return Object.assign(this.node('gain'), { gain: param(1) }); }
    createBiquadFilter() { return Object.assign(this.node('filter'), { frequency: param(350), Q: param(1) }); }
    createDynamicsCompressor() { return Object.assign(this.node('compressor'), Object.fromEntries(['threshold', 'knee', 'ratio', 'attack', 'release'].map(k => [k, param(0)]))); }
    createBufferSource() { return this.node('source'); }
    createBuffer(channels, length, rate) { return { numberOfChannels: channels, length, sampleRate: rate,
      getChannelData() { return new Float32Array(length); } }; }
    createOscillator() { return Object.assign(this.node('oscillator'), { frequency: param(440) }); }
    resume() { this.resumeCalls++; if (this.resumeBlocked) return Promise.reject(new Error('gesture required')); if (resumeDeferred) return resumeDeferred.promise.then(() => { this.state = 'running'; }); this.state = 'running'; return Promise.resolve(); }
    suspend() { this.suspendCalls++; this.state = 'suspended'; return Promise.resolve(); }
    decodeAudioData(ab) { return decoder ? decoder(ab) : Promise.resolve(buffer()); }
  }
  const window = { AudioContext: Context,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); } };
  let now = 1000;
  const fetch = (url, options) => { requests.push({ url, options }); return fetcher ? fetcher(url, options) : Promise.resolve({ ok: true, arrayBuffer: async () => ({ url }) }); };
  const { Sfx } = load('src/systems/Sfx.ts', { window, document, fetch, performance: { now: () => now }, console: { warn: (...a) => warnings.push(a) } });
  return { Sfx, contexts, listeners, requests, warnings, document, advance: (ms = 1000) => { now += ms; },
    gesture: () => { for (const fn of [...(listeners.get('pointerdown') ?? [])]) fn(); } };
}
const failures = [];
let total = 0;
async function test(name, fn) { total += 1; try { await fn(); console.log(`PASS ${name}`); } catch (e) { failures.push(name); console.error(`FAIL ${name}: ${e.message}`); } }
await test('production normalization math handles silence, invalid peaks and bounded boost', () => {
  const m = load('src/systems/audioMixMath.ts');
  for (const peak of [0, -1, NaN, Infinity, -Infinity]) assert.equal(m.normalizationTrimForPeak(peak), 1);
  assert.equal(m.normalizationTrimForPeak(.01), 12);
  assert.equal(m.normalizationTrimForPeak(.63), 1);
  assert.equal(m.normalizationTrimForPeak(1), .63);
  assert.equal(m.scanNormalizationTrim(buffer([[0, 0]])), 1);
  assert.equal(m.scanNormalizationTrim(buffer([[.5, NaN]])), 1);
  assert.equal(m.scanNormalizationTrim(buffer([[.5, Infinity]])), 1);
  assert.equal(m.scanNormalizationTrim(buffer([[]])), 1);
  assert.equal(m.scanNormalizationTrim(buffer()), 1.26);
});
await test('production gain math composes bed trim and duck with new constants', () => {
  const m = load('src/systems/audioMixMath.ts');
  assert.equal(m.MASTER_GAIN, .8); assert.equal(m.MUSIC_GAIN, .65);
  assert.deepEqual(m.MUSIC_BED_TRIMS, [1, 1, 1, 1, 1, 1, 1, .54, .53]);
  assert.equal(m.musicGainForDuck(.6), .26); assert.equal(m.musicGainForDuck(1), .02);
  assert.equal(m.musicGainForDuck(NaN), .65);
  assert.equal(m.MASTER_GAIN * m.MUSIC_BED_TRIMS[4] * m.musicGainForDuck(.6), 0.20800000000000002);
});
await test('user volume clamps, persists, and composes with duck without touching trim', async () => {
  const m = load('src/systems/audioMixMath.ts');
  assert.equal(m.perceptualVolumeGain(1), 1);
  assert.equal(m.perceptualVolumeGain(0), 0);
  assert(Math.abs(m.perceptualVolumeGain(.5) - Math.pow(.5, 1.6)) < 1e-9);
  assert.equal(m.perceptualVolumeGain(NaN), 1);
  assert.equal(m.nextVolumeStep(1), .75);
  assert.equal(m.nextVolumeStep(.75), .5);
  assert.equal(m.nextVolumeStep(.25), 0);
  assert.equal(m.nextVolumeStep(0), 1);
  assert.equal(m.nextVolumeStep(.33), .75, 'unknown step cycles from the top');

  const f = fixture(); f.Sfx.startBed(2); await flush();
  const c = f.contexts[0];
  const filter = c.nodes.find(n => n.kind === 'filter');
  const userGain = filter.connections[0];
  assert.equal(userGain.kind, 'gain');
  const master = userGain.connections[0];
  assert.equal(master.kind, 'gain');
  assert.equal(master.connections[0].kind, 'compressor');

  f.Sfx.setMusicVolume(.5);
  assert(Math.abs(userGain.gain.value - Math.pow(.5, 1.6)) < 1e-9);
  f.Sfx.duckMusic(.6, 700);
  assert(Math.abs(userGain.gain.value - Math.pow(.5, 1.6)) < 1e-9, 'duck must not touch user volume');
  assert.equal(f.Sfx.getMusicVolume(), .5);

  f.Sfx.setSfxVolume(.25);
  assert(Math.abs(f.Sfx.debugAudioState.gains.sfx - Math.pow(.25, 1.6)) < 1e-9);
  f.Sfx.setSfxVolume(7);
  assert.equal(f.Sfx.getSfxVolume(), 1, 'out-of-range volume must clamp to 1');
  const v = f.Sfx.bumpMusicVolume();
  assert.equal(v, .25, 'bump cycles 50 -> 25 after the earlier set');
  f.Sfx.stopMusic();
});
await test('one master compressor and distinct bed trim preserve procedural bus routing', async () => {
  const f = fixture(); f.Sfx.startBed(4); await flush();
  const c = f.contexts[0], src = c.nodes.find(n => n.kind === 'source');
  const trim = src.connections[0], music = trim.connections[0], filter = music.connections[0],
    userGain = filter.connections[0], master = userGain.connections[0], compressor = master.connections[0];
  assert.equal(trim.gain.value, 1); assert.equal(music.gain.value, .65);
  assert.equal(userGain.gain.value, 1); assert.equal(master.gain.value, .8);
  assert.equal(filter.kind, 'filter'); assert.equal(compressor.kind, 'compressor'); assert.equal(compressor.connections[0], c.destination);
  for (const [k, v] of Object.entries({ threshold: -8, knee: 6, ratio: 4, attack: .003, release: .12 })) assert.equal(compressor[k].value, v);
  const layer = c.nodes.find(n => n.kind === 'gain' && n !== music && n !== userGain && n.connections[0] === filter);
  assert(layer); assert.equal(layer.gain.value, 1);
  f.Sfx.duckMusic(.6, 700);
  assert.deepEqual(music.gain.calls.slice(-2), [['target', .26, 10, .08], ['target', .65, 10.7, .35]]);
  assert.equal(trim.gain.value, 1, 'duck must not overwrite trim');
  f.Sfx.stopMusic();
  assert(src.stopped && src.disconnected); assert.equal(f.contexts.length, 1);
});
await test('decoded SFX scan once, cache normalization and replace legacy coefficients for every role', async () => {
  const b = buffer(), f = fixture({ decoder: async () => b });
  const roles = { shoot: .12, hit: .16, pickup: .28, pickup2: .28, pickup3: .28, click: .20, levelup: .50, hurt: .55, exit: .44, nova: .48, elite: .50, boss: .60, bossphase: .62, gameover: .58, victory: .58, infect: .42, lysis: .62 };
  for (const [name, role] of Object.entries(roles)) {
    f.Sfx.play(name); await flush(); const scans = b.scans;
    for (let i = 0; i < 2; i++) { f.advance(); f.Sfx.play(name);
      const src = f.contexts[0].nodes.filter(n => n.kind === 'source').at(-1);
      assert.equal(src.connections[0].gain.value, role * 1.26);
      src.onended(); assert(src.disconnected); assert.equal(src.onended, null);
    }
    assert.equal(b.scans, scans, 'play must never rescan decoded samples');
  }
  assert.equal(f.requests.length, 17); assert.equal(b.scans, 34);
  // RNA pickup round-robin cycles the three variants cursor-only, no RNG.
  for (const expected of ['pickup', 'pickup2', 'pickup3', 'pickup']) {
    f.advance(); f.Sfx.playPickupVariant();
    const src = f.contexts[0].nodes.filter(n => n.kind === 'source').at(-1);
    assert.equal(src.connections[0].gain.value, roles[expected] * 1.26);
    src.onended();
  }
});
await test('existing SFX throttles reject tight shoot hit pickup repeats', async () => {
  for (const name of ['shoot', 'hit', 'pickup']) {
    const f = fixture(); f.Sfx.play(name); await flush(); f.advance();
    // The first play already sounded once through the ZzFX fallback source;
    // count from there: one allowed play adds one source, a tight repeat none.
    const sources = () => f.contexts[0].nodes.filter(n => n.kind === 'source').length;
    const before = sources();
    f.Sfx.play(name);
    assert.equal(sources(), before + 1);
    f.Sfx.play(name);
    assert.equal(sources(), before + 1);
  }
});
await test('pickup round-robin keeps one family throttle: rapid variants do not stack', () => {
  const f = fixture();
  // Without a decode flush every variant falls back to a ZzFX buffer source;
  // either node kind proves a sound actually played, unlike counting only
  // decoded sources.
  const transients = () => f.contexts[0].nodes.filter(n => n.kind === 'oscillator' || n.kind === 'source').length;
  f.Sfx.playPickupVariant();
  assert.equal(transients(), 1);
  f.Sfx.playPickupVariant(); f.Sfx.playPickupVariant();
  assert.equal(transients(), 1);
  f.advance(); f.Sfx.playPickupVariant();
  assert.equal(transients(), 2);
  // Rejected plays must not advance the cursor: the second allowed call adds
  // exactly one more source (pickup2). The 720 Hz pin itself lives in the
  // donor-synth preset contract — buffer sources carry no oscillator node.
  assert.equal(f.contexts[0].nodes.filter(n => n.kind === 'source').length, 2);
});
await test('bio pulse rides the user music gain, not master', async () => {
  const f = fixture(); f.Sfx.startBed(2); await flush();
  const c = f.contexts[0];
  const bio = c.nodes.find(n => n.kind === 'oscillator' && !n.disconnected);
  assert(bio, 'bio oscillator must be running with the bed');
  // Chain: trim -> music -> filter -> musicUserGain -> master -> compressor.
  const filter = c.nodes.find(n => n.kind === 'filter');
  const userGain = filter.connections[0];
  assert.equal(bio.connections[0].connections[0], userGain, 'bio pulse gain must feed musicUserGain');
  f.Sfx.setMusicVolume(0);
  assert.equal(userGain.gain.value, 0, 'music 0% must silence the bio pulse bus');
});
await test('diagnostics report loading and actual fallback bed separately without unsafe data', async () => {
  const d = deferred(); const f = fixture({ decoder: async ab => {
    if (ab.url.includes('loop3')) throw new Error('codec rejected'); return d.promise;
  } });
  f.Sfx.startBed(3); await flush();
  const pending = f.Sfx.debugAudioState;
  assert.equal(pending.musicWanted, true); assert.equal(pending.loading, true); assert.equal(pending.playing, false); assert.equal(pending.actualBedIndex, null);
  d.resolve(buffer()); await flush();
  const debug = f.Sfx.debugAudioState;
  assert.equal(debug.actualBedIndex, 4); assert.equal(debug.loading, false); assert.equal(debug.playing, true); assert.equal(debug.gains.bedTrim, 1); assert.equal(debug.lastLoadError, null);
  assert(Object.isFrozen(debug) && Object.isFrozen(debug.gains));
  assert.deepEqual(Object.keys(debug).sort(), ['actualBedIndex', 'contextState', 'gains', 'lastLoadError', 'loading', 'musicWanted', 'muted', 'playing', 'suspended'].sort());
  f.Sfx.stopMusic(); assert.equal(f.Sfx.debugAudioState.actualBedIndex, null);
});
await test('all codec failures remain retryable and diagnostics use bounded safe errors', async () => {
  let fail = true; const f = fixture({ decoder: async () => { if (fail) throw new Error('https://private.invalid/?token=secret'); return buffer(); } });
  f.Sfx.startBed(1); await flush();
  assert.equal(f.requests.length, 7); assert.equal(f.Sfx.debugAudioState.loading, false);
  assert.equal(f.Sfx.debugAudioState.lastLoadError, 'Unable to decode a licensed music bed');
  fail = false; f.Sfx.startMusic(); await flush(); assert.equal(f.Sfx.debugAudioState.playing, true);
});
await test('stop during decode aborts request and prevents late source or cached stale bed', async () => {
  const d = deferred(), f = fixture({ decoder: () => d.promise });
  f.Sfx.startMusic(); await flush(); f.Sfx.stopMusic();
  assert.equal(f.requests[0].options.signal.aborted, true);
  d.resolve(buffer()); await flush();
  assert.equal(f.contexts[0].nodes.filter(n => n.kind === 'source').length, 0);
  assert.equal(f.Sfx.debugAudioState.actualBedIndex, null); assert.equal(f.Sfx.debugAudioState.musicWanted, false);
});
await test('mute during fetch/decode prevents late source and unmute retries', async () => {
  const d = deferred(); let first = true;
  const f = fixture({ decoder: () => { if (first) { first = false; return d.promise; } return Promise.resolve(buffer()); } });
  f.Sfx.startMusic(); await flush(); f.Sfx.setMuted(true); d.resolve(buffer()); await flush();
  assert.equal(f.contexts[0].nodes.filter(n => n.kind === 'source').length, 0);
  f.Sfx.setMuted(false); await flush(); assert.equal(f.Sfx.debugAudioState.playing, true);
});
await test('late fetch completion after stop or mute cannot spawn a source', async () => {
  for (const action of ['stopMusic', 'mute']) {
    const response = deferred(), f = fixture({ fetcher: () => response.promise });
    f.Sfx.startMusic();
    if (action === 'mute') f.Sfx.setMuted(true); else f.Sfx.stopMusic();
    assert.equal(f.requests[0].options.signal.aborted, true);
    response.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }); await flush();
    assert.equal(f.contexts[0].nodes.filter(n => n.kind === 'source').length, 0);
    assert.equal(f.Sfx.debugAudioState.loading, false); assert.equal(f.Sfx.debugAudioState.actualBedIndex, null);
  }
});
await test('muting a running bed silences master and unmute retains exactly one source', async () => {
  const f = fixture(); f.Sfx.startBed(2); await flush(); const c = f.contexts[0];
  f.Sfx.setMuted(true); assert.equal(f.Sfx.debugAudioState.gains.master, 0); assert.equal(f.Sfx.debugAudioState.playing, false);
  f.Sfx.setMuted(false); await flush(); assert.equal(f.Sfx.debugAudioState.gains.master, .8); assert.equal(f.Sfx.debugAudioState.playing, true);
  assert.equal(c.nodes.filter(n => n.kind === 'source').length, 1);
});
await test('hidden flag before context creation prevents ensure and late decode from resuming', async () => {
  const d = deferred(), f = fixture({ decoder: () => d.promise });
  f.Sfx.setSuspended(true); f.Sfx.startMusic(); f.Sfx.play('click'); await flush();
  const c = f.contexts[0]; assert.equal(c.resumeCalls, 0); assert.equal(c.state, 'suspended');
  d.resolve(buffer()); await flush(); f.Sfx.play('click'); f.gesture(); await flush();
  assert.equal(c.resumeCalls, 0); assert.equal(c.nodes.filter(n => n.started).length, 0);
  assert.equal(f.Sfx.debugAudioState.suspended, true);
  f.Sfx.setSuspended(false); await flush(); assert.equal(f.Sfx.debugAudioState.playing, true);
});
await test('document already hidden is honored even before director visibility binding', async () => {
  const f = fixture({ hidden: true }); f.Sfx.startMusic(); await flush();
  const c = f.contexts[0]; assert.equal(c.resumeCalls, 0); assert.equal(c.nodes.filter(n => n.started).length, 0);
  f.Sfx.setSuspended(false); await flush(); assert.equal(c.resumeCalls, 0, 'teardown false cannot resume a hidden document');
  f.document.hidden = false; f.Sfx.setSuspended(false); await flush(); assert.equal(f.Sfx.debugAudioState.playing, true);
});
await test('visibility during decode and during pending resume cannot leak a source', async () => {
  const d = deferred(), f = fixture({ decoder: () => d.promise }); f.Sfx.startMusic(); await flush();
  f.Sfx.setSuspended(true); d.resolve(buffer()); await flush();
  assert.equal(f.contexts[0].nodes.filter(n => n.kind === 'source').length, 0);
  f.Sfx.setSuspended(false); await flush(); assert.equal(f.Sfx.debugAudioState.playing, true);
  const resume = deferred(), g = fixture({ state: 'suspended', resumeDeferred: resume }); g.Sfx.startMusic();
  const c = g.contexts[0];
  // A new visibility pause before the pending resume resolves wins over that resume.
  await flush(); g.Sfx.setSuspended(true); resume.resolve(); await flush();
  assert.equal(c.state, 'suspended'); assert.equal(c.nodes.filter(n => n.kind === 'source').length, 0);
});
await test('gesture failure re-arms once, success starts once, stop removes every retry', async () => {
  const f = fixture({ state: 'suspended', resumeBlocked: true }); f.Sfx.startMusic(); await flush();
  assert.equal(f.listeners.get('pointerdown').size, 1); f.gesture(); await flush(); assert.equal(f.listeners.get('pointerdown').size, 1);
  f.contexts[0].resumeBlocked = false; f.gesture(); await flush(); assert.equal(f.Sfx.debugAudioState.playing, true);
  assert.equal(f.listeners.get('pointerdown').size, 0); f.Sfx.stopMusic();
  f.contexts[0].state = 'suspended'; f.contexts[0].resumeBlocked = true; f.Sfx.startMusic(); await flush(); f.Sfx.stopMusic();
  for (const type of ['pointerdown', 'touchend', 'keydown']) assert.equal(f.listeners.get(type).size, 0);
});
await test('restart and bed change invalidate old decode while keeping one persistent graph', async () => {
  const old = deferred(), fresh = deferred(); let decode = 0;
  const f = fixture({ decoder: () => (++decode === 1 ? old.promise : fresh.promise) });
  f.Sfx.startBed(1); await flush(); f.Sfx.startBed(6); await flush();
  old.resolve(buffer()); await flush(); assert.equal(f.Sfx.debugAudioState.actualBedIndex, null);
  fresh.resolve(buffer()); await flush(); assert.equal(f.Sfx.debugAudioState.actualBedIndex, 6);
  assert.equal(f.Sfx.debugAudioState.gains.bedTrim, 1);
  for (let i = 0; i < 5; i++) {
    f.Sfx.playCue('boss-warning'); f.Sfx.playHeartbeat('impact', true);
    assert.equal(f.contexts[0].nodes.filter(n => n.kind === 'oscillator' && !n.disconnected).length, 5, 'bio + 4 still-live layer tones');
    f.Sfx.stopMusic();
    const c = f.contexts[0];
    assert(c.nodes.filter(n => ['source', 'oscillator'].includes(n.kind) && n.started).every(n => n.disconnected));
    f.Sfx.startBed(6); await flush();
    assert.equal(c.nodes.filter(n => n.kind === 'compressor').length, 1);
    assert.equal(c.nodes.filter(n => n.kind === 'filter').length, 1);
  }
  assert.equal(f.contexts.length, 1);
});
await test('transient tone natural ended cleanup disconnects both nodes and teardown stays idempotent', async () => {
  const f = fixture(); f.Sfx.startMusic(); await flush(); f.Sfx.playCue('stage-start');
  const c = f.contexts[0], tones = c.nodes.filter(n => n.kind === 'oscillator' && n.scheduledStop);
  assert.equal(tones.length, 2);
  for (const tone of tones) {
    const gain = tone.connections[0]; tone.onended(); assert(tone.disconnected && gain.disconnected); assert.equal(tone.onended, null);
  }
  f.Sfx.stopMusic(); f.Sfx.stopMusic(); assert.equal(f.Sfx.debugAudioState.playing, false);
});

// Cold mobile entry: no preload in the menu, no extra notes at decode time.
await test('first real shot primes mission samples once; the first result plays the actual file', async () => {
  for (const result of ['victory', 'gameover']) {
    const f = fixture();
    f.Sfx.startBed(1); await flush();
    const paths = () => f.requests.map(r => r.url.split('?')[0].split('/').pop()).sort();
    assert.deepEqual(paths(), ['loop1.ogg']);
    const src = () => f.contexts[0].nodes.filter(n => n.kind === 'source');
    f.Sfx.play('shoot'); await flush();
    assert.deepEqual(paths(), ['exit.mp3', 'gameover.mp3', 'hurt.ogg', 'levelup.mp3', 'loop1.ogg', 'pickup.mp3', 'pickup2.mp3', 'pickup3.mp3', 'shoot.ogg', 'victory.mp3']);
    assert.equal(src().length, 2, 'bed and current shot only');
    f.advance(); f.Sfx.play('shoot'); await flush(); assert.equal(f.requests.length, 10);
    for (const role of ['hurt', 'levelup', 'exit', 'pickup', 'pickup2', 'pickup3', result]) {
      const before = src().length;
      f.Sfx.play(role); await flush();
      assert.equal(src().length, before + 1, role);
      assert.equal(src().at(-1).buffer.scans, 2, 'from decoded buffer, not synth');
    }
  }
});
await test('one accepted mutation has one click owner and two distinct clicks are not throttled', async () => {
  const scene = readFileSync('src/scenes/UIScene.ts', 'utf8');
  const game = readFileSync('src/scenes/GameScene.ts', 'utf8');
  const pick = scene.slice(scene.indexOf('private showLevelUp()'), scene.indexOf('const more = gs.chooseUpgrade(def.id)'));
  const apply = game.slice(game.indexOf('chooseUpgrade(id: string)'), game.indexOf('if (rewardChoice) this.legendaryRewardPending = false;'));
  assert(pick.includes('gs.acceptChoiceClick(def.id)') && apply.includes('if (!def) return'));
  assert.deepEqual([pick,apply].map(text => text.match(/Sfx\.play\('click'\)/g)?.length ?? 0), [0,1]);
  const f = fixture();
  f.Sfx.play('click'); await flush(); f.advance();
  const src = () => f.contexts[0].nodes.filter(n => n.kind === 'source').length;
  const n = src(); f.Sfx.play('click'); f.advance(3); f.Sfx.play('click');
  assert.equal(src(), n + 2);
});
await test('effects at zero do not start sources, prime samples or block the next audible event', async () => {
  const f = fixture();
  f.Sfx.setSfxVolume(0); f.Sfx.startBed(3); await flush();
  const before = f.contexts[0].nodes.length;
  for (const name of ['click','shoot','hit','kill','hurt','gameover','victory','levelup','exit','pickup']) f.Sfx.play(name);
  await flush(); assert.equal(f.requests.length, 1); assert.equal(f.contexts[0].nodes.length, before);
  f.Sfx.setSfxVolume(1); f.Sfx.play('shoot'); assert(f.contexts[0].nodes.length > before);
});
await test('zero music preset does not transfer a bed; turning on resumes the selected bed once', async () => {
  const f = fixture(); f.Sfx.setMusicVolume(0); f.Sfx.startBed(3); f.Sfx.setRunIntensity(.4); await flush();
  assert.equal(f.requests.length, 0);
  f.Sfx.play('click'); await flush();
  assert.equal(f.requests.length, 1);
  f.Sfx.setMusicVolume(.75); await flush(); f.Sfx.setMusicVolume(1); await flush();
  assert.equal(f.Sfx.debugAudioState.actualBedIndex, 3); assert.equal(f.requests.length, 2);
  assert.equal(f.Sfx.debugAudioState.playing, true);
});
await test('page loaded in background then shown before gameplay must not retain a hidden latch', async () => {
  const f = fixture({ hidden:true });
  f.Sfx.play('click'); assert.equal(f.requests.length,0);
  f.document.hidden = false; f.Sfx.startBed(1); await flush();
  assert.equal(f.Sfx.debugAudioState.playing, true);
});
await test('combat accents leave room in shot and hit bursts without dropping any event', async () => {
  const f = fixture();
  const last = () => f.contexts[0].nodes.filter(n => n.kind === 'source').at(-1);
  for (const name of ['shoot','hit','hurt','lysis']) f.Sfx.play(name);
  await flush(); f.advance();
  for (const name of ['hurt','lysis']) {
    f.Sfx.play('shoot'); const normal = last().connections[0].gain.value;
    f.advance(); f.Sfx.play(name); const accent = last(); f.Sfx.play('shoot');
    assert.notEqual(last(), accent); assert(last().connections[0].gain.value < normal);
    f.Sfx.play('hit'); assert(last().connections[0].gain.value < 0.16 * 1.26);
    f.advance(260); f.Sfx.play('shoot'); assert.equal(last().connections[0].gain.value, normal);
    f.advance();
  }
});
await test('failed Ogg decoding keeps synth available without a request per projectile; new run retries', async () => {
  const f = fixture({ decoder: async ab => {
    if (ab.url.includes('shoot.ogg')) throw Error('unsupported codec');
    return buffer();
  }});
  f.Sfx.startBed(4); await flush();
  const shots = () => f.requests.filter(r => r.url.includes('shoot.ogg')).length;
  const sources = () => f.contexts[0].nodes.filter(n => n.kind === 'source').length;
  const initial = sources();
  for (let i=0;i<8;i++) { f.Sfx.play('shoot'); await flush(); f.advance(100); }
  assert.equal(shots(), 1); assert.equal(sources(), initial + 8);
  f.Sfx.stopMusic(); f.Sfx.startBed(4); f.Sfx.play('shoot'); await flush(); assert.equal(shots(), 2);
});


await test('preparation retries a failed result next run even if the shot itself is cached', async () => {
  let attempts = 0;
  const f = fixture({ decoder: async ab => {
    if (ab.url.includes('victory.mp3') && ++attempts === 1) throw Error('transient');
    return buffer();
  }});
  f.Sfx.startBed(1); f.Sfx.play('shoot'); await flush();
  assert.equal(attempts, 1);
  const sources = () => f.contexts[0].nodes.filter(n => n.kind === 'source');
  const first = sources().length;
  f.Sfx.play('victory'); await flush();
  assert.equal(sources().length, first + 4, 'single four-note fallback and no delayed duplicate');
  f.Sfx.stopMusic(); f.advance();
  f.Sfx.startBed(1); f.Sfx.play('shoot'); await flush();
  assert.equal(attempts, 2);
  const before = sources().length;
  f.Sfx.play('victory'); await flush(); assert.equal(sources().length, before + 1);
});
await test('fallback hit also yields to damage; a fresh run starts at full gain', async () => {
  const f = fixture({decoder:async () => { throw Error('codec'); }});
  f.Sfx.play('hurt'); f.Sfx.play('hit'); await flush();
  const last = () => f.contexts[0].nodes.filter(n => n.kind === 'source').at(-1);
  assert.equal(last().connections[0].gain.value, .4);
  f.Sfx.stopMusic(); f.advance(75); f.Sfx.play('hit');
  assert.equal(last().connections[0].gain.value, 1);
});


await test('menu and mission beds change once, resolve to separate original files and leave headroom', async () => {
  const f = fixture();
  const starts = () => f.contexts[0].nodes.filter(n => n.loop && !n.stopped);
  for (const [i, title, trim] of [[8, 'membrane', .53], [7, 'flow', .54]]) {
    f.Sfx.startBed(i); await flush();
    assert.equal(f.requests.at(-1).url, './audio/music/' + title + '.mp3?v=audio-test');
    f.Sfx.startBed(i); await flush();
    assert.equal(starts().length, 1);
    assert.equal(f.Sfx.debugAudioState.gains.bedTrim, trim);
    f.Sfx.setMuted(true); assert.equal(f.Sfx.debugAudioState.gains.master, 0);
    f.Sfx.setMuted(false); f.Sfx.setSuspended(true); await flush();
    assert(!f.Sfx.debugAudioState.playing);
    f.Sfx.setSuspended(false); await flush(); assert.equal(starts().length, 1);
    assert.equal(f.Sfx.debugAudioState.gains.bedTrim, trim);
  }
  assert.equal(f.requests.length, 2); f.Sfx.stopMusic(); assert.equal(starts().length, 0);
});
await test('failure of a new bed uses only legacy fallback, never the other original', async () => {
  for (const i of [7,8]) {
    const f = fixture({ decoder: async ab => {
      if (!ab.url.includes('loop')) throw Error('fail'); return buffer();
    }});
    f.Sfx.startBed(i); await flush();
    assert.equal(f.requests.length, 2); assert.equal(f.Sfx.debugAudioState.actualBedIndex, 0);
    assert.equal(f.Sfx.debugAudioState.gains.bedTrim, 1);
  }
});
await test('no extra result note, no starvation of existing danger tones', async () => {
  for (const [name, cue] of [['victory','victory'], ['gameover','defeat']]) {
    const f = fixture();
    f.Sfx.startBed(7); f.Sfx.play('shoot'); await flush();
    const c = f.contexts[0];
    f.Sfx.duckMusic(.4,1800); f.Sfx.playCue('boss-warning'); f.Sfx.playHeartbeat('telegraph', false);
    const tones = c.nodes.filter(n => n.kind === 'oscillator' && n.scheduledStop);
    assert.equal(tones.length, 3);
    assert.deepEqual(tones.at(-1).frequency.calls, [['set',1180,10],['ramp',1320,10.07]]);
    const n = c.nodes.filter(s => s.started).length;
    f.Sfx.playCue(cue); f.Sfx.play(name); await flush();
    assert.equal(c.nodes.filter(s => s.started).length, n+1);
    assert.equal(c.nodes.filter(s => s.kind === 'source').at(-1).buffer.scans, 2);
  }
});
if (failures.length) { console.error(`${failures.length} audio mix contract(s) failed`); process.exitCode = 1; }
else console.log(`audio mix: ${total}/${total} contracts passed (production TS math + WebAudio boundary)`);
