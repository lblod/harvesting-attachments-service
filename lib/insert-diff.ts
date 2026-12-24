/* C3, attachments-insert-diff: the diff step of the attachments job.
   publishHarvestedTriples(WithDeletes) and generatingDelta expect the output
   of the diff step of harvesting-diff-service, one triple per line
   (N-Triples), as they read the files in chunks of lines:
   - files named new-insert-triples.ttl, in a container with task:hasFile and
     one with task:hasGraph: publishing inserts the files under
     task:hasGraph, whatever their name;
   - files named to-remove-triples.ttl, in a container of their own with
     task:hasFile only: publishing with deletes removes them.
   This step makes them from the filtering output files (the valid triples),
   one per attachment.
   - An attachment published for the first time: all its triples are inserts,
     written again as N-Triples, as the filtering output can be Turtle.
   - An attachment published before (republished by a run started by hand):
     its triples are compared with those of the last job whose publish step
     succeeded. What is new becomes an insert, what is gone a removal. When
     its decision is empty now (no text was extracted), the published one is
     kept rather than removed as a whole: that is an error on the task.
   A failed attachment is an error on the task; the others are published. */
import fs from 'fs/promises';
import path from 'path';
import { gunzipSync } from 'zlib';
import { select, update } from './sparql';
import { inputFilesQuery, previousStateFileQuery } from './queries';
import {
  fileQuads,
  insertDataQuery,
  newLogicalFile,
  pathToShareUri,
  shareUriToPath,
} from './files';
import {
  appendResultFiles,
  appendResultsContainer,
  appendTaskError,
} from './task';
import type { Task } from './task';
import { diffQuads, ns, parseTurtle, toNTriples } from './rdf';
import type { Literal, NamedNode, Quad } from './rdf';
import { SHARE_FOLDER, TARGET_GRAPH } from './env';
import { debug, warn } from './log';

export const INSERT_FILE_NAME = 'new-insert-triples.ttl';
export const REMOVE_FILE_NAME = 'to-remove-triples.ttl';

type InputFile = {
  logical: NamedNode;
  physical: NamedNode;
  derivedFrom: NamedNode;
  format?: Literal;
};

/* Runs an insert-diff task: registers, per input file, the triples to insert
   and to remove.
   param:
   - task: the insert-diff task
*/
export async function run(task: Task): Promise<void> {
  const inputs = await select<InputFile>(
    inputFilesQuery({ graph: TARGET_GRAPH, task: task.uri }),
  );
  const insertFiles: string[] = [];
  const removeFiles: string[] = [];
  let failures = 0;
  for (const input of inputs) {
    const doc = input.derivedFrom.value;
    try {
      const current = await readTurtleFile(input.physical.value);
      const [previous] = await select<{ physical: NamedNode }>(
        previousStateFileQuery({ graph: TARGET_GRAPH, doc }),
      );
      const before = previous
        ? await readTurtleFile(previous.physical.value)
        : [];
      if (current.length === 0 && before.length > 0) {
        throw new Error(
          'its decision is empty now, so the published one is kept',
        );
      }
      const diff = diffQuads(before, current);
      debug(
        `Attachment ${doc}: ${diff.inserts.length} triples to insert, ${diff.removes.length} to remove`,
      );
      insertFiles.push(
        ...(await registerQuads(task, input, diff.inserts, INSERT_FILE_NAME)),
      );
      removeFiles.push(
        ...(await registerQuads(task, input, diff.removes, REMOVE_FILE_NAME)),
      );
    } catch (e) {
      failures++;
      const message = `Attachment ${doc}: ${(e as Error).message}`;
      warn(message);
      await appendTaskError(task, message);
    }
  }
  await appendResultFiles(task, insertFiles);
  if (removeFiles.length) {
    await appendResultsContainer(task, { files: removeFiles });
  }
  debug(
    `Task ${task.uri}: ${insertFiles.length} insert and ${removeFiles.length} remove files, ${failures} attachments failed`,
  );
}

// The folder of the task's files on the share.
function taskFolder(task: Task): string {
  return path.join(SHARE_FOLDER, 'attachments-tasks', task.id);
}

/* Registers a file as a diff file of the task: new-insert-triples.ttl or
   to-remove-triples.ttl, derived from the attachment.
   param:
   - target: the path of the file, already written
   - fileName: INSERT_FILE_NAME or REMOVE_FILE_NAME
   - logical: the logical file and its id
   - format: the media type of the file
   - derivedFrom: the attachment
   returns:
   - the logical file
*/
async function registerFile({
  target,
  fileName,
  logical: { logicalUri, logicalId },
  format,
  derivedFrom,
}: {
  target: string;
  fileName: string;
  logical: { logicalUri: string; logicalId: string };
  format: string;
  derivedFrom: NamedNode;
}): Promise<string> {
  const { size } = await fs.stat(target);
  const file = fileQuads({
    logicalUri,
    logicalId,
    physicalUri: pathToShareUri(target),
    fileName,
    physicalFileName: path.basename(target),
    format,
    size,
    extension: path.extname(target).slice(1),
    extra: [[ns('prov', 'wasDerivedFrom'), derivedFrom]],
  });
  await update(insertDataQuery(TARGET_GRAPH, file.quads));
  return logicalUri;
}

// The quads of a Turtle file on the share, gzipped or not.
async function readTurtleFile(shareUri: string): Promise<Quad[]> {
  const filePath = shareUriToPath(shareUri);
  const bytes = await fs.readFile(filePath);
  const text = (filePath.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString(
    'utf8',
  );
  return parseTurtle(text);
}

/* Writes quads to a file of the task, one triple per line, and registers it.
   param:
   - task: the insert-diff task
   - input: the input file the quads were derived from
   - quads: the quads to write
   - fileName: INSERT_FILE_NAME or REMOVE_FILE_NAME
   returns:
   - the logical file, or none when there are no quads
*/
async function registerQuads(
  task: Task,
  input: InputFile,
  quads: Quad[],
  fileName: string,
): Promise<string[]> {
  if (quads.length === 0) {
    return [];
  }
  const logical = newLogicalFile();
  const target = path.join(
    taskFolder(task),
    `${path.basename(fileName, '.ttl')}-${logical.logicalId}.ttl`,
  );
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, await toNTriples(quads));
  return [
    await registerFile({
      target,
      fileName,
      logical,
      format: 'text/turtle',
      derivedFrom: input.derivedFrom,
    }),
  ];
}
