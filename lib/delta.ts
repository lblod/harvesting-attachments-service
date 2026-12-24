/* Reads the messages delta-notifier sends to /delta: the tasks that were
   scheduled, as the subjects of inserted adms:status triples with the
   scheduled status. app.ts runs them. */
import { STATUS } from './constants';

// A triple of a delta-notifier message, in the plain format.
type DeltaTriple = {
  subject: { value: string };
  predicate: { value: string };
  object: { value: string };
};

// A change of a delta-notifier message.
type DeltaChange = { inserts?: DeltaTriple[]; deletes?: DeltaTriple[] };

/* The tasks a delta scheduled: the subjects of the inserted adms:status
   triples whose object is the scheduled status.
   param:
   - message: the request body, as sent by delta-notifier
   returns:
   - the task URIs, each once
*/
export function scheduledTasks(
  message: DeltaChange[] | undefined,
): Set<string> {
  return new Set(
    (message || [])
      .flatMap((changeset) => changeset.inserts || [])
      .filter(
        (triple) =>
          triple.predicate.value === 'http://www.w3.org/ns/adms#status' &&
          triple.object.value === STATUS.scheduled,
      )
      .map((triple) => triple.subject.value),
  );
}
