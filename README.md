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
attachments-collecting → pdf-to-oslo → shape-ner → attachments-linking → filtering → attachments-insert-diff → publishHarvestedTriples → generatingDelta
```

This service runs the three `attachments-*` operations:

### `attachments-collecting`
- Finds, in the public graph, the documents that are `dct:isPartOf` a `besluit:Besluit`, are typed `foaf:Document` or have a PDF URL (path ending in `.pdf`, case-insensitive, e.g. `…/GetPublication/?filename=reglement.pdf`), and that are not processed yet: no file with `adms:status` success has them as `nie:dataSource`. `eli:related_to` is not required. A run started by hand can name the attachments to collect: `task:hasResource` on the input container of the collecting task; only those are then collected. At most `MAX_ATTACHMENTS_PER_RUN` per run.
- Downloads each from its `owl:sameAs` (the URL before the harvester renamed it), or else its own IRI, to `/share/attachments/{uuid}.{ext}`. The `{uuid}` is derived from the URL. Only public http(s) hosts are downloaded; hosts in the stack or the private network are refused (also after redirects).
- Writes a logical and physical file (mu-file-service model) with `nie:dataSource <document>` in `TARGET_GRAPH`, replacing an earlier version of it.
- Results container:
  - `task:hasFile` for each PDF, as a hard link under `/share/attachments-tasks/{task}/`. This is the input of pdf-content. The cleanup of old jobs removes the link, not the file.
  - `task:hasResource` for every downloaded document.
- A failed download is logged as an error on the task and retried on the next run. A web page (HTML, by its media type or its first bytes) counts as a failed download: it is what a server returns instead of the document, e.g. "publication not available" with status 200.
- The task fails when another `harvestAttachments` job is busy.

### `attachments-linking`
For every document the collecting task of the job downloaded:
- it gives the file of the document the `adms:status` `http://redpencil.data.gift/id/concept/JobStatus/success`. That makes the document processed: the next run does not collect it again, also when a later step of this job fails. When an earlier step (pdf-content or shape-ner) fails, the file has no status and the next run tries the document again. The file is not published: it is neither in the public graph nor in the TTL file, so it is not in the delta.
- it writes a TTL file (`prov:wasDerivedFrom <document>`) for the filtering step, with, when pdf-content extracted its text, the decision made of it:
  - the first `besluit:Besluit` shape-ner found in the text, with its articles, or else a decision with only the file name as title;
  - the `mu:uuid` of the decision and its articles: the one shape-ner gave them, or else `uuidv5(IRI)` in the URL namespace. That is the rule of the `add-uuids` step, which this job does not have;
  - its content (`prov:value`) is the decision itself (the beschikkend gedeelte) as shape-ner found it. When shape-ner found none, it is the text after the motivering or, without a motivering, the text after the title (both matched in the PDF text ignoring whitespace and case; a long motivering by its last words). It is never the full text of the PDF, which stays on the document in `TARGET_GRAPH`;
  - one value per single-valued property;
  - `eli:number` of the articles as a string;
  - the links to the parent decision and to the behandeling that generated the parent decision, when there is exactly one (`prov:generated` and `prov:wasGeneratedBy`). The behandeling is never taken from shape-ner.
- Every decision and article is `prov:wasAttributedTo` the AI system.

### `attachments-insert-diff`
An insert-only diff. The job only publishes new attachments, so all of its triples are inserts. This step registers the `filtering` output files (the valid triples) as `new-insert-triples.ttl`, the output of the diff step, so `publishHarvestedTriples` and `generatingDelta` work unchanged.

## Configuration

| Environment variable | Default | |
|---|---|---|
| `TARGET_GRAPH` | `http://mu.semte.ch/graphs/harvesting` | jobs, tasks, containers and files; the text and language written by pdf-content; the entities and annotations written by shape-ner. Configure those two services to write to this graph |
| `PUBLIC_GRAPH` | `http://mu.semte.ch/graphs/public` | harvested decisions |
| `MAX_ATTACHMENTS_PER_RUN` | `500` | |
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

Add a delta rule for `adms:status` → `JobStatus/scheduled`, calling `http://harvest_attachments/delta`, as for the other harvesting services.

## Development

```bash
npm install
npm test             # unit tests (vitest): no triplestore or network needed (queries run against an in-memory oxigraph store)
npm run test:types   # type check
npm run lint:js      # eslint + prettier
```
