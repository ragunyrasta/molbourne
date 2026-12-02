import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { Script } from 'molstar/lib/mol-script/script';
import { StructureSelectionQuery } from 'molstar/lib/mol-plugin-state/helpers/structure-selection-query';
import { clearStructureOverpaint, setStructureOverpaint } from 'molstar/lib/mol-plugin-state/helpers/structure-overpaint';
import { Structure, StructureElement, StructureProperties, Unit } from 'molstar/lib/mol-model/structure';
import { Color } from 'molstar/lib/mol-util/color';
import { ColorNames } from 'molstar/lib/mol-util/color/names';

export const REPRESENTATIONS = [
  'cartoon', 'ball-and-stick', 'spacefill', 'molecular-surface', 'gaussian-surface', 'line', 'putty', 'backbone',
] as const;
export type Representation = typeof REPRESENTATIONS[number];

export const COLOR_SCHEMES = [
  'chain-id', 'element-symbol', 'secondary-structure', 'residue-name', 'hydrophobicity',
  'sequence-id', 'uncertainty', 'entity-id', 'molecule-type',
] as const;
export type ColorScheme = typeof COLOR_SCHEMES[number];

export const PDB_ID = /^[0-9][a-z0-9]{3}$/i;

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
    const data = await this.plugin.builders.data.download({
      url: `https://models.rcsb.org/${pdbId.toLowerCase()}.bcif`,
      isBinary: true,
    });
    // A failed download is reverted rather than thrown (the reason goes to the Mol* log), and
    // parsing would then fail with an unhelpful "Invalid data cell".
    if (!data?.isOk) {
      throw new Error(`Could not download ${pdbId.toUpperCase()} from RCSB. Check the ID; the log has details.`);
    }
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

  /** Applies a Mol* color theme to every representation, discarding colors painted with color(). */
  async colorBy(scheme: string) {
    if (!(COLOR_SCHEMES as readonly string[]).includes(scheme)) {
      throw new Error(`Unknown color scheme '${scheme}'. Use one of: ${COLOR_SCHEMES.join(', ')}.`);
    }
    const components = this.structures.flatMap(s => s.components);
    await clearStructureOverpaint(this.plugin, components);
    await this.plugin.managers.structure.component.updateRepresentationsTheme(components, { color: scheme as ColorScheme });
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
