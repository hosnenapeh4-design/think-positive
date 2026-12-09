# Security Specification — Think Positive

## 1. Data Invariants
1. Every `books/{bookId}` document belongs exclusively to `ownerId == request.auth.uid`, and `ownerId` is immutable after creation.
2. Every `savedInsights/{insightId}` document belongs exclusively to `ownerId == request.auth.uid` and is immutable after creation.
3. All writes require an authenticated user with `request.auth.token.email_verified == true`.
4. All document IDs (`bookId`, `insightId`, `pdfId`, `chunkId`, `coverId`) must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.
5. `strengthScore` must always be a valid number between `1` and `100`.
6. Timestamps (`createdAt`, `updatedAt`) must strictly equal `request.time` on creation, `createdAt` is immutable on update, and `updatedAt == request.time` on update.
7. List queries (`allow list`) enforce `resource.data.ownerId == request.auth.uid` or admin privilege at the rule level.
8. `pdfFiles/{pdfId}` and `pdfFiles/{pdfId}/chunks/{chunkId}` are strictly Admin-writable, Master-Gate validated (`exists(/pdfFiles/{pdfId})`), bounded to <= 850 KB per chunk, and readable only by verified platform members.
9. `coverAssets/{coverId}` is Admin-writable, single-document `get`-only by valid `coverId` (`allow list: if false`), and contains zero PII.
10. `examAttempts/{attemptId}` requires registered `studentName` (2..160 chars) and `studentPhone` (`^[0-9+\- ()]{6,32}$`) on creation, blocks mid-exam identity tampering, and restricts PII reads (`userEmail`, `studentPhone`) strictly to the attempt owner or Admin.

## 2. Adversarial Payloads ("Dirty Dozen")
1. Unauthenticated read/write on `/books/book_1` or `/pdfFiles/pdf_1` -> PERMISSION_DENIED.
2. Unverified email write (`email_verified: false`) on `/books/book_1` -> PERMISSION_DENIED.
3. Identity spoofing on create (`ownerId: "victim_uid"` while signed in as `"attacker_uid"`) -> PERMISSION_DENIED.
4. Shadow field injection (`isAdmin: true` or `extraField: "x"`) on create -> PERMISSION_DENIED.
5. Path ID poisoning (`/books/invalid$id..123`) -> PERMISSION_DENIED.
6. Out-of-bounds `strengthScore` (`0`, `-5`, or `999`) or chunk size > 850 KB -> PERMISSION_DENIED.
7. Oversized string payload (`title` > 160 chars or `summary` > 2000 chars) -> PERMISSION_DENIED.
8. Invalid `coverTheme` or `mimeType` enum (`"neon_spam"` / `"text/html"`) -> PERMISSION_DENIED.
9. Forged `createdAt` timestamp (client timestamp instead of `request.time`) -> PERMISSION_DENIED.
10. Cross-user `get`, `update`, or `delete` on another user's private record -> PERMISSION_DENIED.
11. Mutating `ownerId` or `createdAt` during an update -> PERMISSION_DENIED.
12. Unscoped `list` query on `/coverAssets` or `/pdfFiles/{pdfId}/chunks` -> PERMISSION_DENIED.
