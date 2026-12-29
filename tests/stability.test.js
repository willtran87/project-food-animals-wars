import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { newRun, validRun, loadSave } from '../src/core/run.js';

// Map `three` and `three/addons/*` to the vendored Three.js files used by the browser import map.
const threeBase = new URL('../vendor/three/', import.meta.url).href;
register(`data:text/javascript,export const resolve = (s, c, next) => {
  if (s === 'three') return { url: ${JSON.stringify(threeBase + 'build/three.module.js')}, shortCircuit: true };
  if (s.startsWith('three/addons/')) return { url: ${JSON.stringify(threeBase)} + s.slice('three/addons/'.length), shortCircuit: true };
  return next(s, c);
};`);

const THREE = await import('three');
const { Particles } = await import('../src/mech/fx.js');
const { Arena } = await import('../src/mech/arena.js');
const { isSharedTexture } = await import('../src/mech/mech.js');

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('FA-05: mech viewer preloads every weapon used in both open and closed (shield) stances, including Citrus Eel chainsaw', () => {
  const src = read('src/mech/view.js');
  const demoSrc = src.match(/const DEMO = (\{[\s\S]+?\n\})\[who\];/)?.[1];
  assert.ok(demoSrc, 'DEMO table should exist in src/mech/view.js');
  const DEMO = new Function('light', `return ${demoSrc};`)(false);
  // Citrus Eel swaps from wrench (open) to chainsaw (closed).
  assert.equal(DEMO.eel.open.handR, 'wrench');
  assert.equal(DEMO.eel.closed.handR, 'chainsaw');
  // The preloader loop must include both DEMO.open and DEMO.closed values.
  assert.match(src, /new Set\(\[\.\.\.Object\.values\(DEMO\.open\), \.\.\.Object\.values\(DEMO\.closed\)\]\)/);
  assert.match(src, /Object\.hasOwn\(FRAMES,\s*query\.get\('mech'\)\)/);
});

test('FA-03: Arena.retire detaches retired weapons from cached mechs and resets wears before disposing GPU assets', () => {
  const scene = new THREE.Scene();
  const weaponGeo = new THREE.BoxGeometry(1, 1, 1);
  const weaponTex = new THREE.Texture();
  const sharedTex = new THREE.Texture();
  const weaponMat = new THREE.MeshStandardMaterial({ map: weaponTex, normalMap: sharedTex });
  const weaponMesh = new THREE.Mesh(weaponGeo, weaponMat);
  const kitRoot = new THREE.Group();
  kitRoot.add(weaponMesh);

  let geoDisposed = 0, texDisposed = 0, sharedDisposed = 0, forgotten = 0, gathered = 0;
  weaponGeo.dispose = () => { geoDisposed++; };
  weaponTex.dispose = () => { texDisposed++; };
  sharedTex.dispose = () => { sharedDisposed++; };

  const parent = new THREE.Group();
  const holder = new THREE.Group();
  parent.add(holder);

  const weaponEntry = { id: 'chainsaw', slot: 'handR', holder };
  const keepEntry = { id: 'wrench', slot: 'handL', holder: new THREE.Group() };
  const cachedMech = {
    gear: { handR: weaponEntry, handL: keepEntry },
    guns: [],
    hands: [weaponEntry, keepEntry],
    wears: JSON.stringify(['chainsaw', 'wrench']),
    forget(src) { if (src === weaponMat) forgotten++; },
    gather() { gathered++; },
  };

  const thrownObj = new THREE.Group();
  scene.add(thrownObj);

  const fakeArena = {
    scene,
    metal: { 'mech.metal': { normalMap: sharedTex } },
    kit: { chainsaw: kitRoot, wrench: new THREE.Group() },
    files: { 'gear/chainsaw': Promise.resolve(kitRoot), 'gear/wrench': Promise.resolve(new THREE.Group()) },
    drones: [[], []],
    thrown: [{ p: thrownObj, g: weaponEntry }],
    crew: [{ eel: cachedMech }, {}],
  };

  Arena.prototype.retire.call(fakeArena, ['wrench']);

  assert.equal(holder.parent, null, 'retired weapon holder must be detached from cached mech');
  assert.equal(cachedMech.gear.handR, undefined, 'retired slot must be removed from m.gear');
  assert.equal(cachedMech.gear.handL, keepEntry, 'active weapon slot must stay attached');
  assert.deepEqual(cachedMech.hands, [keepEntry], 'retired weapon must be removed from m.hands');
  assert.equal(cachedMech.wears, null, 'm.wears must reset to null so setPack re-equips next time');
  assert.equal(gathered, 1, 'stand-ins must be rebuilt after detaching retired weapon');
  assert.equal(geoDisposed, 1, 'retired weapon geometry must be disposed');
  assert.equal(texDisposed, 1, 'non-shared weapon texture must be disposed');
  assert.equal(sharedDisposed, 0, 'shared bare-metal texture must not be disposed');
  assert.equal(forgotten, 1, 'cloned material on cached mech must be forgotten');
  assert.equal(fakeArena.kit.chainsaw, undefined, 'retired weapon must be removed from kit');
  assert.equal(fakeArena.thrown.length, 0, 'in-flight thrown copy of retired weapon must be removed');
  assert.equal(thrownObj.parent, null);
});

test('FA-02: Particles.dispose and Arena.dispose release GPU pools and renderer/composer resources cleanly', () => {
  const scene = new THREE.Scene();
  const fx = new Particles(scene, 10, 10);
  assert.equal(scene.children.length, 5);
  fx.dispose();
  assert.equal(scene.children.length, 0, 'Particles.dispose must detach all instanced pools from scene');

  let viewDisposed = false, viewLoseContext = false, hangarDisposed = false, mechDisposed = false, mechGeoDisposed = 0;
  const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
  bodyGeo.dispose = () => { mechGeoDisposed++; };
  const bodyMesh = new THREE.Mesh(bodyGeo, new THREE.MeshStandardMaterial());
  const model = new THREE.Group();
  model.add(bodyMesh);
  const foeGlow = new THREE.PointLight();
  scene.add(foeGlow);

  const fakeArena = {
    scene,
    metal: {},
    kit: {},
    files: {},
    drones: [[], []],
    thrown: [],
    crew: [[], []],
    mechs: [],
    fx: new Particles(scene, 4, 4),
    hangar: { dispose() { hangarDisposed = true; } },
    foeGlow,
    view: { dispose(lose) { viewDisposed = true; viewLoseContext = lose; } },
    retire: Arena.prototype.retire,
  };
  fakeArena.crew = [{ toast: { model, paint: 'own', gear: {}, guns: [], hands: [], dispose() { mechDisposed = true; } } }, {}];

  Arena.prototype.dispose.call(fakeArena, true);

  assert.equal(mechDisposed, true);
  assert.equal(mechGeoDisposed, 1);
  assert.equal(hangarDisposed, true);
  assert.equal(viewDisposed, true);
  assert.equal(viewLoseContext, true);
  assert.equal(foeGlow.parent, null);
  assert.equal(isSharedTexture(new THREE.Texture()), false);

  // Verify context-loss and context-restored listeners exist in render.js and theater.js.
  const renderSrc = read('src/mech/render.js');
  const theaterSrc = read('src/mech/theater.js');
  assert.match(renderSrc, /addEventListener\('webglcontextlost'/);
  assert.match(renderSrc, /e\.preventDefault\(\)/);
  assert.match(renderSrc, /addEventListener\('webglcontextrestored'/);
  assert.match(renderSrc, /removeEventListener\('webglcontextlost'/);
  assert.match(theaterSrc, /onLost:/);
  assert.match(theaterSrc, /onRestored:/);
  assert.match(theaterSrc, /target\.dispose\(loseContext\)/);
});

test('FA-06: validRun and loadSave validate saves strictly and clear corrupt or stale storage safely', () => {
  const run = newRun('toast', 12345, 0);
  assert.equal(validRun(run), true);

  const mem = new Map();
  const storage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k),
  };

  storage.setItem('ark-pilots.run', JSON.stringify(run));
  const loaded = loadSave(storage, 'ark-pilots.run');
  assert.equal(loaded?.cls, 'toast');
  assert.equal(loaded?.round, 1);

  const corruptCases = [
    '{not valid json',
    JSON.stringify('string-save'),
    JSON.stringify(42),
    JSON.stringify([]),
    JSON.stringify({ ...run, cls: 'deleted_pilot' }),
    JSON.stringify({ ...run, cls: 'toString' }),
    JSON.stringify({ ...run, phase: 'corrupted_phase' }),
    JSON.stringify({ ...run, round: 0 }),
    JSON.stringify({ ...run, round: 999 }),
    JSON.stringify({ ...run, items: [{ uid: 1, id: 'nonexistent_item', x: 0, y: 0, r: 0, gl: [] }] }),
    JSON.stringify({ ...run, stash: [{ uid: 2, id: 'toString', x: 0, y: 0, r: 0, gl: [] }] }),
    JSON.stringify({ ...run, items: [{ ...run.items[0], gl: ['bogus_gland'] }] }),
    JSON.stringify({ ...run, shop: [{ id: 'bogus_offer', sale: false, held: false }] }),
    JSON.stringify({ ...run, scrap: -5 }),
  ];

  for (const raw of corruptCases) {
    storage.setItem('ark-pilots.run', raw);
    assert.equal(loadSave(storage, 'ark-pilots.run'), null, `expected corrupt save to be rejected: ${raw.slice(0, 80)}`);
    assert.equal(mem.has('ark-pilots.run'), false, 'corrupt save should be cleared from storage');
  }

  // Throwing storage (private browsing / SecurityError) must never throw.
  const brokenStorage = {
    getItem() { throw new Error('SecurityError'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  assert.equal(loadSave(brokenStorage, 'ark-pilots.run'), null);
});
