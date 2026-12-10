"""Recover the HarmonyOS launcher mark as discs so the desktop icon can scale.

The shipped DSH Connect launcher artwork is a halftone whale: equal discs on one
square lattice, each disc carrying a grey level. `branding/Build-Brand.ps1`
cannot read PNG pixels portably, so this script traces the discs once and writes
`branding/whale-dots.json`; the build only needs that file.

Artwork of record: branding/hm/whale-launcher.png, copied unchanged from
DSH-Connect-HM `phone/AppScope/resources/base/media/whale_launcher.png` (the
`$media:app_icon` foreground of the HarmonyOS app, imported in d6d8c0d).

Regenerate after replacing the artwork (needs Pillow and numpy):

    python branding/Trace-WhaleDots.py
"""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
SOURCE = HERE / 'hm' / 'whale-launcher.png'
TARGET = HERE / 'whale-dots.json'


def main():
    image = Image.open(SOURCE).convert('RGBA')
    pixels = np.asarray(image).astype(float)
    alpha, grey = pixels[:, :, 3], pixels[:, :, 0]
    height, width = alpha.shape
    dark = np.where(alpha > 60, 255 - grey, 0.0)

    # Disc centres are the darkest pixel of each disc. A window wider than one
    # disc keeps exactly one plateau per disc in a full row of neighbours.
    pad = 7
    padded = np.pad(dark, pad, mode='constant')
    peaks = dark.copy()
    for dy in range(-pad, pad + 1):
        for dx in range(-pad, pad + 1):
            peaks = np.maximum(peaks, padded[pad + dy:pad + dy + height, pad + dx:pad + dx + width])
    ys, xs = np.nonzero((peaks == dark) & (dark > 40))
    found = np.stack([xs, ys], axis=1).astype(float)

    # Fit the lattice: the pitch, screen angle and phase that put every detected
    # plateau centre on the same grid.
    best = None
    for pitch in np.arange(11.8, 13.6, 0.05):
        for angle in np.arange(-25, -12, 0.25):
            t = math.radians(angle)
            u = (found[:, 0] * math.cos(t) + found[:, 1] * math.sin(t)) / pitch
            v = (-found[:, 0] * math.sin(t) + found[:, 1] * math.cos(t)) / pitch
            error = 0.0
            for axis in (u, v):
                error += 1 - abs(np.exp(2j * math.pi * (axis - np.round(axis))).mean())
            if best is None or error < best[0]:
                best = (error, float(pitch), float(angle))
    _, pitch, angle = best
    t = math.radians(angle)
    u = (found[:, 0] * math.cos(t) + found[:, 1] * math.sin(t)) / pitch
    v = (-found[:, 0] * math.sin(t) + found[:, 1] * math.cos(t)) / pitch
    phase = []
    for axis in (u, v):
        mean = np.exp(2j * math.pi * (axis - np.round(axis))).mean()
        phase.append(pitch * math.atan2(mean.imag, mean.real) / (2 * math.pi))

    # One disc per occupied cell, inked from the artwork's own grey at that cell.
    radius = round(pitch * 0.49, 2)
    dots = []
    span = int(max(width, height) / pitch) + 4
    for i in range(-span, span + 1):
        for j in range(-span, span + 1):
            uu = phase[0] + i * pitch
            vv = phase[1] + j * pitch
            x = uu * math.cos(t) - vv * math.sin(t)
            y = uu * math.sin(t) + vv * math.cos(t)
            if not (2 < x < width - 3 and 2 < y < height - 3):
                continue
            ix, iy = int(round(x)), int(round(y))
            if alpha[iy - 2:iy + 3, ix - 2:ix + 3].mean() < 140:
                continue
            dots.append([round(float(x), 2), round(float(y), 2), int(round(float(grey[iy, ix])))])
    dots.sort(key=lambda dot: (dot[1], dot[0]))

    payload = json.dumps({
        'source': 'DSH-Connect-HM phone/AppScope/resources/base/media/whale_launcher.png',
        'viewBox': [0, 0, width, height],
        'pitch': round(pitch, 3),
        'angle': round(angle, 3),
        'radius': radius,
        'dots': dots,
    }, separators=(',', ':')) + '\n'
    # The repository keeps text with LF endings; write the traced data that way.
    TARGET.write_bytes(payload.encode('utf-8'))
    print('%d discs, pitch %.2f at %.1f degrees, radius %.2f' % (len(dots), pitch, angle, radius))


if __name__ == '__main__':
    main()