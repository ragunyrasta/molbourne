import { Lines } from 'molstar/lib/mol-geo/geometry/lines/lines';
import { LinesBuilder } from 'molstar/lib/mol-geo/geometry/lines/lines-builder';
import { Mat3, Mat4, Vec3 } from 'molstar/lib/mol-math/linear-algebra';
import { Shape } from 'molstar/lib/mol-model/shape';
import { Structure, StructureElement, StructureProperties, Unit } from 'molstar/lib/mol-model/structure';
import { Grid, Volume } from 'molstar/lib/mol-model/volume';
import { PluginStateObject as SO } from 'molstar/lib/mol-plugin-state/objects';
import type { PluginContext } from 'molstar/lib/mol-plugin/context';
import { StateSelection, StateTransformer } from 'molstar/lib/mol-state';
import { Task } from 'molstar/lib/mol-task';
import { Color } from 'molstar/lib/mol-util/color';
import { ColorScale } from 'molstar/lib/mol-util/color/scale';
import { ParamDefinition as PD } from 'molstar/lib/mol-util/param-definition';

/**
 * Electric field lines (E = -grad φ) traced through an APBS potential map, outside the molecule.
 * Lines start just outside the surface where the field is strongest, keep a minimum distance from
 * each other, and end at the surface, at the edge of the map, or where the field fades.
 */

/** Integration step along a line, in Å. */
const STEP = 0.4;
/** Steps in each direction from a seed, so a line is at most 2 × 160 Å. */
const MAX_STEPS = 400;
/** Lines end this far outside the van der Waals surface; the molecular surface hides the rest. */
const SURFACE_GAP = 0.5;
/** Seeds lie within this distance outside where lines end, in Å. */
const SEED_SHELL = 2;
/** Lines end where the field is weaker than this, in kT/e per Å. */
const MIN_FIELD = 0.01;
/** Shorter lines, mostly short hops between neighboring charged groups, are left out, in Å. */
const MIN_LENGTH = 8;

const OUTSIDE = 0, SEED = 1, INSIDE = 2;

/**
 * The surface's red and blue (Mol*'s red-white-blue), with gray between: white line segments would
 * vanish on the white background where the potential is near zero.
 */
const LINE_COLORS = [Color(0xBF2222), Color(0x999999), Color(0x3361E1)];

export interface FieldLineData {
  /** Each line's points, x y z in Å. */
  lines: Float32Array[];
  /** The potential at each point, in kT/e. */
  potentials: Float32Array[];
}

export interface FieldLineOptions {
  maxLines: number;
  /** Least distance between lines, in Å. */
  separation: number;
}

export function traceFieldLines(volume: Volume, structure: Structure, options: FieldLineOptions): FieldLineData {
  const grid = volume.grid;
  const { dimensions, dataOffset } = grid.cells.space;
  const [nx, ny, nz] = dimensions;
  const toCartesian = Grid.getGridToCartesianTransform(grid);
  const toGrid = Mat4.invert(Mat4(), toCartesian);
  // The gradient comes per grid step; in Å, it is J^-T times that, where J maps grid steps to Å.
  const gradientToCartesian = Mat3.transpose(Mat3(), Mat3.fromMat4(Mat3(), toGrid));
  const linear = Mat3.fromMat4(Mat3(), toCartesian);
  const getGradient = Grid.makeGetInterpolatedGradient(grid);
  const getPotential = Grid.makeGetTrilinearlyInterpolated(grid, 'none');
  const mask = surfaceMask(grid, structure, toGrid, linear);

  const q = Vec3(), g = Vec3();
  /** The unit field direction at p (times sign) into out; false outside the map or where the field fades. */
  const direction = (p: Vec3, sign: number, out: Vec3) => {
    Vec3.transformMat4(q, p, toGrid);
    if (q[0] < 1 || q[0] > nx - 2 || q[1] < 1 || q[1] > ny - 2 || q[2] < 1 || q[2] > nz - 2) return false;
    if (!getGradient(q, g)) return false;
    Vec3.transformMat3(out, g, gradientToCartesian);
    const magnitude = Vec3.magnitude(out);
    if (!(magnitude >= MIN_FIELD)) return false;
    Vec3.scale(out, out, -sign / magnitude);
    return true;
  };
  const maskAt = (p: Vec3) => {
    Vec3.transformMat4(q, p, toGrid);
    const i = Math.round(q[0]), j = Math.round(q[1]), k = Math.round(q[2]);
    if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nz) return OUTSIDE;
    return mask[dataOffset(i, j, k)];
  };

  const occupancy = new Occupancy(grid, toCartesian, options.separation / 2);

  // Seeds: grid points just outside the surface, strongest field first.
  const seeds: { position: Vec3; strength: number }[] = [];
  const spacing = Math.min(...[0, 1, 2].map(axis => Vec3.magnitude(Vec3.create(linear[axis * 3], linear[axis * 3 + 1], linear[axis * 3 + 2]))));
  const stride = Math.max(1, Math.round(1 / spacing));
  const d = Vec3();
  for (let k = 1; k < nz - 1; k += stride) {
    for (let j = 1; j < ny - 1; j += stride) {
      for (let i = 1; i < nx - 1; i += stride) {
        if (mask[dataOffset(i, j, k)] !== SEED) continue;
        const position = Vec3.transformMat4(Vec3(), Vec3.create(i, j, k), toCartesian);
        Vec3.transformMat4(q, position, toGrid);
        if (!getGradient(q, g)) continue;
        Vec3.transformMat3(d, g, gradientToCartesian);
        seeds.push({ position, strength: Vec3.magnitude(d) });
      }
    }
  }
  seeds.sort((a, b) => b.strength - a.strength);

  const lines: Float32Array[] = [];
  const potentials: Float32Array[] = [];
  const p = Vec3(), mid = Vec3(), d1 = Vec3(), d2 = Vec3();
  for (const seed of seeds) {
    if (lines.length >= options.maxLines) break;
    if (seed.strength < MIN_FIELD || !occupancy.isFree(seed.position)) continue;
    const id = lines.length + 1;
    const halves: number[][] = [];
    for (const sign of [-1, 1]) {
      const points: number[] = [];
      Vec3.copy(p, seed.position);
      for (let step = 0; step < MAX_STEPS; step++) {
        // Midpoint (second-order Runge-Kutta) step.
        if (!direction(p, sign, d1)) break;
        Vec3.scaleAndAdd(mid, p, d1, STEP / 2);
        if (!direction(mid, sign, d2)) break;
        Vec3.scaleAndAdd(p, p, d2, STEP);
        const inside = maskAt(p) === INSIDE;
        if (!inside && occupancy.isTaken(p, id)) break;
        points.push(p[0], p[1], p[2]);
        if (inside) break;
      }
      halves.push(points);
    }
    const [back, forward] = halves;
    const count = back.length / 3 + 1 + forward.length / 3;
    if ((count - 1) * STEP < MIN_LENGTH) continue;
    // The backward half reversed, the seed, then the forward half.
    const line = new Float32Array(count * 3);
    for (let i = back.length - 3, o = 0; i >= 0; i -= 3, o += 3) line.set(back.slice(i, i + 3), o);
    line.set(seed.position, back.length);
    line.set(forward, back.length + 3);
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      Vec3.fromArray(p, line, i * 3);
      values[i] = getPotential(p);
      occupancy.take(p, id);
    }
    lines.push(line);
    potentials.push(values);
  }
  return { lines, potentials };
}

/**
 * For each grid point: INSIDE within the van der Waals radius plus SURFACE_GAP of an atom, SEED
 * within SEED_SHELL more, OUTSIDE elsewhere.
 */
function surfaceMask(grid: Grid, structure: Structure, toGrid: Mat4, linear: Mat3) {
  const { dimensions, dataOffset } = grid.cells.space;
  const mask = new Uint8Array(dimensions[0] * dimensions[1] * dimensions[2]);
  // How many grid steps one Å spans along each axis, to bound the points near an atom.
  const perAngstrom = [0, 1, 2].map(axis => Vec3.magnitude(Vec3.create(toGrid[axis], toGrid[axis + 4], toGrid[axis + 8])));
  const center = Vec3(), position = Vec3(), offset = Vec3(), cell = Vec3();
  const loc = StructureElement.Location.create(structure);
  for (const unit of structure.units) {
    if (!Unit.isAtomic(unit)) continue;
    loc.unit = unit;
    for (let e = 0; e < unit.elements.length; e++) {
      loc.element = unit.elements[e];
      Vec3.set(position, StructureProperties.atom.x(loc), StructureProperties.atom.y(loc), StructureProperties.atom.z(loc));
      const inner = StructureProperties.atom.vdw_radius(loc) + SURFACE_GAP;
      const outer = inner + SEED_SHELL;
      Vec3.transformMat4(center, position, toGrid);
      const lo = [0, 1, 2].map(a => Math.max(0, Math.floor(center[a] - outer * perAngstrom[a])));
      const hi = [0, 1, 2].map(a => Math.min(dimensions[a] - 1, Math.ceil(center[a] + outer * perAngstrom[a])));
      for (let k = lo[2]; k <= hi[2]; k++) {
        for (let j = lo[1]; j <= hi[1]; j++) {
          for (let i = lo[0]; i <= hi[0]; i++) {
            Vec3.set(cell, i - center[0], j - center[1], k - center[2]);
            const distance = Vec3.magnitude(Vec3.transformMat3(offset, cell, linear));
            const index = dataOffset(i, j, k);
            if (distance <= inner) mask[index] = INSIDE;
            else if (distance <= outer && mask[index] === OUTSIDE) mask[index] = SEED;
          }
        }
      }
    }
  }
  return mask;
}

/** Which line passes through each cell of a coarse grid over the map, to keep lines apart. */
class Occupancy {
  private readonly min = Vec3();
  private readonly size: number[];
  private readonly cells: Int32Array;

  constructor(grid: Grid, toCartesian: Mat4, private readonly cellSize: number) {
    const [nx, ny, nz] = grid.cells.space.dimensions;
    const max = Vec3.create(-Infinity, -Infinity, -Infinity);
    Vec3.set(this.min, Infinity, Infinity, Infinity);
    const corner = Vec3();
    for (const i of [0, nx - 1]) for (const j of [0, ny - 1]) for (const k of [0, nz - 1]) {
      Vec3.transformMat4(corner, Vec3.create(i, j, k), toCartesian);
      Vec3.min(this.min, this.min, corner);
      Vec3.max(max, max, corner);
    }
    this.size = [0, 1, 2].map(a => Math.ceil((max[a] - this.min[a]) / cellSize) + 1);
    this.cells = new Int32Array(this.size[0] * this.size[1] * this.size[2]);
  }

  private index(p: Vec3, di = 0, dj = 0, dk = 0) {
    const i = Math.floor((p[0] - this.min[0]) / this.cellSize) + di;
    const j = Math.floor((p[1] - this.min[1]) / this.cellSize) + dj;
    const k = Math.floor((p[2] - this.min[2]) / this.cellSize) + dk;
    if (i < 0 || j < 0 || k < 0 || i >= this.size[0] || j >= this.size[1] || k >= this.size[2]) return -1;
    return i + this.size[0] * (j + this.size[1] * k);
  }

  /** Whether another line passes through p's cell. */
  isTaken(p: Vec3, line: number) {
    const index = this.index(p);
    return index >= 0 && this.cells[index] !== 0 && this.cells[index] !== line;
  }

  /** Whether no line passes through p's cell or the cells around it. */
  isFree(p: Vec3) {
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const index = this.index(p, di, dj, dk);
      if (index >= 0 && this.cells[index] !== 0) return false;
    }
    return true;
  }

  take(p: Vec3, line: number) {
    const index = this.index(p);
    if (index >= 0 && this.cells[index] === 0) this.cells[index] = line;
  }
}

/** Lines with each segment colored by the potential at its middle, on the surface's scale. */
function fieldLineShape(data: FieldLineData, range: number): Shape<Lines> {
  const scale = ColorScale.create({ listOrName: LINE_COLORS, domain: [-range, range] });
  const builder = LinesBuilder.create(4096, 4096);
  const colors: Color[] = [];
  const labels: string[] = [];
  data.lines.forEach((line, l) => {
    const values = data.potentials[l];
    for (let i = 0; i + 1 < values.length; i++) {
      const o = i * 3;
      builder.add(line[o], line[o + 1], line[o + 2], line[o + 3], line[o + 4], line[o + 5], colors.length);
      const potential = (values[i] + values[i + 1]) / 2;
      colors.push(scale.color(potential));
      labels.push(`Field line ${l + 1} | potential ${potential.toFixed(2)} kT/e`);
    }
  });
  return Shape.create('Field lines', data, builder.getLines(), g => colors[g] ?? Color(0xffffff), () => 1, g => labels[g] ?? 'Field line');
}

export const FieldLinesParams = {
  structure: PD.ValueRef<Structure>(
    (ctx: PluginContext) => ctx.state.data.select(StateSelection.Generators.ofType(SO.Molecule.Structure))
      .filter(c => c.obj?.data)
      .map(c => [c.transform.ref, c.obj?.label ?? '<unknown>'] as [string, string]),
    (ref, getData) => getData(ref),
    { description: 'The structure the potential was computed for; lines end at its surface.' },
  ),
  maxLines: PD.Numeric(300, { min: 10, max: 2000, step: 10 }, { description: 'The most lines to draw.' }),
  separation: PD.Numeric(2, { min: 1, max: 10, step: 0.5 }, { description: 'The least distance between lines, in Å.' }),
  range: PD.Numeric(5, { min: 0.1, max: 100, step: 0.1 }, { description: 'Potential in kT/e at which lines are fully red (negative) or blue (positive).' }),
};
export type FieldLinesProps = PD.Values<typeof FieldLinesParams>;

const Transform = StateTransformer.builderFactory('molbourne');

/** Field lines of a potential map, as a shape that Mol*'s ShapeRepresentation3D draws. */
export const FieldLines3D = Transform({
  name: 'field-lines',
  display: { name: 'Field Lines', description: 'Electric field lines of an electrostatic potential map.' },
  from: SO.Volume.Data,
  to: SO.Shape.Provider,
  params: FieldLinesParams,
})({
  canAutoUpdate() {
    return true;
  },
  apply({ a, params }) {
    return Task.create('Field lines', async () => {
      const data = traceFieldLines(a.data, params.structure.getValue(), params);
      const description = `${data.lines.length} line${data.lines.length === 1 ? '' : 's'}`;
      return new SO.Shape.Provider({
        label: 'Field lines',
        data,
        params: Lines.Params,
        getShape: (_, d: FieldLineData) => fieldLineShape(d, params.range),
        geometryUtils: Lines.Utils,
      }, { label: 'Field lines', description });
    });
  },
});
