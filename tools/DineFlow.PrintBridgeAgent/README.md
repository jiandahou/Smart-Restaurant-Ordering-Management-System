# DineFlow Print Bridge

The agent needs outbound access to the DineFlow API and TCP access to the configured printers. It runs without a browser or a local HTTP listener. Run the following from this directory.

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

All commands accept `--data-dir DIR` (default is DineFlowPrintBridge under the account's LocalApplicationData). Use one persistent private directory per agent. Protect device.json and ledger.json with account-only ACLs on Windows. POSIX files are created with mode 0600. Stop the service before pairing again. Revoke lost devices from the staff UI.

## Wi-Fi printer timing

The HS-M80 (ATBM1.0.0) can still be printing after TCP accepts a ticket. The agent waits **5,000 ms** after a send finishes before opening the next connection to the same case-insensitive host and port. Orders, reprints and test tickets share this queue. Use the same host spelling across stations because DNS aliases and IP addresses have separate queues. Cooldowns are held in memory and reset on restart.

Set `run --cooldown-ms 5000` or `DINEFLOW_BRIDGE_COOLDOWN_MS=5000`. The command-line value takes precedence. Values are clamped to 0–60,000 ms. Zero disables the cooldown.

Different printers can send concurrently. The agent limits new claims based on the busiest queue to leave time on the 90-second lease. It waits before connecting and reporting Sending, which renews the lease. Each write is at most 2,048 bytes with 15 ms between writes. After flushing, the agent shuts down the TCP send side and waits 250 ms before closing to give the final cut command time to drain.

## Startup

* Linux ARM64 — create a dedicated dineflow user and a private directory /var/lib/dineflow-print-bridge owned by that account. Install the binary at /opt/dineflow/DineFlow.PrintBridgeAgent. Pair as dineflow with `--data-dir /var/lib/dineflow-print-bridge`. Copy deploy/systemd/dineflow-print-bridge.service to /etc/systemd/system/, then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now dineflow-print-bridge`.
* macOS — install at /usr/local/bin/DineFlow.PrintBridgeAgent and pair using the default data directory. Copy deploy/launchd/com.dineflow.printbridge.plist to ~/Library/LaunchAgents/ and run `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.dineflow.printbridge.plist`. This runs at user login.
* Windows x64 — pair with `--data-dir C:\ProgramData\DineFlowBridge`. In Task Scheduler create a task under that account, select “Run whether user is logged on or not”, trigger at startup, and start the published .exe with arguments `run --data-dir C:\ProgramData\DineFlowBridge`. Disable the execution time limit, enable restart on failure, and select “Do not start a new instance”.

## Delivery and test-only fault injection

A refused connection is retryable. After the server accepts Sending, the agent persists Sending before the first write. A crash there requires physical inspection. Successful writes become BytesWritten before Completed is sent. On restart the agent resends outstanding acknowledgements without opening the printer. Acknowledged IDs stay in the ledger. Keep the ledger across restarts and upgrades. TCP success indicates a local write and flush, not proof of paper output. For an intentional second copy use Resolve → Reprint to obtain a new ID.

For automated tests only, create a marker file and run with `--drop-next-ack-file PATH`. The next successfully written order consumes the marker and skips one ACK. Alternatively use `--drop-next-ack` or `DINEFLOW_BRIDGE_DROP_ACK_ONCE=1` for one skip per process. Run once with the fault, then once normally and verify one PNG in the simulator. Use a fresh test order for each fault.
