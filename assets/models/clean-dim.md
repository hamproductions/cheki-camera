# clean-dim.onnx

The second cleaner, for prints with much noise: a dark venue, a video frame, several prints in one picture. `src/imaging/cleanPrint.ts` measures the noise and chooses.

- Same network, input and output as `clean-print.onnx` (see `clean-print.md`), from whose weights the training went on.
- Trained on noise the way finished phone pictures show it: mostly brightness, in several sizes from one pixel to about ten, before sharpening and JPEG. The right answer was the same picture without that noise, equally soft and equally sharpened, with a penalty for thin lines that lose contrast.
- Training pictures: public-domain and CC0 photographs from PD12M (https://huggingface.co/datasets/Spawning/PD12M), half of them as drawn, signed prints. Their own grain was taken out first. No cheki and no pictures of users.
- Several dim prints on video, drawn and unseen: grain 2.5 levels of 255 instead of 7.1, contrast of pen lines 95% instead of 78%, drawing in faces 93% instead of 71%. On calm surfaces in good light it leaves more grain than the usual one, which is why it only gets noisy prints.
