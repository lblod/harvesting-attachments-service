/* The SPARQL queries of this service. Pure functions without I/O, so they can
   be tested against a fixture store. The PREFIXES (SPARQL_PREFIXES) are
   prepended when they are run. */
import { sparqlUri } from './rdf';
import { JOB_OPERATION, OPERATIONS, STATUS } from './constants';

// A URL whose path ends in .pdf. The query text holds \\. and the SPARQL
// string literal unescapes it to the regex \.
const PDF_URL_PATTERN = '\\\\.pdf([?#&]|$)';

function values(variable: string, iris: string[]): string {
  return `VALUES ?${variable} { ${iris.map(sparqlUri).join(' ')} }`;
}

/* The attachments in the public graph that were not processed yet.
   An attachment is part of a decision (dct:isPartOf) and is either typed
   foaf:Document or has a PDF URL (ending in .pdf, before any query string or
   fragment). The vendor's eli:related_to is not required: RDFa without
   typeof (<a rev="dct:isPartOf" property="eli:related_to" href="…">) makes it
   a literal, the link text. Its download URL is its owl:sameAs, the URL
   before the harvester renamed it, or else its own IRI. It is processed once
   attachments-linking gave its file (nie:dataSource the attachment) the status
   success: a downloaded file alone is not enough, as a later step can fail.
   param:
   - publicGraph: the graph of the harvested decisions
   - targetGraph: the graph of the downloaded files
   - limit: the most attachments to return
   - docs: when given, only these attachments are candidates (a run started
     by hand for chosen attachments)
   returns:
   - a SELECT of ?doc and ?url
*/
export function attachmentCandidatesQuery({
  publicGraph,
  targetGraph,
  limit,
  docs = [],
}: {
  publicGraph: string;
  targetGraph: string;
  limit: number;
  docs?: string[];
}): string {
  return `
    SELECT DISTINCT ?doc ?url WHERE {
      {
        SELECT DISTINCT ?doc WHERE {
          ${docs.length ? values('doc', docs) : ''}
          GRAPH ${sparqlUri(publicGraph)} {
            ?doc dct:isPartOf ?parent .
            ?parent a besluit:Besluit .
            FILTER(isIRI(?doc))
            OPTIONAL { ?doc owl:sameAs ?candidateOriginal . }
            BIND(COALESCE(?candidateOriginal, ?doc) AS ?candidateUrl)
            FILTER(EXISTS { ?doc a foaf:Document } || REGEX(STR(?candidateUrl), "${PDF_URL_PATTERN}", "i"))
          }
          FILTER NOT EXISTS {
            GRAPH ${sparqlUri(targetGraph)} {
              ?file nie:dataSource ?doc ;
                adms:status ${sparqlUri(STATUS.success)} .
            }
          }
        }
        ORDER BY ?doc
        LIMIT ${Number(limit)}
      }
      OPTIONAL { GRAPH ${sparqlUri(publicGraph)} { ?doc owl:sameAs ?original . } }
      BIND(COALESCE(?original, ?doc) AS ?url)
    }
    ORDER BY ?doc ?url`;
}

// The attachments a run started by hand asks for: task:hasResource of the
// input container of the collecting task.
export function requestedDocumentsQuery({
  graph,
  task,
}: {
  graph: string;
  task: string;
}): string {
  return `
    SELECT DISTINCT ?doc WHERE {
      GRAPH ${sparqlUri(graph)} {
        ${sparqlUri(task)} task:inputContainer ?container .
        ?container task:hasResource ?doc .
      }
    }
    ORDER BY ?doc`;
}

// Whether another harvestAttachments job is busy.
export function otherBusyJobQuery({
  graph,
  job,
}: {
  graph: string;
  job: string;
}): string {
  return `
    ASK {
      GRAPH ${sparqlUri(graph)} {
        ?other a cogs:Job ;
          task:operation ${sparqlUri(JOB_OPERATION)} ;
          adms:status ${sparqlUri(STATUS.busy)} .
        FILTER(?other != ${sparqlUri(job)})
      }
    }`;
}

// The attachments the collecting task of the same job downloaded
// (task:hasResource of its results).
export function collectedDocumentsQuery({
  graph,
  task,
}: {
  graph: string;
  task: string;
}): string {
  return `
    SELECT DISTINCT ?doc WHERE {
      GRAPH ${sparqlUri(graph)} {
        ${sparqlUri(task)} dct:isPartOf ?job .
        ?collecting dct:isPartOf ?job ;
          task:operation ${sparqlUri(OPERATIONS.collecting)} ;
          task:resultsContainer ?container .
        ?container task:hasResource ?doc .
      }
    }
    ORDER BY ?doc`;
}

// The decisions the attachments are part of (dct:isPartOf), and the URL each
// attachment was downloaded from.
export function attachmentContextQuery({
  publicGraph,
  docs,
}: {
  publicGraph: string;
  docs: string[];
}): string {
  return `
    SELECT DISTINCT ?doc ?parent ?url WHERE {
      ${values('doc', docs)}
      GRAPH ${sparqlUri(publicGraph)} {
        ?doc dct:isPartOf ?parent .
        ?parent a besluit:Besluit .
      }
      OPTIONAL { GRAPH ${sparqlUri(publicGraph)} { ?doc owl:sameAs ?original . } }
      BIND(COALESCE(?original, ?doc) AS ?url)
    }
    ORDER BY ?doc ?parent`;
}

// The behandelingen that generated the given decisions (the parents of
// attachments).
export function parentBehandelingenQuery({
  publicGraph,
  parents,
}: {
  publicGraph: string;
  parents: string[];
}): string {
  return `
    SELECT DISTINCT ?parent ?behandeling WHERE {
      ${values('parent', parents)}
      GRAPH ${sparqlUri(publicGraph)} {
        ?behandeling a besluit:BehandelingVanAgendapunt ;
          prov:generated ?parent .
      }
    }
    ORDER BY ?parent ?behandeling`;
}

// All triples of the given logical files, and of the files that have them as
// nie:dataSource (the physical files).
export function fileTriplesQuery({
  graph,
  logicalFiles,
}: {
  graph: string;
  logicalFiles: string[];
}): string {
  return `
    SELECT DISTINCT ?s ?p ?o WHERE {
      ${values('logical', logicalFiles)}
      GRAPH ${sparqlUri(graph)} {
        { ?logical ?p ?o . BIND(?logical AS ?s) }
        UNION
        { ?s nie:dataSource ?logical ; ?p ?o . }
      }
    }`;
}

// Deletes a logical file and the files that have it as nie:dataSource (its
// physical files) from a graph, before a new version of them is inserted.
export function deleteFileQuery({
  graph,
  logicalUri,
}: {
  graph: string;
  logicalUri: string;
}): string {
  return `
    DELETE {
      GRAPH ${sparqlUri(graph)} { ?s ?p ?o . }
    }
    WHERE {
      GRAPH ${sparqlUri(graph)} {
        { BIND(${sparqlUri(logicalUri)} AS ?s) ?s ?p ?o . }
        UNION
        { ?s nie:dataSource ${sparqlUri(logicalUri)} ; ?p ?o . }
      }
    }`;
}

// The text and language pdf-content wrote on the attachments.
export function attachmentTextQuery({
  graph,
  docs,
}: {
  graph: string;
  docs: string[];
}): string {
  return `
    SELECT ?doc ?text ?language WHERE {
      ${values('doc', docs)}
      GRAPH ${sparqlUri(graph)} {
        ?doc prov:value ?text .
        OPTIONAL { ?doc eli:language ?language . }
      }
    }`;
}

// The besluit:Besluit entities shape-ner found in the text of the
// attachments, with where each starts in it. Their annotations have the entity
// as oa:hasBody and, as oa:hasTarget, a specific resource of the attachment.
export function segmentedDecisionsQuery({
  graph,
  docs,
}: {
  graph: string;
  docs: string[];
}): string {
  return `
    SELECT DISTINCT ?doc ?entity ?start WHERE {
      ${values('doc', docs)}
      GRAPH ${sparqlUri(graph)} {
        ?annotation a oa:Annotation ;
          oa:hasBody ?entity ;
          oa:hasTarget ?target .
        ?target oa:hasSource ?doc .
        OPTIONAL { ?target oa:hasSelector/oa:start ?start . }
        ?entity a besluit:Besluit .
      }
    }
    ORDER BY ?doc ?start ?entity`;
}

// All triples of the entities, and of their parts (eli:has_part, such as the
// articles of a decision).
export function entityTriplesQuery({
  graph,
  entities,
}: {
  graph: string;
  entities: string[];
}): string {
  return `
    SELECT DISTINCT ?s ?p ?o WHERE {
      ${values('entity', entities)}
      GRAPH ${sparqlUri(graph)} {
        { ?entity ?p ?o . BIND(?entity AS ?s) }
        UNION
        { ?entity eli:has_part ?s . ?s ?p ?o . }
      }
    }`;
}

// The files of the task's input: for an input container with task:hasGraph
// ?fileContainer, the logical files of that container with their physical
// file and source (the output shape of filtering).
export function inputFilesQuery({
  graph,
  task,
}: {
  graph: string;
  task: string;
}): string {
  return `
    SELECT DISTINCT ?logical ?physical ?derivedFrom ?format WHERE {
      GRAPH ${sparqlUri(graph)} {
        ${sparqlUri(task)} task:inputContainer ?container .
        ?container task:hasGraph ?fileContainer .
        ?fileContainer task:hasFile ?logical .
        ?logical prov:wasDerivedFrom ?derivedFrom .
        ?physical nie:dataSource ?logical .
        OPTIONAL { ?logical dct:format ?format . }
      }
    }
    ORDER BY ?logical`;
}
