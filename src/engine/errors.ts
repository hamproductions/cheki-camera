export type ModelFault = { reason: "unavailable" | "load" | "run"; file: string; detail: string };

export class ModelError extends Error {
  constructor(readonly fault: ModelFault) {
    super(`${fault.file} ${fault.reason}: ${fault.detail}`);
    this.name = "ModelError";
  }
}

export const modelError = (reason: ModelFault["reason"], file: string, cause: unknown) =>
  cause instanceof ModelError ? cause : new ModelError({ reason, file: file.slice(file.lastIndexOf("/") + 1), detail: cause instanceof Error ? cause.message : String(cause) });

/** The worker is gone, often because the device had no memory left. */
export class EngineStopped extends Error {
  constructor() {
    super("The image engine stopped. Retry to restart it.");
  }
}

/** Worth another try in a new worker. */
export const isBreakdown = (error: unknown) => error instanceof ModelError || error instanceof EngineStopped;

export function rethrowModelError(error: unknown) {
  if (error instanceof ModelError) throw error;
}

export type OptionalStep = "upscale" | "type";

const skipped = new Set<OptionalStep>();

export function skipStep(step: OptionalStep, error: unknown) {
  if (!(error instanceof ModelError)) throw error;
  console.warn(`Skipped the optional ${step} step`, error);
  skipped.add(step);
}

export const takeSkipped = () => {
  const steps = [...skipped];
  skipped.clear();
  return steps;
};
