I have fixed the SonarQube issue (typescript:S1534: Duplicate name 'issueKey') in `src/state.ts`. The duplicate `issueKey` property was removed from the object literal in the `upsert` method.

To verify the fix and ensure behavior remains intact, I updated `test/state.test.ts` to assert that `issueKey` is correctly persisted in the `Ledger` data, and verified the fix by successfully running the tests with `node --test test/state.test.ts`.

Changes:
- Removed the duplicate `issueKey` and redundant `createdAt`/`updatedAt` assignments in `src/state.ts` (lines 196-198).
- Added an assertion in `test/state.test.ts` to verify `Ledger` preserves the `issueKey`.