import * as THREE from "three";
import type { Solid } from "./native-geometry";
import { SeeThrough } from "./see-through";

/** One colour laid over a set of elements. `color`: a `#rrggbb` hex. */
export interface ElementTint {
  readonly color: string;
  readonly ids: Iterable<string>;
}

const HEX = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i;
/** See-through enough that the element's own surface, and what is behind it, still read. */
const FILL_OPACITY = 0.55;
/** Below the redline comparison (20, 21), above the model. */
const FIRST_ORDER = 14;

interface Layer {
  readonly root: THREE.Group;
  readonly fill: THREE.MeshBasicMaterial;
  readonly line: THREE.LineBasicMaterial;
  readonly drawn: SeeThrough;
}

/**
 * Colours laid over elements of the live model, one colour per set, as a
 * "colour by" view filter draws them (the installed-status filter, #2291).
 * The model's own materials are never touched: each set is one see-through
 * mesh with its outline, drawn over the elements and never picked, so
 * clearing the filter puts back exactly what was there. Elements the view
 * hides stay hidden.
 */
export class ElementTints {
  private readonly layers: Layer[] = [];
  private tints: readonly { readonly color: THREE.Color; readonly ids: ReadonlySet<string> }[] = [];

  constructor(
    private readonly parent: THREE.Group,
    /** Something was drawn after `set` or `redraw` returned. */
    private readonly changed: () => void,
  ) {}

  /** Lay these colours over their elements; null or empty clears. A colour that isn't `#rrggbb` is refused. */
  set(tints: readonly ElementTint[] | null, solidsOf: (id: string) => readonly Solid[]): void {
    const next = (tints ?? []).map((t) => {
      if (!HEX.test(t.color.trim())) throw new Error(`A tint colour must be #rrggbb, not "${t.color}".`);
      return { color: new THREE.Color().setStyle(t.color.trim()), ids: new Set(t.ids) };
    });
    this.tints = next.filter((t) => t.ids.size > 0);
    this.redraw(solidsOf);
  }

  /** Draw again over the solids as they are now: after an edit, or when the view hides other elements. */
  redraw(solidsOf: (id: string) => readonly Solid[]): void {
    if (this.tints.length === 0 && this.layers.length === 0) return;
    while (this.layers.length < this.tints.length) this.layers.push(this.layer(this.layers.length));
    this.layers.forEach((layer, i) => {
      const tint = this.tints[i];
      if (!tint) return layer.drawn.clear();
      layer.fill.color.copy(tint.color);
      layer.line.color.copy(tint.color);
      const solids: Solid[] = [];
      for (const id of [...tint.ids].sort()) solids.push(...solidsOf(id));
      layer.drawn.draw(solids);
    });
    this.changed();
  }

  /** Element ids now tinted, per colour (`#rrggbb`), once each layer is drawn. For tests and the status line. */
  async drawn(): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const out = new Map<string, ReadonlySet<string>>();
    for (const [i, tint] of this.tints.entries()) {
      const layer = this.layers[i];
      if (layer) out.set(`#${tint.color.getHexString()}`, await layer.drawn.ids());
    }
    return out;
  }

  dispose(): void {
    for (const layer of this.layers) {
      layer.drawn.clear();
      layer.fill.dispose();
      layer.line.dispose();
      this.parent.remove(layer.root);
    }
    this.layers.length = 0;
  }

  private layer(i: number): Layer {
    const root = new THREE.Group();
    root.name = `element-tint-${i}`;
    this.parent.add(root);
    const fill = new THREE.MeshBasicMaterial({ transparent: true, opacity: FILL_OPACITY, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const line = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    return { root, fill, line, drawn: new SeeThrough(root, line, fill, FIRST_ORDER + i * 0.1, this.changed) };
  }
}
