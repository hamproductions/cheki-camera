import argparse
import json
import os
import shutil
import time
from pathlib import Path

from synth import CLASSES

OKS_SIGMA = 0.05


def log(message):
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def dataset(root, counts):
    data = root / "synth"
    for split, count in counts.items():
        found = len(list((data / "images" / split).glob("*.jpg")))
        if found != count:
            raise SystemExit(f"{split}: {found} scenes uploaded, expected {count}")
    yaml = root / "pose.yaml"
    names = "".join(f"  {i}: {name}\n" for i, name in enumerate(CLASSES))
    yaml.write_text(f"path: {data}\ntrain: images/train\nval: images/val\nkpt_shape: [4, 3]\nflip_idx: [1, 0, 3, 2]\nkpt_oks_sigmas: {[OKS_SIGMA] * 4}\nnames:\n{names}")
    return data, yaml


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default="/content/bromide")
    parser.add_argument("--train", type=int, default=10000)
    parser.add_argument("--val", type=int, default=600)
    parser.add_argument("--test", type=int, default=1000)
    parser.add_argument("--epochs", type=int, default=60)
    parser.add_argument("--hours", type=float, default=2.0)
    parser.add_argument("--batch", type=int, default=48)
    parser.add_argument("--name", default="pose")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--lr", type=float, default=0.001)
    args = parser.parse_args()
    root = Path(args.root)
    data, yaml = dataset(root, {"train": args.train, "val": args.val, "test": args.test})

    from ultralytics import YOLO, settings

    settings.update({"sync": False})
    run = root / "runs" / args.name
    started = time.time()
    model = YOLO(str(run / "weights" / "last.pt" if args.resume else root / "init.pt"))
    model.add_callback("on_fit_epoch_end", lambda t: log(f"epoch {t.epoch + 1}/{t.epochs} done, {(time.time() - started) / (t.epoch + 1 - t.start_epoch):.0f}s per epoch"))
    if args.resume:
        model.train(resume=True)
    else:
        model.train(
            data=str(yaml),
            imgsz=640,
            epochs=args.epochs,
            time=args.hours,
            batch=args.batch,
            workers=os.cpu_count(),
            patience=20,
            save_period=5,
            degrees=0,
            mosaic=0,
            translate=0.05,
            scale=0.2,
            hsv_h=0.015,
            fliplr=0.5,
            erasing=0.0,
            pose=24,
            optimizer="AdamW",
            lr0=args.lr,
            warmup_epochs=1,
            project=str(root / "runs"),
            name=args.name,
            exist_ok=True,
            plots=False,
        )
    log("exporting")
    out = root / "out"
    out.mkdir(exist_ok=True)
    shutil.copy(run / "weights" / "best.pt", out / "bromide-pose.pt")
    shutil.copy(run / "results.csv", out / "results.csv")
    exported = YOLO(str(out / "bromide-pose.pt")).export(format="onnx", opset=17, half=True, imgsz=640, simplify=True, device=0)
    import onnx
    import torch
    import ultralytics

    graph = onnx.load(exported).graph
    shape = lambda v: [d.dim_value for d in v.type.tensor_type.shape.dim]
    contract = {
        "input": {"name": graph.input[0].name, "shape": shape(graph.input[0]), "elem_type": graph.input[0].type.tensor_type.elem_type},
        "output": {"name": graph.output[0].name, "shape": shape(graph.output[0]), "elem_type": graph.output[0].type.tensor_type.elem_type},
        "versions": {"ultralytics": ultralytics.__version__, "torch": torch.__version__, "onnx": onnx.__version__},
        "train": vars(args),
    }
    (out / "contract.json").write_text(json.dumps(contract, indent=1))
    log(f"done {json.dumps(contract)}")


if __name__ == "__main__":
    main()
