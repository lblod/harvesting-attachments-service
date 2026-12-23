# Changelog

## Unreleased

### Harvest the attachments of decisions

First version. Runs three tasks of the `harvestAttachments` job:

- `attachments-collecting` downloads the attachments in the public graph that are not processed yet and hands the PDFs to pdf-content
- `attachments-linking` makes an AI-generated decision of the text of each attachment, linked to the decision it is part of, and marks the attachment as processed
- `attachments-insert-diff` registers the valid triples as inserts, and, for an attachment published before, also the triples to remove, for the publishing steps

### Republishing

- A run started by hand collects the attachments it names, also when they were processed already, so their decisions are made and published again
- `attachments-insert-diff` compares the decision with the state of the last job that published it, and writes `to-remove-triples.ttl` for what is gone; the job publishes with `publishHarvestedTriplesWithDeletes`
- An attachment whose file is still on the share is not downloaded again
