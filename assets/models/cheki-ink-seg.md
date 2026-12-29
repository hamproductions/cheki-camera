# cheki-ink-seg.onnx

Says how much of each pixel of a print is pen ink. Used by `src/imaging/chekiAnalysis.ts` and `inkCover.ts` for the shine, and by `frameDecision.ts` to look at a frame without its writing.

- Input `image`: float16 `[1, 3, 1536, 1024]`, the whole print upright, RGB from 0 to 1. Output `logits`: float16 `[1, 1, 1536, 1024]`; its sigmoid is the cover.
- A U-Net with a MobileNetV3 encoder (segmentation-models-pytorch), the same shape as the app's earlier network, from whose weights the training went on.
- Trained on drawn prints only: public-domain and CC0 photographs from PD12M (https://huggingface.co/datasets/Spawning/PD12M) in the white or coloured frame of a film, signed with up to four pens at once (paint, silver, gold, white, colours that change, outlines, dry and hairline pens). The writing comes from openly licensed handwriting fonts (OFL), doodles from Quick, Draw! (CC BY 4.0, Google) and drawn loops. Because it is drawn, the cover of every pixel is known exactly.
- What must not shine was drawn as well: printed text and logos in other fonts, stickers, glints, clips, lace, frame lines, and photographs full of signs, jewellery, wires and stage light.
- This training used no cheki and no pictures of users.
- `inkCover.ts` turns the answer into ink. Its limits favour a missing stroke over a wrong patch.
