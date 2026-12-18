import { invoke } from '@tauri-apps/api/core';
import type { StructureRef } from 'molstar/lib/mol-plugin-state/manager/structure/hierarchy-state';
import { MAX_PDB_ATOMS, PdbAtom, pdbAtoms, toPdb } from './pdb';
import type { SceneActions } from './scene';

/** pdb2pqr's force fields. PARSE, its default, is also the usual choice for APBS. */
export const FORCE_FIELDS = ['PARSE', 'AMBER', 'CHARMM', 'PEOEPB', 'SWANSON', 'TYL06'] as const;
const DEFAULT_FORCE_FIELD = 'PARSE';
const DEFAULT_PH = 7;
/** The potential's color scale runs from -range (red) to +range (blue), in kT/e. */
const DEFAULT_RANGE = 5;

/** What `run_pdb2pqr` and `run_apbs` (src-tauri/src/electrostatics.rs) return. */
interface Pdb2pqrResult {
  pqr: string;
  warnings: string[];
}
interface ApbsResult extends Pdb2pqrResult {
  /** The potential map in OpenDX format, in kT/e. */
  dx: string;
}

export interface ChargeOptions {
  structure?: string;
  selection?: string;
  forceField?: string;
  ph?: number;
}

/**
 * Runs pdb2pqr on one loaded structure (or the part the selection matches): hydrogens added,
 * protonation states from PROPKA at the pH, and a charge and radius for each atom. The result is
 * added as a new structure (e.g. 1CBS-PQR), colored by partial charge.
 */
export async function assignCharges(scene: SceneActions, options: ChargeOptions) {
  const input = await prepare(scene, options);
  const result = await invoke<Pdb2pqrResult>('run_pdb2pqr', { pdb: input.pdb, forceField: input.forceField, ph: input.ph });
  const added = await scene.loadStructureText(result.pqr, `${input.name}-PQR`, 'pqr');
  await scene.colorStructureBy(added, 'partial-charge');
  return summary(scene, input, result, added);
}

/**
 * Runs pdb2pqr and then APBS on one loaded structure (or the part the selection matches). Adds the
 * prepared structure as with assignCharges, with a molecular surface colored by the potential.
 */
export async function computeElectrostatics(scene: SceneActions, options: ChargeOptions & { range?: number }) {
  const range = options.range ?? DEFAULT_RANGE;
  if (!(range > 0 && Number.isFinite(range))) throw new Error('range must be a positive number of kT/e, e.g. 5.');
  const input = await prepare(scene, options);
  const result = await invoke<ApbsResult>('run_apbs', { pdb: input.pdb, forceField: input.forceField, ph: input.ph });
  const added = await scene.loadStructureText(result.pqr, `${input.name}-PQR`, 'pqr');
  await scene.showPotential(added, result.dx, range);
  return {
    ...summary(scene, input, result, added),
    surface_colors: `red at -${range} kT/e or below, white at 0, blue at +${range} kT/e or above`,
  };
}

/** Checks the options and writes the atoms as PDB text, each atom once. */
async function prepare(scene: SceneActions, options: ChargeOptions) {
  const forceField = (options.forceField ?? DEFAULT_FORCE_FIELD).trim().toUpperCase();
  if (!(FORCE_FIELDS as readonly string[]).includes(forceField)) {
    throw new Error(`Unknown force field '${options.forceField}'. Use one of: ${FORCE_FIELDS.join(', ')}.`);
  }
  const ph = options.ph ?? DEFAULT_PH;
  if (!(ph >= 0 && ph <= 14)) throw new Error('ph must be a number from 0 to 14.');
  const { name, loci } = await scene.structureAtoms(options.structure, options.selection);
  const { atoms, leftOut } = eachAtomOnce(pdbAtoms(loci));
  if (atoms.length === 0) throw new Error(`The selection matched no atoms in ${name}.`);
  if (atoms.length > MAX_PDB_ATOMS) {
    throw new Error(`pdb2pqr can take at most ${MAX_PDB_ATOMS.toLocaleString('en-US')} atoms, and ${name} has `
      + `${atoms.length.toLocaleString('en-US')}; pass a selection, such as one chain.`);
  }
  return { name, atoms, leftOut, forceField, ph, pdb: toPdb(atoms) };
}

/**
 * The atoms with alternate locations and copies left out: pdb2pqr expects each atom once, but a
 * structure can hold an atom at several alternate locations, and a biological assembly built by
 * symmetry repeats whole chains under the same chain ID. The first of each is kept.
 */
function eachAtomOnce(all: PdbAtom[]) {
  const seen = new Set<string>();
  const atoms: PdbAtom[] = [];
  for (const atom of all) {
    const key = `${atom.chain}|${atom.resSeq}|${atom.insCode}|${atom.resName}|${atom.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    atoms.push({ ...atom, altLoc: '' });
  }
  return { atoms, leftOut: all.length - atoms.length };
}

function summary(scene: SceneActions, input: Awaited<ReturnType<typeof prepare>>, result: Pdb2pqrResult, added: StructureRef) {
  const charges = pqrCharges(result.pqr);
  return {
    structure: scene.nameOf(added),
    made_from: input.name,
    force_field: input.forceField,
    ph: input.ph,
    atoms_sent: input.atoms.length,
    ...(input.leftOut > 0 ? { duplicate_atoms_left_out: input.leftOut } : {}),
    atoms_with_charges: charges.length,
    net_charge: round(charges.reduce((sum, q) => sum + q, 0)),
    ...(result.warnings.length > 0 ? { pdb2pqr_warnings: result.warnings } : {}),
  };
}

/** The charge column (55–62) of each atom record in PQR text written by pdb2pqr. */
export function pqrCharges(pqr: string): number[] {
  return pqr.split('\n')
    .filter(line => line.startsWith('ATOM') || line.startsWith('HETATM'))
    .map(line => Number(line.slice(54, 62)))
    .filter(Number.isFinite);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}
