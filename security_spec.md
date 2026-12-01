# Security Specification — Aj League Cloud Firestore

## 1. Data Invariants
1. **Master Gate & League Integrity**: Every subcollection document (`gameweeks`, `fixtures`, `predictions`) belongs to an existing `/leagues/{leagueId}` document with `isPublicLeague == true`.
2. **Admin-Only Big Edits & Resets**:
   - Creating, rescheduling, updating, or deleting `gameweeks` and `fixtures` (including official match results `actualA`/`actualB`), resetting/restoring defaults, changing `League.activeGwId`, and removing predictors are strictly restricted to the verified Admin (`isAdmin()`).
   - Non-admin friends can still participate in a public league (`isPublicLeague == true`) by appending a new predictor name to `League.predictors` (non-shrinking), toggling WhatsApp display options, and adding/editing predictions **before** the gameweek deadline without requiring Google sign-in, provided `authorUid` satisfies `isValidActorUid`.
3. **90-Minute Gameweek Deadline Lock**:
   - Each `Gameweek` stores `deadlineAt` (timestamp = 90 minutes before the earliest fixture kickoff).
   - Non-admin prediction creates and updates are permitted **only** when `request.time < gameweek.deadlineAt` (`isBeforeGwDeadline`).
   - Verified Admin (`isAdmin()`) may add, edit, or delete predictions at any time (before or after deadline).
4. **Referential Integrity**: Creating a `Fixture` requires its parent `Gameweek` to exist (`existsAfter`), and creating a `Prediction` requires its parent `Fixture` to exist (`existsAfter`).
5. **Strict Schema & Bounds**:
   - All document IDs (`leagueId`, `gwId`, `fixtureId`, `predictionId`) must satisfy `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
   - `League.predictors` is strictly bounded (`1 <= size <= 30`) and validated for string content (`predictors[0] is string`).
   - `Fixture.actualA` and `actualB` must be either `null` or an integer in `[0, 20]`.
   - `Prediction.scoreA` and `scoreB` must be integers in `[0, 20]`, and `note` is a string with `size <= 500`.
   - All `createdAt` and `updatedAt` timestamps must equal `request.time`, with `createdAt` immutable on updates.
6. **No PII & No Blanket Reads**: League data contains no emails, phone numbers, or addresses. All `list` rules explicitly filter on `resource.data.isPublicLeague == true` (no `get()` inside `allow list`).

## 2. The "Dirty Dozen+" Payloads (Expected: PERMISSION_DENIED)
1. **Malformed Guest Actor ID**: Creating a `Prediction` without `request.auth` and `authorUid: "anon"` (missing `guest_` prefix) -> DENIED.
2. **Non-Admin Fixture Deletion / Official Result Tampering**: Deleting or updating `/leagues/aj_league_26_27/fixtures/*` without `isAdmin()` -> DENIED.
3. **Identity Spoofing (Prediction Create)**: Signed-in user creating a `Prediction` with `authorUid: "someone_else"` instead of `request.auth.uid` -> DENIED.
4. **Identity Spoofing / Non-Admin League Create**: Non-admin creating `/leagues/aj_league_26_27` -> DENIED.
5. **Shadow / Ghost Field Injection**: Updating a `Prediction` with an extra field `isAdmin: true` -> DENIED (`keys().hasOnly` + `affectedKeys().hasOnly`).
6. **ID Poisoning**: Creating a `Prediction` at `/leagues/aj_league_26_27/predictions/bad$id` or 200-char ID -> DENIED (`isValidId`).
7. **Unbounded Array / Shrinking Predictors by Non-Admin**: Updating `League.predictors` with 35 entries or removing an existing predictor as non-admin -> DENIED.
8. **Type Poisoning**: Updating `Fixture.actualA` to `"two"` (string) or `999` (out of range) -> DENIED.
9. **Note Buffer Overflow**: Creating a `Prediction` with a 1,000-character `note` -> DENIED (`size() <= 500`).
10. **Orphaned Record**: Creating a `Prediction` referencing a non-existent `fixtureId` -> DENIED (`existsAfter`).
11. **Immortal Field Tampering**: Updating a `Fixture` or `Prediction` to alter `createdAt` or `gwId` -> DENIED.
12. **Client Timestamp Spoofing**: Creating a `Gameweek` with a forged past/future `createdAt` instead of `request.time` -> DENIED.
13. **Post-Deadline Prediction Write by Non-Admin**: Creating or updating a `Prediction` when `request.time >= gameweeks/{gwId}.deadlineAt` without `isAdmin()` -> DENIED.
14. **Non-Admin Prediction Deletion / Gameweek Creation**: Deleting a `Prediction` or creating/updating a `Gameweek` without `isAdmin()` -> DENIED.
15. **Non-Admin FantasySquad Edit / Re-submission / Points Tampering**: Updating or deleting an already-submitted `FantasySquad` without `isAdmin()`, or creating a `FantasySquad` with `totalCost > 1000`, `lockedPoints != null`, or post-deadline without `isAdmin()` -> DENIED.
16. **FplCache Invalid Cache ID or Shadow Field**: Writing `/leagues/aj_league_26_27/fplCache/arbitrary_doc` or injecting extra fields outside `payload/syncedAtMs/updatedByUid/updatedAt` -> DENIED.
17. **FplCache Stale Timestamp Rollback or Non-Admin Delete**: Updating `FplCache` with `syncedAtMs < existing().syncedAtMs` or deleting `FplCache` without `isAdmin()` -> DENIED.

