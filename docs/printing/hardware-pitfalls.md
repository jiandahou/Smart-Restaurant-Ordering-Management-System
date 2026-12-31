# Thermal Printer Hardware Pitfalls & Field Notes

Real-world hardware issues discovered during physical testing of **DineFlow Print Bridge**, preserved so future printer work does not rediscover them.

---

## 1. Back-to-Back Burst Truncation & Merged Sheets (`HS-M80` / `ATBM1.0.0` Wi-Fi)

- **Date discovered**: 2026-12-31
- **Hardware**: HSPOS `HS-M80` (`System: TSP100`, `STAR & ESC/POS`, `ATBM1.0.0` 2.4 GHz Wi-Fi module, `TCP 9100`, 80 mm / 576 dots, auto-cutter + buzzer)
- **Symptom**:
  - During a rapid burst test, Ticket `005` (`~35 KB` raster) and Ticket `006` (`~25 KB` raster) were sent to `192.168.0.15:9100` **131 ms apart** (two consecutive TCP connections with `4096 B / 5 ms` writes and `0 ms` cooldown).
  - Ticket `005` printed cleanly and cut.
  - Ticket `006` printed only `KITCHEN` and the top ~2 mm of `006`, silently dropped the rest of its raster bands and its `GS V` cut command, and then Ticket `005 REPRINT` (6 s later) printed directly beneath it on the same uncut sheet.
- **Root cause**:
  - Low-cost LAN/Wi-Fi thermal printers (`ATBM1.0.0` / POS80 class) have small receive/print buffers (often 4–16 KB) and poor TCP flow-control/backpressure across consecutive connections.
  - Even though `FlushAsync` and socket close succeeded in ~130 ms, the physical thermal head needed ~1.5–3 s to finish printing and cutting Ticket `005`. Opening a second TCP 9100 connection immediately overflowed the printer's buffer and discarded the tail of Ticket `006`.
  - *(Note: the legacy QZ Tray path in `frontend/dineflow-web/src/lib/thermalPrinter.ts` had independently discovered the same constraint and used `networkPrinterCooldownMs = 5_000`.)*
- **Fix** (`tools/DineFlow.PrintBridgeAgent/Program.cs`, commit `fdf4428`):
  1. **Per-printer (`host:port`) FIFO queue + 5,000 ms cooldown** between consecutive jobs to the **same** printer (configurable via `--cooldown-ms` / `DINEFLOW_BRIDGE_COOLDOWN_MS`, clamped `0..60000`). Different printers (e.g., Kitchen vs Bar) run concurrently without blocking each other.
  2. **Gentler raster pacing**: `2048 B` chunks with `15 ms` inter-chunk delay (down from `4096 B / 5 ms`).
  3. **Clean TCP half-close drain**: `tcp.Client.Shutdown(SocketShutdown.Send)` followed by a `250 ms` drain wait before disposing the socket so trailing `GS V` cut commands are never dropped on close.
  4. **Lease-safe claim budgeting**: `capacity = max(1, 60_000 / (cooldownMs + 1_000))` so queued tickets cannot expire their 90 s server lease while waiting for same-printer cooldown.
- **Verification**: 3 simultaneous paid orders (`007`, `008`, `009`) printed ~5 s apart over Wi-Fi to the physical `HS-M80`; all 3 came out 100% intact with independent auto-cuts and zero truncation.

---

## 2. Other Real-Hardware Notes (`HS-M80` / Common 80 AUD LAN Printers)

- **2.4 GHz Wi-Fi only (`ATBM1.0.0`)**: Does not see 5 GHz SSIDs. Configure Wi-Fi via HSPOS `PrinterSettingTools` over Bluetooth (`Star Micronics`, PIN `0000`) or USB. Port `80` web admin is not exposed on this firmware.
- **Static DHCP reservation**: Always bind the printer's MAC address (`Ethernet ID` for wired, `WIFI ID` for wireless) to a fixed IP on the shop router so DHCP never drifts away from the configured station IP. Prefer wired Ethernet in production kitchens to avoid Wi-Fi interference.
- **Head-to-cutter offset**: `ESC d 4` placed the bottom order note ~3–4 mm from the cut line; bumped to `ESC d 5` in `EscPosRasterRenderer.cs` for comfortable margin.
- **Mixed CJK + English word wrap**: Per-character wrapping splits English words mid-word (`als`/`o`, `Unattende`/`d`). `EscPosRasterRenderer.cs` uses word-aware tokenization for ASCII words while preserving per-character wrapping for CJK.
- **Linux Docker CJK rendering**: `DineFlow.Api/Dockerfile` installs `fonts-wqy-zenhei` (~17 MB), verified on real thermal output with crisp Chinese + English + inverted monochrome allergen blocks.

---

## 3. Ongoing Verification: Idle Soak Test (15m → 30m → 60m)

To ensure Print Bridge does not exhibit the legacy browser/QZ "unresponsive after long idle" failure mode, run 15-minute, 30-minute, and 60-minute unattended idle intervals with zero open browser tabs and verify each wake-up ticket prints within one poll cycle.
