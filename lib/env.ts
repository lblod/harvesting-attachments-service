/* The configuration of the service, from environment variables: the graphs
   it works in, the limits of a collecting run and of a download, the share
   folder and the AI system the generated decisions are attributed to. See
   the table in the README. LOG_LEVEL is read in log.ts. */
import envvar from 'env-var';

// An integer of at least 1, as env-var's asIntPositive also accepts 0, which
// would turn a limit or a timeout into a no-op.
function count(name: string, fallback: number): number {
  const value = envvar.get(name).default(String(fallback)).asIntPositive();
  if (value < 1) {
    throw new Error(`env-var: "${name}" should be at least 1`);
  }
  return value;
}

// The graph this pipeline works in: the jobs, tasks, containers and files, the
// text and language written by pdf-content, and the entities and annotations
// written by shape-ner.
export const TARGET_GRAPH = envvar
  .get('TARGET_GRAPH')
  .default('http://mu.semte.ch/graphs/harvesting')
  .asUrlString();

// The graph of the harvested (and published) decisions.
export const PUBLIC_GRAPH = envvar
  .get('PUBLIC_GRAPH')
  .default('http://mu.semte.ch/graphs/public')
  .asUrlString();

// How many attachments a collecting task downloads at most.
export const MAX_ATTACHMENTS_PER_RUN = count('MAX_ATTACHMENTS_PER_RUN', 500);

// How many scheduled runs try to download an attachment before they give up
// on it: one that keeps failing (gone, a web page, too large) would otherwise
// be retried on every run and, once there are MAX_ATTACHMENTS_PER_RUN of them,
// take the place of new attachments. A run started by hand still collects it.
export const MAX_DOWNLOAD_ATTEMPTS = count('MAX_DOWNLOAD_ATTEMPTS', 5);

// The largest attachment that is downloaded, in MB.
export const MAX_FILE_SIZE_MB = count('MAX_FILE_SIZE_MB', 50);

// How long a single download may take before it is aborted.
export const DOWNLOAD_TIMEOUT_MS = count('DOWNLOAD_TIMEOUT_MS', 60_000);

// Where the downloaded attachments and the task files are written.
export const SHARE_FOLDER = envvar
  .get('SHARE_FOLDER')
  .default('/share')
  .asString();

// The AI system every generated decision and article is attributed to (see
// the migration 20261217120100-attachments-ai-system.ttl of
// app-lblod-harvester).
export const AI_SYSTEM = envvar
  .get('AI_SYSTEM')
  .default('http://lblod.data.gift/id/pipelines/attachments-to-besluit/v1.0.0')
  .asUrlString();

// Only for development: whether to allow downloads from hosts in the private
// network, such as a local test server.
export const ALLOW_PRIVATE_HOSTS = envvar
  .get('ALLOW_PRIVATE_HOSTS')
  .default('false')
  .asBool();
