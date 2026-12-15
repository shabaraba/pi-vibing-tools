export function readEnv(primary: string, legacy: string): string | undefined {
  return process.env[primary] || process.env[legacy] || undefined;
}

export function readPositiveNumberEnv(
  primary: string,
  legacy: string,
  fallback: number
): number {
  const raw = Number(readEnv(primary, legacy));
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}
