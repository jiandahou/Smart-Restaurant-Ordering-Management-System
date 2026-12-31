# DineFlow Print Bridge

The agent needs outbound access to the DineFlow API and access to the configured network or local printers. It runs without a browser or a local HTTP listener. Run the following from this directory.

## Build and pair

```sh
dotnet publish -c Release -r osx-arm64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
dotnet publish -c Release -r linux-arm64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
```

Copy the executable from `bin/Release/net8.0/<rid>/publish/`. Create a pairing code in restaurant printing settings. Run as the account that will run the service.

```sh
./DineFlow.PrintBridgeAgent pair --server https://api.example.com --code DF-XXXX-XXXX --name Kitchen
./DineFlow.PrintBridgeAgent status
./DineFlow.PrintBridgeAgent run --once
./DineFlow.PrintBridgeAgent run --poll-seconds 3 --heartbeat-seconds 15
```

Assign stations to the paired device in printing settings and send a test ticket. Use the API origin without `/api`. Loopback HTTP is supported. Non-loopback HTTP requires `--allow-insecure-http` on each connection and exposes credentials on the network. A run-time `--server` override sends the device credential to that server, so use only trusted destinations.

Pair, status, run and install-autostart accept `--data-dir DIR` (default is DineFlowPrintBridge under the account's LocalApplicationData). Use one persistent private directory per agent. Protect device.json and ledger.json with account-only ACLs on Windows. POSIX files are created with mode 0600. Stop the service before pairing again. Revoke lost devices from the staff UI.

## Choose a printer transport

Run discovery as the service account on the bridge machine. It works without pairing and does not open the listed printers or send tickets.

```sh
./DineFlow.PrintBridgeAgent list-devices
```

| Transport | Printer host | Printer port |
| --- | --- | --- |
| `Tcp9100` (default) | IP address or DNS name | TCP port 1–65535, usually 9100 |
| `SerialBluetooth` | Paired Bluetooth SPP or USB serial port such as `COM4`, `/dev/cu.StarMicronics`, `/dev/rfcomm0` or `/dev/ttyUSB0` | Baud rate 1200–921600, default 9600 if empty or zero |
| `Usb` | Installed queue name such as `star` or `POS80 Printer`, or a Linux raw printer device such as `/dev/usb/lp0` | Leave empty or use zero |

Pair Bluetooth in the OS first and select the outgoing serial port. Match the printer's baud rate. Serial uses 8 data bits, no parity, one stop bit and enabled DTR/RTS. The agent closes the port after each ticket.

For USB, install a queue that accepts raw ESC/POS bytes. On macOS and Linux the agent checks the queue with `lpstat -p` and submits with `lp -d QUEUE -o raw`. On Windows, copy the exact name from Settings → Printers & scanners. The agent uses the Windows RAW spooler. For direct Linux device output, give the service account write access and avoid sharing the device with an active queue. Use a single destination per physical printer.

## Printer timing

The HS-M80 (ATBM1.0.0) can still be printing after TCP accepts a ticket. The agent waits **5,000 ms** after a send finishes before opening the next connection to the same case-insensitive transport, host and port. Orders, reprints and test tickets share this queue. Use the same host spelling across stations because DNS aliases and IP addresses have separate queues. Cooldowns are held in memory and reset on restart.

Set `run --cooldown-ms 5000` or `DINEFLOW_BRIDGE_COOLDOWN_MS=5000`. The command-line value takes precedence. Values are clamped to 0–60,000 ms. Zero disables the cooldown.

Different printers can send concurrently. The agent limits new claims based on the busiest queue to leave time on the 90-second lease. It waits before connecting and reporting Sending, which renews the lease. Each TCP write is at most 2,048 bytes with 15 ms between writes. After flushing, the agent shuts down the TCP send side and waits 250 ms before closing to give the final cut command time to drain.

## Startup

Place the published executable in its permanent location and pair first. Use the same account and data directory for installation. Preview the registration before installing. Stop any manually started copy before a real install so it releases the agent lock.

```sh
./DineFlow.PrintBridgeAgent install-autostart --data-dir "/path/to/bridge data" --cooldown-ms 5000 --dry-run
./DineFlow.PrintBridgeAgent install-autostart --data-dir "/path/to/bridge data" --cooldown-ms 5000
./DineFlow.PrintBridgeAgent uninstall-autostart --dry-run
./DineFlow.PrintBridgeAgent uninstall-autostart
```

Installation requires an existing `device.json`, even with `--dry-run`. Both `--data-dir DIR` and `--cooldown-ms MS` are optional. Add `--allow-insecure-http` at install time only if needed for a trusted non-loopback HTTP server. The registration launches the current executable with `run`, the absolute data directory and the supplied runtime options. Dry runs print the proposed changes without writing files or invoking service managers.

* macOS loads `~/Library/LaunchAgents/com.dineflow.printbridge.plist` in the current GUI session, starts at login and keeps the agent running. Check `stdout.log` and `stderr.log` in the data directory.
* Linux enables and starts `~/.config/systemd/user/dineflow-print-bridge.service` with the user manager. UID 0 installs a system service under `/etc/systemd/system/` running as root. Both restart after five seconds on exit.
* Windows registers the interactive task `DineFlowPrintBridge` for the current account. It starts at logon. Avoid percent signs in paths because Task Scheduler expands environment variables.

Use the same account to uninstall. Uninstallation stops the launchd or systemd job, or deletes the Windows task without stopping an already running instance. It preserves pairing, ledger and logs. Uninstall before moving the executable or changing startup options.

## Delivery and test-only fault injection

A refused connection, missing queue or device open failure is retryable for orders. After the server accepts Sending, the agent persists Sending before the first write. A crash there requires physical inspection. Successful writes become BytesWritten before Completed is sent. On restart the agent resends outstanding acknowledgements without opening the printer. Acknowledged IDs stay in the ledger. Keep the ledger across restarts and upgrades. Completion means a local write or queue submission succeeded. Check the printer for actual paper output. For an intentional second copy use Resolve → Reprint to obtain a new ID.

For automated tests only, create a marker file and run with `--drop-next-ack-file PATH`. The next successfully written order consumes the marker and skips one ACK. Alternatively use `--drop-next-ack` or `DINEFLOW_BRIDGE_DROP_ACK_ONCE=1` for one skip per process. Run once with the fault, then once normally and verify one PNG in the simulator. Use a fresh test order for each fault.
