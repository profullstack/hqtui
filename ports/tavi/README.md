# HQTUI for Tavi

[Dashboard source](examples/dashboard.tavi) · [Language guide](https://hqtui.com/docs#tavi) · [Tavi](https://tavi.pit.world/)

Run the interactive dashboard with Git, curl, CMake 3.20+, a C11 compiler and a C++17 compiler. Linux collects live metrics. macOS defaults to simulated data. Press Tab to switch screens and q to quit.

```sh
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system tavi
```

Use `--mise tavi` to get pinned CMake, or append `--snapshot` for a reproducible text frame. Append `--snapshot --real` for one Linux sample. Rate counters can need a second sample, so use the interactive demo for traffic.

## Write a panel

```tavi
import { cpuPercent, memoryUsed, memoryTotal, meter, progress } from "hqtui"

print("CPU", meter(cpuPercent(), 100))
print("RAM", progress(memoryUsed(), memoryTotal()))
```

Edit [examples/dashboard.tavi](examples/dashboard.tavi). From the repository root, regenerate with [Tavi 0.2.8](https://tavi.pit.world/) and rebuild the dashboard.

```sh
sh ports/tavi/generate.sh
cmake -S ports/cpp -B ports/cpp/build-demo -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF
cmake --build ports/cpp/build-demo --target hqtui-demo-tavi --parallel 2
ports/cpp/build-demo/hqtui-demo-tavi --sim
```

The [native adapter](panel.cpp) feeds HQTUI's current sample to the Tavi kernel on every dashboard redraw. Numeric outputs become key/value rows. The meter and progress functions select HQTUI widgets. Memory and first-disk sizes use GiB, transfer rates use KiB/s, and uptime uses seconds. The sample fits seven rows at compact widths. Additional rows can be clipped.

This experimental binding covers the dashboard's first panel. HQTUI's shared C/C++ engine handles the rest of the screens, input, colors, layout and terminal restoration. Text input, HTML and chart outputs are outside this panel API. The generated C11 files let users run the demo without installing Tavi or Node. The standalone Tavi CLI has its own terminal renderer.

## Verify

```sh
sh ports/tavi/generate.sh --check
python3 ports/tavi/test.py ports/cpp/build-demo/hqtui-demo-tavi
```

The snapshot test checks the example's numbers at three sizes and opens every other screen. Update its expectations when changing the example.
