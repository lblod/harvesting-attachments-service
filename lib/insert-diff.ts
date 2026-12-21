/* C3, attachments-insert-diff: an insert-only diff. The attachments job
   publishes new attachments only, so all its triples are inserts.
   publishHarvestedTriples and generatingDelta expect the output of the diff
   step: files named new-insert-triples.ttl, in a container with task:hasFile
   and one with task:hasGraph. This step registers the filtering output files
   (the valid triples) again that way; the physical files are linked, not
   copied. */
import fs from 'fs/promises';
import path from 'path';
import { select, update } from './sparql';
import { inputFilesQuery } from './queries';
import {
  fileQuads,
  insertDataQuery,
  linkOrCopy,
  newLogicalFile,
  pathToShareUri,
  shareUriToPath,
} from './files';
import { appendResultFiles } from './task';
import type { Task } from './task';
import { ns } from './rdf';
import type { Literal, NamedNode } from './rdf';
import { SHARE_FOLDER, TARGET_GRAPH } from './env';
import { debug } from './log';

export const INSERT_FILE_NAME = 'new-insert-triples.ttl';

/* Runs an insert-diff task: registers each input file as an insert file.
   param:
   - task: the insert-diff task
*/
export async function run(task: Task): Promise<void> {
  const inputs = await select<{
    logical: NamedNode;
    physical: NamedNode;
    derivedFrom: NamedNode;
    format?: Literal;
  }>(inputFilesQuery({ graph: TARGET_GRAPH, task: task.uri }));
  const outputFiles: string[] = [];
  for (const { physical, derivedFrom, format } of inputs) {
    const source = shareUriToPath(physical.value);
    const { logicalUri, logicalId } = newLogicalFile();
    const extension = path.extname(source).slice(1) || 'ttl';
    const target = path.join(
      SHARE_FOLDER,
      'attachments-tasks',
      task.id,
      `new-insert-${logicalId}.${extension}`,
    );
    await linkOrCopy(source, target);
    const { size } = await fs.stat(target);
    const file = fileQuads({
      logicalUri,
      logicalId,
      physicalUri: pathToShareUri(target),
      fileName:
        extension === 'gz' ? `${INSERT_FILE_NAME}.gz` : INSERT_FILE_NAME,
      physicalFileName: path.basename(target),
      format: format?.value || 'text/turtle',
      size,
      extension,
      extra: [[ns('prov', 'wasDerivedFrom'), derivedFrom]],
    });
    await update(insertDataQuery(TARGET_GRAPH, file.quads));
    outputFiles.push(logicalUri);
  }
  await appendResultFiles(task, outputFiles);
  debug(`Task ${task.uri}: ${outputFiles.length} files registered as inserts`);
}
