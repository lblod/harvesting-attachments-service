import { describe, expect, test } from 'vitest';
import {
  diffQuads,
  literal,
  namedNode,
  parseTurtle,
  quad,
  toTurtle,
} from '../lib/rdf';
import type { Quad } from '../lib/rdf';

const PREFIXES = `
  @prefix eli: <http://data.europa.eu/eli/ontology#> .
  @prefix prov: <http://www.w3.org/ns/prov#> .
  @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;

// The triples of quads, one N-Triples-like string each, sorted.
function triples(quads: Quad[]): string[] {
  return quads
    .map((q) => `${q.subject.value} ${q.predicate.value} ${q.object.value}`)
    .sort();
}

describe('diffQuads', () => {
  test('gives the changed title as one removal and one insert', () => {
    const previous = parseTurtle(`${PREFIXES}
      <http://data.lblod.info/id/besluit/abc> eli:title "Reglement"@nl ;
        prov:value "Het college keurt het reglement goed."@nl .`);
    const current = parseTurtle(`${PREFIXES}
      <http://data.lblod.info/id/besluit/abc> eli:title "Parkeerreglement"@nl ;
        prov:value "Het college keurt het reglement goed."@nl .`);

    const { inserts, removes } = diffQuads(previous, current);

    expect(triples(inserts)).toEqual([
      'http://data.lblod.info/id/besluit/abc http://data.europa.eu/eli/ontology#title Parkeerreglement',
    ]);
    expect(triples(removes)).toEqual([
      'http://data.lblod.info/id/besluit/abc http://data.europa.eu/eli/ontology#title Reglement',
    ]);
  });

  test('finds no change between equal literals written differently', () => {
    const previous = parseTurtle(`${PREFIXES}
      <http://ex/a> eli:number "3"^^xsd:integer ; eli:id_local "x"^^xsd:string .`);
    const current = parseTurtle(`${PREFIXES}
      <http://ex/a> eli:number 3 ; eli:id_local "x" .`);

    expect(diffQuads(previous, current)).toEqual({ inserts: [], removes: [] });
  });

  test('refuses triples with a blank node', () => {
    const withBlankNode = parseTurtle(`${PREFIXES}
      <http://ex/a> eli:is_about [ eli:title "x" ] .`);

    expect(() => diffQuads([], withBlankNode)).toThrow(/blank node/);
  });
});

describe('parseTurtle and toTurtle', () => {
  test('keep literals with quotes, backslashes, line breaks, emoji and control characters', async () => {
    const values = [
      'a """ b',
      'ends with a quote"',
      'back\\slash',
      'line 1\nline 2\r\n\ttab',
      'café 😀 \u0001',
      '',
    ];
    const quads = values.map((value, i) =>
      quad(
        namedNode('http://ex/s'),
        namedNode(`http://ex/p${i}`),
        literal(value, 'nl'),
      ),
    );

    const parsed = parseTurtle(await toTurtle(quads));

    expect(parsed.map((q) => q.object.value).sort()).toEqual(
      [...values].sort(),
    );
  });
});
