# Phase 1 acceptance evidence

Status: **closed — all Phase 1 acceptance gates passed; browser acceptance rerun on 12 December 2026**.

Core stack evidence was verified on 5 December 2026, on `feature/phase-0`. The chess client resignation fix was built and rechecked in the local browser on 11 December 2026:

| Check | Outcome | Evidence/command |
| --- | --- | --- |
| No-service developer loop: sync-state, async, singleplayer | Passed, 29 checks | `node --import ./test/helpers/offline-devkit.mjs --test --test-concurrency=1 --test-timeout=60000 test/unit/devkit-runner.test.mjs test/unit/dev-api.test.mjs test/unit/local-game-services.test.mjs` |
| Offline room gameplay, refresh snapshot, broken rebuild retained, valid reload, shutdown and port reuse | Passed | Included in the offline runner suite above; config-file loading disabled and external service endpoints point to unavailable loopback port 1 |
| Production API/main/worker path with real PG/Redis/Auth | Passed, 34 stack tests | `node test/phase1-stack.mjs`; final run `phase1_bd5e86093e17` |
| Two concurrent rooms, action refusals, reconnect/ghosts, leave/kick/close, WS/WebRTC | Passed | Stack suite covers all six files in `test/stack` |
| Production chess-store persistence | Passed | Same isolated harness: Fool's Mate, black winner/checkmate and exactly `f3 e5 g4 Qh4#` in four stored moves |
| Production Chess client build and plugin regressions | Passed, 21 tests | `pnpm --dir apps/chess build`; `node --test test/*.test.mjs` from `apps/chess` |
| Browser layout and SDK readiness | Observed | Both nested player/game iframes render with the local SDK handshake |
| Browser create/join/start and resignation | Passed manually | Local Edge developer kit: Alice created a room, Bob joined, Alice started the match; resignation dialog opened, cancel kept the match active, and confirmation showed `You lose / Resignation.` to Alice and `You win! / Resignation.` to Bob |
| Browser room flow, authoritative moves and checkmate | Passed, 8 browser assertions total | `test/phase1-browser.mjs` on fresh Edge profile, two local player panes; Fool's Mate completed as `f3 e5 g4 Qh4#` |
| Browser reconnect, latency and snapshot restore | Passed | Dropped player 2's connection; reconnect restored the move state; a 300 ms one-way delay still allowed the next move; refreshed the completed match and restored the final snapshot |
| Browser rebuild safety and shutdown | Passed | Deliberately invalid build retained the live match/run ID; valid build replaced the runtime and reset both panes; fixture source was restored and local server stopped |
| Current browser rerun and resignation regression | Passed | On 12 December 2026, fresh temporary Chrome against the memory-only kit and disposable chess copy passed create/join/start, moves, reconnect, delay, checkmate, refresh restore, invalid-build preservation and successful rebuild. `test/phase1-resign-browser.mjs` passed cancel, active-match retention, confirmed resignation, and both player results. Its scripted headless clicks do not assert keyboard focus behavior. |

The successful production-path harness created private run-owned PG/chess schemas, uniquely named disposable authentication accounts and a verified Redis key prefix. It ran the normal production API/services, Redis stream consumers, worker and chess-store code. Redis namespace handling is test-only; consumer reply normalization retains the installed driver's RESP2/RESP3 mapping. Public tables and `legacy_adoption_v1` are not test cleanup targets. Cleanup removes only run-owned schemas/accounts/Redis keys.

An earlier attempt used Redis logical DB 15. The managed server rejected nonzero DB selection, so that attempt is **not** accepted as isolated evidence. The final namespaced run passed without that error. The first test fixture also omitted `dave`, which the concurrent-room test requires; the fixture was corrected before the accepted run.

The existing `test/chess-e2e.mjs` couples browser automation, host-page signup and chess persistence and assumes a Linux Chrome location. The portable stack harness verifies actual database persistence separately. `test/phase1-browser.mjs` runs the browser acceptance against the local memory kit and a disposable game copy; the evidence image is `.artifacts/phase1-browser.png`. Resignation behavior is checked separately by `test/phase1-resign-browser.mjs`.

Phase 1 is formally closed after the isolated PG/Redis/Auth stack, unit, transport, and browser gates passed. Hosted hostile-plugin isolation, R2 live deployment and public SDK distribution belong to later phases and are not Phase 1 acceptance gates.
