import type { CustomProperty } from 'molstar/lib/mol-model-props/common/custom-property';
import { SecondaryStructureProvider } from 'molstar/lib/mol-model-props/computed/secondary-structure';
import { computeUnitDSSP, DefaultDSSPComputationProps } from 'molstar/lib/mol-model-props/computed/secondary-structure/dssp';
import { Structure, Unit } from 'molstar/lib/mol-model/structure';
import type { SecondaryStructure } from 'molstar/lib/mol-model/structure/model/properties/secondary-structure';
import { isProtein, SecondaryStructureType } from 'molstar/lib/mol-model/structure/model/types';
import type { PluginContext } from 'molstar/lib/mol-plugin/context';
import { Task } from 'molstar/lib/mol-task';

/*
 * PyMOL `ss` selections. Mol*'s transpiler handles only H and S: it turns L (and any other
 * letter) into a test that matches every helix and sheet residue instead of the loops, and it
 * sees no secondary structure at all until something, usually a cartoon, has computed it. PDB
 * files also don't record turns. So `ss` terms are rewritten here, for each structure, into the
 * IDs of the atoms they mean, before Mol* compiles the selection.
 */

/** `ss` followed by letters joined with +, e.g. `ss H+S`; PyMOL also allows quotes, as in `ss L+''`. */
const SS_TERM = /\bss\s+([a-z'"+]+)/gi;

const LETTERS = ['H', 'S', 'L', 'T'] as const;
type Letter = typeof LETTERS[number];
type IdsByLetter = Record<Letter, number[]>;

/** Values of Mol*'s SecondaryStructureType.Flag, a const enum that isolatedModules can't read. */
const HELIX = 0x2;
const BETA = 0x4;
const TURN = 0x10;

/** Per structure; Mol* replaces the Structure object whenever its contents change. */
const cache = new WeakMap<Structure, Promise<IdsByLetter>>();

/** Replaces `ss` terms with `none`, which is enough to check a selection's syntax without a structure. */
export function withoutSecondaryStructure(selection: string): string {
  return rewrite(selection, () => 'none');
}

/**
 * Replaces each `ss` term with the atoms it covers in `structure`: H helix and S sheet as the
 * cartoon shows them, L loop (protein residues in neither), and T turn as DSSP assigns it,
 * limited to loop residues.
 */
export async function expandSecondaryStructure(plugin: PluginContext, selection: string, structure: Structure): Promise<string> {
  if (selection.search(SS_TERM) < 0) return selection;
  withoutSecondaryStructure(selection); // reject unknown letters before computing anything
  let pending = cache.get(structure);
  if (!pending) {
    pending = plugin.runTask(Task.create('Secondary structure', runtime =>
      findAtoms({ runtime, assetManager: plugin.managers.asset }, structure)));
    cache.set(structure, pending);
    pending.catch(() => cache.delete(structure));
  }
  const ids = await pending;
  return rewrite(selection, letters => idSelection(letters.flatMap(letter => ids[letter])));
}

/**
 * Each term becomes a single `id` (or `none`) term, never a parenthesized group: Mol*'s parser
 * overflows its stack on doubled parentheses such as `byres ((organic) around 5)`.
 */
function rewrite(selection: string, replace: (letters: Letter[]) => string): string {
  return selection.replace(SS_TERM, (_, term: string) => replace(parseLetters(term)));
}

function parseLetters(term: string): Letter[] {
  return term.split('+').map(part => {
    // A blank code is PyMOL's other way of writing a loop.
    const letter = part.replace(/['"]/g, '').toUpperCase() || 'L';
    if (!(LETTERS as readonly string[]).includes(letter)) {
      throw new Error(`Unknown secondary structure '${part}' in 'ss ${term}'. Use H (helix), S (sheet), L (loop) or T (turn).`);
    }
    return letter as Letter;
  });
}

async function findAtoms(ctx: CustomProperty.Context, structure: Structure): Promise<IdsByLetter> {
  // The assignment the cartoon uses: the file's helices and sheets for PDB entries, DSSP otherwise.
  await SecondaryStructureProvider.attach(ctx, structure);
  const shown = SecondaryStructureProvider.get(structure).value;
  const ids: IdsByLetter = { H: [], S: [], L: [], T: [] };
  // Turns always come from DSSP. Units related by symmetry share an invariant ID and one assignment.
  const dsspByUnit = new Map<number, SecondaryStructure>();
  for (const unit of structure.units) {
    if (!Unit.isAtomic(unit) || unit.polymerElements.length === 0) continue;
    let dssp = dsspByUnit.get(unit.invariantId);
    if (!dssp) {
      dssp = await computeUnitDSSP(unit, DefaultDSSPComputationProps);
      dsspByUnit.set(unit.invariantId, dssp);
    }
    const own = shown?.get(unit.invariantId);
    const { atomId } = unit.model.atomicConformation;
    const { moleculeType } = unit.model.atomicHierarchy.derived.residue;
    for (let i = 0; i < unit.elements.length; i++) {
      const element = unit.elements[i];
      const residue = unit.residueIndex[element];
      if (!isProtein(moleculeType[residue])) continue;
      const type = own ? own.type[own.getIndex(residue)] : 0;
      const letter: Letter = SecondaryStructureType.is(type, HELIX) ? 'H' : SecondaryStructureType.is(type, BETA) ? 'S' : 'L';
      const id = atomId.value(element);
      ids[letter].push(id);
      if (letter === 'L' && SecondaryStructureType.is(dssp.type[dssp.getIndex(residue)], TURN)) ids.T.push(id);
    }
  }
  return ids;
}

/** `id 1-8+12+40-52…` for the given atom IDs (in any order, repeats allowed), or `none`. */
function idSelection(ids: number[]): string {
  if (ids.length === 0) return 'none';
  const sorted = Int32Array.from(ids).sort();
  const ranges: string[] = [];
  let start = sorted[0];
  let end = start;
  for (let i = 1; i <= sorted.length; i++) {
    const id = sorted[i]; // undefined after the last ID, which closes the final range
    if (id === end || id === end + 1) {
      end = id;
      continue;
    }
    ranges.push(start === end ? `${start}` : `${start}-${end}`);
    start = end = id;
  }
  return `id ${ranges.join('+')}`;
}
