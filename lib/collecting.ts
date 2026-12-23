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
  deleteFileQuery,
  otherBusyJobQuery,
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
  MAX_FILE_SIZE_MB,
  PUBLIC_GRAPH,
  SHARE_FOLDER,
  TARGET_GRAPH,
} from './env';
import { debug, warn } from './log';

/* The file of an attachment: one per download URL, so harvesting again gives
   the same URIs.
   param:
   - url: the URL the attachment is downloaded from
   returns:
   - the id and URI of the logical file
*/
export function canonicalFile(url: string): { id: string; logicalUri: string } {
  const id = uuidOf(url);
  return { id, logicalUri: `${BASES.file}${id}` };
}

// Replaces the triples of a canonical file and of its physical files with the
// given quads.
async function replaceCanonicalFile(
  logicalUri: string,
  quads: Quad[],
): Promise<void> {
  await update(deleteFileQuery({ graph: TARGET_GRAPH, logicalUri }));
  await update(insertDataQuery(TARGET_GRAPH, quads));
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
   next run tries it again.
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
      docs: requested,
    }),
  );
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
      failures++;
      continue;
    }
    const { id, logicalUri } = canonicalFile(url.value);
    try {
      // A URL is downloaded once: reuse what this task or an earlier one
      // stored for it.
      let result = downloaded.get(url.value) ?? (await storedFile(logicalUri));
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
        physicalId: uuidOf(`physical:${url.value}`),
        fileName,
        physicalFileName: path.basename(result.path),
        format: result.format,
        size: result.size,
        extension: result.extension,
        extra: [[ns('nie', 'dataSource'), doc]],
      });
      await replaceCanonicalFile(logicalUri, canonical.quads);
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
