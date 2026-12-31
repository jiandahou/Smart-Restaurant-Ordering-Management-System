# DineFlow Star CloudPRNT — Architecture & API Contract

Single source of truth shared between **Gemini (Commander & Frontend Lead)** and **GPT-6.3 Astra (Backend, Protocol & Simulator Engineer)**.

## 1. Goals & Scope

- Implement the second wireless / laptop-free printing path: **Star CloudPRNT** (zero bridge box, zero PC — plug Ethernet/Wi-Fi into a Star mC-Print3 / TSP143III / TSP100IV / TSP650II, paste the station's unique CloudPRNT Server URL into Web Config, and print automatically).
- Keep **Print Bridge**, **QZ Tray**, **Browser**, **Web Serial**, **WebUSB**, and **Web Bluetooth** fully working without regressions.
- Out of scope for this round: Epson Server Direct Print.
- **Hard invariants**:
  1. **Never send raw text or ESC/POS (`GS v 0`) to Star CloudPRNT.** Negotiate `image/png` (preferred, pixel-identical to `EscPosRasterRenderer.RenderPreviewPng` with Star HTTP control headers) or `application/vnd.star.starprnt` (StarPRNT `ESC GS S` raster fallback). Return `415 Unsupported Media Type` on unsupported types.
  2. **Strict anti-double-print safety.** Reuse `PrintJob` leases, `auto:{orderId:N}:{ticketRevision}:station:{stationKey}` deduplication, and `UnknownNeedsManualCheck`. Only an explicit `2xx` `DELETE` receipt marks a job `Completed`. A `Sending` job whose `DELETE` times out, fails ambiguously, or drops mid-flight moves to `UnknownNeedsManualCheck` and is never auto-reprinted.

## 2. Data Model Changes (`DineFlow.Infrastructure`)

Reuse `PrintStation` with `Mode = "StarCloudPrnt"`, `Transport = "CloudPrnt"`, `ConnectionType = "CloudPrnt"`. Add nullable/defaulted columns (via a new EF Core migration after `20261231080621_AddPrintBridge`):

- `CloudPrntTokenHash` (`string?`, max 64, unique filtered index `WHERE "CloudPrntTokenHash" IS NOT NULL`) — SHA-256 hex of the 32-byte random hex token (64 lowercase hex chars). Never store plaintext token.
- `CloudPrntTokenPrefix` (`string?`, max 16) — first 8 chars of token for safe UI display.
- `CloudPrntTokenRotatedAt` (`DateTime?`)
- `CloudPrntPrinterMac` (`string?`, max 32) — normalized `AA:BB:CC:DD:EE:FF`. Optional manual pin; auto-recorded on first valid `POST` if empty.
- `CloudPrntLockMac` (`bool`, default `false`) — if true and `CloudPrntPrinterMac` is set, reject `POST`/`GET`/`DELETE` carrying a different `printerMAC`/`mac` with `403 Forbidden`.
- `CloudPrntStatusCode` (`string?`, max 64) — latest `statusCode` reported by printer (e.g. `"200 OK"`, `"410 Out of Paper"`).
- `CloudPrntRawStatus` (`string?`, max 128) — latest raw Star ASB hex string (`status` field).
- `CloudPrntPaperLow` (`bool`, default `false`)
- `CloudPrntPaperEmpty` (`bool`, default `false`)
- `CloudPrntCoverOpen` (`bool`, default `false`)
- `CloudPrntCutterError` (`bool`, default `false`)
- `CloudPrntPaperJam` (`bool`, default `false`)
- `CloudPrntPrintingInProgress` (`bool`, default `false`)
- `CloudPrntFirmwareVersion` (`string?`, max 120) — parsed from `clientAction` (`ClientVersion`).
- `CloudPrntModel` (`string?`, max 120) — parsed from `clientAction` (`ClientType`).
- `CloudPrntPollIntervalSeconds` (`int?`) — parsed from `clientAction` (`GetPollInterval`).
- `CloudPrntMediaTypesJson` (`string`, default `"[]"`) — JSON array of printer-supported MIME types (parsed from `clientAction` `Encodings` or optional POST `mediaTypes`).
- `CloudPrntInfoRequestedAt` (`DateTime?`) — throttles server-initiated `clientAction` metadata polls (e.g. once every 10 minutes or when metadata is missing).
- `CloudPrntLastPollAt` (`DateTime?`)

Online threshold: `CloudPrntOnline = station.Mode == "StarCloudPrnt" && station.CloudPrntLastPollAt >= now.AddSeconds(-45)`.

Computed `CloudPrntHealth`:
- `"awaiting-setup"` when `CloudPrntLastPollAt == null`
- `"offline"` when `!CloudPrntOnline`
- `"error"` when `CloudPrntPaperEmpty || CloudPrntCoverOpen || CloudPrntCutterError || CloudPrntPaperJam` or latest `statusCode` starts with `4xx`/`5xx`
- `"warning"` when `CloudPrntPaperLow` or `LastError != null`
- `"online"` otherwise

### Shared Station-Targeted Mode Helper
Update `PrintingControllerBase` and `PrintingController` so `IsStationTargeted(PrintStation s) => s.Mode is "PrintBridge" or "StarCloudPrnt"` replaces hardcoded `s.Mode == "PrintBridge"` checks for:
- `AutomaticDeduplicationKey` (`auto:{orderId:N}:{ticketRevision}:station:{stationKey}`)
- `Target(job, station)`
- `Enqueue(station, ...)` (category filtering + station suffix dedup)
- `ReprintOrder` (unknown-delivery conflict + `no_matching_items` guard)
- `Resolve` (`no_matching_items` guard)
- `PrintingController.UpsertStation` & `ClaimJobs` (return `409 Conflict` for both `"PrintBridge"` and `"StarCloudPrnt"`).

## 3. Raster Rendering Extensions (`EscPosRasterRenderer.cs`)

Preserve existing ESC/POS `RenderKitchenTicket`, `RenderReceipt`, `RenderTestTicket`, and `RenderPreviewPng` behavior unchanged. Add Star CloudPRNT outputs sharing the exact same `Rasterize(...)` monochrome 1-bit pixel bands (576 dots for 80mm, 384 dots for 58mm):

- `byte[] RenderTicketPng(RasterTicket ticket)` / `RenderTestTicketPng(PrintStation station)` — 1-bit monochrome PNG (`image/png`). Test ticket subtitle shows `"Star CloudPRNT Check"` when `station.Mode == "StarCloudPrnt"`.
- `RasterPayload RenderStarPrntRaster(RasterTicket ticket)` / `RenderTestTicketStarPrnt(PrintStation station)` — StarPRNT command stream (`application/vnd.star.starprnt`), **not** ESC/POS `GS v 0`:
  - `ESC @` (`1B 40`) initialize
  - Optional Star buzzer when `BeepOnPrint`: `ESC GS BEL 0x01 0x02 0x02` (`1B 1D 07 01 02 02`)
  - Raster graphics chunks (max 128 rows per chunk): Star `ESC GS S 0x01 xL xH yL yH 0x00 <bitmap>` (`x` = bytes per row LE16, `y` = chunk rows LE16)
  - Paper feed: `ESC d 0x04` (`1B 64 04`)
  - Optional partial cut when `CutPaper`: `ESC d 0x02` (`1B 64 02`)
  - Optional cash drawer pulse when `OpenCashDrawer`: `BEL` (`0x07`)
- When serving `image/png` on `GET`, attach official Star CloudPRNT HTTP control headers (without embedding ESC commands in the image):
  - `X-Star-Cut`: `partial; feed=true` if `CutPaper`, else `none; feed=true`
  - `X-Star-Buzzerstartpattern`: `1` if `BeepOnPrint` (omit otherwise)
  - `X-Star-CashDrawer`: `start` if `OpenCashDrawer`, else `none`

## 4. Star CloudPRNT Protocol Endpoints (`[AllowAnonymous]`)

Base route: `/api/printing/star-cloudprnt/{token}`
- Authenticate purely by matching `token` (64 ASCII hex chars) via SHA-256 hash against `PrintStations.CloudPrntTokenHash` (`Mode == "StarCloudPrnt"`) using `CryptographicOperations.FixedTimeEquals`. Return `401 Unauthorized` if missing/invalid (never echo the token in bodies/errors).
- Do NOT apply `RateLimitPolicies.Authentication` (10/min would break 1–5s printer polling).
- MAC check: if query `mac` or body `printerMAC` is provided and `CloudPrntLockMac` is true and `CloudPrntPrinterMac` is already set and differs (after normalizing to `XX:XX:XX:XX:XX:XX`), return `403 Forbidden`.
- Supported server media types (preference order): `["image/png", "application/vnd.star.starprnt"]`.

### `POST /api/printing/star-cloudprnt/{token}` (Status Poll)
Accepts tolerant JSON body (case-insensitive):
- `printerMAC` (`string?`)
- `statusCode` (`string?`, e.g. `"200 OK"`, `"410 Out of Paper"`, `"420 Cover Open"`)
- `status` (`string?`, raw Star ASB hex bytes e.g. `"23 86 00 00 00 00 00 00 00"`)
- `printingInProgress` (`bool?`)
- `mediaTypes` (`string[]?`)
- `clientAction` (`[{ request: string, result: string }]?`)

Behavior:
1. Validate token & optional MAC lock. Auto-record `CloudPrntPrinterMac` if empty and incoming MAC is valid.
2. Parse `statusCode` (primary portable source) + raw ASB hex `status` via `StarCloudPrntStatusParser` into flags (`PaperLow`, `PaperEmpty`, `CoverOpen`, `CutterError`, `PaperJam`, `PrintingInProgress`, `IsReadyToPrint`, summary string).
3. Parse `clientAction` results (`ClientType`, `ClientVersion`, `GetPollInterval`, `Encodings`) into station fields. Normalize semicolon-separated `Encodings` or body `mediaTypes` into `CloudPrntMediaTypesJson`.
4. Update `LastSeenAt = CloudPrntLastPollAt = now`, `PrinterStatus`, `LastError` (for hardware errors; clear hardware error when back to ready).
5. Run `Sweep(station.RestaurantId, now, ct)`.
6. If `station.AutoPrintEnabled`, run `Enqueue(station, now, ct)`.
7. Negotiate `mediaTypes`: intersect `["image/png", "application/vnd.star.starprnt"]` with printer's reported media types (if non-empty). If printer reported a non-empty list with ZERO overlap (e.g. `["text/plain"]`), do NOT offer a job (`jobReady: false`), set `LastError` to explain incompatibility.
8. Include `clientAction` metadata request (`ClientType`, `ClientVersion`, `GetPollInterval`, `Encodings`) in the response if metadata is missing or `CloudPrntInfoRequestedAt` is older than 10 minutes (updating `CloudPrntInfoRequestedAt = now`).
9. **Hardware & in-flight gate**: If `!status.IsReadyToPrint || printingInProgress == true` OR any `PrintJob` targeting this station is currently in `Sending`/`SpoolAccepted`/`PrinterResponded` (with unexpired lease) OR a test ticket is currently `"Sending"`, return `{ jobReady: false, clientAction? }`.
10. **Claiming (relational Serializable transaction)**:
    - If a `PrintJob` targeting this station is already `Claimed` with unexpired lease -> re-offer `{ jobReady: true, jobToken: job.LeaseToken.Value.ToString("N"), mediaTypes, clientAction? }` (idempotent).
    - Else if `station.PendingTestId is Guid testId && station.LastTestStatus is "Pending" or "Claimed"` -> mark `"Claimed"` and offer `{ jobReady: true, jobToken: "test_" + testId.ToString("N"), mediaTypes, clientAction? }`.
    - Else pick oldest eligible `PrintJob` (`TargetStationId == station.Id`, respecting `AutoPrintEnabled` for `Automatic` jobs, `Pending` / due `Failed` / expired `Claimed`). If `Ticket(...) == null`, cancel with `"No matching items for this station."` and continue. Call `Claim(job, station, now)` and return `{ jobReady: true, jobToken: job.LeaseToken.Value.ToString("N"), mediaTypes, clientAction? }`.
    - Never return ESC/POS or plain text.

### `GET /api/printing/star-cloudprnt/{token}?uid=&type=&mac=&token=<jobToken>` (Fetch Payload)
1. Validate station token & optional MAC lock.
2. Determine requested media type from query `type` (URL-decoded, strip parameters like `;charset=...`), falling back to `Accept` header, defaulting to `"image/png"` only if omitted. Reject anything other than `"image/png"` or `"application/vnd.star.starprnt"` with `415 Unsupported Media Type`.
3. Look up `token` query parameter (fallback `X-Star-Token` header if present):
   - Test ticket: `test_<guidN>` matching `station.PendingTestId` with `LastTestStatus` in `("Pending", "Claimed")`. Transition `LastTestStatus = "Sending"`, render test ticket in requested media type, return bytes with appropriate `Content-Type` and Star headers (for PNG).
   - Real job: GUID matching `job.LeaseToken` on a job with `TargetStationId == station.Id`. Must be `State == Claimed` and `LeaseExpiresAt > now` (otherwise `409 Conflict` / `404 Not Found` so a second `GET` in `Sending` never double-prints).
   - Render ticket in requested media type, set `State = Sending`, `SendStartedAt = now`, `TransportAttemptId = Guid.NewGuid()`, `LeaseExpiresAt = now.Add(JobLeaseDuration)`, `PayloadSha256 = sha256`, save atomically (`SaveChangesAsync` inside concurrency protection), and return payload bytes with `Cache-Control: no-store`, `Content-Type`, and (for `image/png`) `X-Star-Cut`, `X-Star-Buzzerstartpattern`, `X-Star-CashDrawer`.

### `DELETE /api/printing/star-cloudprnt/{token}?uid=&type=&mac=&token=<jobToken>&code=<code>` (Print Confirmation)
1. Validate station token & optional MAC lock. Parse `code` (URL-decoded; extract leading 3-digit status code number if present, e.g. `"200 OK"` -> `200`).
2. Match `token` (query `token` or header `X-Star-Token`):
   - Test ticket (`test_<guidN>` matching `station.PendingTestId`):
     - `2xx` -> `LastTestStatus = "Completed"`, `LastTestError = null`, `PendingTestId = null`, `LastTestAt = now`, `LastSuccessfulPrintAt = now`.
     - `510` / `520` / `4xx` / `5xx` / unknown -> `LastTestStatus = LastTestStatus == "Sending" && code is not (510 or 520) ? "UnknownNeedsManualCheck" : "Failed"`, `LastTestError = formattedCode`, `PendingTestId = null`, `LastTestAt = now`.
     - Return `200 OK`.
   - Real job (matching `LeaseToken` OR `LastLeaseToken` with `TargetStationId == station.Id`):
     - **`2xx`**: If already `Completed`, return `200 OK` (`idempotent: true`). If `Claimed` / `Sending` / `SpoolAccepted` / `PrinterResponded` / `UnknownNeedsManualCheck`, mark `Completed`, set `CompletedAt = station.LastSuccessfulPrintAt = now`, clear `LastError` (do not wipe paper-low flag), clear lease (`LastLeaseToken` preserved), return `200 OK`.
     - **`510` (Media incompatible)**: Move to `DeadLetter` (never retry endlessly on bad format), record diagnostic error, clear lease, return `200 OK`.
     - **`520` (Download error/timeout — job not downloaded/printed)**: If `State is Claimed or Sending`, mark `Failed` with exponential backoff (or `DeadLetter` if `Attempts >= MaximumAutomaticAttempts`), clear lease, return `200 OK`.
     - **`410` (Paper empty), `420` (Cover open), other `4xx`/`5xx`, missing/unknown code**:
       - If `State == Claimed` (never downloaded via `GET`): safe to mark `Failed` with retry backoff and clear lease.
       - If `State is Sending or SpoolAccepted or PrinterResponded`: transition to **`UnknownNeedsManualCheck`** (physical output unknown!), record `LastError` with the exact Star `code`, clear lease (keeping `LastLeaseToken`).
       - If already `UnknownNeedsManualCheck` / `Completed` / `Cancelled` / `DeadLetter`: leave state unchanged, return `200 OK` (idempotent).
   - If `token` is unknown / mismatched: return `404 Not Found`.

## 5. Staff Management API (`/api/printing/cloudprnt/...`, `AuthorizationPolicies.StaffApi`)

All JSON uses ASP.NET Core default camelCase.

- `GET /api/printing/cloudprnt/overview?restaurantId=`
  -> `{ stations: PrintStationResponse[], supportedMediaTypes: ["image/png", "application/vnd.star.starprnt"] }`
- `PUT /api/printing/cloudprnt/stations/{stationKey}`
  - Req (`CloudPrntStationRequest`):
    `{ stationKey, restaurantId?, name, stationRole, autoPrintEnabled, paperWidthMm, cutPaper, beepOnPrint, openCashDrawer, printerMac?, lockMac?, routingCategoryIds?: string[] }`
  - Res (`Cache-Control: no-store`):
    `{ station: PrintStationResponse, serverUrl: string | null, endpointPath: string | null, tokenCreated: boolean }`
    (`serverUrl` and `endpointPath` are populated ONLY when a new station is created; `null` on updates to existing stations.)
  - Conflicts: `409 Conflict` (`code: "station_mode_conflict"`) if `stationKey` belongs to another mode.
- `POST /api/printing/cloudprnt/stations/{stationKey}/rotate-token`
  - Req: `{ restaurantId? }`
  - Res (`Cache-Control: no-store`):
    `{ station: PrintStationResponse, serverUrl: string, endpointPath: string, rotatedAt: string }`
- `DELETE /api/printing/cloudprnt/stations/{stationKey}?restaurantId=`
  - Same `409 Conflict` (`code: "station_has_open_jobs"`) guard as Print Bridge. Returns `204 No Content`.
- `POST /api/printing/cloudprnt/stations/{stationKey}/test`
  - Req: `{ restaurantId? }`
  - Returns `{ testId, stationKey, requestedAt, station: PrintStationResponse }`. (`409 Conflict` `code: "test_already_pending"` if a test is already `Pending`/`Claimed`/`Sending`.)

### Extended `PrintStationResponse` Fields (additive, backwards-compatible)
- `cloudPrntOnline` (`bool`)
- `cloudPrntHealth` (`"awaiting-setup" | "online" | "warning" | "error" | "offline" | null`)
- `cloudPrntTokenPrefix` (`string?`)
- `cloudPrntTokenRotatedAt` (`DateTime?`)
- `cloudPrntEndpointHint` (`string?` — e.g. `"/api/printing/star-cloudprnt/a1b2c3d4••••••••"`)
- `cloudPrntPrinterMac` (`string?`)
- `cloudPrntLockMac` (`bool`)
- `cloudPrntStatusCode` (`string?`)
- `cloudPrntRawStatus` (`string?`)
- `cloudPrntPaperLow` (`bool`)
- `cloudPrntPaperEmpty` (`bool`)
- `cloudPrntCoverOpen` (`bool`)
- `cloudPrntCutterError` (`bool`)
- `cloudPrntPaperJam` (`bool`)
- `cloudPrntPrintingInProgress` (`bool`)
- `cloudPrntFirmwareVersion` (`string?`)
- `cloudPrntModel` (`string?`)
- `cloudPrntPollIntervalSeconds` (`int?`)
- `cloudPrntMediaTypes` (`string[]`)
- `cloudPrntLastPollAt` (`DateTime?`)

## 6. Star CloudPRNT Simulator (`tools/DineFlow.StarCloudPrntSimulator`)

Cross-platform `.NET 8` CLI simulating real Star mC-Print3 / TSP143III behavior:
- Flags: `--url <serverUrl>`, `--mac <mac>`, `--model <model>`, `--firmware <version>`, `--poll-seconds <n>`, `--media-types <csv>` (default `image/png,application/vnd.star.starprnt`), `--out <dir>` (saves downloaded PNGs + `.json` metadata, and saves raw `.starprnt` + decoded note if StarPRNT raster requested), `--once` (run a single poll/print cycle and exit cleanly for scripted verification), `--cycles <n>`, `--fault <none|paper-empty|paper-low|cover-open|cutter-error|download-fail|media-reject|drop-delete|error-after-get>`.
- Also supports reporting `clientAction` responses (`ClientType`, `ClientVersion`, `GetPollInterval`, `Encodings`) exactly like real Star firmware!
- Fault behaviors:
  - `paper-empty`: reports `statusCode: "410 Out of Paper"` + ASB hex flag on POST.
  - `paper-low`: reports `statusCode: "211 Paper Near End"` on POST, still downloads & prints normally with `DELETE code=200 OK`.
  - `cover-open`: reports `statusCode: "420 Cover Open"` + ASB hex flag on POST.
  - `cutter-error`: reports `statusCode: "430 Cutter Error"` + ASB hex flag on POST.
  - `download-fail`: after POST returns `jobReady: true`, sends `DELETE?code=520%20Download%20Timeout` without printing (triggers safe retry).
  - `media-reject`: sends `DELETE?code=510%20Media%20Compatibility%20Error` (triggers `DeadLetter`).
  - `drop-delete`: executes `GET` and saves the PNG receipt locally, then intentionally skips `DELETE` (triggers lease-timeout -> `UnknownNeedsManualCheck`).
  - `error-after-get`: executes `GET` and saves the PNG receipt locally, then sends `DELETE?code=410%20Out%20of%20Paper` (triggers `UnknownNeedsManualCheck`).
