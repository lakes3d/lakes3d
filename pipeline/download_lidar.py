"""Download Environment Agency 1m LIDAR terrain (DTM) for an area, in 2km squares.

Resumable: squares already on disk are skipped. Usage:
    python pipeline/download_lidar.py pilot
    python pipeline/download_lidar.py lakes
"""
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np
import rasterio
from rasterio.io import MemoryFile

import config

NODATA = -9999.0


def square_path(e, n):
    return config.LIDAR_DIR / f"E{e}_N{n}.tif"


def fetch(e, n, size_m):
    out = square_path(e, n)
    empty = out.with_suffix(".empty")
    if out.exists() or empty.exists():
        return out, "skip"
    url = (
        f"{config.WCS_URL}?service=WCS&version=2.0.1&request=GetCoverage"
        f"&coverageId={config.WCS_COVERAGE}&format=image/tiff"
        f"&subset=E({e},{e + size_m})&subset=N({n},{n + size_m})"
    )
    last = None
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=180) as r:
                data = r.read()
            with MemoryFile(data) as mf, mf.open() as src:
                if src.width != size_m or src.height != size_m:
                    raise ValueError(f"unexpected size {src.width}x{src.height}")
                a = src.read(1)
                a = np.where((a < -1000) | ~np.isfinite(a), NODATA, a).astype("float32")
                prof = src.profile
            prof.update(driver="GTiff", compress="deflate", predictor=3, tiled=True,
                        blockxsize=512, blockysize=512, nodata=NODATA, dtype="float32")
            tmp = out.with_suffix(".part")
            with rasterio.open(tmp, "w", **prof) as dst:
                dst.write(a, 1)
            tmp.replace(out)
            return out, "ok"
        except urllib.error.HTTPError as ex:
            if ex.code == 404:  # the service has no LIDAR here (open sea)
                empty.touch()
                return out, "empty"
            last = ex
            time.sleep(3 * (attempt + 1))
        except Exception as ex:  # noqa: BLE001
            last = ex
            time.sleep(3 * (attempt + 1))
    return out, f"FAILED: {last}"


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    workers = int(sys.argv[2]) if len(sys.argv) > 2 else 4
    min_e, min_n, max_e, max_n = config.area(name)
    size = config.LIDAR_TILE_KM * 1000
    config.LIDAR_DIR.mkdir(parents=True, exist_ok=True)
    jobs = [(e, n) for n in range(min_n, max_n, size) for e in range(min_e, max_e, size)]
    print(f"{name}: {len(jobs)} squares of {config.LIDAR_TILE_KM}km", flush=True)
    done = failed = 0
    t0 = time.time()
    with ThreadPoolExecutor(workers) as ex:
        futs = [ex.submit(fetch, e, n, size) for e, n in jobs]
        for f in as_completed(futs):
            path, status = f.result()
            done += 1
            if status.startswith("FAILED"):
                failed += 1
                print(f"{path.name}: {status}", flush=True)
            if done % 20 == 0 or done == len(jobs):
                print(f"{done}/{len(jobs)} done, {failed} failed, {time.time() - t0:.0f}s", flush=True)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
