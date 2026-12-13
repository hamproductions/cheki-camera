(() => {
  const post = Worker.prototype.postMessage;
  const workers = new Map();
  let rows = [];
  const watch = (worker) => {
    const sent = new Map();
    workers.set(worker, { index: workers.size, sent });
    worker.addEventListener("message", (event) => {
      const { data } = event;
      const request = sent.get(data.id);
      if (!request || data.progress) return;
      sent.delete(data.id);
      rows.push({ ...request, done: event.timeStamp, error: data.error, quad: !!data.result?.quad, engineMs: data.result?.ms, backend: data.result?.backend });
    });
    return workers.get(worker);
  };
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.type && message.id) {
      const { index, sent } = workers.get(this) ?? watch(this);
      const inFlight = [...sent.values()].filter((request) => request.type === "live").length + (message.type === "live" ? 1 : 0);
      sent.set(message.id, { type: message.type, worker: index, at: performance.now(), inFlight });
    }
    return post.call(this, message, ...rest);
  };
  const quantile = (values, q) => values.length ? Math.round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]) : null;
  const summary = (live) => {
    const times = live.map((row) => row.done - row.at);
    return { responses: live.length, medianMs: quantile(times, 0.5), p95Ms: quantile(times, 0.95), maxMs: quantile(times, 1), withQuad: live.filter((row) => row.quad).length };
  };
  globalThis.liveProbe = {
    reset: () => { rows = []; },
    report: () => {
      const stills = rows.filter((row) => row.type === "process");
      const live = rows.filter((row) => row.type === "live");
      const during = live.filter((row) => stills.some((still) => row.done > still.at && row.done < still.done));
      return {
        stills: stills.map((row) => ({ worker: row.worker, ms: Math.round(row.done - row.at), error: row.error })),
        liveWorkers: [...new Set(live.map((row) => row.worker))],
        maxLiveInFlight: Math.max(0, ...live.map((row) => live.filter((other) => other.worker === row.worker && other.at <= row.at && other.done > row.at).length)),
        liveDuringStill: summary(during),
        liveOtherwise: summary(live.filter((row) => !during.includes(row))),
        errors: rows.filter((row) => row.error).map((row) => row.error),
        backends: [...new Set(live.map((row) => row.backend))]
      };
    }
  };
  return "liveProbe installed: import photos with the camera on, then call liveProbe.report() after processing ends";
})();
