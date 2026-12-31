# DineFlow Print Bridge — Architecture & API Contract

Single source of truth shared between **Gemini (Commander & Frontend Lead)** and **GPT-6.3 Astra (Backend & .NET Agent Engineer)**.

## 1. Goals & Scope

- Replace QZ Tray + always-on laptop with **DineFlow Print Bridge**, a cross-platform `.NET 8` single-file agent running on a cheap local box (Raspberry Pi `linux-arm64`, mini PC `win-x64`, or macOS `osx-arm64` in dev), pushing server-rendered **ESC/POS raster bitmaps (`GS v 0`)** over LAN `TCP 9100`.
- Keep **QZ Tray / Browser / Web Serial / WebUSB / Web Bluetooth** fully working for smooth transition.
- Leave existing `tools/DineFlow.PrinterBridge/` (read-only Windows registry helper on `127.0.0.1:17891`) completely untouched.
- New tools live in:
  - `tools/DineFlow.PrintBridgeAgent/` — cross-platform `.NET 8` agent (`pair`, `run`, `status`).
  - `tools/DineFlow.ThermalPrinterSimulator/` — multi-port virtual TCP 9100 ESC/POS raster printer simulator decoding tickets to `.png` + `.json` metadata with dynamic fault injection.

## 2. Data Model Changes (`DineFlow.Infrastructure`)

### `PrintJobState` (preserve ints 0..8, append 9)
`Pending = 0`, `Claimed = 1`, `Sending = 2`, `SpoolAccepted = 3`, `PrinterResponded = 4`, `Completed = 5`, `Failed = 6`, `DeadLetter = 7`, `Cancelled = 8`, `UnknownNeedsManualCheck = 9`.

### `PrintBridgeDevice` (new table `PrintBridgeDevices`)
- `Id` (Guid PK)
- `RestaurantId` (Guid, indexed)
- `Name` (string 160)
- `DeviceTokenHash` (string 64, unique index — SHA-256 hex of opaque random token; never store plaintext token)
- `TokenPrefix` (string 16 — safe display prefix)
- `Platform` (string 80?)
- `AgentVersion` (string 40?)
- `Hostname` (string 160?)
- `LocalIpAddress` (string 64?)
- `LastHeartbeatAt` (DateTime?)
- `LastError` (string 2000?)
- `IsRevoked` (bool, default false)
- `RevokedAt` (DateTime?)
- `CreatedByUserId` (string 450?)
- `CreatedAt`, `UpdatedAt` (DateTime)

Online definition: `!IsRevoked && LastHeartbeatAt.HasValue && (now - LastHeartbeatAt.Value) <= TimeSpan.FromSeconds(45)`.

### `PrintBridgePairingCode` (new table `PrintBridgePairingCodes`)
- `Id` (Guid PK)
- `RestaurantId` (Guid, indexed)
- `CodeHash` (string 64, unique index — SHA-256 hex of normalized uppercase code without spaces/hyphens)
- `CodeHint` (string 16, e.g. `"DF-••••-9X2P"`)
- `Label` (string 160?)
- `ExpiresAt` (DateTime)
- `UsedAt` (DateTime?)
- `UsedByDeviceId` (Guid?)
- `CreatedByUserId` (string 450?)
- `CreatedAt` (DateTime)

### `PrintStation` new columns (backwards-compatible defaults)
- `Mode` (string 40, default `"QzTray"`): `"QzTray"` | `"PrintBridge"`
- `StationRole` (string 60, default `"kitchen"`): `"kitchen"` | `"bar"` | `"front-counter"` | `"all"`
- `Transport` (string 40, default `"Qz"`): `"Qz"` | `"Tcp9100"` | `"SerialBluetooth"` | `"Usb"`
- `PrinterHost` (string 255?) — LAN IP/host (`Tcp9100`), serial/Bluetooth port e.g. `COM4` / `/dev/rfcomm0` (`SerialBluetooth`), or OS queue / `/dev/usb/lp0` (`Usb`)
- `PrinterPort` (int?) — TCP port `1..65535` (`Tcp9100`), baud rate `1200..921600` (`SerialBluetooth`), or `null` (`Usb`)
- `PaperWidthMm` (int, default `80`): `58` or `80`
- `CutPaper` (bool, default `true`)
- `BeepOnPrint` (bool, default `false`)
- `OpenCashDrawer` (bool, default `false`)
- `BridgeDeviceId` (Guid?, FK to `PrintBridgeDevices.Id`, `OnDelete(DeleteBehavior.SetNull)`)
- `RoutingCategoryIdsJson` (string, default `"[]"`) — JSON array of `Guid` strings; empty array prints all items
- `PendingTestId` (Guid?)
- `PendingTestRequestedAt` (DateTime?)
- `PendingTestRequestedByUserId` (string 450?)
- `LastTestStatus` (string 40?)
- `LastTestError` (string 2000?)
- `LastTestAt` (DateTime?)

### `PrintJob` new columns (backwards-compatible defaults)
- `TargetStationId` (Guid?, FK to `PrintStations.Id`, `OnDelete(DeleteBehavior.SetNull)`)
- `TargetStationKey` (string 120?)
- `TargetStationRole` (string 60?)
- `SendStartedAt` (DateTime?)
- `TransportAttemptId` (Guid?)
- `LastLeaseToken` (Guid?) — preserved after lease clears for idempotent late `Completed` ACK reconciliation
- `PayloadSha256` (string 64?)
- `ResolvedByUserId` (string 450?)
- `ResolvedAt` (DateTime?)
- `ResolutionNote` (string 2000?)

## 3. Multi-Station Split Deduplication

- Legacy `QzTray` stations (`Mode == "QzTray"`): keep `auto:{orderId:N}:{ticketRevision}` so existing QZ browsers never duplicate-print and existing tests remain valid.
- `PrintBridge` stations (`Mode == "PrintBridge"`): `auto:{orderId:N}:{ticketRevision}:station:{stationKeyNormalized}` (strictly unique per `order + ticketRevision + target station`).
- Category filtering: when a station has non-empty `RoutingCategoryIdsJson`, look up `MenuItems.CategoryId` for `Order.OrderItems[*].MenuItemId`.
  - Only include matching items on that station's ticket.
  - Skip enqueueing a job for that station if the order has zero matching items.
  - Items with `MenuItemId == null` are included on `"kitchen"` / `"all"` stations (or any station with empty routing filter).
- Claim isolation:
  - A `PrintBridge` station ONLY claims jobs where `TargetStationId == station.Id` (never steals another station's ticket or legacy QZ jobs).
  - Legacy `QzTray` stations only claim jobs where `TargetStationId == null`.
- `Reprint` jobs use `reprint:{orderId:N}:{Guid.NewGuid():N}` and set `TargetStationId = station.Id` when targeting a `PrintBridge` station (keeping `TargetStationId = null` for legacy QZ stations).

## 4. Anti-Double-Print State Machine

1. **Before send (`Pending` / due `Failed` / expired `Claimed`)**: safe to claim and retry automatically.
2. **Entering `Sending`**: records `SendStartedAt = now`, sets `TransportAttemptId = request.TransportAttemptId ?? job.TransportAttemptId ?? Guid.NewGuid()`, extends lease.
3. **Expired lease in `Sending` / `SpoolAccepted` / `PrinterResponded`**:
   - Swept automatically during `ClaimJobs` (both QZ and Bridge agent) and before returning `GetJobs`.
   - Transitions to **`UnknownNeedsManualCheck`**, clears `LeaseToken`/`LeaseExpiresAt` while keeping `LastLeaseToken` and `TransportAttemptId`, clears `NextAttemptAt`, and sets an explicit detail instructing staff to verify the physical printer before reprinting. **Never auto-reclaimed or auto-reprinted.**
4. **Explicit `UnknownNeedsManualCheck` status from Agent**:
   - Reported whenever TCP write fails after connection/partial bytes may have been sent.
   - Clears active lease (preserving `LastLeaseToken` / `TransportAttemptId`), sets `NextAttemptAt = null`.
5. **Pre-write `Failed` from Agent**:
   - Reported only when TCP `ConnectAsync` failed/refused/timed out with **0 bytes written**.
   - Eligible for exponential backoff retry (up to 10 attempts, then `DeadLetter`).
6. **Idempotent Late Completion ACK**:
   - If the agent reports `Completed` with matching `LeaseToken`, `LastLeaseToken`, OR `TransportAttemptId`:
     - If already `Completed`, return `200 OK` with `idempotent: true`.
     - If currently `UnknownNeedsManualCheck`, reconcile cleanly to `Completed` (clearing `LastError`, setting `CompletedAt`, updating station `LastSuccessfulPrintAt`) and return `200 OK`.
7. **Manual Retry Guard**:
   - `POST /api/printing/jobs/{jobId}/retry` returns `409 Conflict` (`code: "manual_check_required"`) for `UnknownNeedsManualCheck` unless `{ confirmManualReprint: true }` is explicitly sent.
   - For legacy QZ jobs (`TargetStationId == null`), retry still sets `StationId = null`.
   - For PrintBridge jobs (`TargetStationId != null`), retry keeps `TargetStationId` & `StationId = TargetStationId` (unless overridden by optional `stationKey`).
8. **Manual Resolution (`POST /api/printing/jobs/{jobId}/resolve`)**:
   - Only valid when `State == UnknownNeedsManualCheck` (otherwise `409 Conflict`).
   - `action: "ConfirmPrinted"` -> sets `Completed`, records `ResolvedByUserId`, `ResolvedAt`, `ResolutionNote`.
   - `action: "Reprint"` -> sets original job `Cancelled` with resolution audit fields, creates a new `Pending` `Reprint` job for the original or requested `stationKey`, returns `{ resolvedJob, reprintJob }`.
   - `action: "Cancel"` -> sets `Cancelled` with resolution audit fields.

## 5. Server-Side ESC/POS Raster Rendering

- Implemented in `DineFlow.Infrastructure/Printing/EscPosRasterRenderer.cs` using `SkiaSharp` (MIT) + `SkiaSharp.NativeAssets.Linux.NoDependencies`.
- Paper widths:
  - `80mm`: `576` dots wide (72 bytes/row).
  - `58mm`: `384` dots wide (48 bytes/row).
- Monochrome 1-bit dithering/thresholding packed MSB-first into chunked `GS v 0` bands (max 128 rows per band to keep low-RAM printers happy).
- ESC/POS framing:
  - `ESC @` (init)
  - Optional `ESC B 0x02 0x04` (beep)
  - Chunked `GS v 0 0x00 xL xH yL yH <bitmap>` bands
  - Paper feed (`ESC d 0x04`)
  - Optional `GS V 0x41 0x00` (partial cut)
  - Optional `ESC p 0x00 0x19 0xFA` (cash drawer pulse)
- CJK + Latin font discovery order:
  1. `Printing:RasterFontPath` config / env var
  2. macOS: `STHeiti Medium.ttc`, `Hiragino Sans GB.ttc`, `Arial Unicode.ttf`, `PingFang.ttc`
  3. Linux: `NotoSansCJK-Regular.ttc`, `wqy-zenhei.ttc`, `DejaVuSans.ttf`
  4. Windows: `msyh.ttc`, `simsun.ttc`, `seguisym.ttf`
  5. `SKFontManager.Default.MatchCharacter('中')` fallback
- Renders kitchen tickets (with station banner e.g. `KITCHEN` / `BAR`, service code, order number, scope, revision, `REPRINT` badge when reprint, items + options + notes + allergen warnings, order note) and test tickets. Also exposes a `RenderReceipt(...)` helper ready for future front-counter / Star CloudPRNT integration.

## 6. HTTP API Endpoints

JSON uses ASP.NET Core default camelCase.

### Staff Endpoints (`AuthorizationPolicies.StaffApi`, `/api/printing/...`)
- Existing endpoints preserved:
  - `PUT /api/printing/stations/{stationKey}`
  - `POST /api/printing/jobs/claim` (adds `unknownNeedsManualCheckCount`)
  - `POST /api/printing/jobs/{jobId}/status` (adds `"UnknownNeedsManualCheck"` to allowed values)
  - `GET /api/printing/jobs` (adds `unknownNeedsManualCheckCount`; orders `UnknownNeedsManualCheck` first, then `Failed` / `DeadLetter`, then `UpdatedAt DESC`)
  - `POST /api/printing/orders/{orderId}/reprint`
  - `POST /api/printing/jobs/{jobId}/retry` (optional `confirmManualReprint`, `stationKey`)
- New endpoints:
  - `GET /api/printing/stations?restaurantId=` -> `{ stations: PrintStationResponse[] }`
  - `GET /api/printing/bridge/overview?restaurantId=` -> `{ devices: PrintBridgeDeviceResponse[], stations: PrintStationResponse[], activePairingCodes: PrintBridgePairingCodeResponse[] }`
  - `POST /api/printing/bridge/pairing-codes` body `{ restaurantId?, label?, ttlMinutes? }` -> `{ id, restaurantId, code, codeHint, label, expiresAt }`
  - `DELETE /api/printing/bridge/devices/{deviceId}?restaurantId=` -> `204 No Content`
  - `PUT /api/printing/bridge/stations/{stationKey}` body `{ stationKey, restaurantId?, name, stationRole, autoPrintEnabled, printerHost, printerPort, paperWidthMm, cutPaper, beepOnPrint, openCashDrawer, bridgeDeviceId?, routingCategoryIds?: string[] }` -> `PrintStationResponse`
  - `DELETE /api/printing/bridge/stations/{stationKey}?restaurantId=` -> `204 No Content`
  - `POST /api/printing/bridge/stations/{stationKey}/test` body `{ restaurantId? }` -> `{ testId, stationKey, requestedAt, station: PrintStationResponse }`
  - `POST /api/printing/jobs/{jobId}/resolve` body `{ action: "ConfirmPrinted" | "Reprint" | "Cancel", note?: string, stationKey?: string }` -> `{ resolvedJob: PrintJobResponse, reprintJob: PrintJobResponse | null }`
  - `GET /api/printing/jobs/{jobId}/raster-preview` -> `image/png`

### Extended Response Shapes
- `PrintStationResponse` adds:
  `mode`, `stationRole`, `transport`, `printerHost`, `printerPort`, `paperWidthMm`, `cutPaper`, `beepOnPrint`, `openCashDrawer`, `bridgeDeviceId`, `bridgeDeviceName`, `bridgeOnline`, `routingCategoryIds` (`string[]`), `pendingTestId`, `lastTestStatus`, `lastTestError`, `lastTestAt`.
- `PrintJobResponse` adds:
  `targetStationId`, `targetStationKey`, `targetStationRole`, `sendStartedAt`, `transportAttemptId`, `payloadSha256`, `resolvedAt`, `resolutionNote`, `requiresManualCheck` (`bool`).
- `PrintJobListResponse` & `ClaimPrintJobsResponse` add: `unknownNeedsManualCheckCount`.
- `PrintBridgeDeviceResponse`:
  `id`, `restaurantId`, `name`, `tokenPrefix`, `platform`, `agentVersion`, `hostname`, `localIpAddress`, `online`, `lastHeartbeatAt`, `lastError`, `isRevoked`, `revokedAt`, `createdAt`, `assignedStationCount`.
- `PrintBridgePairingCodeResponse`:
  `id`, `restaurantId`, `codeHint`, `label`, `expiresAt`, `createdAt`.

### Agent Endpoints (`/api/printing/bridge/agent/...`)
Authentication: Bearer opaque `DeviceToken` validated against `PrintBridgeDevices.DeviceTokenHash` (SHA-256 hex) with `!IsRevoked`. Never accepts staff JWTs.

- `POST /api/printing/bridge/agent/pair` (`[AllowAnonymous]`):
  - Req: `{ pairingCode, name, platform?, agentVersion?, hostname?, localIpAddress? }`
  - Res: `{ deviceId, restaurantId, restaurantName, deviceName, deviceToken, pollIntervalSeconds, heartbeatIntervalSeconds }`
- `POST /api/printing/bridge/agent/heartbeat`:
  - Req: `{ agentVersion?, hostname?, localIpAddress?, lastError?, stationStatuses?: [{ stationKey, printerStatus, lastError? }] }`
  - Res: `{ serverTimeUtc, deviceId, restaurantId, pollIntervalSeconds, heartbeatIntervalSeconds, assignedStations: PrintStationResponse[] }`
- `POST /api/printing/bridge/agent/jobs/claim`:
  - Req: `{ maxJobs?: 5 }`
  - Res: `{ serverTimeUtc, deviceId, restaurantId, unknownNeedsManualCheckCount, jobs: BridgeClaimedJobResponse[], testTickets: BridgeTestTicketResponse[] }`
  - `BridgeClaimedJobResponse`: `{ jobId, leaseToken, leaseExpiresAt, orderId, stationKey, printerHost, printerPort, payloadBase64, payloadSha256 }`
  - `BridgeTestTicketResponse`: `{ testId, stationKey, printerHost, printerPort, payloadBase64, payloadSha256 }`
  - Note: pairing code TTL defaults to 10 minutes (clamped 1–60); default poll interval is 3s; default heartbeat is 15s; online threshold is 45s.
  - Conflict codes (all include `message`): `device_required`, `station_has_open_jobs`, `no_matching_items`, `manual_check_required`, `print_job_lease_lost`, `station_lease_held`.
- `POST /api/printing/bridge/agent/jobs/{jobId}/status`:
  - Req: `{ leaseToken, transportAttemptId?, status, detail?, error?, bytesSent? }`
  - Res: `{ jobId, state, idempotent, updatedAt }`
- `POST /api/printing/bridge/agent/tests/{testId}/status`:
  - Req: `{ status: "Completed" | "Failed" | "UnknownNeedsManualCheck", error? }`
  - Res: `{ testId, status, updatedAt }`
