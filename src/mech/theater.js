// The 3D arena as the game uses it: made once, filled while the player packs, and on screen only during a battle.
import { worn } from '../core/grid.js';
import { fit } from '../ui/dom.js';
import { Arena } from './arena.js';
import { MechBattle } from './battle3d.js';
import { FRAMES } from './frames.js';
import { turn } from './gate.js';
import { createView } from './render.js';
import { placeOf } from './places.js';
import { escort } from './roster.js';

let arena, canvas, opening;

function teardown(target = arena, loseContext = false) {
  if (!target) return;
  const el = target.view?.renderer?.domElement;
  try { target.dispose(loseContext); } catch (e) { console.warn('Arena disposal failed.', e); }
  el?.remove?.();
  if (arena === target) { arena = null; canvas = null; }
}

async function open(frames, place) {
  let view, maps, next;
  try {
    view = createView(42, {
      onLost: () => {
        // Between battles the canvas is detached; drop the lost singleton so the next fight starts fresh (or falls back to 2D).
        if (arena === next && !canvas?.isConnected) teardown(next, false);
      },
      onRestored: () => {
        if (arena === next) {
          next.restore();
          size();
        }
      },
    });
    maps = await view.reflections();
    await turn();
    next = new Arena(frames, place, view, maps);
    arena = next;
    canvas = view.renderer.domElement;
    size();
  } catch (e) {
    if (next) teardown(next, true);
    else {
      maps?.dispose?.();
      view?.dispose(true);
    }
    throw e;
  }
}

function size() { fit(); arena?.resize(Math.min(innerWidth / 1600, innerHeight / 900)); }
addEventListener('resize', size);

/** Load whatever these two builds need and don't have yet. The round decides where they meet. */
export async function prepare(mine, foe) {
  await turn();
  const frames = [mine.cls, foe.cls], place = placeOf(mine.round);
  if (arena?.view.lost) teardown(arena, false);
  if (!arena) await (opening ??= open(frames, place).finally(() => { opening = null; }));
  const current = arena;
  try {
    await current.ready;
    if (current.view.lost) throw new Error('WebGL context lost during arena preparation.');
    await current.prepare(frames, [mine, foe].flatMap(b => [...worn(b.items), ...escort(b.items)]).map(i => i.id), place);
  } catch (e) { // give the graphics card back, so that the next try starts clean
    if (arena === current) teardown(current, true);
    throw e;
  }
}

/** Explain a slow first visit in the element that `el()` returns. Returns a function that stops. */
export const progress = el => arena?.view.progress(el);

/** A battle of the game in the arena. `prepare` must have finished for the same two builds. */
export class Showdown extends MechBattle {
  constructor(app, foe, seed, done) {
    super(app, { ...foe, name: FRAMES[foe.cls].foe }, seed, b => { this.el.classList.remove('live'); done(b); }, arena);
  }
  mount() {
    this.arena.calm = this.app.settings.still;
    document.body.prepend(canvas); document.body.classList.add('fighting');
    size();
    super.mount();
    this.el.classList.add('mech');
    this.ready = setTimeout(() => this.start(), this.app.settings.still ? 200 : 900); // a moment to see who is fighting
  }
  unmount() {
    clearTimeout(this.ready);
    super.unmount();
    canvas?.remove();
    document.body.classList.remove('fighting');
    if (this.arena?.view.lost) teardown(this.arena, false);
  }
}
