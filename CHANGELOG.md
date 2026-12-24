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

### Attachments that are not a decision

- An attachment is only made a decision when shape-ner found one in its text: there is no fallback decision with the file name as title any more. A document that is not a decision itself, such as a jaarrekening, publishes nothing and is still marked as processed
- The linking log counts the attachments without extracted text and those that are not a decision apart

### Review fixes

- Downloads from IPv4-mapped IPv6 hosts in the private network, such as `http://[::ffff:127.0.0.1]/`, are refused
- The scheduled runs give up on an attachment after `MAX_DOWNLOAD_ATTEMPTS` failed downloads (default 5), so attachments that are gone for good no longer crowd out new ones
- Two attachments with the same URL each get a file of their own: the file URI is derived from the attachment and its URL
- `attachments-insert-diff` writes every insert file as N-Triples, keeps a published decision that is empty now, and fails per attachment instead of per task
- A run started by hand logs the attachments it names that are not in the public graph
- `GET /health`; `@lblod/mu-auth-sudo` 1.x, `env-var`, `body-parser` 2; pull requests are linted, type checked, tested and built; images for linux/amd64 and linux/arm64
