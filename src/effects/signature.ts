import { engine } from "../engine/client";
import { failureMessage } from "../ui/modelCheck";
import { blobDataUrl } from "./canvas";

export type SignatureResult =
  | { status: "found"; signatureUrl: string; width: number; height: number; coverage: number }
  | { status: "not-found"; signatureUrl: null; message: string }
  | { status: "error"; signatureUrl: null; message: string };

export async function detectSignature(imageUrl: string): Promise<SignatureResult> {
  try {
    const found = await engine.signature(await (await fetch(imageUrl)).blob(), null, true);
    if (!found) return { status: "not-found", signatureUrl: null, message: "No signature found. You can paint over it by hand." };
    const { blob, width, height, coverage } = found;
    return { status: "found", signatureUrl: await blobDataUrl(blob), width, height, coverage };
  } catch (error) {
    console.warn("Signature detection failed", error);
    return { status: "error", signatureUrl: null, message: `Signature detection failed: ${failureMessage(error)}` };
  }
}
