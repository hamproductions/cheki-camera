# Models prepared for the browser

The files here have the same weights as those of the same name in `assets/models/`, which Oshi Diary shares. ONNX Runtime 1.x rewrote their graphs ahead of time (`ORT_ENABLE_EXTENDED`, CPU), so the browser loads them with `graphOptimizationLevel: "disabled"` in less than half the time. The build uses them in place of the originals.

To make them again after a model changes:

```python
import onnxruntime as ort
options = ort.SessionOptions()
options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_EXTENDED
options.optimized_model_filepath = "assets/models-web/cheki-pose.onnx"
ort.InferenceSession("assets/models/cheki-pose.onnx", options, providers=["CPUExecutionProvider"])
```
