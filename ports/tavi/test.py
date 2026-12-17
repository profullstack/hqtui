"""Exercise the compiled Tavi kernel inside the real HQTUI renderer."""
import re
import subprocess
import sys


def snapshot(*args):
    return subprocess.check_output(
        [sys.argv[1], "--snapshot", *args], text=True, timeout=15
    )


for width, height in [(80, 30), (120, 36), (160, 48)]:
    frame = snapshot("--width", str(width), "--height", str(height))
    assert "Tavi" in frame
    # Check the first panel only, not matching values from System on the right.
    panel = "\n".join(line.split("│")[1] for line in frame.splitlines() if line.startswith("│"))
    for label, value in [("CPU", "48%"), ("RAM", "44%"), ("Cores", "12"),
                         ("Load 1m", "1.39"), ("Down KiB/s", "7706.44"),
                         ("Up KiB/s", "3171.91"), ("Uptime h", "2.57")]:
        assert re.search(re.escape(label) + r".*?" + re.escape(value) + r" *$", panel, re.M), panel

for screen in ("traffic", "sessions", "network", "services", "components",
               "graphics", "themes", "input", "stress", "memory"):
    assert snapshot("--screen", screen, "--width", "120", "--height", "36").strip()
print("Tavi panel passed at three terminal sizes and all 11 screens rendered")
