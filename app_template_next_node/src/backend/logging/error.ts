function errorParts(value: unknown) {
  const entry =
    value instanceof Error
      ? value
      : new Error(typeof value === 'string' ? value : '非异常对象被抛出');
  return {
    name: entry.name,
    message: entry.message,
    stack: entry.stack ?? '-',
  };
}

export function summarizeError(value: unknown) {
  const seen = new Set<unknown>([value]);
  const causes = [];
  const pending: unknown[] = [];
  function append(error: unknown) {
    if (!(error instanceof Error)) return;
    if (error instanceof AggregateError)
      for (let index = error.errors.length - 1; index >= 0; index--)
        pending.push(error.errors[index]);
    if (error.cause !== undefined) pending.push(error.cause);
  }
  append(value);
  while (pending.length) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    causes.push(errorParts(current));
    append(current);
  }
  return { ...errorParts(value), causes };
}
