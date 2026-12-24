/* Files on the share in the mu-file-service model: a logical file and its
   physical file (share:// URI), their triples, the mapping between share://
   URIs and paths, and hard links so that the cleanup of a job removes a
   link, not the file. */
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import {
  literal,
  namedNode,
  ns,
  quad,
  RDF_TYPE,
  sparqlUri,
  toSparqlTriples,
} from './rdf';
import type { NamedNode, Quad, Term } from './rdf';
import { BASES, SERVICE_URI } from './constants';
import { SHARE_FOLDER } from './env';

/* Maps a share:// URI onto the share folder, e.g.
   share://attachments/x.pdf to /share/attachments/x.pdf.
   param:
   - shareUri: the share:// URI
   - shareFolder: the share folder
   returns:
   - the path of the file
   throws:
   - when the URI is no share:// URI or points outside the share folder
*/
export function shareUriToPath(
  shareUri: string,
  shareFolder = SHARE_FOLDER,
): string {
  const { protocol } = new URL(shareUri);
  if (protocol !== 'share:') {
    throw new Error(`Not a share:// URI: ${shareUri}`);
  }
  const relative = shareUri.slice('share://'.length);
  const resolved = path.resolve(shareFolder, relative);
  if (!resolved.startsWith(path.resolve(shareFolder) + path.sep)) {
    throw new Error(`share:// URI outside the share folder: ${shareUri}`);
  }
  return resolved;
}

/* Maps a path in the share folder onto its share:// URI, e.g.
   /share/attachments/x.pdf to share://attachments/x.pdf.
   param:
   - filePath: the path of the file
   - shareFolder: the share folder
   returns:
   - the share:// URI
   throws:
   - when the path is outside the share folder
*/
export function pathToShareUri(
  filePath: string,
  shareFolder = SHARE_FOLDER,
): string {
  const relative = path.relative(
    path.resolve(shareFolder),
    path.resolve(filePath),
  );
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Path outside the share folder: ${filePath}`);
  }
  return `share://${relative.split(path.sep).join('/')}`;
}

/* Links a file under another name without copying it: removing one name (for
   instance by the cleanup of old jobs) keeps the other. Falls back to a copy
   when a hard link is impossible, such as across file systems.
   param:
   - source: the existing file
   - target: the new name; its folder is created and a file already there is
     replaced
*/
export async function linkOrCopy(
  source: string,
  target: string,
): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.rm(target, { force: true });
  try {
    await fs.link(source, target);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (!['EXDEV', 'EPERM', 'ENOTSUP'].includes(code)) {
      throw e;
    }
    await fs.copyFile(source, target);
  }
}

export type FileDescription = {
  logicalUri: string;
  logicalId: string;
  physicalUri: string;
  physicalId?: string;
  fileName: string;
  // The name of the file on disk, when it differs from fileName.
  physicalFileName?: string;
  format: string;
  size: number;
  extension: string;
  created?: Date;
  // More [predicate, object] pairs of the logical file.
  extra?: [NamedNode, Term][];
};

/* The triples of a logical file and its physical file, in the
   mu-file-service model.
   param:
   - file: the description of the file
   returns:
   - the logical and physical file, and their quads
*/
export function fileQuads({
  logicalUri,
  logicalId,
  physicalUri,
  physicalId = randomUUID(),
  fileName,
  physicalFileName,
  format,
  size,
  extension,
  created = new Date(),
  extra = [],
}: FileDescription): {
  logical: NamedNode;
  physical: NamedNode;
  quads: Quad[];
} {
  const logical = namedNode(logicalUri);
  const physical = namedNode(physicalUri);
  const now = literal(created.toISOString(), ns('xsd', 'dateTime'));
  const common = (subject: NamedNode, id: string, name: string) => [
    quad(subject, RDF_TYPE, ns('nfo', 'FileDataObject')),
    quad(subject, ns('mu', 'uuid'), literal(id)),
    quad(subject, ns('nfo', 'fileName'), literal(name)),
    quad(subject, ns('dct', 'format'), literal(format)),
    quad(
      subject,
      ns('nfo', 'fileSize'),
      literal(String(size), ns('xsd', 'integer')),
    ),
    quad(subject, ns('dbpedia', 'fileExtension'), literal(extension)),
    quad(subject, ns('dct', 'created'), now),
    quad(subject, ns('dct', 'modified'), now),
    quad(subject, ns('dct', 'creator'), namedNode(SERVICE_URI)),
  ];
  const quads = [
    ...common(logical, logicalId, fileName),
    ...common(physical, physicalId, physicalFileName || fileName),
    quad(physical, ns('nie', 'dataSource'), logical),
    ...extra.map(([predicate, object]) =>
      quad(logical, predicate, object as Quad['object']),
    ),
  ];
  return { logical, physical, quads };
}

// A new logical file URI with its id.
export function newLogicalFile(id: string = randomUUID()): {
  logicalUri: string;
  logicalId: string;
} {
  return { logicalUri: `${BASES.file}${id}`, logicalId: id };
}

// An INSERT DATA of quads in a graph.
export function insertDataQuery(graph: string, quads: Quad[]): string {
  return `INSERT DATA { GRAPH ${sparqlUri(graph)} {\n${toSparqlTriples(quads)}\n} }`;
}
