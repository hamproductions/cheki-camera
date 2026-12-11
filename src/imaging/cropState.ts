import type { PrintKind } from "./profiles";

export type ChekiTypeSetting = Exclude<PrintKind, "unknown"> | "auto";
