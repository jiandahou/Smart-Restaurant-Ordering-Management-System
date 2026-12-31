# DineFlow Star CloudPRNT simulator

Build from the repository root with .NET 8. Use a dedicated test station. The simulator claims real jobs and its successful DELETE marks them printed.

```sh
dotnet build tools/DineFlow.StarCloudPrntSimulator
dotnet run --no-build --project tools/DineFlow.StarCloudPrntSimulator -- \
  --url "$CLOUDPRNT_URL" --mac 02:00:00:00:00:01 --cycles 2 --out /tmp/star-tickets
```

Set `CLOUDPRNT_URL` privately to the full station URL returned by creation or rotation. The URL is a credential and command-line arguments can be visible to other local processes. Use the final HTTPS endpoint directly. The simulator does not follow redirects.

Queue a test ticket in DineFlow before starting. The first poll advertises media types. The next poll returns any requested model, firmware, interval and encoding information. Use `--once` for one poll and optional download and confirmation, or omit both cycle options to run continuously.

| Option | Default |
| --- | --- |
| `--mac` | `02:00:00:00:00:01` |
| `--model` | `mC-Print3` |
| `--firmware` | `3.0` |
| `--poll-seconds` | `3` |
| `--media-types` | `image/png,application/vnd.star.starprnt` |
| `--out` | `tickets` |
| `--fault` | `none` |

Use `--media-types application/vnd.star.starprnt` to exercise the raster fallback. Each download writes a PNG or raw `.starprnt` file and a JSON sidecar with control headers and a decoded summary. Use `--media-types text/plain` to check that the server offers no tickets.

| Fault | Expected exchange |
| --- | --- |
| `none` | Download and confirm with 200 |
| `paper-low` | Report 211 and continue printing |
| `paper-empty`, `cover-open`, `cutter-error` | Report 410, 420 or 430 and the corresponding ASB flag |
| `download-fail` | Confirm with 520 before download |
| `media-reject` | Confirm with 510 before download |
| `drop-delete` | Save the payload and omit confirmation |
| `error-after-get` | Save the payload and report 410 |

Use a disposable **order job** to test lease expiry. After `drop-delete`, poll again after 90 seconds to trigger the sweep. The order job should require a manual check. Station test tickets have no job lease, so a dropped confirmation leaves the test in Sending and blocks further offers.
