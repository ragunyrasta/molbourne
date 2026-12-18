import { invoke } from '@tauri-apps/api/core';
import { MAX_PDB_ATOMS, PdbAtom, pdbAtoms, toPdb } from './pdb';
import type { SceneActions } from './scene';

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
  if (atoms.length > MAX_PDB_ATOMS) {
    throw new Error(`fpocket can take at most ${MAX_PDB_ATOMS.toLocaleString('en-US')} atoms, and ${name} has `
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
