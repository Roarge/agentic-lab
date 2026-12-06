# Glossary

**Workflow source.** A JavaScript file under `workflows/src/`, written for n8n's workflow SDK, from which a workflow is created and changed in n8n. It is the one truth about the workflow.

**Built graph.** What `workflows/build/graph.mjs` makes of a workflow source: every node with its type, version, parameters, settings and position, and every connection from a node's given output to a node.

**Export.** The definition of a workflow as n8n holds it, written to `workflows/<name>.json` by `scripts/export-workflow.py` with an allow list of fields and each credential by name alone.

**Export check.** `scripts/check-workflows.mjs`, which holds each export to the rules for an export and compares it in full with the built graph of its source.

**Code node.** A node of type `n8n-nodes-base.code`, whose JavaScript sits in the workflow source as its `jsCode` parameter and is tested under `workflows/test/`.

**Helper module.** `workflows/src/lib/text.js`, which holds once each the helpers that Code nodes share, such as `cut` and the two plain helpers.

**Helper line.** A line `// text.js: <name>` in the code of a Code node in a workflow source, which the build replaces with that helper's text, so the node in n8n holds the helper written out.

**Review copy.** The copy of a change that a review run reads: the repository at the reviewed commit with the branches `base` and `change`, the agreed tests tag and no other ref (D-092).

**Handover row.** A row of the Run log with the outcome `review_due`, which an execution writes when it hands the review of its change over to a later one, with what that one needs in the column `handover`. The later execution sets it to `reviewing` and writes the attempt's row, which names it in `review_of` (D-092).

**Material folder.** The read-only folder `/material` beside a review copy, with the issue, its criteria and the agreed tests as the workflow sends them (D-092).
