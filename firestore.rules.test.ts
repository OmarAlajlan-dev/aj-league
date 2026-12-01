// Adversarial Security Test Specification for Aj League Firestore Rules
// Mirrors security_spec.md against @firebase/rules-unit-testing when run with Firebase Emulator.

export const DIRTY_DOZEN_CASES = [
  {
    name: '1. Malformed unauthenticated authorUid (missing guest_ prefix) is denied',
    path: 'leagues/aj_league_26_27/predictions/gw13_m1__test',
    auth: null,
    payload: {
      gwId: 'gw13',
      fixtureId: 'gw13_m1',
      predictorName: 'عيلان',
      scoreA: 2,
      scoreB: 1,
      winnerLabel: 'مانشستر سيتي',
      note: '',
      isPublicLeague: true,
      authorUid: 'anon'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '2. Non-admin fixture deletion or official result modification is denied',
    path: 'leagues/aj_league_26_27/fixtures/gw11_m1',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    operation: 'delete',
    payload: null,
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '3. Identity spoofing on prediction create (authorUid != auth.uid) is denied',
    path: 'leagues/aj_league_26_27/predictions/gw13_m1__test',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: {
      gwId: 'gw13',
      fixtureId: 'gw13_m1',
      predictorName: 'عيلان',
      scoreA: 2,
      scoreB: 1,
      winnerLabel: 'مانشستر سيتي',
      note: '',
      isPublicLeague: true,
      authorUid: 'victim_uid'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '4. Non-admin league creation / identity spoofing is denied',
    path: 'leagues/aj_league_26_27',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: {
      name: 'Aj League',
      season: 'PL 26/27',
      activeGwId: 'gw13',
      predictors: ['عيلان', 'بونبيل'],
      whatsappUseArabicDigits: true,
      whatsappIncludeDates: false,
      isPublicLeague: true,
      ownerUid: 'victim_uid'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '5. Shadow/ghost field injection on prediction update is denied',
    path: 'leagues/aj_league_26_27/predictions/gw13_m1__test',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: { isVerified: true, scoreA: 3 },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '6. ID poisoning (invalid characters or >128 chars) is denied',
    path: 'leagues/aj_league_26_27/predictions/invalid$id!',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: {
      gwId: 'gw13',
      fixtureId: 'gw13_m1',
      predictorName: 'عيلان',
      scoreA: 2,
      scoreB: 1,
      winnerLabel: 'مانشستر سيتي',
      note: '',
      isPublicLeague: true,
      authorUid: 'u1'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '7. Unbounded predictors array (>30 items) or shrinking predictors by non-admin is denied',
    path: 'leagues/aj_league_26_27',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: { predictors: ['عيلان'] },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '8. Non-admin official fixture score update (or type poisoning) is denied',
    path: 'leagues/aj_league_26_27/fixtures/gw11_m1',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: { actualA: 2, actualB: 1 },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '9. Note buffer overflow (>500 chars) is denied',
    path: 'leagues/aj_league_26_27/predictions/gw13_m1__test',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: {
      gwId: 'gw13',
      fixtureId: 'gw13_m1',
      predictorName: 'عيلان',
      scoreA: 1,
      scoreB: 0,
      winnerLabel: 'مانشستر سيتي',
      note: 'a'.repeat(1000),
      isPublicLeague: true,
      authorUid: 'u1'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '10. Orphaned prediction referencing non-existent fixture is denied',
    path: 'leagues/aj_league_26_27/predictions/nonexistent__test',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: {
      gwId: 'gw13',
      fixtureId: 'nonexistent_fixture',
      predictorName: 'عيلان',
      scoreA: 1,
      scoreB: 0,
      winnerLabel: 'مانشستر سيتي',
      note: '',
      isPublicLeague: true,
      authorUid: 'u1'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '11. Immortal field tampering (changing fixture createdAt or gwId) is denied',
    path: 'leagues/aj_league_26_27/fixtures/gw11_m1',
    auth: { uid: 'admin_uid', token: { email: 'ajlanomar.9@gmail.com', email_verified: true } },
    payload: { gwId: 'gw12' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '12. Client timestamp spoofing or non-admin gameweek creation is denied',
    path: 'leagues/aj_league_26_27/gameweeks/gw13',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    payload: {
      number: 13,
      name: 'الجولة ال١٣',
      isPublicLeague: true,
      createdByUid: 'u1',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '13. Post-deadline prediction write by non-admin is denied',
    path: 'leagues/aj_league_26_27/predictions/gw9_m1__late',
    auth: null,
    payload: {
      gwId: 'gw9',
      fixtureId: 'gw9_m1',
      predictorName: 'عيلان',
      scoreA: 2,
      scoreB: 2,
      winnerLabel: 'تعادل',
      note: '',
      isPublicLeague: true,
      authorUid: 'guest_late_user'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '14. Non-admin prediction delete is denied',
    path: 'leagues/aj_league_26_27/predictions/gw9_m1__test',
    auth: null,
    operation: 'delete',
    payload: null,
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '15. Non-admin FantasySquad update (re-editing submitted team) is denied',
    path: 'leagues/aj_league_26_27/fantasySquads/gw13__test',
    auth: { uid: 'u1', token: { email: 'user@example.com', email_verified: true } },
    operation: 'update',
    payload: { captainId: 999 },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '16. FantasySquad over £100.0m budget or forged lockedPoints by non-admin is denied',
    path: 'leagues/aj_league_26_27/fantasySquads/gw13__overbudget',
    auth: null,
    payload: {
      gwId: 'gw13',
      predictorName: 'عيلان',
      budgetCap: 1000,
      totalCost: 1150,
      lockedPoints: 200,
      pointsStatus: 'final',
      isPublicLeague: true,
      authorUid: 'guest_bad'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '17. FplCache invalid document ID or shadow field injection is denied',
    path: 'leagues/aj_league_26_27/fplCache/evil_doc',
    auth: null,
    payload: {
      kind: 'bootstrap',
      gwNumber: null,
      syncedAtMs: 1796120000000,
      payload: { teams: [{}], events: [{}], elements: [{}], ghost: true },
      isPublicLeague: true,
      updatedByUid: 'guest_actor'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '18. Non-admin FplCache delete is denied',
    path: 'leagues/aj_league_26_27/fplCache/bootstrap',
    auth: null,
    operation: 'delete',
    payload: null,
    expected: 'PERMISSION_DENIED'
  }
];
