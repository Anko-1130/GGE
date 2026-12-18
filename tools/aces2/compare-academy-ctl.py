#!/usr/bin/env python3
"""Compare GGE CPU ACES 2 target initialization to official Academy CTL."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import tifffile

ROOT = Path(__file__).resolve().parents[2]
CTLRENDER = os.environ.get("ACES_CTLRENDER")
CTL_MODULE_PATH = os.environ.get("CTL_MODULE_PATH")
CTL_PROBE = ROOT / "tests/fixtures/aces2-academy-reference.ctl"
EXPORTER = ROOT / "tools/aces2/export-parameters.mjs"
TARGETS = ["rec709", "p3", "rec2020"]
MATRIX_FIELDS = [
    "rgbToCam", "camToRgb", "coneToAab", "aabToCone"
]
MATRIX_REFERENCE_FIELDS = [
    "MATRIX_RGB_to_CAM16_c",
    "MATRIX_CAM16_c_to_RGB",
    "MATRIX_cone_response_to_Aab",
    "MATRIX_Aab_to_cone_response",
]
TOLERANCES = {
    "matrices": 2.0e-4,
    "reach_m": 2.5e-2,
    "cusp_jm": 3.0e-3,
    "cusp_hue": 2.0e-4,
    "upper_gamma": 2.0e-4,
}


def fail(message: str) -> None:
    raise SystemExit(message)


def create_probe_input(path: Path) -> list[tuple[int, int, int]]:
    pixels = []
    keys = []
    for target_id in range(3):
        for selector in range(7):
            for index in range(362):
                pixels.append((target_id / 2.0, index / 361.0, selector / 6.0))
                keys.append((target_id, selector, index))
    image = np.asarray(pixels, dtype=np.float32).reshape(1, len(pixels), 3)
    tifffile.imwrite(
        path,
        image,
        photometric="rgb",
        planarconfig="contig",
        metadata=None,
    )
    return keys


def run_ctl(directory: Path, input_path: Path, output_path: Path) -> np.ndarray:
    if not CTLRENDER or not Path(CTLRENDER).is_file():
        fail("ACES_CTLRENDER must point to the built official ctlrender executable.")
    if not CTL_MODULE_PATH or not Path(CTL_MODULE_PATH).is_dir():
        fail("CTL_MODULE_PATH must point to the aces-core/lib directory.")
    env = os.environ.copy()
    env["CTL_MODULE_PATH"] = CTL_MODULE_PATH
    command = [
        CTLRENDER,
        "-ctl", str(CTL_PROBE),
        "-format", "tiff32",
        str(input_path),
        str(output_path),
    ]
    completed = subprocess.run(
        command,
        cwd=ROOT,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
    )
    if completed.returncode != 0:
        fail("Official CTL probe failed:\\n" + completed.stdout)
    output = np.asarray(tifffile.imread(output_path), dtype=np.float32)
    if output.ndim == 2:
        fail(f"CTL output is unexpectedly single-channel: shape={output.shape}")
    if output.shape[-1] < 3:
        fail(f"CTL output must contain RGB channels: shape={output.shape}")
    pixels = output.reshape(-1, output.shape[-1])[:, :3]
    return pixels


def main() -> None:
    cpu = json.loads(subprocess.check_output(
        ["node", str(EXPORTER)], cwd=ROOT, text=True
    ))
    with tempfile.TemporaryDirectory(prefix="gge-aces2-ctl-") as tmp:
        directory = Path(tmp)
        input_path = directory / "probe-input.tiff"
        output_path = directory / "probe-output.tiff"
        keys = create_probe_input(input_path)
        ctl_pixels = run_ctl(directory, input_path, output_path)

    if len(ctl_pixels) != len(keys):
        fail(f"CTL pixel count mismatch: {len(ctl_pixels)} vs {len(keys)}")
    samples = {key: ctl_pixels[i] for i, key in enumerate(keys)}

    failures = []
    maxima = {"matrices": 0.0, "reach_m": 0.0, "cusp_jm": 0.0,
              "cusp_hue": 0.0, "upper_gamma": 0.0}

    for target_id, target in enumerate(TARGETS):
        p = cpu[target]
        for selector, (js_field, ctl_field) in enumerate(zip(
            MATRIX_FIELDS, MATRIX_REFERENCE_FIELDS
        )):
            for index in range(9):
                reference = samples[(target_id, selector, index)]
                for channel, param_set in enumerate(("input", "reach", "limit")):
                    actual = float(p["jmh"][param_set][js_field][index])
                    expected = float(reference[channel])
                    error = abs(actual - expected)
                    maxima["matrices"] = max(maxima["matrices"], error)
                    if error > TOLERANCES["matrices"] * max(1.0, abs(expected)):
                        failures.append(
                            f"{target}/{param_set}/{ctl_field}[{index}]: "
                            f"CPU={actual:.9g} CTL={expected:.9g} abs={error:.3g}"
                        )

        for index in range(362):
            expected = float(samples[(target_id, 4, index)][0])
            actual = float(p["reachM"][index])
            error = abs(actual - expected)
            maxima["reach_m"] = max(maxima["reach_m"], error)
            if error > TOLERANCES["reach_m"]:
                failures.append(
                    f"{target}/Reach-M[{index}]: CPU={actual:.9g} "
                    f"CTL={expected:.9g} abs={error:.3g}"
                )

            reference_cusp = samples[(target_id, 5, index)]
            actual_cusp = p["cuspTable"][index]
            for channel, label, tolerance, max_key in [
                (0, "J", TOLERANCES["cusp_jm"], "cusp_jm"),
                (1, "M", TOLERANCES["cusp_jm"], "cusp_jm"),
                (2, "h", TOLERANCES["cusp_hue"], "cusp_hue"),
            ]:
                error = abs(float(actual_cusp[channel]) - float(reference_cusp[channel]))
                maxima[max_key] = max(maxima[max_key], error)
                if error > tolerance:
                    failures.append(
                        f"{target}/Cusp[{index}].{label}: "
                        f"CPU={actual_cusp[channel]:.9g} "
                        f"CTL={reference_cusp[channel]:.9g} abs={error:.3g}"
                    )

            expected_gamma = float(samples[(target_id, 6, index)][0])
            actual_gamma = float(p["upperGamma"][index])
            error = abs(actual_gamma - expected_gamma)
            maxima["upper_gamma"] = max(maxima["upper_gamma"], error)
            if error > TOLERANCES["upper_gamma"]:
                failures.append(
                    f"{target}/UpperHullGamma[{index}]: "
                    f"CPU={actual_gamma:.9g} CTL={expected_gamma:.9g} abs={error:.3g}"
                )

    print("ACES 2 Academy CTL comparison maximum absolute errors:")
    for name, value in maxima.items():
        print(f"  {name}: {value:.9g} (tolerance {TOLERANCES[name]:.9g})")
    if failures:
        print(f"FAIL: {len(failures)} mismatches")
        for item in failures[:80]:
            print("  " + item)
        if len(failures) > 80:
            print(f"  ... {len(failures) - 80} further mismatches")
        raise SystemExit(1)
    print("PASS: AP0/Reach/Limiting JMh matrices and all Reach-M, Cusp, Upper Hull Gamma samples match Academy CTL.")


if __name__ == "__main__":
    main()
