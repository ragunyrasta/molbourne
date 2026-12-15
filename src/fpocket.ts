import { invoke } from '@tauri-apps/api/core';
import { StructureElement, StructureProperties as P, Unit } from 'molstar/lib/mol-model/structure';
import type { SceneActions } from './scene';

/** PDB serial numbers have five digits, and fpocket's results refer to atoms by serial number. */
const MAX_ATOMS = 99_999;

const DEFAULT_MAX_POCKETS = 10;

/** One pocket as `run_fpocket` (src-tauri/src/fpocket.rs) returns it. */
interface FpocketPocket {
  /** fpocket's rank; 1 has the best score. */
  number: number;
  /** fpocket's descriptors with its own names, e.g. ["Druggability Score", 0.888]. */
  properties: [string, number][];
  /** Serial numbers of the atoms lining the pocket, from the PDB text that was sent. */
  atoms: number[];
}

/** The fields of one ATOM or HETATM record. */
export interface PdbAtom {
  hetatm: boolean;
  name: string;
  altLoc: string;
  resName: string;
  chain: string;
  resSeq: number;
  insCode: string;
  x: number;
  y: number;
  z: number;
  occupancy: number;
  bFactor: number;
  element: string;
}

/**
 * Runs fpocket on one loaded structure (or the part the selection matches) and describes its best
 * pockets: fpocket's descriptors, the residues lining each pocket, and a PyMOL selection of those
 * residues for show, color and focus.
 */
export async function findPockets(scene: SceneActions, structure?: string, selection?: string, maxPockets = DEFAULT_MAX_POCKETS) {
  if (!(Number.isInteger(maxPockets) && maxPockets >= 1)) throw new Error('max_pockets must be a whole number of at least 1.');
  const { name, loci } = await scene.structureAtoms(structure, selection);
  const atoms = pdbAtoms(loci);
  if (atoms.length === 0) throw new Error(`The selection matched no atoms in ${name}.`);
  if (atoms.length > MAX_ATOMS) {
    throw new Error(`fpocket can take at most ${MAX_ATOMS.toLocaleString('en-US')} atoms, and ${name} has `
      + `${atoms.length.toLocaleString('en-US')}; pass a selection, such as one chain.`);
  }
  const pockets = await invoke<FpocketPocket[]>('run_fpocket', { pdb: toPdb(atoms) });
  return {
    structure: name,
    atoms_analyzed: atoms.length,
    pockets_found: pockets.length,
    pockets: pockets.slice(0, maxPockets).map(pocket => {
      // Serial numbers count from 1 in the order the atoms were written.
      const residues = liningResidues(pocket.atoms.map(serial => atoms[serial - 1]).filter(a => a !== undefined));
      return {
        pocket: pocket.number,
        properties: Object.fromEntries(pocket.properties),
        residues: residueLabels(residues),
        // An empty selection would mean everything to the other tools.
        ...(residues.length > 0 ? { selection: residueSelection(residues) } : {}),
      };
    }),
  };
}

/** The atoms in the loci as PDB records, in the order fpocket will number them. */
export function pdbAtoms(loci: StructureElement.Loci): PdbAtom[] {
  const atoms: PdbAtom[] = [];
  StructureElement.Loci.forEachLocation(loci, loc => {
    if (!Unit.isAtomic(loc.unit)) return;
    atoms.push({
      // fpocket drops most HETATM records, so modified residues in a chain (e.g. MSE) stay ATOMs and
      // count as protein; ligands, ions and water are HETATMs, as in a PDB file.
      hetatm: P.entity.type(loc) !== 'polymer',
      name: P.atom.auth_atom_id(loc),
      altLoc: P.atom.label_alt_id(loc),
      resName: P.atom.label_comp_id(loc),
      chain: P.chain.auth_asym_id(loc),
      resSeq: P.residue.auth_seq_id(loc),
      insCode: P.residue.pdbx_PDB_ins_code(loc),
      x: P.atom.x(loc),
      y: P.atom.y(loc),
      z: P.atom.z(loc),
      occupancy: P.atom.occupancy(loc),
      bFactor: P.atom.B_iso_or_equiv(loc),
      element: P.atom.type_symbol(loc),
    });
  });
  return atoms;
}

/**
 * PDB text with the atoms' serial numbers counting from 1. Fields too long for PDB's fixed columns
 * (chain IDs, residue names and numbers) are cut short; that changes nothing for fpocket's results,
 * which are mapped back to the atoms by serial number.
 */
export function toPdb(atoms: PdbAtom[]): string {
  const records = atoms.map((a, i) => (a.hetatm ? 'HETATM' : 'ATOM  ')
    + String(i + 1).padStart(5)
    + ' '
    + atomName(a.name, a.element)
    + column(a.altLoc, 1)
    + a.resName.slice(0, 3).padStart(3)
    + ' '
    + column(a.chain, 1)
    + String(a.resSeq).slice(-4).padStart(4)
    + column(a.insCode, 1)
    + '   '
    + coordinate(a.x) + coordinate(a.y) + coordinate(a.z)
    + decimal(a.occupancy) + decimal(a.bFactor)
    + ' '.repeat(10)
    + a.element.toUpperCase().slice(0, 2).padStart(2));
  return records.join('\n') + '\nEND\n';
}

/** Columns 13–16: a one-letter element starts in column 14 (" CA "), anything else in column 13 ("FE  ", "HD11"). */
function atomName(name: string, element: string) {
  return (name.length < 4 && element.length < 2 ? ` ${name}` : name).padEnd(4).slice(0, 4);
}

function column(text: string, width: number) {
  return text.slice(0, width).padEnd(width);
}

function coordinate(value: number) {
  const text = value.toFixed(3).padStart(8);
  if (text.length > 8) throw new Error(`A coordinate (${value}) is too large for fpocket's input; pass a smaller selection.`);
  return text;
}

/** Occupancy and B-factor, clamped to their six columns; fpocket only uses them for descriptors. */
function decimal(value: number) {
  return (Number.isFinite(value) ? Math.min(Math.max(value, -99.99), 999.99) : 0).toFixed(2).padStart(6);
}

interface Residue {
  chain: string;
  resSeq: number;
  insCode: string;
  resName: string;
}

/** The residues the atoms belong to, each once, by chain and then number. */
function liningResidues(atoms: PdbAtom[]): Residue[] {
  const residues = new Map<string, Residue>();
  for (const { chain, resSeq, insCode, resName } of atoms) {
    residues.set(`${chain}|${resSeq}|${insCode}|${resName}`, { chain, resSeq, insCode, resName });
  }
  return [...residues.values()].sort((a, b) => a.chain.localeCompare(b.chain) || a.resSeq - b.resSeq || a.insCode.localeCompare(b.insCode));
}

/** Residue names and numbers by chain, e.g. { A: ["THR54", "GLU73", "GLN97"] }. */
function residueLabels(residues: Residue[]): Record<string, string[]> {
  const labels: Record<string, string[]> = {};
  for (const r of residues) (labels[r.chain] ??= []).push(`${r.resName}${r.resSeq}${r.insCode}`);
  return labels;
}

/**
 * A PyMOL selection of the residues, e.g. "chain A and resi 54+73+97". It can't express insertion
 * codes, so residue 52A comes with 52; and in an assembly it covers every copy of a chain.
 */
export function residueSelection(residues: Residue[]): string {
  const byChain = new Map<string, Set<number>>();
  for (const r of residues) {
    if (!byChain.has(r.chain)) byChain.set(r.chain, new Set());
    byChain.get(r.chain)!.add(r.resSeq);
  }
  const parts = [...byChain].map(([chain, numbers]) => {
    const resi = `resi ${[...numbers].join('+')}`;
    return chain ? `chain ${chain} and ${resi}` : resi;
  });
  return parts.length === 1 ? parts[0] : parts.map(p => `(${p})`).join(' or ');
}
