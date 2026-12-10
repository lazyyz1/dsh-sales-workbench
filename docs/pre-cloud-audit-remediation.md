> **⚠️ 历史归档**：本文档为早期过程稿，部分设计与当前线上已不一致。最新真实状态、已下线功能与有效文档入口请统一以 [CURRENT-STATUS.md](CURRENT-STATUS.md) 为准。

# Pre-cloud audit remediation

Base commit `e56c2c4` · verification on Node `v24.18.0`

| Item | Change and regression evidence |
| --- | --- |
| P0-01 | Sales Board uses `sales:board:read` and its owner scope on both route families. Tests cover HR alone, HR plus sales rep, explicit self scope, legacy board roles, and trusted Harness manager access. |
| P0-02 | The Linux profile discovers both Harness bundles and their own patches and web sidebar clients. The profile patch is empty to prevent duplicate registration. |
| P1-01 | Core and both Harness modes route the four v1 paths to the Boss Board service. Nginx and Caddy also match the exact v1 root. Integration tests prove that the sales-only response reuses HR attendance after a root request. |
| P1-02 | WeCom persists the applied intake cutoff and requeues eligible baseline records when the cutoff is first enabled or moves earlier. The test drives both changes over an existing baseline. |
| P1-03 | Callback observations are saved with the lead. At removal time, the polling worker checks the latest observation in the same transaction and clears a stale absence. The test pauses the second missing scan while callbacks remove and restore the customer. |
| P1-04 | Queued first-response and follow-up timeouts can move to a new Feishu group. The mock switches groups before delivery and verifies the old rows are skipped and each new alert is sent once. |
| P1-05 | An app- and tenant-bound Feishu ID must be present in the group. The test verifies that a bound employee outside the group never mentions a namesake, and that an unbound employee can match by unique name. |
| P1-06 | AI table validation trims mapped names and checks them against all output columns, including unmapped defaults. Tests cover ID and analysis column collisions, whitespace, and valid remapping. |
| P1-07 | Manual finalization persists the manual lock when a pending automatic write is recovered. Tests confirm the existing Feishu row is reused and a later automatic tick cannot overwrite the finalized report. |
| P2-01 | Pre-send checks read local messages for the relevant owners and retain linked and unmatched evidence. Planning still uses the batch projection. Tests exercise both the actual SQLite filter and the notification send path. |
| P2-02 | Boss Board preserves 401 and 403 JSON responses when a session or permission changes during a request. |
| P2-03 | Both Harness redirects preserve and encode `customer` and `quality`. The existing client already passes both to the team iframe. Tests also cover direct iframe navigation. |
| P2-04 | The Core unit starts through `launch-core.sh`, which uses the same `DSH_NODE` setting as preflight. Linux readiness tests check the unit and launcher wiring. |
| P2-05 | Boss Board static files reuse cached bytes and ETags until mtime or size changes. Tests cover cache hits, conditional requests, HEAD, and invalidation. |
| P2-06 | The Nginx TLS server applies HSTS to all responses. The readiness test checks that location and shared proxy configuration preserve header inheritance. |
| P2-07 | Feishu report wrappers pass action, arguments, table and Base in separate positions. A mocked report test verifies independent master and daily Base routing. |

## Verification

- Both client bundle `--check` commands, `git diff --check`, and the Core import boundary passed. `sales-inbox/index.js` has 137 lines. The frontend sources and bundles have no diff.
- The 21 selected suites ran with mocked external integrations and loopback-only test traffic. The account, Feishu card callback, and daily report coverage lives in `m3-platform.test.mjs`, `people-identity.test.mjs`, `standalone-workbench.test.mjs`, `feishu-notify.test.mjs`, and `daily-automation.test.mjs` at this checkout. `linux-cloud-readiness.test.mjs` is new.
- All regressions for the 16 fixes passed. The unfiltered result was 136 passed and 7 failed out of 143. All seven failures also reproduce on an untouched archive of `e56c2c4` and report `EPERM` while starting Node or PowerShell child processes. They cover the cross-process scheduler lease, Windows DPAPI backup, three people-identity cases that invoke DPAPI, Windows deploy WhatIf, and the legacy daemon subprocess.
- Linux fixtures checked the deployment assets statically. Git Bash could not create a signal pipe on this Windows runner, and Nginx and Caddy binaries were unavailable for native validation.

The working tree is ready for independent review. HEAD remains `e56c2c4`.
