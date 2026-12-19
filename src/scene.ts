import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { Script } from 'molstar/lib/mol-script/script';
import { StructureSelectionQuery } from 'molstar/lib/mol-plugin-state/helpers/structure-selection-query';
import { clearStructureOverpaint, setStructureOverpaint } from 'molstar/lib/mol-plugin-state/helpers/structure-overpaint';
import { clearStructureTransparency, setStructureTransparency } from 'molstar/lib/mol-plugin-state/helpers/structure-transparency';
import { DxProvider } from 'molstar/lib/mol-plugin-state/formats/volume';
import { PluginStateObject as SO } from 'molstar/lib/mol-plugin-state/objects';
import { StateTransforms } from 'molstar/lib/mol-plugin-state/transforms';
import { StateSelection } from 'molstar/lib/mol-state';
import type { StructureRef } from 'molstar/lib/mol-plugin-state/manager/structure/hierarchy-state';
import { StructureElement, StructureProperties, Unit } from 'molstar/lib/mol-model/structure';
import type { ColorTheme } from 'molstar/lib/mol-theme/color';
import { ExternalVolumeColorThemeParams } from 'molstar/lib/mol-theme/color/external-volume';
import { ParamDefinition as PD } from 'molstar/lib/mol-util/param-definition';
import { Color } from 'molstar/lib/mol-util/color';
import { ColorNames } from 'molstar/lib/mol-util/color/names';
import { FIELD_LINE_MODES, FieldLineMode, FieldLines3D, FieldLinesParams } from './field-lines';
import { expandSecondaryStructure, withoutSecondaryStructure } from './secondary-structure';

export const REPRESENTATIONS = [
  'cartoon', 'ball-and-stick', 'spacefill', 'molecular-surface', 'gaussian-surface', 'line', 'putty', 'backbone',
] as const;
export type Representation = typeof REPRESENTATIONS[number];

/** Representations with Mol*'s smoothColors parameter, which set_surface_smoothing changes. */
const SURFACES: readonly string[] = ['molecular-surface', 'gaussian-surface'];

export const COLOR_SCHEMES = [
  'chain-id', 'element-symbol', 'secondary-structure', 'residue-name', 'hydrophobicity',
  'sequence-id', 'uncertainty', 'plddt-confidence', 'partial-charge', 'entity-id', 'molecule-type',
] as const;
export type ColorScheme = typeof COLOR_SCHEMES[number];

/** AlphaFold's per-residue confidence colors; registered by the quality-assessment extension in main.ts. */
const PLDDT_THEME = 'plddt-confidence';

/**
 * Schemes that only some structures carry data for, with the error when none does. colorBy applies
 * them only where they can color, because elsewhere everything would turn one color.
 */
const DATA_SCHEMES: Partial<Record<ColorScheme, string>> = {
  [PLDDT_THEME]: 'No loaded structure has pLDDT confidence values; only predicted models such as AlphaFold ones do.',
  'partial-charge': 'No loaded structure has partial charges; only PQR files and the structures assign_charges and compute_electrostatics add do.',
};

/**
 * Electrostatic potential on a surface, as APBS viewers usually show it: red negative, white
 * neutral, blue positive, sampled 1.4 Å (a water radius) outside the surface, as ChimeraX does.
 */
const POTENTIAL_OFFSET = 1.4;

/** A structure with an electrostatic potential surface, the potential map's ref, and the surface's color range in kT/e. */
interface Potential {
  ref: StructureRef;
  volume: string;
  range: number;
}

/** What the external-volume color theme's parameters hold, as far as potentialOf reads them. */
interface ExternalVolumeTheme {
  name: string;
  params?: { volume?: { ref?: string }; coloring?: { params?: { domain?: { name: string; params?: number[] } } } };
}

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

  /** The entry IDs of the loaded structures, such as 1CBS and 1CBS-PQR. */
  structureNames(): string[] {
    return this.structures.filter(s => s.cell.obj).map(entryId);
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

  /**
   * Adds a structure from text (here pdb2pqr's PQR output), shown as Mol* shows a new structure,
   * and named `name`, or `name-2` and so on if that name is taken. Returns the new structure.
   */
  async loadStructureText(text: string, name: string, format: 'pqr'): Promise<StructureRef> {
    const taken = new Set(this.structures.map(s => entryId(s).toLowerCase()));
    let unique = name;
    for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name}-${n}`;
    const before = new Set(this.structures.map(s => s.cell.transform.ref));
    // A PDB-style file without a HEADER record takes its entry ID from the data's label.
    const data = await this.plugin.builders.data.rawData({ data: text, label: unique });
    const traj = await this.plugin.builders.structure.parseTrajectory(data, format);
    await this.plugin.builders.structure.hierarchy.applyPreset(traj, 'default');
    const added = this.structures.find(s => !before.has(s.cell.transform.ref));
    if (!added?.cell.obj) throw new Error(`Could not show ${unique}; the log has details.`);
    return added;
  }

  /** The structure's entry ID, such as 1CBS or 1CBS-PQR, by which describe() and the assistant name it. */
  nameOf(structure: StructureRef): string {
    return entryId(structure);
  }

  /** Colors one structure's representations by a scheme, e.g. partial-charge for a new PQR structure. */
  async colorStructureBy(structure: StructureRef, scheme: ColorScheme) {
    await this.plugin.managers.structure.component.updateRepresentationsTheme(structure.components, { color: scheme as ColorTheme.BuiltIn });
  }

  /**
   * Adds APBS's potential map (OpenDX text, in kT/e) to the scene as volume data, without showing it,
   * and shows a molecular surface of the structure's polymer colored by the potential from -range
   * (red) to +range (blue).
   */
  async showPotential(structure: StructureRef, dx: string, range: number) {
    const label = `${entryId(structure)} potential (kT/e)`;
    const data = await this.plugin.builders.data.rawData({ data: dx, label });
    const { volume } = await DxProvider.parse(this.plugin, data, { entryId: label });
    if (!volume.data) throw new Error('Could not read the potential map from APBS; the log has details.');
    // The preset's polymer component, if there is one; the surface joins its cartoon.
    const component = await this.plugin.builders.structure.tryCreateComponentStatic(structure.cell, 'polymer');
    if (!component) throw new Error(`${entryId(structure)} has no polymer to draw a surface around.`);
    const defaults = PD.getDefaultValues(ExternalVolumeColorThemeParams);
    await this.plugin.builders.structure.representation.addRepresentation(component, {
      type: 'molecular-surface',
      color: 'external-volume',
      colorParams: {
        ...defaults,
        // Mol* fills in getValue from the ref when it applies the theme.
        volume: { ...defaults.volume, ref: volume.ref },
        coloring: { name: 'absolute-value', params: { ...defaults.coloring.params, domain: { name: 'custom', params: [-range, range] } } },
        normalOffset: POTENTIAL_OFFSET,
      },
    });
  }

  /**
   * Draws the electric field lines of a structure's electrostatic potential (see field-lines.ts),
   * under its potential map in the state tree, in place of any drawn before. The structure is the
   * one with a potential surface; naming the original (1CBS) finds the newest one made from it.
   */
  async showFieldLines(structure?: string, options: { maxLines?: number; separation?: number; mode?: string } = {}) {
    const potential = this.potentialOf(structure);
    const defaults = PD.getDefaultValues(FieldLinesParams);
    const maxLines = Math.round(options.maxLines ?? defaults.maxLines);
    const separation = options.separation ?? defaults.separation;
    const mode = (options.mode ?? defaults.mode) as FieldLineMode;
    if (!(maxLines >= 10 && maxLines <= 2000)) throw new Error('max_lines must be from 10 to 2000.');
    if (!(separation >= 1 && separation <= 10)) throw new Error('separation must be from 1 to 10 Å.');
    if (!FIELD_LINE_MODES.includes(mode)) throw new Error(`mode must be ${FIELD_LINE_MODES.join(' or ')}.`);
    await this.deleteFieldLines(potential.volume);
    const update = this.plugin.build();
    const lines = update.to(potential.volume).apply(FieldLines3D, {
      ...defaults,
      // Mol* fills in getValue from the ref when it applies the transform.
      structure: { ...defaults.structure, ref: potential.ref.cell.transform.ref },
      mode,
      maxLines,
      separation,
      range: potential.range,
    });
    lines.apply(StateTransforms.Representation.ShapeRepresentation3D);
    await update.commit();
    const cell = this.plugin.state.data.cells.get(lines.ref);
    if (cell?.status === 'error') throw new Error(`Could not draw field lines: ${cell.errorText}`);
    const count = (cell?.obj as SO.Shape.Provider | undefined)?.data.data.lines.length ?? 0;
    return { structure: entryId(potential.ref), lines: count, mode };
  }

  /** Removes the field lines of a structure's electrostatic potential; returns the structure's name. */
  async removeFieldLines(structure?: string) {
    const potential = this.potentialOf(structure);
    const removed = await this.deleteFieldLines(potential.volume);
    return { structure: entryId(potential.ref), removed };
  }

  /** Deletes the field lines under a potential map; returns whether there were any. */
  private async deleteFieldLines(volume: string) {
    const cells = this.plugin.state.data.select(StateSelection.Generators.byRef(volume).subtree().withTransformer(FieldLines3D));
    if (cells.length === 0) return false;
    const update = this.plugin.build();
    for (const cell of cells) update.delete(cell.transform.ref);
    await update.commit();
    return true;
  }

  /** The structures with a surface colored by a potential map that is still loaded. */
  private potentials(): Potential[] {
    const found: Potential[] = [];
    for (const ref of this.structures) {
      if (!ref.cell.obj) continue;
      const themes = ref.components.flatMap(c => c.representations)
        .map(r => r.cell.transform.params?.colorTheme as ExternalVolumeTheme | undefined);
      const theme = themes.find(t => t?.name === 'external-volume' && t.params?.volume?.ref
        && this.plugin.state.data.cells.get(t.params.volume.ref)?.obj);
      const volume = theme?.params?.volume?.ref;
      if (!volume) continue;
      const domain = theme.params?.coloring?.params?.domain;
      const range = domain?.name === 'custom' && domain.params ? Math.max(...domain.params.map(Math.abs)) : 5;
      found.push({ ref, volume, range });
    }
    return found;
  }

  private potentialOf(name?: string): Potential {
    const found = this.potentials();
    if (found.length === 0) {
      throw new Error('No structure has an electrostatic potential yet. Compute one first, with compute_electrostatics or the electrostatics command.');
    }
    const names = found.map(f => entryId(f.ref)).join(', ');
    if (!name?.trim()) {
      if (found.length > 1) throw new Error(`More than one structure has an electrostatic potential (${names}); name one.`);
      return found[0];
    }
    const key = name.trim().toLowerCase();
    const madeFrom = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-pqr(-\\d+)?$`);
    const match = found.find(f => entryId(f.ref).toLowerCase() === key)
      ?? found.filter(f => madeFrom.test(entryId(f.ref).toLowerCase())).pop();
    if (!match) throw new Error(`${name} has no electrostatic potential. Structures with one: ${names}.`);
    return match;
  }

  async clear() {
    await this.plugin.clear();
  }

  async show(selection: string, representation: string): Promise<number> {
    if (!(REPRESENTATIONS as readonly string[]).includes(representation)) {
      throw new Error(`Unknown representation '${representation}'. Use one of: ${REPRESENTATIONS.join(', ')}.`);
    }
    const targets = await this.select(selection);
    for (const t of targets) {
      if (StructureElement.Loci.size(t.loci) === 0) continue;
      await this.plugin.managers.structure.component.add(
        {
          selection: StructureSelectionQuery(selectionText(selection), Script.toExpression(t.script)),
          representation,
          options: { checkExisting: false, label: selection },
        },
        [t.ref],
      );
    }
    return countAtoms(targets);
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
    const targets = await this.select(selection);
    const interactive = this.plugin.managers.structure.selection;
    interactive.clear();
    for (const t of targets) {
      if (StructureElement.Loci.size(t.loci) > 0) interactive.fromLoci('add', t.loci, false);
    }
    const matched = countAtoms(targets);
    if (matched > 0) await this.plugin.managers.structure.component.modifyByCurrentSelection(components, 'subtract');
    interactive.clear();
    return matched;
  }

  /** Paints the selection on everything currently shown; representations added later keep their own colors. */
  async color(colorSpec: string, selection?: string): Promise<number> {
    const color = parseColor(colorSpec);
    const targets = await this.select(selection);
    const matched = countAtoms(targets);
    if (matched === 0) return 0;
    await this.plugin.dataTransaction(async () => {
      for (const t of targets) {
        await setStructureOverpaint(this.plugin, t.ref.components, color, async structure => Script.toLoci(t.script, structure));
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
    const targets = await this.select(selection);
    const matched = countAtoms(targets);
    if (matched === 0) return 0;
    if (value === 0 && isEverything(selection)) {
      // Everything opaque again: drop the transparency layers instead of stacking another on top.
      await clearStructureTransparency(this.plugin, components, types);
    } else {
      await this.plugin.dataTransaction(async () => {
        for (const t of targets) {
          await setStructureTransparency(this.plugin, t.ref.components, value, async structure => Script.toLoci(t.script, structure), types);
        }
      });
    }
    return matched;
  }

  /**
   * Turns Mol*'s color smoothing off (sharp) or back to its default (smooth) on every surface
   * shown. Smoothing blends transparency and painted colors over several ångströms; without it,
   * they change within one triangle of the boundary. Returns the number of surfaces changed.
   */
  async setSurfaceSmoothing(smooth: boolean): Promise<number> {
    const surfaces = this.structures
      .flatMap(s => s.components)
      .flatMap(c => c.representations)
      .filter(r => SURFACES.includes(r.cell.transform.params?.type.name ?? ''));
    if (surfaces.length === 0) return 0;
    const smoothColors = { name: smooth ? 'auto' : 'off', params: {} };
    const update = this.plugin.state.data.build();
    for (const r of surfaces) {
      update.to(r.cell).update(old => ({ ...old, type: { ...old.type, params: { ...old.type.params, smoothColors } } }));
    }
    await update.commit();
    return surfaces.length;
  }

  /** Applies a Mol* color theme to every representation, discarding colors painted with color(). */
  async colorBy(scheme: string) {
    if (!(COLOR_SCHEMES as readonly string[]).includes(scheme)) {
      throw new Error(`Unknown color scheme '${scheme}'. Use one of: ${COLOR_SCHEMES.join(', ')}.`);
    }
    let structures = this.structures;
    const missing = DATA_SCHEMES[scheme as ColorScheme];
    if (missing) {
      const theme = this.plugin.representation.structure.themes.colorThemeRegistry.get(scheme);
      structures = structures.filter(s => s.cell.obj && theme.isApplicable({ structure: s.cell.obj.data }));
      if (structures.length === 0) throw new Error(missing);
    }
    const components = structures.flatMap(s => s.components);
    await clearStructureOverpaint(this.plugin, components);
    await this.plugin.managers.structure.component.updateRepresentationsTheme(components, { color: scheme as ColorTheme.BuiltIn });
  }

  /** Zooms the camera to the selection; with no selection, resets the view. */
  async focus(selection?: string): Promise<number | undefined> {
    if (isEverything(selection)) {
      this.plugin.canvas3d?.requestCameraReset();
      return undefined;
    }
    const loci = (await this.select(selection)).map(t => t.loci).filter(l => StructureElement.Loci.size(l) > 0);
    if (loci.length > 0) this.plugin.managers.camera.focusLoci(loci);
    return loci.reduce((n, l) => n + StructureElement.Loci.size(l), 0);
  }

  /** Plain-text summary of loaded structures, used to ground Gemini's selections. */
  describe(): string {
    if (this.structures.length === 0) return 'No structures loaded.';
    const potentials = this.potentials();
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
      const name = `${entryId(s)} (${s.cell.obj?.label ?? 'model'})`;
      const potential = potentials.find(p => p.ref === s);
      let electrostatics = '';
      if (potential) {
        const cells = this.plugin.state.data.select(StateSelection.Generators.byRef(potential.volume).subtree().withTransformer(FieldLines3D));
        const lines = cells.reduce((sum, cell) => sum + ((cell.obj as SO.Shape.Provider | undefined)?.data.data.lines.length ?? 0), 0);
        const proportional = cells.some(cell => cell.transform.params?.mode === 'proportional');
        electrostatics = `; electrostatic potential surface, red at -${potential.range} to blue at +${potential.range} kT/e; `
          + (lines > 0 ? `${lines} field lines shown (${proportional ? 'proportional to the field' : 'evenly spaced'})` : 'no field lines shown');
      }
      return `- ${name}: ${structure.elementCount} atoms; chains ${[...chains].sort().join(', ')}; `
        + `ligands/ions ${ligandText}; shown: ${shown.join('; ') || 'nothing'}${electrostatics}`;
    }).join('\n');
  }

  /**
   * The atoms the selection matches (all of them without one) in one loaded structure, named by its
   * entry ID as in describe(). The name can be left out when only one structure is loaded.
   */
  async structureAtoms(structure?: string, selection?: string): Promise<{ name: string; loci: StructureElement.Loci }> {
    const ref = this.structureNamed(structure);
    const [target] = await this.select(selection, [ref]);
    return { name: entryId(ref), loci: target.loci };
  }

  private structureNamed(name?: string): StructureRef {
    const loaded = this.structures.filter(s => s.cell.obj);
    if (loaded.length === 0) throw new Error('No structure is loaded.');
    const names = loaded.map(entryId).join(', ');
    if (!name?.trim()) {
      if (loaded.length > 1) throw new Error(`More than one structure is loaded (${names}); name one.`);
      return loaded[0];
    }
    const ref = loaded.find(s => entryId(s).toLowerCase() === name.trim().toLowerCase());
    if (!ref) throw new Error(`No loaded structure is called '${name}'. Loaded: ${names}.`);
    return ref;
  }

  /**
   * Compiles a PyMOL selection for each loaded structure (or each one given), with the atoms it
   * matches there. `ss` terms expand differently in each structure. Throws Mol*'s message when the
   * syntax is unsupported.
   */
  private async select(selection?: string, structures = this.structures) {
    const text = selectionText(selection);
    checkSyntax(text); // report syntax errors even when no structure is loaded
    const targets = [];
    for (const ref of structures) {
      const structure = ref.cell.obj?.data;
      if (!structure) continue;
      const script = Script(await expandSecondaryStructure(this.plugin, text, structure), 'pymol');
      targets.push({ ref, script, loci: Script.toLoci(script, structure) });
    }
    return targets;
  }
}

/** The structure's entry ID, such as 1CBS or AF-P69905-F1, by which describe() and the assistant name it. */
function entryId(ref: StructureRef): string {
  return ref.cell.obj?.data.models[0]?.entryId ?? 'structure';
}

function countAtoms(targets: { loci: StructureElement.Loci }[]): number {
  return targets.reduce((n, t) => n + StructureElement.Loci.size(t.loci), 0);
}

/** Whether Mol*'s PyMOL transpiler accepts the text; natural language such as "in on the ligand" is rejected. */
export function isValidSelection(selection: string): boolean {
  try {
    checkSyntax(selectionText(selection));
    return true;
  } catch {
    return false;
  }
}

/** Throws Mol*'s message when the syntax is unsupported, or ours for an unknown `ss` letter. */
function checkSyntax(text: string) {
  Script.toExpression(Script(withoutSecondaryStructure(text), 'pymol'));
}

function selectionText(selection?: string) {
  return isEverything(selection) ? 'all' : selection!.trim();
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
