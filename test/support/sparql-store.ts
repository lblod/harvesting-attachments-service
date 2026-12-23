/*
 * An in-memory triplestore (oxigraph) behind @lblod/mu-auth-sudo, so a task
 * runs in a test without a database, through the real lib/sparql.ts:
 *   vi.mock('@lblod/mu-auth-sudo', () => import('./support/sparql-store'));
 */
import oxigraph from 'oxigraph';

// The store the mocked functions query and update.
export const store = new oxigraph.Store();

type Binding = {
  type: 'uri' | 'bnode' | 'literal';
  value: string;
  datatype?: string;
  'xml:lang'?: string;
};

// An oxigraph term as a binding of the SPARQL JSON results format.
function toBinding(term: oxigraph.Term): Binding {
  switch (term.termType) {
    case 'NamedNode':
      return { type: 'uri', value: term.value };
    case 'BlankNode':
      return { type: 'bnode', value: term.value };
    case 'Literal':
      return term.language
        ? { type: 'literal', value: term.value, 'xml:lang': term.language }
        : { type: 'literal', value: term.value, datatype: term.datatype.value };
    default:
      throw new Error(`Unexpected term in a result: ${term.termType}`);
  }
}

export async function querySudo(queryString: string) {
  const result = store.query(queryString);
  if (typeof result === 'boolean') {
    return { head: {}, boolean: result };
  }
  const bindings = (result as Map<string, oxigraph.Term>[]).map((row) =>
    Object.fromEntries(
      [...row.entries()].map(([variable, term]) => [variable, toBinding(term)]),
    ),
  );
  return { head: { vars: [] }, results: { bindings } };
}

export async function updateSudo(queryString: string) {
  store.update(queryString);
  return {};
}

// The values of the objects of a subject and predicate in a graph.
export function objectsOf(
  graph: string,
  subject: string,
  predicate: string,
): string[] {
  return store
    .match(
      oxigraph.namedNode(subject),
      oxigraph.namedNode(predicate),
      null,
      oxigraph.namedNode(graph),
    )
    .map((q) => q.object.value);
}
