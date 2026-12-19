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
 * Lines start just outside the surface and end at the surface, at the edge of the map, or where the
 * field fades. Two ways to choose where they start:
 * - even: strongest field first, each line kept a minimum distance from the others, so lines are
 *   spread evenly over the strong-field regions and their crowding doesn't follow field strength;
 * - proportional: as many lines through each patch of surface as the field's flux through it
 *   (E·n), with no minimum distance, so lines crowd where the field is strong, as in Faraday's
 *   pictures. A line that leaves the surface and comes back to it is counted once, where it starts.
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

/**
 * The surface's red and blue (Mol*'s red-white-blue), with gray between: white line segments would
 * vanish on the white background where the potential is near zero.
 */
const LINE_COLORS = [Color(0xBF2222), Color(0x999999), Color(0x3361E1)];

export const FIELD_LINE_MODES = ['even', 'proportional'] as const;
export type FieldLineMode = typeof FIELD_LINE_MODES[number];

export interface FieldLineData {
  /** Each line's points, x y z in Å. */
  lines: Float32Array[];
  /** The potential at each point, in kT/e. */
  potentials: Float32Array[];
}

export interface FieldLineOptions {
  /** The most lines to draw (even), or about how many (proportional). */
  maxLines: number;
  /** Least distance between lines, in Å (even only). */
  separation: number;
  /** Missing in sessions saved before proportional lines existed, which means even. */
  mode?: FieldLineMode;
}

interface Seed {
  position: Vec3;
  /** Field strength (even) or flux density E·n, positive where the field leaves the surface (proportional). */
  strength: number;
}

/** Why one half of a line stopped: it reached the surface, or anything else. */
type End = 'surface' | 'other';

export function traceFieldLines(volume: Volume, structure: Structure, options: FieldLineOptions): FieldLineData {
  const grid = volume.grid;
  const { dimensions, dataOffset } = grid.cells.space;
  const [nx, ny, nz] = dimensions;
  const toCartesian = Grid.getGridToCartesianTransform(grid);
  const toGrid = Mat4.invert(Mat4(), toCartesian);
  // A gradient comes per grid step; in Å, it is J^-T times that, where J maps grid steps to Å.
  const gradientToCartesian = Mat3.transpose(Mat3(), Mat3.fromMat4(Mat3(), toGrid));
  const linear = Mat3.fromMat4(Mat3(), toCartesian);
  const axisLengths = [0, 1, 2].map(axis => Vec3.magnitude(Vec3.create(linear[axis * 3], linear[axis * 3 + 1], linear[axis * 3 + 2])));
  const getGradient = Grid.makeGetInterpolatedGradient(grid);
  const getPotential = Grid.makeGetTrilinearlyInterpolated(grid, 'none');
  // Reaching one grid step past the seed shell gives every seed finite neighbors for the normal.
  const distance = surfaceDistance(grid, structure, toGrid, linear, SURFACE_GAP + SEED_SHELL + Math.max(...axisLengths));
  const isSeed = (d: number) => d > SURFACE_GAP && d <= SURFACE_GAP + SEED_SHELL;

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
  const insideAt = (p: Vec3) => {
    Vec3.transformMat4(q, p, toGrid);
    const i = Math.round(q[0]), j = Math.round(q[1]), k = Math.round(q[2]);
    if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nz) return false;
    return distance[dataOffset(i, j, k)] <= SURFACE_GAP;
  };

  // Candidate seeds: grid points in the shell just outside the surface, about 1 Å apart.
  const proportional = options.mode === 'proportional';
  const candidates: Seed[] = [];
  const stride = Math.max(1, Math.round(1 / Math.min(...axisLengths)));
  const field = Vec3(), normal = Vec3();
  for (let k = 1; k < nz - 1; k += stride) {
    for (let j = 1; j < ny - 1; j += stride) {
      for (let i = 1; i < nx - 1; i += stride) {
        if (!isSeed(distance[dataOffset(i, j, k)])) continue;
        const position = Vec3.transformMat4(Vec3(), Vec3.create(i, j, k), toCartesian);
        Vec3.transformMat4(q, position, toGrid);
        if (!getGradient(q, g)) continue;
        // E = -grad φ.
        Vec3.negate(field, Vec3.transformMat3(field, g, gradientToCartesian));
        if (!proportional) {
          candidates.push({ position, strength: Vec3.magnitude(field) });
          continue;
        }
        // The outward normal: the gradient of the distance to the surface.
        Vec3.set(g,
          distance[dataOffset(i + 1, j, k)] - distance[dataOffset(i - 1, j, k)],
          distance[dataOffset(i, j + 1, k)] - distance[dataOffset(i, j - 1, k)],
          distance[dataOffset(i, j, k + 1)] - distance[dataOffset(i, j, k - 1)]);
        Vec3.normalize(normal, Vec3.transformMat3(normal, g, gradientToCartesian));
        const flux = Vec3.dot(field, normal);
        if (Number.isFinite(flux)) candidates.push({ position, strength: flux });
      }
    }
  }

  const p = Vec3(), mid = Vec3(), d1 = Vec3(), d2 = Vec3();
  /** Traces one half of a line from a seed, along the field (sign 1) or against it (sign -1). */
  const traceHalf = (seed: Vec3, sign: number, occupancy?: Occupancy, id = 0) => {
    const points: number[] = [];
    let end: End = 'other';
    Vec3.copy(p, seed);
    for (let step = 0; step < MAX_STEPS; step++) {
      // Midpoint (second-order Runge-Kutta) step.
      if (!direction(p, sign, d1)) break;
      Vec3.scaleAndAdd(mid, p, d1, STEP / 2);
      if (!direction(mid, sign, d2)) break;
      Vec3.scaleAndAdd(p, p, d2, STEP);
      const inside = insideAt(p);
      if (!inside && occupancy?.isTaken(p, id)) break;
      points.push(p[0], p[1], p[2]);
      if (inside) {
        end = 'surface';
        break;
      }
    }
    return { points, end };
  };
  /** Joins the backward half reversed, the seed, and the forward half; undefined when too short. */
  const join = (back: number[], seed: Vec3, forward: number[]) => {
    const count = back.length / 3 + 1 + forward.length / 3;
    if ((count - 1) * STEP < MIN_LENGTH) return undefined;
    const line = new Float32Array(count * 3);
    for (let i = back.length - 3, o = 0; i >= 0; i -= 3, o += 3) line.set(back.slice(i, i + 3), o);
    line.set(seed, back.length);
    line.set(forward, back.length + 3);
    return line;
  };
  const potentialsOf = (line: Float32Array) => {
    const values = new Float32Array(line.length / 3);
    for (let i = 0; i < values.length; i++) values[i] = getPotential(Vec3.fromArray(p, line, i * 3));
    return values;
  };

  /**
   * Where a candidate's n-th line starts: the candidate itself first, then points spread over its
   * cell (stride grid steps wide) by a low-discrepancy sequence, or undefined inside the surface.
   */
  const startOf = (seed: Seed, n: number) => {
    if (n === 0) return seed.position;
    Vec3.transformMat4(q, seed.position, toGrid);
    for (let axis = 0; axis < 3; axis++) q[axis] += stride * (((0.5 + n * R3[axis]) % 1) - 0.5);
    const start = Vec3.transformMat4(Vec3(), q, toCartesian);
    return insideAt(start) ? undefined : start;
  };

  const lines = proportional ? proportionalLines(candidates, options.maxLines, startOf, traceHalf, join) : evenLines();
  return { lines, potentials: lines.map(potentialsOf) };

  function evenLines() {
    candidates.sort((a, b) => b.strength - a.strength);
    const occupancy = new Occupancy(grid, toCartesian, options.separation / 2);
    const result: Float32Array[] = [];
    for (const seed of candidates) {
      if (result.length >= options.maxLines) break;
      if (seed.strength < MIN_FIELD || !occupancy.isFree(seed.position)) continue;
      const id = result.length + 1;
      const back = traceHalf(seed.position, -1, occupancy, id);
      const forward = traceHalf(seed.position, 1, occupancy, id);
      const line = join(back.points, seed.position, forward.points);
      if (!line) continue;
      for (let i = 0; i < line.length; i += 3) occupancy.take(Vec3.fromArray(p, line, i), id);
      result.push(line);
    }
    return result;
  }
}

/** Steps of the R3 low-discrepancy sequence: powers of 1/φ₃, where φ₃ is the root of x⁴ = x + 1. */
const R3 = (() => {
  let phi = 2;
  for (let i = 0; i < 30; i++) phi = Math.pow(1 + phi, 1 / 4);
  return [1 / phi, 1 / phi ** 2, 1 / phi ** 3];
})();

type StartOf = (seed: Seed, n: number) => Vec3 | undefined;
type TraceHalf = (seed: Vec3, sign: number) => { points: number[]; end: End };
type Join = (back: number[], seed: Vec3, forward: number[]) => Float32Array | undefined;

/**
 * Lines in proportion to the flux through the seed shell: each candidate stands for its patch of
 * the shell, so the number of lines starting there follows |E·n|. Seeds are picked by systematic
 * sampling along the candidates (deterministic, so a session traces the same lines again); a
 * candidate whose share calls for several lines starts them from points spread over its cell. A line
 * through a seed where the field enters the surface is kept only if it doesn't come from the
 * surface, because then it was counted where it left. Lines too short to show, and those dropped,
 * still use their share, so the lines drawn stay in proportion; the rate is raised once to bring
 * the number drawn near the number asked for.
 */
function proportionalLines(candidates: Seed[], wanted: number, startOf: StartOf, traceHalf: TraceHalf, join: Join) {
  const total = candidates.reduce((sum, c) => sum + Math.abs(c.strength), 0);
  if (!(total > 0)) return [];
  const trace = (linesPerFlux: number) => {
    const result: Float32Array[] = [];
    let next = 0.5;
    let accumulated = 0;
    for (const seed of candidates) {
      accumulated += Math.abs(seed.strength) * linesPerFlux;
      let count = 0;
      while (next <= accumulated) {
        next++;
        count++;
      }
      if (Math.abs(seed.strength) < MIN_FIELD) continue;
      for (let n = 0; n < count; n++) {
        const start = startOf(seed, n);
        if (!start) continue;
        const back = traceHalf(start, -1);
        if (seed.strength < 0 && back.end === 'surface') continue;
        const forward = traceHalf(start, 1);
        const line = join(back.points, start, forward.points);
        if (line) result.push(line);
      }
    }
    return result;
  };
  const rate = wanted / total;
  const first = trace(rate);
  if (first.length === 0 || first.length >= 0.9 * wanted) return first;
  return trace(rate * wanted / first.length);
}

/**
 * For each grid point, the distance in Å from the nearest atom's van der Waals surface (negative
 * inside an atom), out to reach; Infinity farther away.
 */
function surfaceDistance(grid: Grid, structure: Structure, toGrid: Mat4, linear: Mat3, reach: number) {
  const { dimensions, dataOffset } = grid.cells.space;
  const distance = new Float32Array(dimensions[0] * dimensions[1] * dimensions[2]).fill(Infinity);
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
      const radius = StructureProperties.atom.vdw_radius(loc);
      const outer = radius + reach;
      Vec3.transformMat4(center, position, toGrid);
      const lo = [0, 1, 2].map(a => Math.max(0, Math.floor(center[a] - outer * perAngstrom[a])));
      const hi = [0, 1, 2].map(a => Math.min(dimensions[a] - 1, Math.ceil(center[a] + outer * perAngstrom[a])));
      for (let k = lo[2]; k <= hi[2]; k++) {
        for (let j = lo[1]; j <= hi[1]; j++) {
          for (let i = lo[0]; i <= hi[0]; i++) {
            Vec3.set(cell, i - center[0], j - center[1], k - center[2]);
            const d = Vec3.magnitude(Vec3.transformMat3(offset, cell, linear)) - radius;
            if (d > reach) continue;
            const index = dataOffset(i, j, k);
            if (d < distance[index]) distance[index] = d;
          }
        }
      }
    }
  }
  return distance;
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
  mode: PD.Select<FieldLineMode>('even', [['even', 'Even'], ['proportional', 'Proportional to field']], {
    description: 'Even: lines kept apart, strongest field first. Proportional: lines crowd where the field is strong, in proportion to its flux through the surface.',
  }),
  maxLines: PD.Numeric(300, { min: 10, max: 2000, step: 10 }, { description: 'The most lines to draw (even), or about how many (proportional).' }),
  separation: PD.Numeric(2, { min: 1, max: 10, step: 0.5 }, { description: 'The least distance between lines, in Å (even only).' }),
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
      const description = `${data.lines.length} line${data.lines.length === 1 ? '' : 's'}${params.mode === 'proportional' ? ', proportional' : ''}`;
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
