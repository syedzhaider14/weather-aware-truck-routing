"""Heatmap grid covering the trip corridor.

The grid is regular in **Web-Mercator** space (equal steps of longitude and of
Mercator-Y), so the browser can stretch the rendered raster straight onto the map's
corner coordinates without latitude distortion. Only cells within a buffer of at least
one route are "active" and get forecasts; the rest of the bounding box stays transparent.
The cell size adapts so a cross-country corridor and a 40-mile hop both stay within
the weather-API budget (``max_cells``).

The endpoint is public, so the work is bounded before anything is allocated: the whole
bounding grid never exceeds ``MAX_GRID_CELLS`` (however far apart the paths are) and the
paths are resampled into at most ``MAX_ROUTE_SAMPLES`` points (however long they are).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from .geo import MILES_PER_DEG_LAT, LatLon, cumulative_miles, inverse_mercator_y, mercator_y, resample

MAX_GRID_CELLS = 12_000  # bounding-grid cells, active or not
MAX_ROUTE_SAMPLES = 3_000  # route points the distance test runs against
_ITERATIONS = 12


@dataclass(frozen=True)
class CorridorGrid:
    cols: int
    rows: int
    west: float
    east: float
    north: float
    south: float
    cell_mi: float
    buffer_mi: float
    active: list[int]  # row-major indices of cells that receive forecasts
    centers: list[LatLon]  # centre of each active cell (same order as ``active``)


def _grid_centers(west: float, east: float, y_top: float, y_bottom: float, step: float):
    cols = max(1, math.ceil((east - west) / step))
    rows = max(1, math.ceil((y_top - y_bottom) / step))
    xs = west + (np.arange(cols) + 0.5) * step
    ys = y_top - (np.arange(rows) + 0.5) * step
    lats = np.array([inverse_mercator_y(y) for y in ys])
    return cols, rows, xs, lats


def _near_route_mask(lats: np.ndarray, lons: np.ndarray, samples: np.ndarray, radius_mi: float) -> np.ndarray:
    """Boolean mask of grid points within ``radius_mi`` of any route sample (chunked)."""
    grid_lat = np.repeat(lats, lons.size)
    grid_lon = np.tile(lons, lats.size)
    mask = np.zeros(grid_lat.size, dtype=bool)
    s_lat, s_lon = samples[:, 0], samples[:, 1]
    kx = MILES_PER_DEG_LAT * np.cos(np.radians(grid_lat))
    r2 = radius_mi * radius_mi
    chunk = 512
    for start in range(0, grid_lat.size, chunk):
        sl = slice(start, start + chunk)
        dy = (grid_lat[sl, None] - s_lat[None, :]) * MILES_PER_DEG_LAT
        dx = (grid_lon[sl, None] - s_lon[None, :]) * kx[sl, None]
        mask[sl] = ((dx * dx + dy * dy) <= r2).any(axis=1)
    return mask


def build_corridor_grid(
    paths: list[list[LatLon]],
    *,
    max_cells: int = 320,
    min_cell_mi: float = 3.0,
    buffer_mi: float | None = None,
) -> CorridorGrid:
    if not paths or not any(len(p) >= 2 for p in paths):
        raise ValueError("At least one path with two or more points is required")
    lengths = [cumulative_miles(p) for p in paths]
    longest = max(c[-1] for c in lengths)
    buffer = buffer_mi if buffer_mi is not None else min(max(0.12 * longest, 15.0), 90.0)

    lats = [pt[0] for p in paths for pt in p]
    lons = [pt[1] for p in paths for pt in p]
    mid_lat = (min(lats) + max(lats)) / 2
    deg_to_mi = MILES_PER_DEG_LAT * math.cos(math.radians(min(abs(mid_lat), 85.0)))  # Mercator unit → miles
    pad_lat = buffer / MILES_PER_DEG_LAT
    pad_lon = buffer / deg_to_mi
    west, east = min(lons) - pad_lon, max(lons) + pad_lon
    y_top, y_bottom = mercator_y(max(lats) + pad_lat), mercator_y(min(lats) - pad_lat)

    total_mi = sum(c[-1] for c in lengths)
    corridor_area = total_mi * 2 * buffer * 0.75
    cell_mi = max(min_cell_mi, math.sqrt(corridor_area / max_cells))
    # Cells large enough that the bounding grid stays within MAX_GRID_CELLS.
    box = (east - west) * (y_top - y_bottom)  # Mercator units²
    cell_mi = max(cell_mi, deg_to_mi * math.sqrt(box / MAX_GRID_CELLS))

    for _ in range(_ITERATIONS):
        step = cell_mi / deg_to_mi
        cols, rows, xs, cell_lats = _grid_centers(west, east, y_top, y_bottom, step)
        spacing = max(cell_mi / 2, 0.5, total_mi / MAX_ROUTE_SAMPLES)
        samples = np.array([pt for p, c in zip(paths, lengths, strict=True) for pt in resample(p, c, spacing)])
        mask = _near_route_mask(cell_lats, xs, samples, buffer + cell_mi * 0.5)
        count = int(mask.sum())
        if count <= max_cells:
            break
        cell_mi *= math.sqrt(count / max_cells) * 1.04

    east_edge = west + cols * step
    bottom_edge = y_top - rows * step
    active = np.flatnonzero(mask).tolist()
    centers = [(float(cell_lats[i // cols]), float(xs[i % cols])) for i in active]
    return CorridorGrid(
        cols=cols,
        rows=rows,
        west=west,
        east=east_edge,
        north=inverse_mercator_y(y_top),
        south=inverse_mercator_y(bottom_edge),
        cell_mi=cell_mi,
        buffer_mi=buffer,
        active=active,
        centers=centers,
    )
