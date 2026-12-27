# clean-print.onnx

Takes sensor noise and JPEG speckle out of a photographed print. Used by `src/imaging/cleanPrint.ts`.

- Input `image` and output `clean`: float32 `[1, 12, rows, columns]`, both multiples of 8: an RGB tile of twice that size from 0 to 1 with every 2×2 pixels packed into 12 channels (`torch.nn.functional.pixel_unshuffle`).
- A small U-shaped network of gated depthwise blocks without global pooling, so tiles agree with the whole picture. The batch norms used in training are folded into the convolutions.
- It was trained to give the same answers as SCUNet `color_real_psnr` (Kai Zhang and others, https://github.com/cszn/SCUNet), which is far too large for a phone.
- Training pictures: 20,000 patches of public-domain and CC0 photographs from PD12M (https://huggingface.co/datasets/Spawning/PD12M), made noisy the way a phone does it: sensor grain, colour blotches, smoothing, sharpening, JPEG. No cheki and no pictures of users.
- Sharpening is not part of it, see `src/imaging/crispPrint.ts`.
