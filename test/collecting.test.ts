/*
 * Runs attachments-collecting for a run started by hand against an in-memory
 * triplestore and a temporary share folder: an attachment whose file is still
 * on the share is not downloaded again, a URL two attachments share is
 * downloaded once, and a failed download is counted.
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import oxigraph from 'oxigraph';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { objectsOf, store } from './support/sparql-store';
import { BASES, OPERATIONS, STATUS } from '../lib/constants';
import { ns, uuidOf } from '../lib/rdf';
import type { Task } from '../lib/task';

vi.mock('@lblod/mu-auth-sudo', () => import('./support/sparql-store'));

const PUBLIC = 'http://mu.semte.ch/graphs/public';
const HARVESTING = 'http://mu.semte.ch/graphs/harvesting';
const EX = 'http://data.lblod.info/id/';
// Stored and still on the share: reused.
const STORED_URL = 'https://gemeente.example/bijlagen/reglement.pdf';
// Stored, but its file is gone from the share: downloaded. Another attachment,
// kopie, has the same URL.
const GONE_URL = 'https://gemeente.example/bijlagen/nieuw.pdf';
// Gone from the raadpleegomgeving: the download fails.
const BROKEN_URL = 'https://gemeente.example/bijlagen/kapot.pdf';
const TASK: Task = {
  uri: `${EX}collecting-1`,
  id: 'collecting-1',
  job: `${EX}job-1`,
  operation: OPERATIONS.collecting,
  status: STATUS.busy,
};

let share: string;
// The URLs fetched.
const fetched: string[] = [];
const fetchMock = vi.fn(async (url: string | URL | Request) => {
  fetched.push(String(url));
  if (String(url) === GONE_URL) {
    return new Response('%PDF-1.7 nieuw', {
      headers: { 'content-type': 'application/pdf' },
    });
  }
  if (String(url) === BROKEN_URL) {
    return new Response('Not found', { status: 404 });
  }
  throw new Error(`Unexpected download of ${String(url)}`);
});

// The id of the canonical file of an attachment and its URL.
function fileId(doc: string, url: string): string {
  return uuidOf(`${EX}${doc} ${url}`);
}

// The canonical file of an attachment, as an earlier collecting task stored
// it.
function storedFileTriples(url: string, doc: string): string {
  const id = fileId(doc, url);
  return `
    <${BASES.file}${id}> nfo:fileName "${path.basename(url)}" ;
      dct:format "application/pdf" ;
      nfo:fileSize "14"^^xsd:integer ;
      dbpedia:fileExtension "pdf" ;
      nie:dataSource <${EX}${doc}> ;
      adms:status <${STATUS.success}> .
    <share://attachments/${id}.pdf> nie:dataSource <${BASES.file}${id}> .`;
}

beforeAll(async () => {
  share = await fs.mkdtemp(path.join(os.tmpdir(), 'attachments-collect-'));
  process.env.SHARE_FOLDER = share;
  // The URLs are not resolved: fetch is stubbed.
  process.env.ALLOW_PRIVATE_HOSTS = 'true';
  vi.stubGlobal('fetch', fetchMock);
  const { run } = await import('../lib/collecting');

  await fs.mkdir(path.join(share, 'attachments'));
  await fs.writeFile(
    path.join(share, 'attachments', `${fileId('reglement', STORED_URL)}.pdf`),
    '%PDF-1.7 stored',
  );
  store.load(
    `
    @prefix besluit: <http://data.vlaanderen.be/ns/besluit#> .
    @prefix dct: <http://purl.org/dc/terms/> .
    @prefix foaf: <http://xmlns.com/foaf/0.1/> .
    @prefix owl: <http://www.w3.org/2002/07/owl#> .
    <${EX}besluit-1> a besluit:Besluit .
    <${EX}reglement> a foaf:Document ; dct:isPartOf <${EX}besluit-1> ;
      owl:sameAs <${STORED_URL}> .
    <${EX}nieuw> a foaf:Document ; dct:isPartOf <${EX}besluit-1> ;
      owl:sameAs <${GONE_URL}> .
    <${EX}kopie> a foaf:Document ; dct:isPartOf <${EX}besluit-1> ;
      owl:sameAs <${GONE_URL}> .
    <${EX}kapot> a foaf:Document ; dct:isPartOf <${EX}besluit-1> ;
      owl:sameAs <${BROKEN_URL}> .`,
    { format: 'text/turtle', to_graph_name: oxigraph.namedNode(PUBLIC) },
  );
  store.load(
    `
    @prefix task: <http://redpencil.data.gift/vocabularies/tasks/> .
    @prefix adms: <http://www.w3.org/ns/adms#> .
    @prefix dct: <http://purl.org/dc/terms/> .
    @prefix nie: <http://www.semanticdesktop.org/ontologies/2007/01/19/nie#> .
    @prefix nfo: <http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#> .
    @prefix dbpedia: <http://dbpedia.org/ontology/> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    <${TASK.uri}> task:inputContainer <${EX}input-1> .
    <${EX}input-1> task:hasResource <${EX}reglement>, <${EX}nieuw>,
      <${EX}kopie>, <${EX}kapot>, <${EX}onbekend> .
    ${storedFileTriples(STORED_URL, 'reglement')}
    ${storedFileTriples(GONE_URL, 'nieuw')}`,
    { format: 'text/turtle', to_graph_name: oxigraph.namedNode(HARVESTING) },
  );

  await run(TASK);
});

describe('attachments-collecting, run by hand', () => {
  test('reuses the file of an attachment that is still on the share, and downloads the one that is gone once', () => {
    expect(fetched).toEqual([BROKEN_URL, GONE_URL]);
  });

  test('stores the downloaded file on the share', async () => {
    const content = await fs.readFile(
      path.join(share, 'attachments', `${fileId('nieuw', GONE_URL)}.pdf`),
      'utf8',
    );
    expect(content).toBe('%PDF-1.7 nieuw');
  });

  test('gives each attachment with the same URL a file of its own', async () => {
    for (const doc of ['nieuw', 'kopie']) {
      const logical = `${BASES.file}${fileId(doc, GONE_URL)}`;
      expect(
        objectsOf(HARVESTING, logical, ns('nie', 'dataSource').value),
      ).toEqual([`${EX}${doc}`]);
      const [physical] = store
        .match(
          null,
          oxigraph.namedNode(ns('nie', 'dataSource').value),
          oxigraph.namedNode(logical),
          oxigraph.namedNode(HARVESTING),
        )
        .map((q) => q.subject.value);
      expect(physical).toBe(`share://attachments/${fileId(doc, GONE_URL)}.pdf`);
    }
  });

  test('counts a failed download, so the scheduled runs give up on it', () => {
    expect(
      objectsOf(HARVESTING, `${EX}kapot`, ns('ext', 'failedDownloads').value),
    ).toEqual(['1']);
    expect(
      objectsOf(HARVESTING, `${EX}nieuw`, ns('ext', 'failedDownloads').value),
    ).toEqual([]);
  });

  test('logs an error for an attachment it asks for that is not in the public graph', () => {
    const messages = objectsOf(
      HARVESTING,
      TASK.uri,
      ns('task', 'error').value,
    ).flatMap((error) =>
      objectsOf(HARVESTING, error, ns('oslc', 'message').value),
    );
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`${EX}onbekend`),
        expect.stringContaining('HTTP 404'),
      ]),
    );
  });

  test('clears the processed status of the reused file, so linking processes it again', () => {
    const logical = `${BASES.file}${fileId('reglement', STORED_URL)}`;

    expect(objectsOf(HARVESTING, logical, ns('adms', 'status').value)).toEqual(
      [],
    );
    expect(objectsOf(HARVESTING, logical, ns('nfo', 'fileName').value)).toEqual(
      ['reglement.pdf'],
    );
  });

  test('hands the PDFs to pdf-content through task-scoped links', async () => {
    const linked = await fs.readFile(
      path.join(
        share,
        'attachments-tasks',
        TASK.id,
        `${fileId('reglement', STORED_URL)}.pdf`,
      ),
      'utf8',
    );
    expect(linked).toBe('%PDF-1.7 stored');

    const [container] = objectsOf(
      HARVESTING,
      TASK.uri,
      ns('task', 'resultsContainer').value,
    );
    expect(
      objectsOf(HARVESTING, container, ns('task', 'hasFile').value),
    ).toHaveLength(3);
    expect(
      objectsOf(HARVESTING, container, ns('task', 'hasResource').value).sort(),
    ).toEqual([`${EX}kopie`, `${EX}nieuw`, `${EX}reglement`]);
  });
});
