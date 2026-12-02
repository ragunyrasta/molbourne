import { COLOR_SCHEMES, REPRESENTATIONS, SceneActions } from '../scene';
import { ToolCall, ToolDefinition } from './types';

export const SYSTEM_PROMPT = `You control the Mol* molecular viewer through the provided tools.

Selections use PyMOL syntax as implemented by Mol*:
- Keywords: all, polymer, polymer.protein, nucleic, organic (ligands), inorganic (ions), solvent (water), hetatm, backbone, sidechain.
- Properties: chain A, chain A+B, resn HEM, resn HIS+TYR, resi 10-20, name CA, elem Fe, b > 50.
- Operators: and, or, not, parentheses, byres X, X around 5, X expand 5, A within 5 of B.
- Not supported: protein (use polymer.protein), metals (use elem names), bychain, bymolecule, ss (use color_by secondary-structure instead), object names or slash syntax like /1abc//A.
- "not X" matches nothing when X itself matches nothing, so avoid negating things that may be absent.

Each selection tool reports how many atoms matched. If a selection errors or matches nothing, correct it and retry.
"Show only X" means hide everything first, then show X. Colors apply only to what is currently shown, so show things before coloring them.
Each request starts with a summary of the scene; use its chain IDs and ligand codes in selections.
After acting, reply with one short sentence describing what you did. If the user asks a question, answer it briefly.`;

const SELECTION = { type: 'string', description: 'PyMOL selection, e.g. "organic" or "chain A and resi 10-20".' };

export const TOOLS: ToolDefinition[] = [
  {
    name: 'load_structure',
    description: 'Download a PDB entry from RCSB and add it to the scene.',
    parameters: {
      type: 'object',
      properties: { pdb_id: { type: 'string', description: 'Four-character PDB ID, e.g. 1cbs.' } },
      required: ['pdb_id'],
    },
  },
  {
    name: 'clear_scene',
    description: 'Remove every loaded structure.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'show',
    description: 'Add a representation for the selected atoms.',
    parameters: {
      type: 'object',
      properties: { selection: SELECTION, representation: { type: 'string', enum: [...REPRESENTATIONS] } },
      required: ['selection', 'representation'],
    },
  },
  {
    name: 'hide',
    description: 'Hide the selected atoms in every representation. Omit the selection to hide everything.',
    parameters: { type: 'object', properties: { selection: SELECTION } },
  },
  {
    name: 'color',
    description: 'Paint the selected atoms one color. Omit the selection to color everything.',
    parameters: {
      type: 'object',
      properties: {
        color: { type: 'string', description: 'CSS color name (e.g. red, skyblue) or #rrggbb hex code.' },
        selection: SELECTION,
      },
      required: ['color'],
    },
  },
  {
    name: 'color_by',
    description: 'Color all representations by a scheme, replacing colors set with the color tool. '
      + 'sequence-id is a rainbow from N to C terminus; uncertainty uses the B-factor column (pLDDT in AlphaFold models).',
    parameters: {
      type: 'object',
      properties: { scheme: { type: 'string', enum: [...COLOR_SCHEMES] } },
      required: ['scheme'],
    },
  },
  {
    name: 'focus',
    description: 'Zoom the camera to the selected atoms. Omit the selection to reset the view to everything.',
    parameters: { type: 'object', properties: { selection: SELECTION } },
  },
];

/** Runs one tool call against the viewer; failures become `{ error }` results the model can react to. */
export async function runTool(scene: SceneActions, call: ToolCall): Promise<Record<string, unknown>> {
  if (call.argsError) return { error: call.argsError };
  const args = call.args as Record<string, string | undefined>;
  try {
    switch (call.name) {
      case 'load_structure':
        await scene.loadPdb(args.pdb_id ?? '');
        return { scene: scene.describe() };
      case 'clear_scene':
        await scene.clear();
        return { scene: scene.describe() };
      case 'show':
        return matched(await scene.show(args.selection ?? '', args.representation ?? ''));
      case 'hide':
        return matched(await scene.hide(args.selection));
      case 'color':
        return matched(await scene.color(args.color ?? '', args.selection));
      case 'color_by':
        await scene.colorBy(args.scheme ?? '');
        return { ok: true };
      case 'focus': {
        const n = scene.focus(args.selection);
        return n === undefined ? { ok: true } : matched(n);
      }
      default:
        return { error: `Unknown tool '${call.name}'.` };
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function matched(atoms: number) {
  return atoms > 0 ? { matched_atoms: atoms } : { error: 'The selection matched no atoms; nothing changed.' };
}
