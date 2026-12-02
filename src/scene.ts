import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { Script } from 'molstar/lib/mol-script/script';
import { StructureSelectionQuery } from 'molstar/lib/mol-plugin-state/helpers/structure-selection-query';
import { clearStructureOverpaint, setStructureOverpaint } from 'molstar/lib/mol-plugin-state/helpers/structure-overpaint';
import { clearStructureTransparency, setStructureTransparency } from 'molstar/lib/mol-plugin-state/helpers/structure-transparency';
import { Structure, StructureElement, StructureProperties, Unit } from 'molstar/lib/mol-model/structure';
import type { ColorTheme } from 'molstar/lib/mol-theme/color';
import { Color } from 'molstar/lib/mol-util/color';
import { ColorNames } from 'molstar/lib/mol-util/color/names';

export const REPRESENTATIONS = [
  'cartoon', 'ball-and-stick', 'spacefill', 'molecular-surface', 'gaussian-surface', 'line', 'putty', 'backbone',
] as const;
export type Representation = typeof REPRESENTATIONS[number];

export const COLOR_SCHEMES = [
  'chain-id', 'element-symbol', 'secondary-structure', 'residue-name', 'hydrophobicity',
  'sequence-id', 'uncertainty', 'plddt-confidence', 'entity-id', 'molecule-type',
] as const;
export type ColorScheme = typeof COLOR_SCHEMES[number];

/** AlphaFold's per-residue confidence colors; registered by the quality-assessment extension in main.ts. */
const PLDDT_THEME = 'plddt-confidence';

export const PDB_ID = /^[0-9][a-z0-9]{3}$/i;

const UNIPROT_ACCESSION = '(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})(?:-[0-9]+)?';
/**
 * What AlphaFold DB accepts: a UniProt accession, optionally with an isoform (P69905, Q14676-2), or
 * a model ID (AF-P69905-F1, AF-0000000066074510), plus an optional version suffix ("-v6") that is
 * ignored. UniProt accessions start with a letter, so they never clash with PDB IDs.
 */
export const ALPHAFOLD_ID = new RegExp(`^(?:${UNIPROT_ACCESSION}|AF-${UNIPROT_ACCESSION}-F[0-9]+|AF-[0-9]{10,})(?:-v[0-9]+)?$`, 'i');

const ALPHAFOLD_API = 'https://www.alphafold.ebi.ac.uk/api/prediction/';

const MAX_LIGANDS_LISTED = 20;

/**
 * Mol* scene operations addressed by PyMOL selection strings (transpiled by Mol*),
 * so typed commands and Gemini tool calls share one selection vocabulary.
 * Selection-based methods return the number of atoms the selection matched.
 */
export class SceneActions {
  constructor(private plugin: PluginUIContext) {}

  private get structures() {
    return this.plugin.managers.structure.hierarchy.current.structures;
  }

  async loadPdb(pdbId: string) {
    await this.loadBinaryCif(
      `https://models.rcsb.org/${pdbId.toLowerCase()}.bcif`,
      `Could not download ${pdbId.toUpperCase()} from RCSB. Check the ID; the log has details.`,
    );
  }

  /**
   * Downloads the newest AlphaFold DB prediction for a UniProt accession or model ID and shows it
   * colored by per-residue confidence (pLDDT), as AlphaFold DB does. Returns the model ID loaded.
   */
  async loadAlphaFold(id: string): Promise<string> {
    if (!ALPHAFOLD_ID.test(id.trim())) {
      throw new Error(`'${id}' is not a UniProt accession (e.g. P69905) or AlphaFold DB model ID (e.g. AF-P69905-F1).`);
    }
    // AlphaFold DB pages show a version ("-v6"), but it isn't part of the ID; the API serves the newest.
    const cleanId = id.trim().replace(/-v[0-9]+$/i, '').toUpperCase();
    let response: Response;
    try {
      response = await fetch(ALPHAFOLD_API + encodeURIComponent(cleanId));
    } catch {
      throw new Error('Could not reach AlphaFold DB. Check your internet connection.');
    }
    if (!response.ok && response.status !== 404) throw new Error(`AlphaFold DB returned error ${response.status} for ${cleanId}.`);
    // Unknown IDs, and proteins AlphaFold DB doesn't cover, return 404 or an empty object.
    const entries: unknown = response.ok ? await response.json() : [];
    const models = Array.isArray(entries) ? entries as { entryId?: string; bcifUrl?: string }[] : [];
    const model = models.find(m => m.entryId?.toUpperCase() === cleanId) ?? models[0];
    if (!model?.bcifUrl) throw new Error(`AlphaFold DB has no model for ${cleanId}.`);

    const before = new Set(this.structures.map(s => s.cell.transform.ref));
    await this.loadBinaryCif(model.bcifUrl, `Could not download the AlphaFold DB model ${model.entryId ?? cleanId}; the log has details.`);
    const added = this.structures.filter(s => !before.has(s.cell.transform.ref));
    await this.plugin.managers.structure.component.updateRepresentationsTheme(
      added.flatMap(s => s.components),
      { color: PLDDT_THEME as ColorTheme.BuiltIn },
    );
    return model.entryId ?? cleanId;
  }

  private async loadBinaryCif(url: string, failure: string) {
    const data = await this.plugin.builders.data.download({ url, isBinary: true });
    // A failed download is reverted rather than thrown (the reason goes to the Mol* log), and
    // parsing would then fail with an unhelpful "Invalid data cell".
    if (!data?.isOk) throw new Error(failure);
    const traj = await this.plugin.builders.structure.parseTrajectory(data, 'mmcif');
    await this.plugin.builders.structure.hierarchy.applyPreset(traj, 'default');
  }

  async clear() {
    await this.plugin.clear();
  }

  async show(selection: string, representation: string): Promise<number> {
    if (!(REPRESENTATIONS as readonly string[]).includes(representation)) {
      throw new Error(`Unknown representation '${representation}'. Use one of: ${REPRESENTATIONS.join(', ')}.`);
    }
    const { script, query } = compile(selection);
    const matched = this.count(script);
    if (matched > 0) {
      await this.plugin.managers.structure.component.add(
        { selection: query, representation, options: { checkExisting: false, label: selection } },
        this.structures,
      );
    }
    return matched;
  }

  /** Removes the selected atoms from every component; with no selection, removes all components. */
  async hide(selection?: string): Promise<number> {
    const components = this.structures.flatMap(s => s.components);
    if (isEverything(selection)) {
      const total = this.structures.reduce((n, s) => n + (s.cell.obj?.data.elementCount ?? 0), 0);
      await this.plugin.managers.structure.component.clear(this.structures);
      return total;
    }
    // Mol* subtracts using the interactive selection, so set it to the target atoms and clear it afterwards.
    const { script } = compile(selection);
    const interactive = this.plugin.managers.structure.selection;
    interactive.clear();
    let matched = 0;
    for (const s of this.structures) {
      const structure = s.cell.obj?.data;
      if (!structure) continue;
      const loci = Script.toLoci(script, structure);
      const size = StructureElement.Loci.size(loci);
      if (size === 0) continue;
      matched += size;
      interactive.fromLoci('add', loci, false);
    }
    if (matched > 0) await this.plugin.managers.structure.component.modifyByCurrentSelection(components, 'subtract');
    interactive.clear();
    return matched;
  }

  /** Paints the selection on everything currently shown; representations added later keep their own colors. */
  async color(colorSpec: string, selection?: string): Promise<number> {
    const color = parseColor(colorSpec);
    const { script } = compile(selection);
    const matched = this.count(script);
    if (matched === 0) return 0;
    await this.plugin.dataTransaction(async () => {
      for (const s of this.structures) {
        await setStructureOverpaint(this.plugin, s.components, color, async structure => Script.toLoci(script, structure));
      }
    });
    return matched;
  }

  /**
   * Makes the selection see-through in everything currently shown, or only in one representation
   * type (e.g. a surface over a cartoon). As in PyMOL, 0 is opaque and 1 is invisible. A later
   * call overrides earlier ones for the atoms it covers; representations added later are opaque.
   */
  async setTransparency(value: number, selection?: string, representation?: string): Promise<number> {
    if (!(value >= 0 && value <= 1)) {
      throw new Error('Transparency must be a number from 0 (opaque) to 1 (invisible).');
    }
    if (representation !== undefined && !(REPRESENTATIONS as readonly string[]).includes(representation)) {
      throw new Error(`Unknown representation '${representation}'. Use one of: ${REPRESENTATIONS.join(', ')}.`);
    }
    const components = this.structures.flatMap(s => s.components);
    if (representation !== undefined
      && !components.some(c => c.representations.some(r => r.cell.transform.params?.type.name === representation))) {
      throw new Error(`No ${representation} representation is shown, so there is nothing to make transparent.`);
    }
    const types = representation === undefined ? undefined : [representation];
    const { script } = compile(selection);
    const matched = this.count(script);
    if (matched === 0) return 0;
    if (value === 0 && isEverything(selection)) {
      // Everything opaque again: drop the transparency layers instead of stacking another on top.
      await clearStructureTransparency(this.plugin, components, types);
    } else {
      await setStructureTransparency(this.plugin, components, value, async structure => Script.toLoci(script, structure), types);
    }
    return matched;
  }

  /** Applies a Mol* color theme to every representation, discarding colors painted with color(). */
  async colorBy(scheme: string) {
    if (!(COLOR_SCHEMES as readonly string[]).includes(scheme)) {
      throw new Error(`Unknown color scheme '${scheme}'. Use one of: ${COLOR_SCHEMES.join(', ')}.`);
    }
    let structures = this.structures;
    if (scheme === PLDDT_THEME) {
      // Only predicted models carry pLDDT; experimental structures would all turn gray.
      const theme = this.plugin.representation.structure.themes.colorThemeRegistry.get(PLDDT_THEME);
      structures = structures.filter(s => s.cell.obj && theme.isApplicable({ structure: s.cell.obj.data }));
      if (structures.length === 0) {
        throw new Error('No loaded structure has pLDDT confidence values; only predicted models such as AlphaFold ones do.');
      }
    }
    const components = structures.flatMap(s => s.components);
    await clearStructureOverpaint(this.plugin, components);
    await this.plugin.managers.structure.component.updateRepresentationsTheme(components, { color: scheme as ColorTheme.BuiltIn });
  }

  /** Zooms the camera to the selection; with no selection, resets the view. */
  focus(selection?: string): number | undefined {
    if (isEverything(selection)) {
      this.plugin.canvas3d?.requestCameraReset();
      return undefined;
    }
    const { script } = compile(selection);
    const loci = this.structures
      .map(s => s.cell.obj?.data)
      .filter((s): s is Structure => !!s)
      .map(s => Script.toLoci(script, s))
      .filter(l => StructureElement.Loci.size(l) > 0);
    if (loci.length > 0) this.plugin.managers.camera.focusLoci(loci);
    return loci.reduce((n, l) => n + StructureElement.Loci.size(l), 0);
  }

  /** Plain-text summary of loaded structures, used to ground Gemini's selections. */
  describe(): string {
    if (this.structures.length === 0) return 'No structures loaded.';
    return this.structures.map(s => {
      const structure = s.cell.obj?.data;
      if (!structure) return '';
      const chains = new Set<string>();
      const ligands = new Set<string>();
      const loc = StructureElement.Location.create(structure);
      for (const unit of structure.units) {
        if (!Unit.isAtomic(unit)) continue;
        loc.unit = unit;
        for (let i = 0; i < unit.elements.length; i++) {
          loc.element = unit.elements[i];
          chains.add(StructureProperties.chain.auth_asym_id(loc));
          if (StructureProperties.entity.type(loc) === 'non-polymer') ligands.add(StructureProperties.atom.label_comp_id(loc));
        }
      }
      const ligandList = [...ligands];
      const ligandText = ligandList.length === 0 ? 'none'
        : ligandList.slice(0, MAX_LIGANDS_LISTED).join(', ') + (ligandList.length > MAX_LIGANDS_LISTED ? ', ...' : '');
      const shown = s.components.map(c => {
        const reprs = c.representations.map(r => r.cell.transform.params?.type.name).join(', ');
        return `${c.cell.obj?.label ?? 'component'} (${reprs || 'no representation'})`;
      });
      // The cell label is generic (e.g. "Assembly 1"), so lead with the entry ID to tell structures apart.
      const name = `${structure.models[0]?.entryId ?? 'structure'} (${s.cell.obj?.label ?? 'model'})`;
      return `- ${name}: ${structure.elementCount} atoms; chains ${[...chains].sort().join(', ')}; `
        + `ligands/ions ${ligandText}; shown: ${shown.join('; ') || 'nothing'}`;
    }).join('\n');
  }

  private count(script: Script): number {
    let n = 0;
    for (const s of this.structures) {
      const structure = s.cell.obj?.data;
      if (structure) n += StructureElement.Loci.size(Script.toLoci(script, structure));
    }
    return n;
  }
}

/** Whether Mol*'s PyMOL transpiler accepts the text; natural language such as "in on the ligand" is rejected. */
export function isValidSelection(selection: string): boolean {
  try {
    compile(selection);
    return true;
  } catch {
    return false;
  }
}

/** Compiles a PyMOL selection; throws Mol*'s message when the syntax is unsupported. */
function compile(selection?: string) {
  const text = isEverything(selection) ? 'all' : selection!.trim();
  const script = Script(text, 'pymol');
  return { script, query: StructureSelectionQuery(text, Script.toExpression(script)) };
}

function isEverything(selection?: string) {
  const s = selection?.trim().toLowerCase();
  return !s || s === 'all' || s === 'everything';
}

function parseColor(spec: string): Color {
  const s = spec.trim().toLowerCase().replace(/[\s_]/g, '');
  if (/^(#|0x)?[0-9a-f]{6}$/.test(s)) return Color(parseInt(s.replace(/^(#|0x)/, ''), 16));
  const named = (ColorNames as Record<string, Color>)[s];
  if (named === undefined) throw new Error(`Unknown color '${spec}'. Use a CSS color name or a #rrggbb hex code.`);
  return named;
}
