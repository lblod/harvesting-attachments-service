/*
 * Runs attachments-insert-diff against an in-memory triplestore and a
 * temporary share folder: the example of republishing in the README.
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { gzipSync } from 'zlib';
import oxigraph from 'oxigraph';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { store } from './support/sparql-store';
import { OPERATIONS, PUBLISH_OPERATIONS, STATUS } from '../lib/constants';
import { parseTurtle } from '../lib/rdf';
import type { Task } from '../lib/task';

vi.mock('@lblod/mu-auth-sudo', () => import('./support/sparql-store'));

const GRAPH = 'http://mu.semte.ch/graphs/harvesting';
const EX = 'http://data.lblod.info/id/';
const BESLUIT = '<http://data.lblod.info/id/besluit/abc>';
const PREFIXES = `
  @prefix eli: <http://data.europa.eu/eli/ontology#> .
  @prefix prov: <http://www.w3.org/ns/prov#> .
  @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;

// The decision of the example, with a title.
function decision(title: string): string {
  return `${PREFIXES}
    ${BESLUIT} eli:title "${title}"@nl ;
      eli:number 3 ;
      prov:value "Het college keurt het \\"reglement\\" goed."@nl .`;
}

let share: string;
let runInsertDiff: (task: Task) => Promise<void>;

// Writes a file to the share and returns its share:// URI.
async function shareFile(name: string, content: string | Buffer) {
  await fs.mkdir(path.join(share, 'previous'), { recursive: true });
  await fs.writeFile(path.join(share, 'previous', name), content);
  return `share://previous/${name}`;
}

/* The triples of an insert-diff task that registers, per attachment, its
   filtering output file.
   param:
   - task, job: the local names of the task and its job
   - status, modified: the task's
   - files: per local name of an attachment, the share:// URI of its file
   - publishStatus: the status of the job's publish task, if it has one
*/
function diffTask({
  task,
  job,
  status,
  modified,
  files,
  publishStatus,
}: {
  task: string;
  job: string;
  status: string;
  modified: string;
  files: Record<string, string>;
  publishStatus?: string;
}): string {
  const fileTriples = Object.entries(files).map(
    ([doc, uri]) => `
    <${EX}${task}-files> task:hasFile <${EX}${task}-${doc}> .
    <${EX}${task}-${doc}> prov:wasDerivedFrom <${EX}${doc}> ;
      dct:format "text/turtle" .
    <${uri}> nie:dataSource <${EX}${task}-${doc}> .`,
  );
  const publishTriples = publishStatus
    ? `
    <${EX}${job}-publish> dct:isPartOf <${EX}${job}> ;
      task:operation <${PUBLISH_OPERATIONS[0]}> ;
      adms:status <${publishStatus}> .`
    : '';
  return `
    <${EX}${task}> task:operation <${OPERATIONS.insertDiff}> ;
      adms:status <${status}> ;
      dct:isPartOf <${EX}${job}> ;
      dct:modified "${modified}"^^xsd:dateTime ;
      task:inputContainer <${EX}${task}-in> .
    <${EX}${task}-in> task:hasGraph <${EX}${task}-files> .
    ${fileTriples.join('\n')}
    ${publishTriples}`;
}

// The files the task registered, by file name and attachment, and whether
// they are under task:hasGraph, the files publishing inserts.
function outputFiles(task: string) {
  const rows = store.query(`
    PREFIX task: <http://redpencil.data.gift/vocabularies/tasks/>
    PREFIX nfo: <http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#>
    PREFIX nie: <http://www.semanticdesktop.org/ontologies/2007/01/19/nie#>
    PREFIX prov: <http://www.w3.org/ns/prov#>
    SELECT ?fileName ?doc ?physical ?underGraph WHERE {
      GRAPH <${GRAPH}> {
        <${EX}${task}> task:resultsContainer ?container .
        ?container a nfo:DataContainer ; task:hasFile ?logical .
        ?logical nfo:fileName ?fileName ; prov:wasDerivedFrom ?doc .
        ?physical nie:dataSource ?logical .
        BIND(EXISTS {
          <${EX}${task}> task:resultsContainer ?graphs .
          ?graphs task:hasGraph ?container .
        } AS ?underGraph)
      }
    }`) as Map<string, { value: string }>[];
  return rows.map((row) => ({
    fileName: row.get('fileName')!.value,
    doc: row.get('doc')!.value.slice(EX.length),
    physical: row.get('physical')!.value,
    underGraph: row.get('underGraph')!.value === 'true',
  }));
}

// The lines of a file on the share.
async function linesOf(shareUri: string): Promise<string[]> {
  const text = await fs.readFile(
    path.join(share, shareUri.slice('share://'.length)),
    'utf8',
  );
  return text.split('\n').filter((line) => line.trim());
}

// The triples of a file on the share, as "predicate object" strings.
async function contentOf(shareUri: string): Promise<string[]> {
  const text = await fs.readFile(
    path.join(share, shareUri.slice('share://'.length)),
    'utf8',
  );
  return parseTurtle(text)
    .map((q) => `${q.predicate.value.split('#')[1]} ${q.object.value}`)
    .sort();
}

beforeAll(async () => {
  share = await fs.mkdtemp(path.join(os.tmpdir(), 'attachments-diff-'));
  process.env.SHARE_FOLDER = share;
  ({ run: runInsertDiff } = await import('../lib/insert-diff'));

  // reglement: published on 1 and 10 December; republished now with a better
  // title. Its 10 December state is gzipped and writes 3 as "3"^^xsd:integer.
  // nieuw: its earlier job failed to publish, so it has no previous state.
  // ongewijzigd: republished without any change.
  // leeg: republished, but no text was extracted now: its decision is empty.
  const files = {
    reglementOld: await shareFile('reglement-1.ttl', decision('Oud')),
    reglement: await shareFile(
      'reglement-10.ttl.gz',
      gzipSync(
        decision('Reglement').replace(
          'eli:number 3',
          'eli:number "3"^^xsd:integer',
        ),
      ),
    ),
    nieuwFailed: await shareFile('nieuw-failed.ttl', decision('Nieuw')),
    ongewijzigd: await shareFile('ongewijzigd.ttl', decision('Zelfde')),
    reglementNow: await shareFile(
      'reglement-now.ttl',
      decision('Parkeer\\nreglement'),
    ),
    nieuwNow: await shareFile('nieuw-now.ttl', decision('Nieuw')),
    ongewijzigdNow: await shareFile('ongewijzigd-now.ttl', decision('Zelfde')),
    leeg: await shareFile('leeg.ttl', decision('Leeg')),
    leegNow: await shareFile('leeg-now.ttl', ''),
  };
  const tasks = [
    diffTask({
      task: 'diff-1',
      job: 'job-1',
      status: STATUS.success,
      modified: '2026-12-01T10:00:00Z',
      files: { reglement: files.reglementOld },
      publishStatus: STATUS.success,
    }),
    diffTask({
      task: 'diff-10',
      job: 'job-10',
      status: STATUS.success,
      modified: '2026-12-10T10:00:00Z',
      files: {
        reglement: files.reglement,
        ongewijzigd: files.ongewijzigd,
        leeg: files.leeg,
      },
      publishStatus: STATUS.success,
    }),
    diffTask({
      task: 'diff-15',
      job: 'job-15',
      status: STATUS.success,
      modified: '2026-12-15T10:00:00Z',
      files: { nieuw: files.nieuwFailed },
      publishStatus: STATUS.failed,
    }),
    diffTask({
      task: 'diff-now',
      job: 'job-now',
      status: STATUS.busy,
      modified: '2026-12-20T10:00:00Z',
      files: {
        reglement: files.reglementNow,
        nieuw: files.nieuwNow,
        ongewijzigd: files.ongewijzigdNow,
        leeg: files.leegNow,
      },
    }),
  ];
  store.load(
    `
    @prefix task: <http://redpencil.data.gift/vocabularies/tasks/> .
    @prefix adms: <http://www.w3.org/ns/adms#> .
    @prefix dct: <http://purl.org/dc/terms/> .
    @prefix prov: <http://www.w3.org/ns/prov#> .
    @prefix nie: <http://www.semanticdesktop.org/ontologies/2007/01/19/nie#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    ${tasks.join('\n')}`,
    { format: 'text/turtle', to_graph_name: oxigraph.namedNode(GRAPH) },
  );

  await runInsertDiff({
    uri: `${EX}diff-now`,
    id: 'diff-now',
    job: `${EX}job-now`,
    operation: OPERATIONS.insertDiff,
    status: STATUS.busy,
  });
});

describe('attachments-insert-diff', () => {
  test('republishes a changed decision as the removal of the old title and the insert of the new one', async () => {
    const files = outputFiles('diff-now').filter(
      (file) => file.doc === 'reglement',
    );

    expect(files.map((file) => file.fileName).sort()).toEqual([
      'new-insert-triples.ttl',
      'to-remove-triples.ttl',
    ]);
    const inserts = files.find((f) => f.fileName === 'new-insert-triples.ttl')!;
    const removes = files.find((f) => f.fileName === 'to-remove-triples.ttl')!;
    // Compared with 10 December, the latest published state, not 1 December.
    expect(await contentOf(inserts.physical)).toEqual([
      'title Parkeer\nreglement',
    ]);
    expect(await contentOf(removes.physical)).toEqual(['title Reglement']);
  });

  test('keeps the removals out of task:hasGraph, as publishing inserts every file there', () => {
    const files = outputFiles('diff-now').filter(
      (file) => file.doc === 'reglement',
    );

    expect(
      Object.fromEntries(files.map((file) => [file.fileName, file.underGraph])),
    ).toEqual({
      'new-insert-triples.ttl': true,
      'to-remove-triples.ttl': false,
    });
  });

  test('writes one triple per line, as publishing and generatingDelta read the files in chunks of lines', async () => {
    const files = outputFiles('diff-now').filter(
      (file) => file.doc === 'reglement',
    );

    for (const file of files) {
      const lines = await linesOf(file.physical);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(parseTurtle(line)).toHaveLength(1);
      }
    }
  });

  test('publishes an attachment without a published state as inserts only, one triple per line', async () => {
    const files = outputFiles('diff-now').filter(
      (file) => file.doc === 'nieuw',
    );

    expect(files.map((file) => file.fileName)).toEqual([
      'new-insert-triples.ttl',
    ]);
    expect(files[0].underGraph).toBe(true);
    // The input is Turtle with prefixes: written again as N-Triples.
    const lines = await linesOf(files[0].physical);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).not.toMatch(/^@prefix/);
      expect(parseTurtle(line)).toHaveLength(1);
    }
  });

  test('keeps the published decision when the decision is empty now, and logs an error', () => {
    expect(
      outputFiles('diff-now').filter((file) => file.doc === 'leeg'),
    ).toEqual([]);
    const [message] = (
      store.query(
        `
      PREFIX task: <http://redpencil.data.gift/vocabularies/tasks/>
      PREFIX oslc: <http://open-services.net/ns/core#>
      SELECT ?message WHERE {
        GRAPH <${GRAPH}> {
          <${EX}diff-now> task:error/oslc:message ?message .
        }
      }`,
      ) as Map<string, { value: string }>[]
    ).map((row) => row.get('message')!.value);
    expect(message).toBe(
      `Attachment ${EX}leeg: its decision is empty now, so the published one is kept`,
    );
  });

  test('registers nothing for an attachment that did not change', () => {
    expect(
      outputFiles('diff-now').filter((file) => file.doc === 'ongewijzigd'),
    ).toEqual([]);
  });
});
