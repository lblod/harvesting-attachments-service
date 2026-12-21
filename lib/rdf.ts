import { DataFactory, Writer } from 'n3';
import type { BlankNode, Literal, NamedNode, Quad, Term } from 'n3';
import { termToString } from 'rdf-string-ttl';
import { v5 as uuidv5 } from 'uuid';
import { PREFIXES, UUID_NAMESPACE } from './constants';
import type { Prefix } from './constants';

const { namedNode, literal, quad, blankNode } = DataFactory;

export { namedNode, literal, quad };
export type { Literal, NamedNode, Quad, Term };

// A term as a SPARQL JSON result binds it.
export type SparqlBinding = {
  type: string;
  value: string;
  datatype?: string;
  'xml:lang'?: string;
};

// A row of a SELECT result: each variable bound to its RDF/JS term.
export type Row = Record<string, Term>;

/* A named node in one of the PREFIXES, for use in a template.
   param:
   - prefix: the prefix, e.g. eli
   - local: the local name, e.g. title
   returns:
   - the named node, e.g. eli:title
*/
export function ns(prefix: Prefix, local: string): NamedNode {
  return namedNode(`${PREFIXES[prefix]}${local}`);
}

export const RDF_TYPE = ns('rdf', 'type');

// A term written for use in a SPARQL query or a Turtle file.
export function sparql(term: Term): string {
  return termToString(term);
}

// A URI written for use in a SPARQL query.
export function sparqlUri(iri: string): string {
  return termToString(namedNode(iri));
}

// The deterministic UUID of a value, such as the URL of an attachment.
export function uuidOf(value: string): string {
  return uuidv5(value, UUID_NAMESPACE);
}

// The mu:uuid of a subject that has none yet: the same one the add-uuids step
// of import-with-sameas-service gives it.
export function muUuidOf(iri: string): string {
  return uuidv5(iri, uuidv5.URL);
}

/* The RDF/JS term of a binding of a SPARQL JSON result.
   param:
   - binding: the binding, if the variable is bound
   returns:
   - the term, or undefined when the variable is not bound
   throws:
   - when the binding has a type SPARQL JSON results do not define
*/
export function termFromBinding(
  binding: SparqlBinding | undefined,
): Term | undefined {
  if (!binding) {
    return undefined;
  }
  switch (binding.type) {
    case 'uri':
      return namedNode(binding.value);
    case 'literal':
    case 'typed-literal':
      if (binding['xml:lang']) {
        return literal(binding.value, binding['xml:lang']);
      }
      if (binding.datatype) {
        return literal(binding.value, namedNode(binding.datatype));
      }
      return literal(binding.value);
    case 'bnode':
      return blankNode(binding.value) as BlankNode;
    default:
      throw new Error(`Unknown binding type ${binding.type}`);
  }
}

// The rows of a SPARQL JSON result, each mapped from variable to RDF/JS term.
export function rowsOf(
  result:
    | { results?: { bindings?: Record<string, SparqlBinding>[] } }
    | null
    | undefined,
): Row[] {
  return (result?.results?.bindings ?? []).map(
    (binding) =>
      Object.fromEntries(
        Object.entries(binding).map(([key, value]) => [
          key,
          termFromBinding(value),
        ]),
      ) as Row,
  );
}

// Serializes quads to Turtle.
export function toTurtle(quads: Quad[]): Promise<string> {
  const writer = new Writer({ prefixes: PREFIXES });
  writer.addQuads(quads);
  return new Promise((resolve, reject) =>
    writer.end((e, result) => (e ? reject(e) : resolve(result as string))),
  );
}

/* Quads written as triples for a SPARQL INSERT DATA block. Only the triple is
   written: the caller places the block in a graph.
   param:
   - quads: the quads to write
   returns:
   - one triple per line
*/
export function toSparqlTriples(quads: Quad[]): string {
  return quads
    .map(
      (q) =>
        `${sparql(q.subject)} ${sparql(q.predicate)} ${sparql(q.object)} .`,
    )
    .join('\n');
}

// Whether a value is an http(s) URL.
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}
