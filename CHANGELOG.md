# Changelog

## Unreleased

### Harvest the attachments of decisions

First version. Runs three tasks of the `harvestAttachments` job:

- `attachments-collecting` downloads the attachments in the public graph that are not processed yet and hands the PDFs to pdf-content
- `attachments-linking` makes an AI-generated decision of the text of each attachment, linked to the decision it is part of, and marks the attachment as processed
- `attachments-insert-diff` registers the valid triples as inserts, for the publishing steps
