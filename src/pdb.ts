/**
 * Writes loaded atoms as PDB text, the input of the external programs (fpocket, pdb2pqr), which
 * run on a file rather than on the viewer's data.
 */
import { StructureElement, StructureProperties as P, Unit } from 'molstar/lib/mol-model/structure';

/** PDB serial numbers have five digits, and fpocket's results refer to atoms by serial number. */
export const MAX_PDB_ATOMS = 99_999;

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

/** The atoms in the loci as PDB records, in the order toPdb will number them. */
export function pdbAtoms(loci: StructureElement.Loci): PdbAtom[] {
  const atoms: PdbAtom[] = [];
  StructureElement.Loci.forEachLocation(loci, loc => {
    if (!Unit.isAtomic(loc.unit)) return;
    atoms.push({
      // fpocket and pdb2pqr drop most HETATM records, so modified residues in a chain (e.g. MSE) stay
      // ATOMs and count as protein; ligands, ions and water are HETATMs, as in a PDB file.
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
  if (text.length > 8) throw new Error(`A coordinate (${value}) is too large for the PDB format; pass a smaller selection.`);
  return text;
}

/** Occupancy and B-factor, clamped to their six columns; fpocket only uses them for descriptors, pdb2pqr not at all. */
function decimal(value: number) {
  return (Number.isFinite(value) ? Math.min(Math.max(value, -99.99), 999.99) : 0).toFixed(2).padStart(6);
}
