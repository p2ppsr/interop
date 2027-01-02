# Propose replayable evidence for peer-to-peer browser media tests

**Draft for discussion** against [p2ppsr/interop at 86a20b4](https://github.com/p2ppsr/interop/tree/86a20b400de5acf71e95d9df006d10be417c0c68). Implementation and test execution are pending.

## Motivation

A Metanet application can report a connected call while one participant receives frozen video or silence. The [component qualification runner](https://github.com/p2ppsr/interop/blob/86a20b400de5acf71e95d9df006d10be417c0c68/src/component-qualification.mjs) can verify exit status and required output strings. An independent reviewer also needs the measurements behind a media result, including which direction failed and whether the measuring system kept up.

## Proposed scope

Add an opt-in engineering test for two isolated browser participants. Keep application-specific controls in the adapter. Keep the evidence format and evaluator reusable across applications. Preserve existing plans, result meanings and archived evidence. Synthetic fixtures carry the claim `LAB_SELF_TEST_ONLY`.

1. Freeze the application and browser versions, adapter and evaluator identities, network conditions, observation window, sampling limits and permitted media gaps in a versioned plan. Bound setup, measurement and teardown separately.
2. Drive the application through supported interfaces. Send a distinct continuous synthetic tone and numbered video frames from each participant. Use disposable profiles, with no personal call data or physical capture.
3. Retain source progress, decoded tone and frame observations, sampling times, packet counts and generator health for each direction. Preserve raw observations as digest-addressed artifacts before deriving summaries. Record interruptions and retain partial attempts after cancellation.
4. Recompute each direction’s result offline from the frozen plan and retained observations. Evaluate decoded content independently of connection state, packet growth or a success string. Release owned resources on completion, cancellation and failure.

## Proposed acceptance tests

| Case | Required evidence and outcome |
| --- | --- |
| Two clean runs | Both participants decode the expected remote tone and advancing frames within the declared limits in each run. Retain both attempts. |
| One-way failure | Substitute silence on A’s outgoing test track for longer than the allowed gap while the call remains connected. The evaluator flags A to B audio, reports the measured interval and evaluates B to A independently. The harness continues observing through recovery. |
| Unreliable observer | A sampling interruption or overloaded generator invalidates the affected measurement. Report it separately from a media failure and exclude it from capacity estimates. |
| Evidence integrity | Offline evaluation reproduces the original findings. A missing or changed required artifact causes verification to reject the evidence. |
| Cancellation | Stop during setup and during measurement. Preserve the partial journal, release owned tracks and browser processes, and verify another run can start cleanly. |

## Review and follow-up

Review whether the versioned artifact contract belongs alongside component qualification or in a separate engineering profile. Keep the first change independent of existing ISI definitions and certification criteria.

Before reporting capacity, distribute load across machines, record generator saturation, vary speakers and listeners, and repeat tests at 2, 3, 5, 8 and 11 participants. Evaluate recording completeness separately from live playback. Report results for the tested device, workload and network only.

## Validation pending

Run the repository’s Node and Python packaging checks, the new evaluator fixtures, and the controlled two-browser scenarios before marking an implementation ready for review. Attach the exact commands, pinned versions, evidence digests, failures and limitations.
