"""Report how much of each downloaded LIDAR square is missing (no data)."""
import numpy as np
import rasterio

import config

tot = miss = 0
gappy = []
files = sorted(config.LIDAR_DIR.glob("E*_N*.tif"))
for p in files:
    with rasterio.open(p) as d:
        a = d.read(1)
    m = int((a == -9999).sum())
    tot += a.size
    miss += m
    if m:
        gappy.append((m / a.size, p.name))
print(f"{len(files)} squares, {miss / max(tot, 1) * 100:.3f}% missing overall")
for frac, name in sorted(gappy)[-10:]:
    print(f"  {name}: {frac * 100:.1f}% missing")
