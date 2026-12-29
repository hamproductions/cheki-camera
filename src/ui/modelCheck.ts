import { ModelError } from "../engine/errors";
import { errorText } from "./dom";

const MAX_DETAIL = 120;

export function failureMessage(error: unknown) {
  if (!(error instanceof ModelError)) return errorText(error);
  const { reason, file, detail } = error.fault;
  return reason === "unavailable"
    ? `Couldn't download ${file}. Check your connection, then try again.`
    : `Couldn't load ${file} (${detail.slice(0, MAX_DETAIL)}). Try again.`;
}
