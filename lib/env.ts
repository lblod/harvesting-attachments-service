function readInt(name: string, fallback: number, min: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}, got "${raw}".`);
  }
  return value;
}

function readUrl(name: string, fallback: string): string {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }

  if (!URL.canParse(raw)) {
    throw new Error(`${name} must be a URL, got "${raw}".`);
  }
  return raw;
}

// The graph this pipeline works in: the jobs, tasks, containers and files, the
// text and language written by pdf-content, and the entities and annotations
// written by shape-ner.
export const TARGET_GRAPH = readUrl(
  'TARGET_GRAPH',
  'http://mu.semte.ch/graphs/harvesting',
);

// The graph of the harvested (and published) decisions.
export const PUBLIC_GRAPH = readUrl(
  'PUBLIC_GRAPH',
  'http://mu.semte.ch/graphs/public',
);

// How many attachments a collecting task downloads at most.
export const MAX_ATTACHMENTS_PER_RUN = readInt(
  'MAX_ATTACHMENTS_PER_RUN',
  500,
  1,
);

// The largest attachment that is downloaded, in MB.
export const MAX_FILE_SIZE_MB = readInt('MAX_FILE_SIZE_MB', 50, 1);

// How long a single download may take before it is aborted.
export const DOWNLOAD_TIMEOUT_MS = readInt('DOWNLOAD_TIMEOUT_MS', 60_000, 1);

// Where the downloaded attachments and the task files are written.
export const SHARE_FOLDER = process.env.SHARE_FOLDER || '/share';

// The AI system every generated decision and article is attributed to (see
// the migration 20261217120100-attachments-ai-system.ttl of
// app-lblod-harvester).
export const AI_SYSTEM = readUrl(
  'AI_SYSTEM',
  'http://lblod.data.gift/id/pipelines/attachments-to-besluit/v1.0.0',
);

// Only for development: whether to allow downloads from hosts in the private
// network, such as a local test server.
export const ALLOW_PRIVATE_HOSTS = process.env.ALLOW_PRIVATE_HOSTS === 'true';
