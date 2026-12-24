/* Runs queries and updates on the triplestore with mu-auth-sudo, with the
   PREFIXES prepended and retries allowed: a SELECT as rows of RDF/JS terms,
   an ASK as a boolean. Also splits lists in chunks for VALUES blocks. */
import { querySudo, updateSudo } from '@lblod/mu-auth-sudo';
import type { ConnectionOptions } from '@lblod/mu-auth-sudo';
import { rowsOf } from './rdf';
import type { Row } from './rdf';
import { SPARQL_PREFIXES } from './constants';

const CONNECTION_OPTIONS: ConnectionOptions = { mayRetry: true };

/* Runs a SELECT query, with the PREFIXES prepended.
   The type parameter names the row's variables; it is not checked against the
   query.
   param:
   - queryString: the query, without prefixes
   returns:
   - the rows, each mapped from variable to RDF/JS term
*/
export async function select<R extends Row = Row>(
  queryString: string,
): Promise<R[]> {
  const result = await querySudo(
    `${SPARQL_PREFIXES}\n${queryString}`,
    {},
    CONNECTION_OPTIONS,
  );
  return rowsOf(result) as R[];
}

// Runs an ASK query, with the PREFIXES prepended.
export async function ask(queryString: string): Promise<boolean> {
  const result = await querySudo<'ask'>(
    `${SPARQL_PREFIXES}\n${queryString}`,
    {},
    CONNECTION_OPTIONS,
  );
  return Boolean(result?.boolean);
}

// Runs an update, with the PREFIXES prepended.
export async function update(queryString: string): Promise<void> {
  await updateSudo(
    `${SPARQL_PREFIXES}\n${queryString}`,
    {},
    CONNECTION_OPTIONS,
  );
}

/* Splits a list in chunks, to keep VALUES blocks and INSERT DATA statements
   small.
   param:
   - items: the list to split
   - size: the most items in a chunk
   returns:
   - the chunks, in order
*/
export function chunk<T>(items: T[], size = 50): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
