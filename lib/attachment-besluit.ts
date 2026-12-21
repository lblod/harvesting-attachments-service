/* Builds the triples attachments-linking publishes for one attachment: when
   its text was extracted, the AI-generated decision (besluit:Besluit) made of
   it, linked to the decision it is part of. Pure: no I/O. */
import {
  literal,
  namedNode,
  ns,
  quad,
  RDF_TYPE,
  muUuidOf,
  uuidOf,
} from './rdf';
import type { Literal, NamedNode, Quad, Term } from './rdf';
import { BASES } from './constants';

const BESLUIT = ns('besluit', 'Besluit');
const ARTIKEL = ns('besluit', 'Artikel');
const HAS_PART = ns('eli', 'has_part');
const TITLE = ns('eli', 'title');
const LANGUAGE = ns('eli', 'language');
const NUMBER = ns('eli', 'number');
const VALUE = ns('prov', 'value');
const WAS_GENERATED_BY = ns('prov', 'wasGeneratedBy');
const GENERATED = ns('prov', 'generated');
const WAS_DERIVED_FROM = ns('prov', 'wasDerivedFrom');
const WAS_ATTRIBUTED_TO = ns('prov', 'wasAttributedTo');
const UUID = ns('mu', 'uuid');
const RELATED_TO = ns('eli', 'related_to');
const IS_PART_OF = ns('dct', 'isPartOf');
const XSD_STRING = ns('xsd', 'string');
const MOTIVERING = ns('besluit', 'motivering');

// The properties of the decision copied from the shape-ner entity. The
// single-valued ones keep one value: the filtering step strips every value of
// a property that violates an sh:maxCount. Not prov:wasGeneratedBy: the
// behandeling is never taken from shape-ner, it is the behandeling of the
// parent decision.
const DECISION_SINGLE = [
  TITLE,
  ns('eli', 'title_short'),
  ns('eli', 'description'),
  MOTIVERING,
  VALUE,
  ns('eli', 'date_publication'),
  ns('eli', 'first_date_entry_in_force'),
  ns('eli', 'date_no_longer_in_force'),
].map((term) => term.value);
const DECISION_MULTI = [HAS_PART, ns('eli', 'cites')].map((term) => term.value);
const ARTICLE_SINGLE = [NUMBER, TITLE, VALUE, LANGUAGE].map(
  (term) => term.value,
);

// The words at the end of a passage that must match when the passage as a
// whole is not found in the text.
const TAIL_WORDS = 12;

// The URI of the decision made of an attachment when shape-ner found none in
// its text.
export function fallbackDecisionUri(doc: string): string {
  return `${BASES.besluit}${uuidOf(`besluit:${doc}`)}`;
}

/* The mu:uuid of a decision or article, by the rule of the add-uuids step
   this job does not have: the one it has already (from shape-ner), or else one
   derived from its IRI.
   param:
   - subject: the decision or article
   - values: its values by predicate, as shape-ner gave them
*/
function muUuid(subject: NamedNode, values: Map<string, Term[]>): Literal {
  return literal(values.get(UUID.value)?.[0]?.value || muUuidOf(subject.value));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* Where a passage ends in the text. The passage comes from an LLM, so it is
   matched word by word, ignoring whitespace and case; when the whole passage
   is not found, its last words are tried.
   param:
   - text: the text to search
   - passage: the passage to find
   returns:
   - the index right after the passage, or -1 when it is not found
*/
export function endOf(text: string, passage: string | undefined): number {
  const words = String(passage || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) {
    return -1;
  }
  const attempts =
    words.length > TAIL_WORDS ? [words, words.slice(-TAIL_WORDS)] : [words];
  for (const attempt of attempts) {
    const match = new RegExp(attempt.map(escapeRegExp).join('\\s+'), 'iu').exec(
      text,
    );
    if (match) {
      return match.index + match[0].length;
    }
  }
  return -1;
}

/* The content of the decision when shape-ner did not find it: the text after
   the motivering or, when there is no motivering (or it is not found in the
   text), the text after the title.
   param:
   - text: the full text of the attachment
   - passages.motivering: the motivering shape-ner found, if any
   - passages.title: the title of the decision, if any
   returns:
   - the content, or undefined when neither passage is found
*/
export function contentAfter(
  text: string,
  { motivering, title }: { motivering?: string; title?: string } = {},
): string | undefined {
  for (const passage of [motivering, title]) {
    if (!passage) {
      continue;
    }
    const end = endOf(text, passage);
    if (end < 0) {
      continue;
    }
    const rest = text
      .slice(end)
      .replace(/^[\s.:;,-]+/, '')
      .trim();
    if (rest) {
      return rest;
    }
  }
  return undefined;
}

// The file name without its extension, e.g. "Bestek huur containerklassen".
export function titleFromFileName(
  fileName: string | undefined,
): string | undefined {
  if (!fileName) {
    return undefined;
  }
  const name = decodeURIComponent(String(fileName))
    .replace(/\.[^./]+$/, '')
    .trim();
  return name || undefined;
}

function compareTerms(a: Term, b: Term): number {
  const key = (term: Term) =>
    `${term.termType}${term.value}${(term as Literal).language || ''}`;
  return key(a).localeCompare(key(b));
}

// The values of each predicate of a subject, sorted so the result is
// deterministic.
function valuesBySubject(quads: Quad[], subject: Term): Map<string, Term[]> {
  const byPredicate = new Map<string, Term[]>();
  for (const q of quads) {
    if (!q.subject.equals(subject)) {
      continue;
    }
    const objects = byPredicate.get(q.predicate.value) ?? [];
    objects.push(q.object);
    byPredicate.set(q.predicate.value, objects);
  }
  for (const objects of byPredicate.values()) {
    objects.sort(compareTerms);
  }
  return byPredicate;
}

export type AttachmentInput = {
  // The attachment (foaf:Document, its public-graph IRI).
  doc: NamedNode;
  // The decisions the attachment is part of.
  parents?: NamedNode[];
  // The behandelingen that generated those decisions: when there is exactly
  // one, the decision made of the attachment is linked to it.
  parentBehandelingen?: NamedNode[];
  // Its file name, for a title when none is found.
  fileName?: string;
  // Its full text (pdf-content); without it no decision is made. It is not
  // published as the decision's content: that is only the part shape-ner
  // found as the decision itself.
  text?: Literal;
  // Its language (pdf-content).
  language?: NamedNode;
  // The decision shape-ner found in the text, if any.
  entity?: NamedNode;
  // The triples of that decision and of its parts.
  entityQuads?: Quad[];
  // The AI system the decision and its articles are attributed to.
  aiSystem: NamedNode;
};

export type AttachmentQuads = {
  quads: Quad[];
  decision?: NamedNode;
  behandelingen: NamedNode[];
  articles: NamedNode[];
};

/* The triples to publish for an attachment: when its text was extracted, the
   decision made of it with its articles (its file is recorded by
   attachments-linking itself).
   param:
   - input: see AttachmentInput
   returns:
   - the quads, the decision (if any), the behandelingen it is linked to and
     its articles
*/
export function buildAttachmentQuads({
  doc,
  parents = [],
  parentBehandelingen = [],
  fileName,
  text,
  language,
  entity,
  entityQuads = [],
  aiSystem,
}: AttachmentInput): AttachmentQuads {
  const quads: Quad[] = [];
  if (!text || !text.value?.trim()) {
    return { quads, behandelingen: [], articles: [] };
  }

  const decision = entity || namedNode(fallbackDecisionUri(doc.value));
  const entityValues = entity
    ? valuesBySubject(entityQuads, entity)
    : new Map<string, Term[]>();
  const add = (subject: Term, predicate: NamedNode, object: Term) =>
    quads.push(
      quad(subject as Quad['subject'], predicate, object as Quad['object']),
    );

  add(decision, RDF_TYPE, BESLUIT);
  add(decision, UUID, muUuid(decision, entityValues));
  for (const predicate of DECISION_SINGLE) {
    const value = entityValues.get(predicate)?.[0];
    if (value) {
      add(decision, namedNode(predicate), value);
    }
  }
  // A title shape-ner did not find comes from the file name.
  const title =
    entityValues.get(TITLE.value)?.[0]?.value || titleFromFileName(fileName);
  if (!entityValues.has(TITLE.value) && title) {
    add(decision, TITLE, literal(title, text.language || 'nl'));
  }
  // The content (prov:value) is the decision itself (its "beschikkend
  // gedeelte"), never the full text of the attachment. When shape-ner did not
  // find it: the text after the motivering, else the text after the title.
  if (!entityValues.has(VALUE.value)) {
    const content = contentAfter(text.value, {
      motivering: entityValues.get(MOTIVERING.value)?.[0]?.value,
      title,
    });
    if (content) {
      add(decision, VALUE, literal(content, text.language || 'nl'));
    }
  }
  if (language) {
    add(decision, LANGUAGE, language);
  }

  const articles: NamedNode[] = [];
  for (const predicate of DECISION_MULTI) {
    for (const value of entityValues.get(predicate) ?? []) {
      if (value.termType !== 'NamedNode') {
        continue;
      }
      add(decision, namedNode(predicate), value);
      if (predicate === HAS_PART.value) {
        articles.push(value as NamedNode);
      }
    }
  }
  for (const article of articles) {
    const articleValues = valuesBySubject(entityQuads, article);
    add(article, RDF_TYPE, ARTIKEL);
    add(article, UUID, muUuid(article, articleValues));
    for (const predicate of ARTICLE_SINGLE) {
      let value = articleValues.get(predicate)?.[0];
      // The application profile wants the number of an article as a string,
      // e.g. "Artikel 1".
      if (value && predicate === NUMBER.value) {
        value = literal(value.value, XSD_STRING);
      }
      if (value) {
        add(article, namedNode(predicate), value);
      }
    }
    if (!articleValues.has(LANGUAGE.value) && language) {
      add(article, LANGUAGE, language);
    }
    add(article, WAS_ATTRIBUTED_TO, aiSystem);
  }

  // The decision is an attachment of the decisions the document is part of.
  for (const parent of parents) {
    add(parent, RELATED_TO, decision);
    add(decision, IS_PART_OF, parent);
  }
  // The behandeling that generated the decision the attachment is part of,
  // when there is exactly one: in the vendor model both decisions are
  // generated by it. Never taken from the language model. The vendor model
  // states it from the behandeling's side.
  const ofParents = [
    ...new Map(
      parentBehandelingen.map((behandeling) => [
        behandeling.value,
        behandeling,
      ]),
    ).values(),
  ];
  const behandelingen = ofParents.length === 1 ? ofParents : [];
  for (const behandeling of behandelingen) {
    add(behandeling, GENERATED, decision);
    add(decision, WAS_GENERATED_BY, behandeling);
  }

  // AI-generated: the provenance of the decision.
  add(decision, WAS_DERIVED_FROM, doc);
  add(decision, WAS_ATTRIBUTED_TO, aiSystem);

  return { quads, decision, behandelingen, articles };
}
