#!/bin/bash
set -euo pipefail
root=/content/bromide
cd "$root/code"
export DO_NOT_TRACK=1 YOLO_VERBOSE=true
rm -f "$root/out/DONE" "$root/out/FAILED"
mkdir -p "$root/out"
trap 'touch "$root/out/FAILED"' ERR
pip install -q ultralytics==8.4.216 onnx onnxslim onnxruntime
timeout "${LIMIT:-3h}" python -u train.py --root "$root" "$@"
touch "$root/out/DONE"
