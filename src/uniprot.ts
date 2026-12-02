/** UniProtKB search, so the assistant can look up a protein's accession instead of guessing it. */

const SEARCH_URL = 'https://rest.uniprot.org/uniprotkb/search';
const MAX_RESULTS = 5;

export interface UniProtEntry {
  accession: string;
  protein: string;
  gene?: string;
  organism: string;
  length?: number;
  /** Reviewed (Swiss-Prot) entries are manually curated; unreviewed ones (TrEMBL) are not. */
  reviewed: boolean;
}

/**
 * Finds UniProtKB entries matching a protein or gene name, optionally limited to one organism: a
 * name ("human", "Mus musculus") or an NCBI taxonomy ID (9606). Returns reviewed entries when any
 * match, otherwise unreviewed ones, up to five, best match first.
 */
export async function searchUniProt(query: string, organism?: string): Promise<UniProtEntry[]> {
  if (!query.trim()) throw new Error('Give a protein or gene name to search for.');
  const terms = [`(${query.trim()})`];
  const org = organism?.trim();
  if (org) terms.push(/^[0-9]+$/.test(org) ? `organism_id:${org}` : `organism_name:"${org.replace(/"/g, '')}"`);
  const reviewed = await search([...terms, 'reviewed:true'].join(' AND '));
  return reviewed.length > 0 ? reviewed : search(terms.join(' AND '));
}

/** The parts of a UniProtKB search result used here. */
interface Result {
  primaryAccession: string;
  entryType?: string;
  organism?: { scientificName?: string };
  proteinDescription?: {
    recommendedName?: { fullName?: { value?: string } };
    submissionNames?: { fullName?: { value?: string } }[];
  };
  genes?: { geneName?: { value?: string } }[];
  sequence?: { length?: number };
}

async function search(query: string): Promise<UniProtEntry[]> {
  const params = new URLSearchParams({
    query,
    fields: 'accession,protein_name,gene_primary,organism_name,length',
    format: 'json',
    size: String(MAX_RESULTS),
  });
  let response: Response;
  try {
    response = await fetch(`${SEARCH_URL}?${params}`);
  } catch {
    throw new Error('Could not reach UniProt. Check your internet connection.');
  }
  const body = await response.json().catch(() => ({})) as { results?: Result[]; messages?: string[] };
  if (!response.ok) throw new Error(`UniProt rejected the search: ${body.messages?.join(' ') || `error ${response.status}`}`);
  return (body.results ?? []).map(r => ({
    accession: r.primaryAccession,
    protein: r.proteinDescription?.recommendedName?.fullName?.value ?? r.proteinDescription?.submissionNames?.[0]?.fullName?.value ?? '',
    gene: r.genes?.[0]?.geneName?.value,
    organism: r.organism?.scientificName ?? '',
    length: r.sequence?.length,
    // "UniProtKB reviewed (Swiss-Prot)" vs "UniProtKB unreviewed (TrEMBL)".
    reviewed: r.entryType?.startsWith('UniProtKB reviewed') ?? false,
  }));
}
