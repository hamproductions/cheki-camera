export type ModelFault = { reason: "unavailable" | "load"; file: string; detail: string };

export class ModelError extends Error {
  constructor(readonly fault: ModelFault) {
    super(`${fault.file} ${fault.reason}: ${fault.detail}`);
    this.name = "ModelError";
  }
}

export const modelError = (reason: ModelFault["reason"], file: string, cause: unknown) =>
  cause instanceof ModelError ? cause : new ModelError({ reason, file: file.slice(file.lastIndexOf("/") + 1), detail: cause instanceof Error ? cause.message : String(cause) });

export function rethrowModelError(error: unknown) {
  if (error instanceof ModelError) throw error;
}
