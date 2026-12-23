import { describe, expect, test } from 'vitest';
import {
  buildAttachmentQuads,
  contentAfter,
  fallbackDecisionUri,
  titleFromFileName,
} from '../lib/attachment-besluit';
import { literal, namedNode, ns, quad, RDF_TYPE } from '../lib/rdf';
import type { NamedNode, Quad, Term } from '../lib/rdf';

const AI = namedNode(
  'http://lblod.data.gift/id/pipelines/attachments-to-besluit/v1.0.0',
);
const DOC = namedNode('http://data.lblod.info/id/documents/bijlage-1');
const PARENT = namedNode('http://data.lblod.info/id/besluiten/72b89f05');
const BEHANDELING = namedNode(
  'http://data.lblod.info/id/behandelingen-van-agendapunten/82b89f04',
);
const OTHER_BEHANDELING = namedNode(
  'http://data.lblod.info/id/behandelingen-van-agendapunten/99c00a11',
);
const ENTITY = namedNode('http://data.lblod.info/id/besluit/e1');
const ART1 = namedNode('http://data.lblod.info/id/artikel/a1');
const ART2 = namedNode('http://data.lblod.info/id/artikel/a2');
const NLD = namedNode(
  'http://publications.europa.eu/resource/authority/language/NLD',
);
const TEXT = literal(
  'Gemeentelijk subsidiereglement herbruikbare luiers. Artikel 1 Doel ...',
  'nl',
);

// Whether the quads hold a triple; without an object, any object matches.
function has(quads: Quad[], s: Term, p: Term, o?: Term): boolean {
  return quads.some(
    (q) =>
      q.subject.equals(s) &&
      q.predicate.equals(p) &&
      (!o || q.object.equals(o)),
  );
}

// The objects of a subject and predicate.
function objects(quads: Quad[], s: Term, p: Term): Term[] {
  return quads
    .filter((q) => q.subject.equals(s) && q.predicate.equals(p))
    .map((q) => q.object);
}

const ENTITY_QUADS = [
  quad(ENTITY, RDF_TYPE, ns('besluit', 'Besluit')),
  quad(ENTITY, ns('mu', 'uuid'), literal('e1')),
  quad(
    ENTITY,
    ns('eli', 'title'),
    literal('Gemeentelijk subsidiereglement', 'nl'),
  ),
  quad(
    ENTITY,
    ns('besluit', 'motivering'),
    literal('Juridische context ...', 'nl'),
  ),
  quad(
    ENTITY,
    ns('besluit', 'motivering'),
    literal('Een tweede motivering', 'nl'),
  ),
  quad(ENTITY, ns('prov', 'value'), literal('Artikel 1 Doel ...', 'nl')),
  quad(ENTITY, ns('prov', 'wasGeneratedBy'), BEHANDELING),
  quad(ENTITY, ns('eli', 'has_part'), ART1),
  quad(ENTITY, ns('eli', 'has_part'), ART2),
  quad(
    ENTITY,
    namedNode('http://mu.semte.ch/vocabularies/ext/somethingElse'),
    literal('dropped'),
  ),
  quad(ART1, RDF_TYPE, ns('besluit', 'Artikel')),
  quad(ART1, ns('mu', 'uuid'), literal('a1')),
  quad(ART1, ns('eli', 'number'), literal('1', ns('xsd', 'integer'))),
  quad(ART1, ns('prov', 'value'), literal('Doel ...', 'nl')),
  quad(ART2, RDF_TYPE, ns('besluit', 'Artikel')),
  quad(ART2, ns('eli', 'number'), literal('Artikel 2')),
  quad(ART2, ns('eli', 'language'), NLD),
];

const PDF_TEXT = literal(
  'Gemeente Vlavirgem\nSubsidiereglement   herbruikbare luiers\n' +
    'Motivering\nGelet op het decreet lokaal bestuur;\noverwegende dat herbruikbare luiers afval vermijden.\n' +
    'BESLUIT:\nArtikel 1. Doel.',
  'nl',
);

// The triples of a shape-ner decision without content, and the given extra
// ones.
function withoutContent(extra: Quad[]): Quad[] {
  return [
    quad(ENTITY, RDF_TYPE, ns('besluit', 'Besluit')),
    quad(
      ENTITY,
      ns('eli', 'title'),
      literal('Subsidiereglement herbruikbare luiers', 'nl'),
    ),
    ...extra,
  ];
}

// The content of the decision made of PDF_TEXT with the given shape-ner
// triples.
function contentOf(entityQuads: Quad[]): Term[] {
  const { quads } = buildAttachmentQuads({
    doc: DOC,
    parents: [PARENT],
    text: PDF_TEXT,
    language: NLD,
    entity: ENTITY,
    entityQuads,
    aiSystem: AI,
  });
  return objects(quads, ENTITY, ns('prov', 'value'));
}

// The decision made of PDF_TEXT with the given shape-ner triples and
// behandelingen of the parent.
function withBehandelingen(
  entityQuads: Quad[],
  parentBehandelingen: NamedNode[],
) {
  return buildAttachmentQuads({
    doc: DOC,
    parents: [PARENT],
    parentBehandelingen,
    text: PDF_TEXT,
    language: NLD,
    entity: ENTITY,
    entityQuads,
    aiSystem: AI,
  });
}

describe('buildAttachmentQuads', () => {
  test('makes a segmented attachment an AI-generated decision that is part of its parent', () => {
    const { quads, decision, behandelingen, articles } = buildAttachmentQuads({
      doc: DOC,
      parents: [PARENT],
      parentBehandelingen: [BEHANDELING],
      fileName: 'reglement.pdf',
      text: TEXT,
      language: NLD,
      entity: ENTITY,
      entityQuads: ENTITY_QUADS,
      aiSystem: AI,
    });

    expect(decision?.equals(ENTITY)).toBe(true);
    expect(has(quads, ENTITY, RDF_TYPE, ns('besluit', 'Besluit'))).toBe(true);
    expect(has(quads, PARENT, ns('eli', 'related_to'), ENTITY)).toBe(true);
    expect(has(quads, ENTITY, ns('dct', 'isPartOf'), PARENT)).toBe(true);
    expect(
      has(
        quads,
        ENTITY,
        ns('eli', 'title'),
        literal('Gemeentelijk subsidiereglement', 'nl'),
      ),
    ).toBe(true);
    expect(has(quads, ENTITY, ns('eli', 'language'), NLD)).toBe(true);
    expect(
      has(
        quads,
        ENTITY,
        ns('prov', 'value'),
        literal('Artikel 1 Doel ...', 'nl'),
      ),
    ).toBe(true);
    expect(has(quads, ENTITY, ns('prov', 'wasDerivedFrom'), DOC)).toBe(true);
    // The file is published by attachments-linking itself, not with the
    // decision.
    expect(
      quads.some((q) => q.object.equals(ns('nfo', 'FileDataObject'))),
    ).toBe(false);

    // One value per single-valued property; unknown properties are dropped.
    expect(objects(quads, ENTITY, ns('besluit', 'motivering'))).toHaveLength(1);
    expect(objects(quads, ENTITY, ns('prov', 'value'))).toHaveLength(1);
    // The content is the decision part shape-ner found, not the full text of
    // the PDF.
    expect(has(quads, ENTITY, ns('prov', 'value'), TEXT)).toBe(false);
    expect(
      has(
        quads,
        ENTITY,
        namedNode('http://mu.semte.ch/vocabularies/ext/somethingElse'),
      ),
    ).toBe(false);

    // The behandeling of the parent, in both directions.
    expect(behandelingen.map((behandeling) => behandeling.value)).toEqual([
      BEHANDELING.value,
    ]);
    expect(has(quads, ENTITY, ns('prov', 'wasGeneratedBy'), BEHANDELING)).toBe(
      true,
    );
    expect(has(quads, BEHANDELING, ns('prov', 'generated'), ENTITY)).toBe(true);

    // Articles: the number as a string, the language completed, AI-generated.
    expect(articles).toHaveLength(2);
    expect(
      has(quads, ART1, ns('eli', 'number'), literal('1', ns('xsd', 'string'))),
    ).toBe(true);
    expect(has(quads, ART1, ns('eli', 'language'), NLD)).toBe(true);
    for (const subject of [ENTITY, ART1, ART2]) {
      expect(
        has(quads, subject, ns('prov', 'wasAttributedTo'), AI),
        `${subject.value} attributed to the AI system`,
      ).toBe(true);
    }
  });

  test('without a shape-ner decision, gives a fallback decision the file name as title, and no content when that title is not in the text', () => {
    const { quads, decision, behandelingen } = buildAttachmentQuads({
      doc: DOC,
      parents: [PARENT],
      fileName: 'Bestek%20huur%20containerklassen.pdf',
      text: TEXT,
      language: NLD,
      aiSystem: AI,
    });

    expect(decision?.value).toBe(fallbackDecisionUri(DOC.value));
    expect(has(quads, decision!, RDF_TYPE, ns('besluit', 'Besluit'))).toBe(
      true,
    );
    // The full text of the PDF is not the content of the decision.
    expect(objects(quads, decision!, ns('prov', 'value'))).toEqual([]);
    expect(
      has(
        quads,
        decision!,
        ns('eli', 'title'),
        literal('Bestek huur containerklassen', 'nl'),
      ),
    ).toBe(true);
    expect(has(quads, decision!, ns('prov', 'wasAttributedTo'), AI)).toBe(true);
    expect(has(quads, PARENT, ns('eli', 'related_to'), decision!)).toBe(true);
    // No deterministic link to a behandeling.
    expect(behandelingen).toEqual([]);
    expect(quads.some((q) => q.predicate.equals(ns('prov', 'generated')))).toBe(
      false,
    );
  });

  test('gives the decision and its articles the mu:uuid of shape-ner, or else one derived from their IRI', () => {
    const { quads } = buildAttachmentQuads({
      doc: DOC,
      parents: [PARENT],
      text: TEXT,
      entity: ENTITY,
      entityQuads: ENTITY_QUADS,
      aiSystem: AI,
    });

    expect(objects(quads, ENTITY, ns('mu', 'uuid'))).toEqual([literal('e1')]);
    expect(objects(quads, ART1, ns('mu', 'uuid'))).toEqual([literal('a1')]);
    // ART2 has none from shape-ner: uuidv5 of its IRI in the URL namespace, as
    // add-uuids gives it.
    expect(objects(quads, ART2, ns('mu', 'uuid'))).toEqual([
      literal('d7d82fc7-d094-5b77-8df9-a72c2ad039bd'),
    ]);
  });

  test('gives the fallback decision the mu:uuid add-uuids would derive from its IRI', () => {
    const { quads, decision } = buildAttachmentQuads({
      doc: DOC,
      parents: [PARENT],
      text: TEXT,
      aiSystem: AI,
    });

    expect(decision?.value).toBe(
      'http://data.lblod.info/id/besluit/0596f66c-e80c-5b72-84e8-29c38100a1fe',
    );
    expect(objects(quads, decision!, ns('mu', 'uuid'))).toEqual([
      literal('81b0013a-bc39-59c5-b095-3b7afc0bdfe5'),
    ]);
  });

  test('publishes nothing for an attachment without extracted text', () => {
    const { quads, decision } = buildAttachmentQuads({
      doc: DOC,
      parents: [PARENT],
      fileName: 'plan.docx',
      aiSystem: AI,
    });

    expect(decision).toBeUndefined();
    expect(quads).toEqual([]);
  });

  test('without content from shape-ner, takes the text after the motivering as content', () => {
    const content = contentOf(
      withoutContent([
        quad(
          ENTITY,
          ns('besluit', 'motivering'),
          literal(
            'Gelet op het decreet lokaal bestuur; overwegende dat herbruikbare luiers afval vermijden.',
            'nl',
          ),
        ),
      ]),
    );

    expect(content).toEqual([literal('BESLUIT:\nArtikel 1. Doel.', 'nl')]);
  });

  test('without content or motivering from shape-ner, takes the text after the title as content', () => {
    const content = contentOf(withoutContent([]));

    expect(content).toHaveLength(1);
    expect(content[0].value.startsWith('Motivering\nGelet op')).toBe(true);
    expect(content[0].value.endsWith('Artikel 1. Doel.')).toBe(true);
  });

  test('falls back to the text after the title when the motivering is not in the text', () => {
    const content = contentOf(
      withoutContent([
        quad(
          ENTITY,
          ns('besluit', 'motivering'),
          literal('Iets anders.', 'nl'),
        ),
      ]),
    );

    expect(content[0].value.startsWith('Motivering\nGelet op')).toBe(true);
  });

  test('links the decision to the behandeling of its parent', () => {
    const { quads, behandelingen } = withBehandelingen(withoutContent([]), [
      BEHANDELING,
    ]);

    expect(behandelingen).toEqual([BEHANDELING]);
    expect(has(quads, BEHANDELING, ns('prov', 'generated'), ENTITY)).toBe(true);
    expect(has(quads, ENTITY, ns('prov', 'wasGeneratedBy'), BEHANDELING)).toBe(
      true,
    );
  });

  test('never uses a behandeling the language model linked', () => {
    const linked = withoutContent([
      quad(ENTITY, ns('prov', 'wasGeneratedBy'), OTHER_BEHANDELING),
    ]);

    const withParent = withBehandelingen(linked, [BEHANDELING]);
    expect(
      has(withParent.quads, OTHER_BEHANDELING, ns('prov', 'generated'), ENTITY),
    ).toBe(false);
    expect(
      objects(withParent.quads, ENTITY, ns('prov', 'wasGeneratedBy')),
    ).toEqual([BEHANDELING]);

    // Also not when the parent has no behandeling.
    const withoutParent = withBehandelingen(linked, []);
    expect(withoutParent.behandelingen).toEqual([]);
    expect(
      withoutParent.quads.some(
        (q) =>
          q.object.equals(OTHER_BEHANDELING) ||
          q.subject.equals(OTHER_BEHANDELING),
      ),
    ).toBe(false);
  });

  test('links no behandeling when the parents have more than one', () => {
    const { quads, behandelingen } = withBehandelingen(withoutContent([]), [
      BEHANDELING,
      OTHER_BEHANDELING,
      BEHANDELING,
    ]);

    expect(behandelingen).toEqual([]);
    expect(quads.some((q) => q.predicate.equals(ns('prov', 'generated')))).toBe(
      false,
    );
  });
});

describe('fallbackDecisionUri', () => {
  test('is stable for an attachment', () => {
    expect(fallbackDecisionUri(DOC.value)).toBe(fallbackDecisionUri(DOC.value));
    expect(fallbackDecisionUri(DOC.value)).toMatch(
      /^http:\/\/data\.lblod\.info\/id\/besluit\/[0-9a-f-]{36}$/,
    );
  });
});

describe('titleFromFileName', () => {
  test('drops the extension', () => {
    expect(titleFromFileName('Retributiereglement_71444.pdf')).toBe(
      'Retributiereglement_71444',
    );
    expect(titleFromFileName(undefined)).toBeUndefined();
    expect(titleFromFileName('.pdf')).toBeUndefined();
  });
});

describe('contentAfter', () => {
  test('finds passages ignoring whitespace and case, a long one by its last words', () => {
    const text = 'Titel\nGelet  op het\ndecreet. BESLUIT: Artikel 1.';
    expect(contentAfter(text, { motivering: 'gelet op het decreet.' })).toBe(
      'BESLUIT: Artikel 1.',
    );

    // The LLM changed the start of a long motivering; its last twelve words
    // still match.
    const long =
      'Volgens de wetgeving ' +
      'een twee drie vier vijf zes zeven acht negen tien elf twaalf';
    expect(
      contentAfter(
        'x een twee drie vier vijf zes zeven acht negen tien elf twaalf. Besluit.',
        { motivering: long },
      ),
    ).toBe('Besluit.');

    expect(contentAfter(text, { title: 'niet aanwezig' })).toBeUndefined();
  });
});

describe('the decision made of an attachment', () => {
  // attachments-insert-diff compares the decision with its previous state
  // triple by triple, which a blank node, labelled anew on every parse,
  // would defeat.
  test('has no blank nodes', () => {
    const { quads } = withBehandelingen(ENTITY_QUADS, [BEHANDELING]);
    const fallback = buildAttachmentQuads({
      doc: DOC,
      parents: [PARENT],
      fileName: 'reglement.pdf',
      text: PDF_TEXT,
      language: NLD,
      aiSystem: AI,
    });

    expect(quads.length).toBeGreaterThan(0);
    expect(fallback.quads.length).toBeGreaterThan(0);
    expect(
      [...quads, ...fallback.quads].filter((q) =>
        [q.subject, q.predicate, q.object].some(
          (term) => term.termType === 'BlankNode',
        ),
      ),
    ).toEqual([]);
  });
});
