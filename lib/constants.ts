/* The fixed URIs of this service: its own URI, the bases of the resources it
   creates, the task and job operations and statuses of the harvesting jobs,
   and the PREFIXES with their SPARQL PREFIX lines, prepended to every query.
   Configurable values are in env.ts. */
// The service's own URI, written as dct:creator on the files and errors it
// creates.
export const SERVICE_URI =
  'http://lblod.data.gift/services/harvesting-attachments-service';

// The namespace of the UUIDv5s derived from attachment URLs, so harvesting
// again gives the same URIs.
export const UUID_NAMESPACE = 'a3c1b0f0-5b0e-4c4e-9d1e-7a2b8c6f4e10';

// The bases of the resources this service creates.
export const BASES = {
  file: 'http://data.lblod.info/id/files/',
  dataContainer: 'http://redpencil.data.gift/id/dataContainers/',
  error: 'http://redpencil.data.gift/id/jobs/error/',
};

const TASK_OPERATION_BASE =
  'http://lblod.data.gift/id/jobs/concept/TaskOperation/';

// The task operations this service runs.
export const OPERATIONS = {
  collecting: `${TASK_OPERATION_BASE}attachments-collecting`,
  linking: `${TASK_OPERATION_BASE}attachments-linking`,
  insertDiff: `${TASK_OPERATION_BASE}attachments-insert-diff`,
};

// The operations of the publish step that follows attachments-insert-diff,
// with and without the deletes of to-remove-triples.ttl.
export const PUBLISH_OPERATIONS = [
  `${TASK_OPERATION_BASE}publishHarvestedTriples`,
  `${TASK_OPERATION_BASE}publishHarvestedTriplesWithDeletes`,
];

// The operation of the job the tasks are part of.
export const JOB_OPERATION =
  'http://lblod.data.gift/id/jobs/concept/JobOperation/harvestAttachments';

const JOB_STATUS_BASE = 'http://redpencil.data.gift/id/concept/JobStatus/';

export const STATUS = {
  scheduled: `${JOB_STATUS_BASE}scheduled`,
  busy: `${JOB_STATUS_BASE}busy`,
  success: `${JOB_STATUS_BASE}success`,
  failed: `${JOB_STATUS_BASE}failed`,
};

export const PREFIXES = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  owl: 'http://www.w3.org/2002/07/owl#',
  mu: 'http://mu.semte.ch/vocabularies/core/',
  task: 'http://redpencil.data.gift/vocabularies/tasks/',
  prov: 'http://www.w3.org/ns/prov#',
  oslc: 'http://open-services.net/ns/core#',
  dct: 'http://purl.org/dc/terms/',
  adms: 'http://www.w3.org/ns/adms#',
  nie: 'http://www.semanticdesktop.org/ontologies/2007/01/19/nie#',
  nfo: 'http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#',
  dbpedia: 'http://dbpedia.org/ontology/',
  cogs: 'http://vocab.deri.ie/cogs#',
  eli: 'http://data.europa.eu/eli/ontology#',
  besluit: 'http://data.vlaanderen.be/ns/besluit#',
  foaf: 'http://xmlns.com/foaf/0.1/',
  oa: 'http://www.w3.org/ns/oa#',
  ext: 'http://mu.semte.ch/vocabularies/ext/',
};

export type Prefix = keyof typeof PREFIXES;

// The PREFIX lines prepended to every query this service runs.
export const SPARQL_PREFIXES = Object.entries(PREFIXES)
  .map(([prefix, iri]) => `PREFIX ${prefix}: <${iri}>`)
  .join('\n');
