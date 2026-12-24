# harvesting-attachments-service

Harvests the attachments (bijlagen) of decisions in [app-lblod-harvester](https://github.com/lblod/app-lblod-harvester). Vendors annotate an attachment of a decision with `dct:isPartOf` (and `eli:related_to`):

```html
<a rev="dct:isPartOf" property="eli:related_to" typeof="foaf:Document" href="https://…/bijlage.pdf">…</a>
```

`typeof="foaf:Document"` is optional when the URL is a PDF (its path ends in `.pdf`). Without `typeof`, RDFa makes `eli:related_to` a literal (the link text), so only `<document> dct:isPartOf <parent>` links the attachment to its decision.

The `harvestAttachments` job downloads these documents, stores them as files, and publishes an **AI-generated** `besluit:Besluit` made of their content, as an attachment of the decision:

```
<parent> eli:related_to <attachmentBesluit> .
<attachmentBesluit> a besluit:Besluit ; dct:isPartOf <parent> ;
  prov:wasDerivedFrom <document> ;
  prov:wasAttributedTo <http://lblod.data.gift/id/pipelines/attachments-to-besluit/v1.0.0> .  # an airo:AISystem
<behandeling> prov:generated <attachmentBesluit> .   # the behandeling of <parent>; never from the language model
```

## Job

```
attachments-collecting → pdf-to-oslo → shape-ner → attachments-linking → filtering → attachments-insert-diff → publishHarvestedTriplesWithDeletes → generatingDelta
```

This service runs the three `attachments-*` operations:

### `attachments-collecting`
- Finds, in the public graph, the documents that are `dct:isPartOf` a `besluit:Besluit`, are typed `foaf:Document` or have a PDF URL (path ending in `.pdf`, case-insensitive, e.g. `…/GetPublication/?filename=reglement.pdf`), and that are not processed yet: no file with `adms:status` success has them as `nie:dataSource`. `eli:related_to` is not required. A run started by hand can name the attachments to collect: `task:hasResource` on the input container of the collecting task; only those are then collected, also when they were processed already (see [Republishing](#republishing)). At most `MAX_ATTACHMENTS_PER_RUN` per run. An attachment whose download failed `MAX_DOWNLOAD_ATTEMPTS` times (counted as `ext:failedDownloads` on the attachment in `TARGET_GRAPH`) is given up on by the scheduled runs, so attachments that are gone for good do not take the place of new ones; a run started by hand that names it still collects it.
- Downloads each from its `owl:sameAs` (the URL before the harvester renamed it), or else its own IRI, to `/share/attachments/{uuid}.{ext}`. The `{uuid}` is derived from the attachment and its URL: two attachments with the same URL each get a file of their own, and the URL is downloaded once per task. Only public http(s) hosts are downloaded; hosts in the stack or the private network are refused (also after redirects).
- An attachment whose file is still in `/share/attachments` is not downloaded again: its stored file is used. So a change to the document on the raadpleegomgeving is not picked up; to download it again, remove its file from `/share/attachments`.
- Writes a logical and physical file (mu-file-service model) with `nie:dataSource <document>` in `TARGET_GRAPH`, replacing an earlier version of it.
- Results container:
  - `task:hasFile` for each PDF, as a hard link under `/share/attachments-tasks/{task}/`. This is the input of pdf-content. The cleanup of old jobs removes the link, not the file.
  - `task:hasResource` for every downloaded document.
- A failed download is logged as an error on the task and retried on the next run, up to `MAX_DOWNLOAD_ATTEMPTS` times. An attachment the task names that is not an attachment of a decision in the public graph is logged as an error too. A web page (HTML, by its media type or its first bytes) counts as a failed download: it is what a server returns instead of the document, e.g. "publication not available" with status 200.
- The task fails when another `harvestAttachments` job is busy.

### `attachments-linking`
For every document the collecting task of the job downloaded:
- it gives the file of the document the `adms:status` `http://redpencil.data.gift/id/concept/JobStatus/success`. That makes the document processed: the next run does not collect it again, also when a later step of this job fails. When an earlier step (pdf-content or shape-ner) fails, the file has no status and the next run tries the document again. The file is not published: it is neither in the public graph nor in the TTL file, so it is not in the delta.
- it writes a TTL file (`prov:wasDerivedFrom <document>`) for the filtering step, with, when pdf-content extracted its text and shape-ner found a decision in it, that decision:
  - the first `besluit:Besluit` shape-ner found in the text, with its articles. shape-ner finds none in a document that is not a decision itself, such as a jaarrekening or a meerjarenplan: its TTL file is then empty, so nothing is published for it, and the document is still processed. The log of the task counts these documents, and those without extracted text, apart;
  - its title: the one shape-ner found, or else the file name;
  - the `mu:uuid` of the decision and its articles: the one shape-ner gave them, or else `uuidv5(IRI)` in the URL namespace. That is the rule of the `add-uuids` step, which this job does not have;
  - its content (`prov:value`) is the decision itself (the beschikkend gedeelte) as shape-ner found it. When shape-ner found no content, it is the text after the motivering or, without a motivering, the text after the title (both matched in the PDF text ignoring whitespace and case; a long motivering by its last words). It is never the full text of the PDF, which stays on the document in `TARGET_GRAPH`;
  - one value per single-valued property;
  - `eli:number` of the articles as a string;
  - the links to the parent decision and to the behandeling that generated the parent decision, when there is exactly one (`prov:generated` and `prov:wasGeneratedBy`). The behandeling is never taken from shape-ner.
- Every decision and article is `prov:wasAttributedTo` the AI system.

### `attachments-insert-diff`
The diff step of the job. It writes the output of `harvesting-diff-service` (`new-insert-triples.ttl` and `to-remove-triples.ttl`, `prov:wasDerivedFrom <document>`), so `publishHarvestedTriplesWithDeletes` and `generatingDelta` work unchanged. Per `filtering` output file (the valid triples of one attachment):
- published for the first time: all its triples are written to `new-insert-triples.ttl`;
- published before: the file is compared with the previous state of the attachment, the input file of `attachments-insert-diff` in the latest job whose `publishHarvestedTriples(WithDeletes)` task succeeded. The triples that are new go in `new-insert-triples.ttl`, the ones that are gone in `to-remove-triples.ttl`. A file that would be empty is left out, so an unchanged attachment gives none.
- published before, but its decision is empty now (no text was extracted): nothing is registered and the published decision is kept. This is logged as an error on the task.

An attachment that fails (for instance one with a blank node) is logged as an error on the task; the others are published.

The diff files are N-Triples (one triple per line), as `publishHarvestedTriplesWithDeletes` and `generatingDelta` read them in chunks of lines. The `to-remove-triples.ttl` files are in a results container of their own (`task:hasFile` only): publishing inserts every file under `task:hasGraph`, whatever its name.

The comparison is triple by triple, so the decision must not contain blank nodes: a file with one fails the task.

## Republishing

A decision made of an attachment is published once. To make it again, for instance after shape-ner improved, start a `harvestAttachments` job by hand and name the attachments with `task:hasResource` on the input container of its collecting task.

Say the job of 1 December published:

```turtle
<besluit/abc> a besluit:Besluit ;
  eli:title "Reglement"@nl ;
  prov:value "Het college keurt het reglement goed."@nl .
```

A job started by hand on 20 December for that attachment:

1. `attachments-collecting` collects it although it was processed, from the file still in `/share/attachments`, without downloading it, and clears its processed status.
2. pdf-to-oslo, shape-ner, `attachments-linking` and `filtering` make the decision again. Now it has `eli:title "Parkeerreglement"@nl`, the rest is the same.
3. `attachments-insert-diff` compares it with the state of 1 December:
   - `to-remove-triples.ttl`: `<besluit/abc> eli:title "Reglement"@nl .`
   - `new-insert-triples.ttl`: `<besluit/abc> eli:title "Parkeerreglement"@nl .`
4. `publishHarvestedTriplesWithDeletes` removes the old title from the public graph and adds the new one.
5. `generatingDelta` writes both in a delta, so consumers get the correction too.

When shape-ner gives the decision, or its articles, a new URI, the old decision is removed as a whole and the new one inserted. When it finds no decision any more (the document is not a decision), the published one is kept and the task logs an error, as for a document whose text is no longer extracted.

The previous state is a file of an earlier job: it is lost when that job is cleaned up. Today the cleanup of the harvester keeps successful `harvestAttachments` jobs (it only cleans up successful jobs with a `collecting` task). Without a previous state, the decision is published as inserts only, and triples that changed stay in the public graph next to the new ones.

## Configuration

| Environment variable | Default | |
|---|---|---|
| `TARGET_GRAPH` | `http://mu.semte.ch/graphs/harvesting` | jobs, tasks, containers and files; the text and language written by pdf-content; the entities and annotations written by shape-ner. Configure those two services to write to this graph |
| `PUBLIC_GRAPH` | `http://mu.semte.ch/graphs/public` | harvested decisions |
| `MAX_ATTACHMENTS_PER_RUN` | `500` | |
| `MAX_DOWNLOAD_ATTEMPTS` | `5` | how many scheduled runs try to download an attachment before they give up on it |
| `MAX_FILE_SIZE_MB` | `50` | |
| `DOWNLOAD_TIMEOUT_MS` | `60000` | |
| `AI_SYSTEM` | `http://lblod.data.gift/id/pipelines/attachments-to-besluit/v1.0.0` | |
| `ALLOW_PRIVATE_HOSTS` | `false` | development only: `true` allows downloads from the private network |
| `LOG_LEVEL` | | `debug` also logs the progress of each task; otherwise only warnings and errors |

```yaml
harvest_attachments:
  image: lblod/harvesting-attachments:0.0.1
  volumes:
    - ./data/files:/share
```

Add a delta rule for `adms:status` → `JobStatus/scheduled`, as for the other harvesting services:

```js
// delta-notifier configuration
{
  match: {
    predicate: { type: 'uri', value: 'http://www.w3.org/ns/adms#status' },
    object: { type: 'uri', value: 'http://redpencil.data.gift/id/concept/JobStatus/scheduled' },
  },
  callback: { url: 'http://harvest_attachments/delta', method: 'POST' },
  options: { resourceFormat: 'v0.0.1', gracePeriod: 1000, ignoreFromSelf: true },
}
```

`GET /health` answers `{ "status": "ok" }`.

## Development

```bash
npm install
npm test             # unit tests (vitest): no triplestore or network needed (queries run against an in-memory oxigraph store)
npm run test:types   # type check
npm run lint:js      # eslint + prettier
```
