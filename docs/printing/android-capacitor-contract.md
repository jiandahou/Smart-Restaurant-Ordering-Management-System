# DineFlow Android Capacitor Merchant App — Architecture & Plugin Contract

Single source of truth shared between **Gemini (Commander & Frontend Lead)** and **GPT-6.3 Astra (Native Android Plugin & Backend Engineer)**.

## 1. Goals & Scope

- Deliver an **Android-only** Capacitor APK (`com.dineflow.merchant`, app name `DineFlow`) that lets Android phones/tablets silently print to commodity ~80 AUD thermal printers over **LAN TCP `9100`**, **Classic Bluetooth SPP (RFCOMM)**, or **USB OTG (Bulk OUT)** — zero bridge box, zero PC, zero RawBT, zero App Store tax.
- Can operate as a **dedicated on-screen print station** (Android Foreground Service + WakeLock/WifiLock + battery optimization guidance) even when locked or backgrounded.
- **Strictly Android-only**: do **not** install `@capacitor/ios` or create any `ios/` / Xcode project.
- **Zero native receipt layout / CJK encoding**: strictly reuse server-rendered ESC/POS raster bitmaps (`GS v 0`) from `EscPosRasterRenderer.cs` and the existing `PrintBridge` claim/ACK/`UnknownNeedsManualCheck` queue and ledger semantics.
- **Zero conflict with web browsers**: pure browser access to `frontend/dineflow-web` remains unchanged; the Android Direct option and panel appear only inside Capacitor Android.

## 2. Backend Alignment (Minimal, Zero EF Migrations)

Reuse existing `PrintBridgeDevices`, `PrintStations`, `PrintJobs`, `PrintBridgeController`, `PrintBridgeAuthService`, and `EscPosRasterRenderer` unchanged (zero schema migrations!).

### 2.1 New Staff Endpoint (`PrintingController.cs`)
- `POST /api/printing/raster/test-ticket` (`AuthorizationPolicies.StaffApi`)
  - Purpose: let staff immediately send a server-rendered Chinese + English ESC/POS raster test ticket directly through the Android plugin (`TCP 9100` / `Bluetooth SPP` / `USB OTG`) **before** saving or assigning a station.
  - Request (`RasterTestTicketRequest`):
    ```json
    {
      "restaurantId": "optional-guid",
      "paperWidthMm": 80,
      "title": "DineFlow Android Test",
      "subtitle": "Optional line",
      "transportLabel": "Tcp9100 192.168.0.15:9100",
      "cutPaper": true,
      "beepOnPrint": true,
      "openCashDrawer": false
    }
    ```
    - Validation: `paperWidthMm` must be `58` or `80` (default `80`; reject others with `400 Bad Request`).
    - If `restaurantId` is supplied, validate access via `ResolveRestaurantAsync`.
  - Response (`200 OK`, `Cache-Control: no-store`):
    ```json
    {
      "payloadBase64": "<base64 ESC/POS GS v 0 bytes>",
      "payloadSha256": "<64-char uppercase or lowercase hex SHA-256>",
      "paperWidthMm": 80,
      "byteCount": 12345
    }
    ```
  - Implementation: constructs a `PrintStation` / `RasterTicket` (reusing `EscPosRasterRenderer.RenderTestTicket` or a `RasterTicket` with English + Chinese sample text) — never duplicates ESC/POS byte encoding.

### 2.2 CORS Update (`Program.cs`)
- Add `"https://localhost"` (Capacitor Android default WebView origin) to `GetConfiguredCorsOrigins` in `Program.cs` so the bundled Android WebView can call the backend API and SignalR hub with Bearer JWT auth without needing a hacky global wildcard origin.
- Keep `CORS_ALLOWED_ORIGINS` env var support unchanged.

### 2.3 Existing `PrintBridge` Endpoint Reuse
- Pairing: `POST /api/printing/bridge/pairing-codes` (Staff JWT) -> `POST /api/printing/bridge/agent/pair` (`platform: "android-capacitor"`).
- Heartbeat: `POST /api/printing/bridge/agent/heartbeat` (Device Bearer token).
- Claim: `POST /api/printing/bridge/agent/jobs/claim` -> returns `jobs[]` and `testTickets[]` with `transport`, `printerHost`, `printerPort`, `payloadBase64`, `payloadSha256`.
- Status: `POST /api/printing/bridge/agent/jobs/{jobId}/status` -> `Sending`, `Completed` (idempotent late ACK), `Failed` (only when `bytesSent == 0`), `UnknownNeedsManualCheck`.
- Test status: `POST /api/printing/bridge/agent/tests/{testId}/status` -> `Completed`, `Failed`, `UnknownNeedsManualCheck`.
- `printerHost` conventions (all already pass `PrintBridgeController.Upsert` validation with zero controller changes!):
  - `Tcp9100`: IP/hostname (e.g. `192.168.0.15`), `printerPort`: `1..65535` (default `9100`).
  - `SerialBluetooth`: paired Bluetooth MAC address (e.g. `AA:BB:CC:DD:EE:FF`), `printerPort`: `null` (server defaults `9600`, ignored by Android RFCOMM).
  - `Usb`: stable USB printer key `vid:pid` or `vid:pid:serial` in lowercase hex (e.g. `0416:5011` or `0416:5011:sn123`), `printerPort`: `null`.

## 3. Hardware Pacing & Anti-Double-Print Rules (Inherited from HS-M80)

From `docs/printing/hardware-pitfalls.md` (commit `fdf4428`):
- **TCP `9100` defaults**: `chunkSizeBytes = 2048`, `chunkDelayMs = 15`, `drainDelayMs = 250`, `cooldownMs = 5000`, `connectTimeoutMs = 5000`, `writeTimeoutMs = 30000`, `tcpNoDelay = true`, socket half-close (`shutdownOutput()`) + drain wait before close.
- **Bluetooth SPP (RFCOMM `00001101-0000-1000-8000-00805F9B2104`) defaults**: `chunkSizeBytes = 1024`, `chunkDelayMs = 20`, `drainDelayMs = 300`, `cooldownMs = 5000`, `connectTimeoutMs = 10000`, `writeTimeoutMs = 15000`.
- **USB OTG Bulk OUT defaults**: `chunkSizeBytes = 2048`, `chunkDelayMs = 10`, `drainDelayMs = 250`, `cooldownMs = 5000`, `connectTimeoutMs = 5000`, `writeTimeoutMs = 15000`.
- Validation clamps: `cooldownMs` `0..60000`, `chunkSizeBytes` `128..16384`, `chunkDelayMs` `0..500`, `drainDelayMs` `0..5000`.
- **Per-printer FIFO queue (`transport:host:port`)**:
  - Same printer executes strictly sequentially with `cooldownMs` between consecutive jobs (both Foreground Service jobs and manual `printRaw` calls share the same scheduler!).
  - Different printers (e.g., Kitchen vs Bar) execute concurrently without blocking each other.
  - A failed job never stalls subsequent jobs in the FIFO.
- **Lease-safe claim budgeting**: `capacity = max(1, 60_000 / (cooldownMs + 1_000))`, `maxJobs = min(5, capacity - busiestQueuePending)`.
- **Atomic durable ledger (`filesDir/print-station/ledger.json`)**:
  - Temp file + `fd.sync()` + atomic rename.
  - SHA-256 verification before connecting/writing.
  - Call `onBeforeWrite()` (report `Sending` + persist ledger `"Sending"`) **after** connection/interface open and **before** writing byte `0`.
  - Failure before `onBeforeWrite()` completes / `bytesSent == 0` -> report `Failed`.
  - Failure after writing may have started (`bytesSent > 0` or `onBeforeWrite()` fired) -> report `UnknownNeedsManualCheck`.
  - After all bytes flushed + drained -> persist `"BytesWritten"` -> report `Completed` -> persist `"Acked"` (or `"Closed"` on `404`/`409`).
  - Recovery on startup / each poll: stale `"Sending"` -> report `UnknownNeedsManualCheck`; `"BytesWritten"` -> idempotently report `Completed`.

## 4. Capacitor Plugin Contract: `DineFlowPrinter`

Package: `com.dineflow.merchant.printing` (lives inside `frontend/dineflow-web/android/app/src/main/java/com/dineflow/merchant/printing/`, registered in `MainActivity.kt`).

### 4.1 Methods

| Method | Input | Output |
|---|---|---|
| `getStatus()` | `{}` | `AndroidPrinterStatus` |
| `pairBridge(opts)` | `{ serverUrl: string, pairingCode: string, deviceName: string, allowInsecureHttp?: boolean, cooldownMs?: number, autoStartOnBoot?: boolean }` | `AndroidPrinterStatus` |
| `unpairBridge()` | `{}` | `AndroidPrinterStatus` |
| `updateServiceConfig(opts)` | `{ cooldownMs?: number, autoStartOnBoot?: boolean, keepScreenAwake?: boolean }` | `AndroidPrinterStatus` |
| `startService()` | `{}` | `AndroidPrinterStatus` |
| `stopService()` | `{}` | `AndroidPrinterStatus` |
| `runOnce()` | `{}` | `{ claimedJobs: number, claimedTests: number, completed: number, failed: number, unknown: number, lastError: string \| null }` |
| `requestPermissions()` | `{}` | `{ bluetoothConnect: boolean, bluetoothScan: boolean, notifications: boolean }` |
| `listBluetoothPrinters()` | `{}` | `{ printers: AndroidBluetoothPrinter[] }` |
| `listUsbPrinters()` | `{}` | `{ printers: AndroidUsbPrinter[] }` |
| `requestUsbPermission(opts)` | `{ key: string }` | `{ granted: boolean, key: string }` |
| `printRaw(opts)` | `{ transport: 'Tcp9100' \| 'SerialBluetooth' \| 'Usb', printerHost: string, printerPort?: number, payloadBase64: string, payloadSha256?: string, pacing?: Partial<EscPosPacingConfig> }` | `{ bytesSent: number, durationMs: number, transport: string, printerHost: string, printerPort: number, transportAttemptId: string }` |
| `isIgnoringBatteryOptimizations()` | `{}` | `{ ignoring: boolean }` |
| `openBatteryOptimizationSettings()` | `{}` | `{ opened: boolean }` |

### 4.2 Types

```ts
export type AndroidTransport = 'Tcp9100' | 'SerialBluetooth' | 'Usb'

export interface EscPosPacingConfig {
  chunkSizeBytes: number
  chunkDelayMs: number
  drainDelayMs: number
  cooldownMs: number
  connectTimeoutMs: number
  writeTimeoutMs: number
}

export interface AndroidPermissionStatus {
  bluetoothConnect: boolean
  bluetoothScan: boolean
  notifications: boolean
}

export interface AndroidAssignedStationSummary {
  stationKey: string
  name: string
  stationRole: string
  transport: string
  printerHost: string | null
  printerPort: number | null
  autoPrintEnabled: boolean
  paperWidthMm: number
}

export interface AndroidPrinterStatus {
  platform: 'android'
  apiLevel: number
  paired: boolean
  deviceId: string | null
  deviceName: string | null
  restaurantId: string | null
  restaurantName: string | null
  serverUrl: string | null
  pollIntervalSeconds: number
  heartbeatIntervalSeconds: number
  allowInsecureHttp: boolean
  cooldownMs: number
  autoStartOnBoot: boolean
  keepScreenAwake: boolean
  serviceRunning: boolean
  lastPollAt: string | null
  lastHeartbeatAt: string | null
  lastPrintAt: string | null
  lastError: string | null
  pendingQueueCount: number
  permissions: AndroidPermissionStatus
  ignoringBatteryOptimizations: boolean
  assignedStations: AndroidAssignedStationSummary[]
}

export interface AndroidBluetoothPrinter {
  name: string
  address: string
  bonded: boolean
  isLikelyPrinter: boolean
}

export interface AndroidUsbPrinter {
  deviceId: number
  deviceName: string
  vendorId: number
  productId: number
  manufacturerName: string | null
  productName: string | null
  serialNumber: string | null
  key: string // lowercase "vid:pid" or "vid:pid:serial"
  hasPermission: boolean
  isLikelyPrinter: boolean
  interfaceClass: number
  hasBulkOut: boolean
}
```

### 4.3 Events
- `serviceStatus`: emitted with `AndroidPrinterStatus` whenever Foreground Service starts, stops, completes a poll/heartbeat, or records an error.
- `printEvent`: emitted with `{ type: 'claimed' | 'sending' | 'completed' | 'failed' | 'unknown' | 'testCompleted' | 'testFailed', id: string, stationKey: string, detail?: string | null, error?: string | null }`.

## 5. Android Service & Security Details

- **Foreground Service (`DineFlowPrintService`)**:
  - `android:foregroundServiceType="specialUse"` with `<property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Dedicated restaurant thermal printer polling and local receipt output" />` so TCP-only restaurants do not crash on Android 14+ without BT/USB permissions and there is no 6-hour `dataSync` cutoff on Android 15+.
  - Holds `PowerManager.PARTIAL_WAKE_LOCK` and `WifiManager.WifiLock` while running; releases both in `onDestroy()`.
  - Persistent notification on channel `dineflow_print_station`: title `"DineFlow 自动出票运行中"`, live status subtext, Stop action button, tap opens `MainActivity`.
  - `START_STICKY`.
  - Optional `BootReceiver` restarts the service on `BOOT_COMPLETED` only when `paired && autoStartOnBoot`.
- **Credential Storage**:
  - `android:allowBackup="false"` on `<application>`.
  - `DeviceCredentialStore` encrypts `deviceToken` with Android Keystore AES-256-GCM before storing in `MODE_PRIVATE` `SharedPreferences` (never logs or exposes plaintext `deviceToken` back to JS).
- **Network Safety**:
  - `BridgeAgentClient` requires `https://` unless loopback (`localhost`, `127.0.0.1`, `::1`, `10.0.2.2`) or explicit `allowInsecureHttp: true`. Rejects HTTP redirects (`instanceFollowRedirects = false`).
  - Release build forbids cleartext HTTP; debug buildType includes `src/debug/res/xml/network_security_config.xml` and `usesCleartextTraffic="true"` for local simulator/dev testing.
- **USB Permission API 34+**:
  - Explicit package intent (`intent.setPackage(context.packageName)`) with `PendingIntent.FLAG_MUTABLE` on Android 12–16 (required by `UsbManager.requestPermission` so the system can populate `EXTRA_DEVICE` / `EXTRA_PERMISSION_GRANTED`). Register receiver with `RECEIVER_NOT_EXPORTED` on API 33+.
