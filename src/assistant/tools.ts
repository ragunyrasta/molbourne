import { assignCharges, computeElectrostatics, FORCE_FIELDS } from '../electrostatics';
import { FIELD_LINE_MODES } from '../field-lines';
import { findPockets } from '../fpocket';
import { COLOR_SCHEMES, REPRESENTATIONS, SceneActions } from '../scene';
import { searchUniProt } from '../uniprot';
import { ToolCall, ToolDefinition } from './types';

export const SYSTEM_PROMPT = `You control the Mol* molecular viewer through the provided tools.

Selections use PyMOL syntax as implemented by Mol*:
- Keywords: all, polymer, polymer.protein, nucleic, organic (ligands), inorganic (ions), solvent (water), hetatm, backbone, sidechain.
- Properties: chain A, chain A+B, resn HEM, resn HIS+TYR, resi 10-20, name CA, elem Fe, b > 50.
- Secondary structure: ss H (helix), ss S (sheet), ss L (loop: protein residues in neither, turns included), ss T (turn, as DSSP assigns them; part of the loops). Combine letters with +, e.g. ss H+S.
- Operators: and, or, not, parentheses, byres X, X around 5, X expand 5, A within 5 of B.
- Not supported: protein (use polymer.protein), metals (use elem names), bychain, bymolecule, object names or slash syntax like /1abc//A, and doubled parentheses such as byres ((organic) around 5) (write byres (organic around 5)).
- "not X" matches nothing when X itself matches nothing, so avoid negating things that may be absent.

Each selection tool reports how many atoms matched. If a selection errors or matches nothing, correct it and retry.
"Show only X" means hide everything first, then show X. Colors and transparency apply only to what is currently shown, so show things before coloring them or making them transparent.
Each request starts with a summary of the scene; use its chain IDs and ligand codes in selections.

Experimental structures come from the PDB (load_structure). Predicted structures come from AlphaFold DB (load_alphafold), by UniProt accession.
Never guess a UniProt accession: unless the user gave one, call search_uniprot first (with the organism when the user names one) and use the best match.
AlphaFold models load colored by pLDDT confidence; color_by plddt-confidence restores that coloring and only applies to predicted models.
find_pockets finds binding pockets with fpocket. To highlight a pocket, pass the selection it returns for that pocket to show, color or focus.
assign_charges (pdb2pqr) and compute_electrostatics (pdb2pqr, then APBS) leave the original structure as it is and add a new one named like 1CBS-PQR, with hydrogens and charges; later tool calls about the result should name that structure. Hide the original if the user wants to see only the new one. Mention any pdb2pqr warnings that matter, such as ligands it left out.
When the user asks to see the electrostatic potential, an electrostatic surface, or a surface colored by charge, call compute_electrostatics right away with its defaults (PARSE charges, pH 7) unless the user names others; don't ask first, and don't use assign_charges with color_by instead. Run it on the original structure, not on a -PQR one, and pass a selection only when the user asks for part of the structure, such as one chain.
For electric field lines (lines of force), call show_field_lines. It needs a computed potential: if the scene summary shows no electrostatic potential surface, call compute_electrostatics first, then show_field_lines.

After acting, reply with one short sentence describing what you did. If the user asks a question, answer it briefly.`;

const SELECTION = { type: 'string', description: 'PyMOL selection, e.g. "organic" or "chain A and resi 10-20".' };

/** The options assign_charges and compute_electrostatics share. */
const CHARGE_PARAMETERS = {
  structure: { type: 'string', description: 'Entry ID from the scene summary, e.g. 1CBS. Needed only when more than one structure is loaded.' },
  selection: { type: 'string', description: 'Optional PyMOL selection of the atoms to prepare, e.g. "chain A". Omit to use the whole structure.' },
  ph: { type: 'number', description: 'pH for the protonation states. Default 7.' },
  force_field: { type: 'string', enum: [...FORCE_FIELDS], description: 'Force field for charges and radii. Default PARSE.' },
};

/** Names the structure whose potential show_field_lines and remove_field_lines use. */
const POTENTIAL_STRUCTURE = {
  type: 'string',
  description: 'The structure with the electrostatic potential, e.g. 1CBS-PQR, or the original it was made from, e.g. 1CBS. Needed only when more than one has a potential.',
};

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
    name: 'load_alphafold',
    description: 'Download the AlphaFold DB predicted structure for a protein and add it to the scene, colored by pLDDT confidence.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'UniProt accession (e.g. P69905, or Q14676-2 for an isoform) or AlphaFold DB model ID (e.g. AF-P69905-F1).' },
      },
      required: ['id'],
    },
  },
  {
    name: 'search_uniprot',
    description: 'Search UniProtKB by protein or gene name to find accessions for load_alphafold. '
      + 'Returns up to 5 matches, best first, with reviewed (Swiss-Prot) entries preferred.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Protein or gene name, e.g. "SOD1" or "hemoglobin alpha".' },
        organism: { type: 'string', description: 'Optional organism: a name such as "human" or "Mus musculus", or an NCBI taxonomy ID such as 9606.' },
      },
      required: ['query'],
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
    name: 'set_transparency',
    description: 'Make the selected atoms see-through in what is currently shown, or only in one representation '
      + '(e.g. molecular-surface, to see the cartoon underneath). Set 0 to make them opaque again. Omit the selection to apply to everything. '
      + 'Later calls override earlier ones for the atoms they cover, so to make everything except X transparent, set everything, then set X to 0.',
    parameters: {
      type: 'object',
      properties: {
        transparency: { type: 'number', description: 'From 0 (opaque) to 1 (invisible), e.g. 0.5.' },
        selection: SELECTION,
        representation: { type: 'string', enum: [...REPRESENTATIONS], description: 'Only change this representation; omit to change all of them.' },
      },
      required: ['transparency'],
    },
  },
  {
    name: 'set_surface_smoothing',
    description: 'Turn color smoothing off or on for every molecular and gaussian surface currently shown. '
      + 'Off gives sharp edges where transparency or painted colors change, instead of a blend over several ångströms; '
      + 'it also makes element and other scheme colors on the surface look patchier. On restores the default.',
    parameters: {
      type: 'object',
      properties: { smooth: { type: 'boolean', description: 'false for sharp edges, true to restore smoothing.' } },
      required: ['smooth'],
    },
  },
  {
    name: 'color_by',
    description: 'Color all representations by a scheme, replacing colors set with the color tool. '
      + 'sequence-id is a rainbow from N to C terminus; uncertainty is a gradient from the B-factor column (pLDDT in AlphaFold models); '
      + 'plddt-confidence uses AlphaFold DB\'s four confidence colors and applies only to predicted models; '
      + 'partial-charge (red negative, blue positive) applies only to structures with charges, such as those assign_charges adds.',
    parameters: {
      type: 'object',
      properties: { scheme: { type: 'string', enum: [...COLOR_SCHEMES] } },
      required: ['scheme'],
    },
  },
  {
    name: 'find_pockets',
    description: 'Find cavities and likely binding pockets in one loaded structure with fpocket, which runs on this computer. '
      + 'Returns the best-scoring pockets first, each with fpocket\'s descriptors, the residues lining it by chain, and a selection of those residues. '
      + 'The descriptors include Druggability Score (0 to 1; above 0.5 suggests a druggable pocket) and Volume (cubic ångströms). '
      + 'fpocket ignores water and most ligands (it keeps some cofactors, such as heme), so the site of a bound ligand is found as a pocket.',
    parameters: {
      type: 'object',
      properties: {
        structure: { type: 'string', description: 'Entry ID from the scene summary, e.g. 1CBS. Needed only when more than one structure is loaded.' },
        selection: { type: 'string', description: 'Optional PyMOL selection of the atoms to analyze, e.g. "chain A". Omit to analyze the whole structure.' },
        max_pockets: { type: 'number', description: 'How many pockets to return, best first. Default 10.' },
      },
    },
  },
  {
    name: 'assign_charges',
    description: 'Prepare one loaded structure with pdb2pqr, which runs on this computer: it adds hydrogens, sets protonation states with PROPKA at the pH, '
      + 'and gives each atom a charge and radius from the force field. The result is added to the scene as a new structure (e.g. 1CBS-PQR), '
      + 'colored by partial charge (red negative, blue positive); the original is left as it is. Returns the new structure\'s name and net charge, '
      + 'and pdb2pqr\'s warnings. pdb2pqr leaves out water, and ligands it has no parameters for.',
    parameters: {
      type: 'object',
      properties: CHARGE_PARAMETERS,
    },
  },
  {
    name: 'compute_electrostatics',
    description: 'Use this to show the electrostatic potential on a molecular surface. Computes the potential around one loaded structure with APBS (a Poisson–Boltzmann solver), after preparing it with pdb2pqr as assign_charges does; '
      + 'both run on this computer and can take a minute for large structures. Adds the prepared structure as a new structure (e.g. 1CBS-PQR) '
      + 'with a molecular surface colored by the potential: red negative, white neutral, blue positive. Returns the new structure\'s name and net charge, and pdb2pqr\'s warnings.',
    parameters: {
      type: 'object',
      properties: {
        ...CHARGE_PARAMETERS,
        range: { type: 'number', description: 'Potential in kT/e at which the surface is fully red (negative) or blue (positive). Default 5.' },
      },
    },
  },
  {
    name: 'show_field_lines',
    description: 'Draw the electric field lines (lines of force) of a potential computed with compute_electrostatics. Lines start just outside the surface (see mode for where), '
      + 'run from positive (blue) toward negative (red) regions, and end at the surface or the edge of the potential map; each segment is colored by the potential on the surface\'s scale, '
      + 'gray where it is near zero. Replaces field lines drawn before for that structure. Returns how many lines were drawn.',
    parameters: {
      type: 'object',
      properties: {
        structure: POTENTIAL_STRUCTURE,
        mode: {
          type: 'string',
          enum: [...FIELD_LINE_MODES],
          description: 'even (default): lines kept at least separation apart, strongest field first, so they spread evenly and their crowding does not show field strength. '
            + 'proportional: as many lines through each patch of surface as the field\'s flux through it, with no minimum distance, so lines crowd where the field is strong '
            + '(as in textbook field-line drawings); use it when the user asks for line density to show field strength.',
        },
        max_lines: { type: 'number', description: 'The most lines to draw (even), or about how many (proportional), 10 to 2000. Default 300.' },
        separation: { type: 'number', description: 'Even mode only: the least distance between lines in Å, 1 to 10. Default 2; larger spreads fewer lines more evenly.' },
      },
    },
  },
  {
    name: 'remove_field_lines',
    description: 'Remove the field lines show_field_lines drew.',
    parameters: { type: 'object', properties: { structure: POTENTIAL_STRUCTURE } },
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
      case 'load_alphafold':
        return { loaded: await scene.loadAlphaFold(args.id ?? ''), scene: scene.describe() };
      case 'search_uniprot': {
        const results = await searchUniProt(args.query ?? '', args.organism);
        return results.length > 0 ? { results } : { error: 'No UniProt entries matched. Try another name, or leave out the organism.' };
      }
      case 'clear_scene':
        await scene.clear();
        return { scene: scene.describe() };
      case 'show':
        return matched(await scene.show(args.selection ?? '', args.representation ?? ''));
      case 'hide':
        return matched(await scene.hide(args.selection));
      case 'color':
        return matched(await scene.color(args.color ?? '', args.selection));
      case 'set_transparency':
        return matched(await scene.setTransparency(Number(call.args.transparency), args.selection, args.representation));
      case 'set_surface_smoothing': {
        if (typeof call.args.smooth !== 'boolean') return { error: 'smooth must be true or false.' };
        const n = await scene.setSurfaceSmoothing(call.args.smooth);
        return n > 0 ? { surfaces_changed: n } : { error: 'No molecular or gaussian surface is shown; show one first.' };
      }
      case 'color_by':
        await scene.colorBy(args.scheme ?? '');
        return { ok: true };
      case 'find_pockets':
        return await findPockets(scene, args.structure, args.selection, call.args.max_pockets == null ? undefined : Number(call.args.max_pockets));
      case 'assign_charges':
        return await assignCharges(scene, chargeOptions(call.args));
      case 'compute_electrostatics':
        return await computeElectrostatics(scene, { ...chargeOptions(call.args), range: optionalNumber(call.args.range) });
      case 'show_field_lines':
        return await scene.showFieldLines(args.structure, { maxLines: optionalNumber(call.args.max_lines), separation: optionalNumber(call.args.separation), mode: args.mode });
      case 'remove_field_lines': {
        const result = await scene.removeFieldLines(args.structure);
        return result.removed ? result : { error: `${result.structure} has no field lines shown.` };
      }
      case 'focus': {
        const n = await scene.focus(args.selection);
        return n === undefined ? { ok: true } : matched(n);
      }
      default:
        return { error: `Unknown tool '${call.name}'.` };
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function chargeOptions(args: Record<string, unknown>) {
  const text = (value: unknown) => typeof value === 'string' ? value : undefined;
  return { structure: text(args.structure), selection: text(args.selection), forceField: text(args.force_field), ph: optionalNumber(args.ph) };
}

function optionalNumber(value: unknown) {
  return value == null ? undefined : Number(value);
}

function matched(atoms: number) {
  return atoms > 0 ? { matched_atoms: atoms } : { error: 'The selection matched no atoms; nothing changed.' };
}
