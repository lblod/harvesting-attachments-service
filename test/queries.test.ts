/*
 * Runs the service's SPARQL queries against a fixture store (oxigraph), so the
 * real queries in lib/queries.ts are exercised without a triplestore.
 */
import fs from 'fs';
import oxigraph from 'oxigraph';
import { describe, expect, test } from 'vitest';
import { SPARQL_PREFIXES } from '../lib/constants';
import {
  attachmentCandidatesQuery,
  attachmentContextQuery,
  clearFailedDownloadsQuery,
  collectedDocumentsQuery,
  deleteFileQuery,
  entityTriplesQuery,
  fileTriplesQuery,
  otherBusyJobQuery,
  parentBehandelingenQuery,
  recordFailedDownloadQuery,
  requestedDocumentsQuery,
  segmentedDecisionsQuery,
} from '../lib/queries';

const PUBLIC = 'http://mu.semte.ch/graphs/public';
const HARVESTING = 'http://mu.semte.ch/graphs/harvesting';

function ex(local: string): string {
  return `http://data.lblod.info/id/${local}`;
}

const store = new oxigraph.Store();
store.load(
  fs.readFileSync(new URL('./fixtures/store.trig', import.meta.url), 'utf8'),
  { format: 'application/trig' },
);

// The rows of a SELECT, each mapped from variable to the value of its term.
function rows(queryString: string): Record<string, string>[] {
  const result = store.query(`${SPARQL_PREFIXES}\n${queryString}`) as Map<
    string,
    oxigraph.Term
  >[];
  return result.map((binding) =>
    Object.fromEntries(
      [...binding.entries()].map(([variable, term]) => [variable, term.value]),
    ),
  );
}

// The answer of an ASK.
function ask(queryString: string): boolean {
  return store.query(`${SPARQL_PREFIXES}\n${queryString}`) as boolean;
}

describe('attachmentCandidatesQuery', () => {
  test('collects the unprocessed parts of a decision that are a foaf:Document or have a PDF URL', () => {
    const result = rows(
      attachmentCandidatesQuery({
        publicGraph: PUBLIC,
        targetGraph: HARVESTING,
        limit: 10,
      }),
    );

    expect(result).toEqual([
      {
        doc: ex('document-1'),
        url: 'https://vlavirgem.be/bijlages/84112ac5-baed-47a7-a90c-a323d54b0e84.pdf',
      },
      {
        doc: 'https://vendor.example/GetPublication/?filename=Reglement_5.PDF',
        url: 'https://vendor.example/GetPublication/?filename=Reglement_5.PDF',
      },
      {
        doc: 'https://vendor.example/bijlage-4.pdf',
        url: 'https://vendor.example/bijlage-4.pdf',
      },
    ]);
  });

  test('does not collect a part of a decision without type and without a PDF URL', () => {
    const docs = rows(
      attachmentCandidatesQuery({
        publicGraph: PUBLIC,
        targetGraph: HARVESTING,
        limit: 10,
      }),
    ).map((row) => row.doc);

    expect(docs).not.toContain(
      'https://vendor.example/GetPublication/?filename=Pagina_6.html',
    );
  });

  test('collects only the chosen attachments, processed or not', () => {
    const docs = [
      'https://vendor.example/bijlage-4.pdf',
      ex('document-3'),
      ex('document-2'),
    ];

    const result = rows(
      attachmentCandidatesQuery({
        publicGraph: PUBLIC,
        targetGraph: HARVESTING,
        limit: 10,
        docs,
      }),
    );

    // document-3 was processed already: naming it republishes it. document-2
    // is no attachment.
    expect(result).toEqual([
      {
        doc: ex('document-3'),
        url: 'https://vlavirgem.be/bijlages/done.pdf',
      },
      {
        doc: 'https://vendor.example/bijlage-4.pdf',
        url: 'https://vendor.example/bijlage-4.pdf',
      },
    ]);
  });

  test('collects a downloaded attachment again until it is marked as processed', () => {
    // Both have a file; only that of document-3 has the status success.
    const docs = rows(
      attachmentCandidatesQuery({
        publicGraph: PUBLIC,
        targetGraph: HARVESTING,
        limit: 10,
      }),
    ).map((row) => row.doc);

    expect(docs).toContain(ex('document-1'));
    expect(docs).not.toContain(ex('document-3'));
  });

  test('limits the number of attachments per run', () => {
    expect(
      rows(
        attachmentCandidatesQuery({
          publicGraph: PUBLIC,
          targetGraph: HARVESTING,
          limit: 1,
        }),
      ),
    ).toHaveLength(1);
  });

  test('gives up on an attachment whose download failed maxAttempts times, unless a run by hand names it', () => {
    const doc = ex('document-1');
    const candidates = (options: { maxAttempts?: number; docs?: string[] }) =>
      rows(
        attachmentCandidatesQuery({
          publicGraph: PUBLIC,
          targetGraph: HARVESTING,
          limit: 10,
          ...options,
        }),
      ).map((row) => row.doc);
    const update = (query: string) =>
      store.update(`${SPARQL_PREFIXES}\n${query}`);

    try {
      update(recordFailedDownloadQuery({ graph: HARVESTING, doc }));
      update(recordFailedDownloadQuery({ graph: HARVESTING, doc }));

      expect(candidates({ maxAttempts: 3 })).toContain(doc);
      expect(candidates({ maxAttempts: 2 })).not.toContain(doc);
      // The others are still collected.
      expect(candidates({ maxAttempts: 2 })).toContain(
        'https://vendor.example/bijlage-4.pdf',
      );
      expect(candidates({ maxAttempts: 2, docs: [doc] })).toEqual([doc]);
    } finally {
      update(clearFailedDownloadsQuery({ graph: HARVESTING, doc }));
    }
    expect(candidates({ maxAttempts: 2 })).toContain(doc);
  });
});

describe('requestedDocumentsQuery', () => {
  test('lists the attachments a collecting task asks for', () => {
    expect(
      rows(
        requestedDocumentsQuery({
          graph: HARVESTING,
          task: ex('collecting-2'),
        }),
      ),
    ).toEqual([{ doc: 'https://vendor.example/bijlage-4.pdf' }]);
    expect(
      rows(
        requestedDocumentsQuery({
          graph: HARVESTING,
          task: ex('collecting-1'),
        }),
      ),
    ).toEqual([]);
  });
});

describe('otherBusyJobQuery', () => {
  test('detects another busy harvestAttachments job', () => {
    expect(
      ask(otherBusyJobQuery({ graph: HARVESTING, job: ex('job-1') })),
    ).toBe(false);
    expect(
      ask(otherBusyJobQuery({ graph: HARVESTING, job: ex('job-2') })),
    ).toBe(true);
  });
});

describe('collectedDocumentsQuery', () => {
  test('finds the attachments the collecting task of the same job downloaded', () => {
    const result = rows(
      collectedDocumentsQuery({ graph: HARVESTING, task: ex('linking-1') }),
    );

    expect(result.map((row) => row.doc).sort()).toEqual(
      ['https://vendor.example/bijlage-4.pdf', ex('document-1')].sort(),
    );
  });
});

describe('attachmentContextQuery', () => {
  test('finds the parent decision of an attachment without an eli:related_to link to it', () => {
    const doc =
      'https://vendor.example/GetPublication/?filename=Reglement_5.PDF';

    const result = rows(
      attachmentContextQuery({ publicGraph: PUBLIC, docs: [doc] }),
    );

    expect(result).toEqual([{ doc, parent: ex('besluit-1'), url: doc }]);
  });

  test('finds the parent decision and download URL of an attachment', () => {
    const result = rows(
      attachmentContextQuery({
        publicGraph: PUBLIC,
        docs: [ex('document-1')],
      }),
    );

    expect(result).toEqual([
      {
        doc: ex('document-1'),
        parent: ex('besluit-1'),
        url: 'https://vlavirgem.be/bijlages/84112ac5-baed-47a7-a90c-a323d54b0e84.pdf',
      },
    ]);
  });
});

describe('parentBehandelingenQuery', () => {
  test('finds the behandeling that generated the parent decision', () => {
    const result = rows(
      parentBehandelingenQuery({
        publicGraph: PUBLIC,
        parents: [ex('besluit-1')],
      }),
    );

    expect(result).toEqual([
      { parent: ex('besluit-1'), behandeling: ex('behandeling-1') },
    ]);
  });
});

describe('segmentedDecisionsQuery', () => {
  test('lists the decisions shape-ner found, first one first, and no articles', () => {
    const result = rows(
      segmentedDecisionsQuery({ graph: HARVESTING, docs: [ex('document-1')] }),
    );

    expect(result.map((row) => row.entity)).toEqual([
      ex('besluit-ai-1'),
      ex('besluit-ai-2'),
    ]);
  });
});

describe('entityTriplesQuery', () => {
  test('includes the triples of the articles of a decision', () => {
    const result = rows(
      entityTriplesQuery({ graph: HARVESTING, entities: [ex('besluit-ai-1')] }),
    );

    const subjects = new Set(result.map((row) => row.s));
    expect([...subjects].sort()).toEqual(
      [ex('artikel-ai-1'), ex('besluit-ai-1')].sort(),
    );
  });
});

describe('fileTriplesQuery', () => {
  test('returns the triples of the logical and physical file only', () => {
    const result = rows(
      fileTriplesQuery({ graph: HARVESTING, logicalFiles: [ex('files-1')] }),
    );

    const subjects = new Set(result.map((row) => row.s));
    expect([...subjects].sort()).toEqual(
      ['share://attachments/files-1.pdf', ex('files-1')].sort(),
    );
  });
});

describe('deleteFileQuery', () => {
  test('deletes the logical and physical file, and nothing else', () => {
    const files = new oxigraph.Store();
    files.load(
      `<${ex('files-9')}> a <http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#FileDataObject> ;
         <http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#fileName> "bijlage.pdf" .
       <share://attachments/files-9.pdf> <http://www.semanticdesktop.org/ontologies/2007/01/19/nie#dataSource> <${ex('files-9')}> .
       <${ex('files-10')}> a <http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#FileDataObject> .`,
      { format: 'text/turtle', to_graph_name: oxigraph.namedNode(PUBLIC) },
    );

    files.update(
      `${SPARQL_PREFIXES}\n${deleteFileQuery({ graph: PUBLIC, logicalUri: ex('files-9') })}`,
    );

    const subjects = new Set(
      files.match(null, null, null, null).map((q) => q.subject.value),
    );
    expect([...subjects]).toEqual([ex('files-10')]);
  });
});
