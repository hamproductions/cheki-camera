import { engine } from "../engine/client";
import { failureMessage } from "../ui/modelCheck";

export type SignatureResult =
  | { status: "found"; signature: Blob }
  | { status: "not-found"; message: string }
  | { status: "error"; message: string };

export async function detectSignature(image: Blob): Promise<SignatureResult> {
  try {
    const found = await engine.signature(image, null, true);
    if (!found) return { status: "not-found", message: "No signature found. You can paint over it by hand." };
    return { status: "found", signature: found.blob };
  } catch (error) {
    console.warn("Signature detection failed", error);
    return { status: "error", message: `Couldn't look for the signature. Paint over it by hand or try again. (${failureMessage(error)})` };
  }
}
