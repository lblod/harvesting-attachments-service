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
   - An attachment published for the first time: all its triples are inserts.
     Its file is registered again that way; the physical file is linked, not
     copied.
   - An attachment published before (republished by a run started by hand):
     its triples are compared with those of the last job whose publish step
     succeeded. What is new becomes an insert, what is gone a removal. */
import fs from 'fs/promises';
import path from 'path';
import { gunzipSync } from 'zlib';
import { select, update } from './sparql';
import { inputFilesQuery, previousStateFileQuery } from './queries';
import {
  fileQuads,
  insertDataQuery,
  linkOrCopy,
  newLogicalFile,
  pathToShareUri,
  shareUriToPath,
} from './files';
import { appendResultFiles, appendResultsContainer } from './task';
import type { Task } from './task';
import { diffQuads, ns, parseTurtle, toNTriples } from './rdf';
import type { Literal, NamedNode, Quad } from './rdf';
import { SHARE_FOLDER, TARGET_GRAPH } from './env';
import { debug } from './log';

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
  for (const input of inputs) {
    const [previous] = await select<{ physical: NamedNode }>(
      previousStateFileQuery({
        graph: TARGET_GRAPH,
        doc: input.derivedFrom.value,
      }),
    );
    if (previous) {
      const diff = await registerDiff(task, input, previous.physical);
      insertFiles.push(...diff.inserts);
      removeFiles.push(...diff.removes);
    } else {
      insertFiles.push(await registerAsInserts(task, input));
    }
  }
  await appendResultFiles(task, insertFiles);
  if (removeFiles.length) {
    await appendResultsContainer(task, { files: removeFiles });
  }
  debug(
    `Task ${task.uri}: ${insertFiles.length} insert and ${removeFiles.length} remove files`,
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
   - fileName: INSERT_FILE_NAME or REMOVE_FILE_NAME, with .gz when gzipped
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

// Registers an input file as it is as the inserts of its attachment.
async function registerAsInserts(
  task: Task,
  { physical, derivedFrom, format }: InputFile,
): Promise<string> {
  const source = shareUriToPath(physical.value);
  const logical = newLogicalFile();
  const extension = path.extname(source).slice(1) || 'ttl';
  const target = path.join(
    taskFolder(task),
    `new-insert-${logical.logicalId}.${extension}`,
  );
  await linkOrCopy(source, target);
  return registerFile({
    target,
    fileName: extension === 'gz' ? `${INSERT_FILE_NAME}.gz` : INSERT_FILE_NAME,
    logical,
    format: format?.value || 'text/turtle',
    derivedFrom,
  });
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

/* Compares an input file with the previous state of its attachment and
   registers what changed: a file of inserts and one of removals, each only
   when it is not empty.
   param:
   - task: the insert-diff task
   - input: the input file
   - previous: the physical file of the previous state
   returns:
   - the logical files of the inserts and of the removals: none when nothing
     changed
*/
async function registerDiff(
  task: Task,
  input: InputFile,
  previous: NamedNode,
): Promise<{ inserts: string[]; removes: string[] }> {
  const diff = diffQuads(
    await readTurtleFile(previous.value),
    await readTurtleFile(input.physical.value),
  );
  debug(
    `Attachment ${input.derivedFrom.value}: ${diff.inserts.length} triples to insert, ${diff.removes.length} to remove`,
  );
  return {
    inserts: await registerQuads(task, input, diff.inserts, INSERT_FILE_NAME),
    removes: await registerQuads(task, input, diff.removes, REMOVE_FILE_NAME),
  };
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
