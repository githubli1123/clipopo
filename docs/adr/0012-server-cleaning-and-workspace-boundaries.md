# 0012: Server-side article cleaning and execution boundaries

- **Date**: 2026-12-29
- **Status**: Accepted
- **Extends**: [ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md)
- **Extended by**: [ADR-0013](./0013-multi-device-scheduling-and-cloud-authoritative-writes.md) (multi-device runner ordering, device revocation, cloud-vs-local media boundary, and guarded body writes)
- **Replaces in part**: the generic app dependency list in ADR-0001, dual cleaning and local authority in ADR-0002, the extraction order and output fields in ADR-0003, and the provider and embedded video defaults in ADR-0007.

## Decision

**All new article jobs use `apps/server` to clean captured HTML.** Only this host calls `@clipopo/clip-engine` for these jobs. `targetRunner` selects the browser and media executor. A sync preference never selects the cleaner. This applies to first capture, recapture and AI previews.

The server calls `clipDocument` with the active site rules. The existing authenticated `POST /v1/clean` endpoint and the queue use the same function. A queue consumer inside the server can call it directly. Previewing clean output does not authorize a document write.

## Why the server

1. Cross-machine recovery already requires a verified snapshot on the server. Once the server has it, a laptop can sleep and extraction can still finish. Moving extraction onto the laptop would retain the upload and add a dependency on its availability.
2. Published desktop versions can carry different cleaner versions. A single owner for site rules, extraction, media reconciliation and Markdown generation makes the same stored snapshot reproducible with the same rule and engine versions. Runners still need the browser session to fetch protected media.
3. The tradeoff is server CPU and memory consumption and a network round trip for remote previews. Measure cleaning time, memory and queue delay before changing deployment. A future worker would require an explicit boundary decision. Failure never silently switches to a client implementation.

## Handoffs

| Owner   | Contract                                                                  | Result                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server  | `SubmitClipJob` from an authenticated user                                | A new or coalesced job, or `DUPLICATE_BOOKMARK` and the existing document ID                                                                                         |
| Runner  | Current `ClipJobLease` and browser access                                 | A snapshot retaining the final URL, HTML, capture profile, time and available hints for `CleanRequest`. Cookies and provider credentials stay out of the snapshot    |
| Server  | Verified `html_snapshot` checkpoint                                       | Run the clean pipeline, reconcile pre-clean slots and produce `CleanResult`. On success, keep `media[]` as the manifest and return the asset work list to the runner |
| Runner  | Media identifiers and source information                                  | Fetch assets with the appropriate session and return asset references. Extract audio or frames only for requested analysis or a standalone video job                 |
| Server  | Verified artifacts                                                        | Commit the document and job outcome. Apply later asset updates by media ID without overwriting edits. Run AI/ASR and settle credits on the server                    |
| Clients | Committed document with `version`, `syncSeq`, `updatedAt` and `deletedAt` | Refresh the read cache and optional export. A newer committed sequence wins within a user's document. Only explicit restore clears a deletion                        |

The server checks the current lease when accepting runner writes. Reassignment changes `leaseId`, while the checkpoint identity stays `(jobId, checkpointStepKey)`. A challenge pauses as `waiting_human`. A cleaner result of `no_rule` or `error` is a visible failure. Retry from a verified checkpoint when available. A partial media loss is reported with the surviving content.

Article capture and archive actions leave embedded videos untranscribed. Explicit user intent selects the video or videos to analyze. Existing subtitles are reused when sufficient. Standalone video links keep their own note pipeline. Capture tools cannot write to the library. AI proposals and user-confirmed commits remain separate.

## Transition and enforcement

The current desktop still supports guest and `local_only` work. Its existing `cleanArticleWithPolicy` in `apps/desktop/src/main/clip/article-reparse.ts` is the only temporary application import exception for `clipDocument`. Its local behavior is documented in the [legacy sequence](../flows/article-clip-two-phase.mmd). Do not extend that path to new jobs or upload earlier private material as part of the cutover.

When Phase 1.5 switches the desktop to authenticated jobs, remove this function, the desktop manifest dependency, the ESLint exception and the legacy-path test together. Change the exception test into a rejection test. The remaining application dependency must be `apps/server` alone.

[AGENTS.md](../../AGENTS.md) lists allowed imports. [ESLint](../../eslint.config.mjs) and [boundary tests](../../scripts/workspace-boundaries.test.mjs) enforce them. See the [target sequence](../flows/cloud-clip-job.mmd) and [migration steps](../proposals/code-structure-migration.md) for implementation status.
