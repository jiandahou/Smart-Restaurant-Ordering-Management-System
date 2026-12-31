# Virtual ESC/POS printers

```sh
dotnet run -- --ports 9101=kitchen,9102=bar --out ./tickets --host 127.0.0.1 --control-port 9199
curl http://127.0.0.1:9199/health
curl http://127.0.0.1:9199/tickets
curl http://127.0.0.1:9199/faults
curl -H 'Content-Type: application/json' -d '{"mode":"mid-stream-drop","failCount":1,"dropAfterBytes":2048}' http://127.0.0.1:9199/faults/9101
curl -H 'Content-Type: application/json' -d '{"mode":"refuse","durationMs":5000}' http://127.0.0.1:9199/faults/9102
curl -X POST http://127.0.0.1:9199/reset
```

Use a dedicated output directory. The HTTP control interface has no authentication. Keep the default loopback binding on shared networks. Configure the agent's stations with the TCP ports above. Each nonempty connection generates a PNG and JSON sidecar. Raster bands are stitched at native resolution. Paper motion outside the bitmap is omitted. Plain ASCII is a fallback for non-raster tickets.

* **none** resumes normal operation.
* **refuse** stops the listener for durationMs (1500 by default, 0 until reset). The OS refuses connections and the simulator cannot count attempts, so failCount is ignored.
* **hang** accepts and waits durationMs (1500 by default) without reading, then closes without a capture. Small writes can still fit in TCP buffers and appear successful.
* **mid-stream-drop** reads up to dropAfterBytes (2048 by default), resets the connection and saves a partial ticket when the threshold is reached. Use a payload several chunks larger than the threshold to observe a write error.
* hang and mid-stream-drop affect the next failCount accepted connections (one by default). Reset clears the in-memory ticket list and faults. It preserves files, sequence numbers and already accepted connections.
