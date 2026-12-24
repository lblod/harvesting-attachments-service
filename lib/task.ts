/* The tasks of the harvesting jobs this service runs: loading a task of one
   of its operations, setting its status, linking an error (oslc:Error) to it,
   adding results containers in the shape the next steps read, and listing
   the tasks in a status, for startup. */
import { randomUUID } from 'crypto';
import { select, update } from './sparql';
import { literal, ns, sparql, sparqlUri } from './rdf';
import type { NamedNode, Term } from './rdf';
import { BASES, OPERATIONS, SERVICE_URI, STATUS } from './constants';
import { TARGET_GRAPH } from './env';

export { STATUS };

export type Task = {
  uri: string;
  // The task's mu:uuid, or a new one when it has none; it names the task's
  // folder on the share.
  id: string;
  job: string;
  operation: string;
  status: string;
};

/* Loads a task of one of this service's operations.
   param:
   - taskUri: the task
   returns:
   - the task, or undefined when there is no such task or it is a task of
     another operation
*/
export async function loadTask(taskUri: string): Promise<Task | undefined> {
  const rows = await select<{
    job: NamedNode;
    operation: NamedNode;
    status: NamedNode;
    id?: Term;
  }>(`
    SELECT ?job ?operation ?status ?id WHERE {
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ${sparqlUri(taskUri)} a task:Task ;
          task:operation ?operation ;
          adms:status ?status ;
          dct:isPartOf ?job .
        OPTIONAL { ${sparqlUri(taskUri)} mu:uuid ?id . }
      }
    } LIMIT 1`);
  if (rows.length === 0) {
    return undefined;
  }

  const [row] = rows;
  if (!Object.values(OPERATIONS).includes(row.operation.value)) {
    return undefined;
  }
  return {
    uri: taskUri,
    id: row.id?.value || randomUUID(),
    job: row.job.value,
    operation: row.operation.value,
    status: row.status.value,
  };
}

/* Sets the status of a task, and its dct:modified to now.
   param:
   - task: the task; its status is updated too
   - status: the new status, one of STATUS
*/
export async function updateTaskStatus(
  task: Task,
  status: string,
): Promise<void> {
  const now = sparql(literal(new Date().toISOString(), ns('xsd', 'dateTime')));
  await update(`
    DELETE {
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ${sparqlUri(task.uri)} adms:status ?status ; dct:modified ?modified .
      }
    }
    INSERT {
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ${sparqlUri(task.uri)} adms:status ${sparqlUri(status)} ; dct:modified ${now} .
      }
    }
    WHERE {
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ${sparqlUri(task.uri)} adms:status ?status .
        OPTIONAL { ${sparqlUri(task.uri)} dct:modified ?modified . }
      }
    }`);
  task.status = status;
}

/* Links an error to the task, as an oslc:Error like the other harvesting
   services write them.
   param:
   - task: the task
   - message: what went wrong
*/
export async function appendTaskError(
  task: Task,
  message: string,
): Promise<void> {
  const id = randomUUID();
  const errorUri = `${BASES.error}${id}`;
  await update(`
    INSERT DATA {
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ${sparqlUri(errorUri)} a oslc:Error ;
          mu:uuid ${sparql(literal(id))} ;
          oslc:message ${sparql(literal(String(message)))} ;
          dct:creator ${sparqlUri(SERVICE_URI)} .
        ${sparqlUri(task.uri)} task:error ${sparqlUri(errorUri)} .
      }
    }`);
}

export type ContainerContents = {
  files?: string[];
  resources?: string[];
  graphs?: string[];
};

/* Adds a results container to the task.
   param:
   - task: the task
   - contents: the URIs the container holds, as task:hasFile,
     task:hasResource and task:hasGraph
   returns:
   - the URI of the container
*/
export async function appendResultsContainer(
  task: Task,
  { files = [], resources = [], graphs = [] }: ContainerContents = {},
): Promise<string> {
  const id = randomUUID();
  const container = `${BASES.dataContainer}${id}`;
  const statements = [
    ...files.map((file) => `task:hasFile ${sparqlUri(file)}`),
    ...resources.map((resource) => `task:hasResource ${sparqlUri(resource)}`),
    ...graphs.map((graph) => `task:hasGraph ${sparqlUri(graph)}`),
  ];
  await update(`
    INSERT DATA {
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ${sparqlUri(container)} a nfo:DataContainer ;
          ${statements.map((statement) => `${statement} ;`).join('\n          ')}
          mu:uuid ${sparql(literal(id))} .
        ${sparqlUri(task.uri)} task:resultsContainer ${sparqlUri(container)} .
      }
    }`);
  return container;
}

/* Adds the files to the task in the output shape the other harvesting steps
   read (filtering, publish): a container with the files
   (task:hasFile) and a container whose task:hasGraph is that file container.
   param:
   - task: the task
   - files: the logical files
   returns:
   - the URI of the file container
*/
export async function appendResultFiles(
  task: Task,
  files: string[],
): Promise<string> {
  const fileContainer = await appendResultsContainer(task, { files });
  await appendResultsContainer(task, { graphs: [fileContainer] });
  return fileContainer;
}

/* Lists the tasks of this service's operations in a status.
   param:
   - status: one of STATUS
   returns:
   - the task URIs
*/
export async function tasksWithStatus(status: string): Promise<string[]> {
  const rows = await select<{ task: NamedNode }>(`
    SELECT DISTINCT ?task WHERE {
      VALUES ?operation { ${Object.values(OPERATIONS).map(sparqlUri).join(' ')} }
      GRAPH ${sparqlUri(TARGET_GRAPH)} {
        ?task a task:Task ;
          task:operation ?operation ;
          adms:status ${sparqlUri(status)} .
      }
    }`);
  return rows.map((row) => row.task.value);
}
