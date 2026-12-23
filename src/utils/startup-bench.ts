export const isStartupBenchEnabled = (): boolean =>
  process.env.GLASSY_STARTUP_BENCH === '1';

const spawnEpochMs = Number(process.env.GLASSY_STARTUP_BENCH_T0) || Date.now();

export const benchMark = (
  stage: string,
  extra?: Record<string, unknown>,
): void => {
  if (!isStartupBenchEnabled()) return;
  const elapsedMs = Number((Date.now() - spawnEpochMs).toFixed(1));
  const payload = extra ? { stage, elapsedMs, ...extra } : { stage, elapsedMs };
  console.log(`[STARTUP_BENCH] ${JSON.stringify(payload)}`);
};
