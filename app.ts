// see https://github.com/mu-semtech/mu-javascript-template for more info

import bodyParser from 'body-parser';
import { app, errorHandler } from 'mu';
import { Lock } from 'async-await-mutex-lock';
import {
  appendTaskError,
  loadTask,
  tasksWithStatus,
  updateTaskStatus,
} from './lib/task';
import type { Task } from './lib/task';
import { scheduledTasks } from './lib/delta';
import { run as runCollecting } from './lib/collecting';
import { run as runLinking } from './lib/linking';
import { run as runInsertDiff } from './lib/insert-diff';
import { OPERATIONS, STATUS } from './lib/constants';
import { debug, error, warn } from './lib/log';

const RUNNERS: Record<string, (task: Task) => Promise<void>> = {
  [OPERATIONS.collecting]: runCollecting,
  [OPERATIONS.linking]: runLinking,
  [OPERATIONS.insertDiff]: runInsertDiff,
};

// How often picking up the open tasks on startup is tried, and how long to
// wait between two attempts: the database may not be up yet.
const STARTUP_ATTEMPTS = 30;
const STARTUP_RETRY_INTERVAL_MS = 10_000;
const STARTUP_DELAY_MS = 5_000;

// Tasks run one at a time.
const LOCK = new Lock();

app.use(
  bodyParser.json({
    limit: '50mb',
    type: (req) =>
      /^application\/json/.test(String(req.headers['content-type'])),
  }),
);

app.get('/', function (_req, res) {
  res.send({ service: 'harvesting-attachments-service' });
});

app.get('/health', function (_req, res) {
  res.send({ status: 'ok' });
});

/* Runs the tasks a delta scheduled: the subjects of the inserted
   adms:status triples whose object is the scheduled status. The delta is
   acknowledged right away; the tasks run in the background, one at a time.
*/
app.post('/delta', function (req, res) {
  const taskUris = scheduledTasks(req.body);
  res.status(202).send();
  for (const uri of taskUris) {
    processTask(uri).catch((e) => error(`Task ${uri} failed:`, e));
  }
});

/* Runs a scheduled task of this service and sets its status to success or
   failed. A task that is not scheduled (anymore) or not ours is left alone.
   param:
   - taskUri: the task
*/
async function processTask(taskUri: string): Promise<void> {
  await LOCK.acquire();
  try {
    const task = await loadTask(taskUri);
    if (!task || task.status !== STATUS.scheduled) {
      return;
    }
    debug(`Running ${task.operation} task ${task.uri}`);
    await updateTaskStatus(task, STATUS.busy);
    try {
      await RUNNERS[task.operation](task);
      await updateTaskStatus(task, STATUS.success);
    } catch (e) {
      error(`Task ${task.uri} failed:`, e instanceof Error ? e.stack : e);
      await appendTaskError(task, (e as Error).message);
      await updateTaskStatus(task, STATUS.failed);
    }
  } finally {
    LOCK.release();
  }
}

// Tasks that were busy when the service stopped cannot be resumed: they are
// failed. The scheduled ones are run.
async function startup(): Promise<void> {
  for (const uri of await tasksWithStatus(STATUS.busy)) {
    const task = await loadTask(uri);
    if (!task) {
      continue;
    }
    await appendTaskError(
      task,
      'The service restarted while the task was busy.',
    );
    await updateTaskStatus(task, STATUS.failed);
  }
  for (const uri of await tasksWithStatus(STATUS.scheduled)) {
    await processTask(uri);
  }
}

// The database may not be up yet when the service starts: retries for a
// while.
async function startupWithRetry(attempt = 1): Promise<void> {
  try {
    await startup();
  } catch (e) {
    if (attempt >= STARTUP_ATTEMPTS) {
      error('Picking up open tasks on startup failed:', e);
      return;
    }
    warn(
      `Picking up open tasks on startup failed (${(e as Error).message}), ` +
        `retrying in ${STARTUP_RETRY_INTERVAL_MS / 1000}s`,
    );
    setTimeout(() => startupWithRetry(attempt + 1), STARTUP_RETRY_INTERVAL_MS);
  }
}

setTimeout(() => startupWithRetry(), STARTUP_DELAY_MS);

app.use(errorHandler);

console.log(
  'Harvesting attachments: running collecting, linking and insert-diff ' +
    'tasks one at a time (set LOG_LEVEL=debug for progress).',
);
