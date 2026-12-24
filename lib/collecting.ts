/* C1, attachments-collecting: finds the attachments in the public graph that
   were not processed yet (or that a run started by hand names), downloads
   them, stores each as a file (mu-file model) and hands the PDFs to
   pdf-content. An attachment whose file is still on the share is not
   downloaded again. */
import fs from 'fs/promises';
import path from 'path';
import { ask, select, update } from './sparql';
import {
  attachmentCandidatesQuery,
  clearFailedDownloadsQuery,
  deleteFileQuery,
  otherBusyJobQuery,
  recordFailedDownloadQuery,
  requestedDocumentsQuery,
  storedFileQuery,
} from './queries';
import { download, DownloadError } from './download';
import type { DownloadResult } from './download';
import {
  fileQuads,
  insertDataQuery,
  linkOrCopy,
  newLogicalFile,
  pathToShareUri,
  shareUriToPath,
} from './files';
import { appendResultsContainer, appendTaskError } from './task';
import type { Task } from './task';
import { isHttpUrl, ns, uuidOf } from './rdf';
import type { Literal, NamedNode, Quad } from './rdf';
import { BASES } from './constants';
import {
  ALLOW_PRIVATE_HOSTS,
  DOWNLOAD_TIMEOUT_MS,
  MAX_ATTACHMENTS_PER_RUN,
  MAX_DOWNLOAD_ATTEMPTS,
  MAX_FILE_SIZE_MB,
  PUBLIC_GRAPH,
  SHARE_FOLDER,
  TARGET_GRAPH,
} from './env';
import { debug, warn } from './log';

/* The file of an attachment: one per attachment and download URL, so
   harvesting again gives the same URIs. Not one per URL alone: two
   attachments with the same URL would share a file, and with it the status
   that marks an attachment as processed.
   param:
   - doc: the attachment
   - url: the URL the attachment is downloaded from
   returns:
   - the id and URI of the logical file
*/
export function canonicalFile(
  doc: string,
  url: string,
): { id: string; logicalUri: string } {
  const id = uuidOf(`${doc} ${url}`);
  return { id, logicalUri: `${BASES.file}${id}` };
}

// Replaces the triples of a canonical file and of its physical files with the
// given quads, and forgets the failed downloads of the attachment.
async function replaceCanonicalFile(
  doc: string,
  logicalUri: string,
  quads: Quad[],
): Promise<void> {
  await update(deleteFileQuery({ graph: TARGET_GRAPH, logicalUri }));
  await update(insertDataQuery(TARGET_GRAPH, quads));
  await update(clearFailedDownloadsQuery({ graph: TARGET_GRAPH, doc }));
}

/* The file of another attachment with the same URL, downloaded earlier in
   this task, linked as the file of this one: each attachment has a physical
   file of its own.
   param:
   - earlier: the download of the other attachment
   - id: the id of the canonical file of this attachment
   returns:
   - the file as download would return it
*/
async function reuseDownload(
  earlier: DownloadResult,
  id: string,
): Promise<DownloadResult> {
  const target = path.join(
    SHARE_FOLDER,
    'attachments',
    `${id}.${earlier.extension}`,
  );
  await linkOrCopy(earlier.path, target);
  return { ...earlier, path: target };
}

/* The file collecting stored for an attachment before, when it is still on
   the share: harvesting it again then needs no download.
   param:
   - logicalUri: the canonical file of the attachment
   returns:
   - the file as download would return it, or undefined when there is none
*/
export async function storedFile(
  logicalUri: string,
): Promise<DownloadResult | undefined> {
  const [row] = await select<{
    physical: NamedNode;
    fileName: Literal;
    format: Literal;
    size: Literal;
    extension: Literal;
  }>(storedFileQuery({ graph: TARGET_GRAPH, logicalUri }));
  if (!row) {
    return undefined;
  }
  let filePath: string;
  try {
    filePath = shareUriToPath(row.physical.value);
  } catch {
    return undefined;
  }
  const stat = await fs.stat(filePath).catch(() => undefined);
  if (!stat?.isFile()) {
    return undefined;
  }
  return {
    path: filePath,
    format: row.format.value,
    extension: row.extension.value,
    size: stat.size,
    fileName: row.fileName.value,
  };
}

/* Runs a collecting task. A failed attachment is logged as an error on the
   task and the others are collected; it is not marked as processed, so the
   next run tries it again, up to MAX_DOWNLOAD_ATTEMPTS times.
   param:
   - task: the collecting task
   throws:
   - when another harvestAttachments job is busy
*/
export async function run(task: Task): Promise<void> {
  if (await ask(otherBusyJobQuery({ graph: TARGET_GRAPH, job: task.job }))) {
    throw new Error(
      'Another harvestAttachments job is busy; not starting a second one.',
    );
  }

  // A run started by hand can ask for chosen attachments only; the scheduled
  // run collects all unprocessed ones.
  const requested = (
    await select<{ doc: NamedNode }>(
      requestedDocumentsQuery({ graph: TARGET_GRAPH, task: task.uri }),
    )
  ).map(({ doc }) => doc.value);
  const candidates = await select<{ doc: NamedNode; url: NamedNode }>(
    attachmentCandidatesQuery({
      publicGraph: PUBLIC_GRAPH,
      targetGraph: TARGET_GRAPH,
      limit: MAX_ATTACHMENTS_PER_RUN,
      maxAttempts: MAX_DOWNLOAD_ATTEMPTS,
      docs: requested,
    }),
  );
  // A run started by hand that names no attachment is not silently a no-op.
  const found = new Set(candidates.map(({ doc }) => doc.value));
  for (const doc of requested.filter((doc) => !found.has(doc))) {
    await appendTaskError(
      task,
      `Attachment ${doc}: not an attachment of a decision in the public graph, skipped`,
    );
  }
  debug(
    `Task ${task.uri}: ${candidates.length} attachments to collect` +
      (requested.length
        ? ` (of the ${requested.length} the task asks for)`
        : ''),
  );

  const pdfFiles: string[] = [];
  const documents: string[] = [];
  const downloaded = new Map<string, DownloadResult>();
  let failures = 0;

  for (const { doc, url } of candidates) {
    if (!isHttpUrl(url.value)) {
      await appendTaskError(
        task,
        `Attachment ${doc.value}: ${url.value} is not an http(s) URL, skipped`,
      );
      await update(
        recordFailedDownloadQuery({ graph: TARGET_GRAPH, doc: doc.value }),
      );
      failures++;
      continue;
    }
    const { id, logicalUri } = canonicalFile(doc.value, url.value);
    try {
      // A URL is downloaded once: reuse what an earlier task stored for this
      // attachment, or what this task downloaded for another one.
      const earlier = downloaded.get(url.value);
      let result =
        (await storedFile(logicalUri)) ??
        (earlier && (await reuseDownload(earlier, id)));
      if (result) {
        debug(`Attachment ${doc.value}: reusing ${result.path}`);
      } else {
        result = await download(
          url.value,
          path.join(SHARE_FOLDER, 'attachments', id),
          {
            maxBytes: MAX_FILE_SIZE_MB * 1024 * 1024,
            timeoutMs: DOWNLOAD_TIMEOUT_MS,
            allowPrivateHosts: ALLOW_PRIVATE_HOSTS,
          },
        );
      }
      downloaded.set(url.value, result);
      const fileName = result.fileName || `${id}.${result.extension}`;

      // The canonical file. attachments-linking marks it as processed.
      const canonical = fileQuads({
        logicalUri,
        logicalId: id,
        physicalUri: pathToShareUri(result.path),
        physicalId: uuidOf(`physical:${doc.value} ${url.value}`),
        fileName,
        physicalFileName: path.basename(result.path),
        format: result.format,
        size: result.size,
        extension: result.extension,
        extra: [[ns('nie', 'dataSource'), doc]],
      });
      await replaceCanonicalFile(doc.value, logicalUri, canonical.quads);
      documents.push(doc.value);

      // PDFs go to pdf-content through a task-scoped link: cleaning up this
      // job removes the link, not the file.
      if (result.format === 'application/pdf') {
        const linkPath = path.join(
          SHARE_FOLDER,
          'attachments-tasks',
          task.id,
          `${id}.pdf`,
        );
        await linkOrCopy(result.path, linkPath);
        const taskFile = fileQuads({
          ...newLogicalFile(),
          physicalUri: pathToShareUri(linkPath),
          fileName,
          physicalFileName: path.basename(linkPath),
          format: result.format,
          size: result.size,
          extension: 'pdf',
          extra: [[ns('nie', 'dataSource'), doc]],
        });
        await update(insertDataQuery(TARGET_GRAPH, taskFile.quads));
        pdfFiles.push(taskFile.logical.value);
      }
    } catch (e) {
      failures++;
      const message =
        e instanceof DownloadError
          ? e.message
          : `Attachment ${doc.value}: ${(e as Error).message}`;
      warn(message);
      await appendTaskError(task, message);
      // Only a failed download counts towards giving up on the attachment:
      // another error, of the database or the share, is no fault of it.
      if (e instanceof DownloadError) {
        await update(
          recordFailedDownloadQuery({ graph: TARGET_GRAPH, doc: doc.value }),
        );
      }
    }
  }

  await appendResultsContainer(task, {
    files: pdfFiles,
    resources: documents,
  });
  debug(
    `Task ${task.uri}: collected ${documents.length} attachments ` +
      `(${pdfFiles.length} PDFs), ${failures} failed`,
  );
}
