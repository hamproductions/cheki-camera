import { ModelError } from "../engine/errors";
import { errorText } from "./dom";

const MAX_DETAIL = 120;

export function failureMessage(error: unknown) {
  if (!(error instanceof ModelError)) return errorText(error);
  const { reason, file, detail } = error.fault;
  return reason === "unavailable"
    ? `Model unavailable: couldn't download ${file}. Check your connection, then retry.`
    : `Model failed to load: ${file} (${detail.slice(0, MAX_DETAIL)}). Retry.`;
}
