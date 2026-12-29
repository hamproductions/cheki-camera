import type { Download, Stage, StageProgress, Timings } from "../types";

const SPAN: Record<Stage, [number, number]> = {
  load: [0, 0],
  decode: [0, 0.05],
  detect: [0.05, 0.3],
  crop: [0.3, 0.45],
  upscale: [0.45, 0.75],
  beauty: [0.75, 0.8],
  denoise: [0.8, 0.84],
  balance: [0.84, 0.87],
  sharpen: [0.87, 0.92],
  encode: [0.92, 0.97],
  save: [0.97, 1]
};

/** A save has its own steps: nearly all of it is cleaning, the rest is writing the file. */
export const SAVE_SPAN: Partial<typeof SPAN> = { denoise: [0.03, 0.85], upscale: [0.03, 0.85], encode: [0.85, 1] };

type Trace = { span: Partial<typeof SPAN>;  listener: (progress: StageProgress) => void; timings: Timings; fraction: number; open: { nested: number }[] };

let trace: Trace | null = null;

export function startTrace(listener: Trace["listener"], span: Trace["span"] = SPAN) {
  trace = { span, listener, timings: {}, fraction: 0, open: [] };
}

export function endTrace() {
  const timings = trace?.timings ?? {};
  trace = null;
  return timings;
}

export function report(stage: Stage, share = 0, download?: Download) {
  if (!trace) return;
  const [from, to] = trace.span[stage] ?? [trace.fraction, trace.fraction];
  trace.fraction = Math.max(trace.fraction, from + (to - from) * share);
  trace.listener({ stage, fraction: trace.fraction, download });
}

function begin(stage: Stage) {
  const current = trace;
  if (!current) return () => undefined;
  report(stage);
  const frame = { nested: 0 };
  current.open.push(frame);
  const started = performance.now();
  return () => {
    const elapsed = performance.now() - started;
    current.open.splice(current.open.indexOf(frame), 1);
    current.timings[stage] = (current.timings[stage] ?? 0) + elapsed - frame.nested;
    const parent = current.open[current.open.length - 1];
    if (parent) parent.nested += elapsed;
  };
}

export async function timed<T>(stage: Stage, task: () => Promise<T>) {
  const end = begin(stage);
  try {
    return await task();
  } finally {
    end();
  }
}

export function timedSync<T>(stage: Stage, task: () => T) {
  const end = begin(stage);
  try {
    return task();
  } finally {
    end();
  }
}
