# face-yunet.onnx

Finds faces and says how sure it is of each. Used by `src/imaging/faceViews.ts` to see which way up a print is.

- The weights are YuNet's (`face_detection_yunet_2023mar.onnx`, MIT, https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet), unchanged.
- Input `input`: float32 `[1, 3, 320, 320]`, blue, green and red from 0 to 255.
- Output `faces`: float32 `[1, 2100, 16]`, the places of strides 8, 16 and 32 one after the other. For each: class score, object score, the box (centre and logarithm of its size, in strides), five points. The original has twelve outputs instead and takes 640 pixels.
- `runChekiModel` reads one output only, which is why they are joined.
