# Huxfer Firestore Security Specification

## Phase 1 & 2: Relationship Mapping & Data Invariants
- **Master Source of Truth:** `/users/{userId}` (`UserLedgerMeta`). Every financial resource (`accounts`, `categories`, `statements`, `transactions`, `merchantRules`, `aiInsights`) lives strictly inside `/users/{userId}/<subcollection>/{docId}`.
- **Ownership Invariant:** Every document carries an immutable `ownerId` equal to `request.auth.uid` and can only be read, created, updated, or deleted when `request.auth != null && request.auth.token.email_verified == true && request.auth.uid == userId`.
- **Master Gate Invariant:** Every subcollection write (`create`, `update`, `delete`) verifies parent existence and ownership via `exists(/databases/$(database)/documents/users/$(userId)) && get(/databases/$(database)/documents/users/$(userId)).data.ownerId == request.auth.uid`.
- **No Unbounded Arrays & No PII Leaks:** Transactions, rules, accounts, categories, statements, and insights are stored in subcollections (never unbounded arrays on the user root doc). The root doc `/users/{userId}` stores only `ownerId`, `currency`, `categoriesSeedVersion`, `lastAiAuditAt`, `createdAt`, `updatedAt` (zero email/phone/address PII).
- **Temporal Integrity & Immutability:** `createdAt` must equal `request.time` on `create` and never change on `update`. `updatedAt` must equal `request.time` on both `create` and `update`. `ownerId` is immutable after creation.

## Phase 0: "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Read:** Any `get`/`list` to `/users/{uid}/transactions` with `request.auth == null`.
2. **Unverified Email Spoof:** Authenticated request where `request.auth.token.email_verified == false` attempts `create`/`update` on `/users/{uid}/merchantRules/{ruleId}`.
3. **Cross-User Read/List:** Authenticated user `userB` queries `users/userA/transactions` (`list`) or fetches `users/userA/statements/s1` (`get`).
4. **Identity Spoofing on Create:** `userA` creates `/users/userA/accounts/acc_1` with `{ ownerId: "userB", ... }`.
5. **Owner Hijack on Update:** `userA` updates `/users/userA/merchantRules/r1` attempting to change `ownerId` from `"userA"` to `"userB"`.
6. **Shadow / Ghost Field Injection:** `userA` sends `{ ..., isAdmin: true }` or `{ ..., isVerified: true }` on `create` or `update` to any collection.
7. **ID Poisoning (Denial of Wallet):** `userA` creates a document with a 500-char or slash/symbol document ID (`docId` failing `^[a-zA-Z0-9_\-]+$` or `.size() > 128`).
8. **String Size Bomb:** `userA` writes a 10KB `rawDescription` or `merchant` string exceeding blueprint `maxLength` bounds (`500` / `160`).
9. **Temporal Manipulation:** `userA` writes a forged past/future `createdAt` or `updatedAt` instead of `request.time`, or mutates `createdAt` during an `update`.
10. **Orphan Subcollection Write (Bypassing Master Gate):** Writing to `/users/userA/transactions/t1` before `/users/userA` exists or if `/users/userA` belongs to another UID.
11. **Invalid Enum / Value Poisoning:** Updating `transactions/{txId}` with `type: "hacked"` or `amount: -50` or `confidence: 99`, or `aiInsights/{id}` with `merchants: ["a", ... 20 items]`.
12. **Blanket List Query Scraping:** Attempting `collectionGroup` or unrestricted `list` without `resource.data.ownerId == request.auth.uid`.
