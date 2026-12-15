const unsupported = [
  'PGSSLMODE',
  'PGSSLNEGOTIATION',
  'PGAPPNAME',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'NODE_PG_FORCE_NATIVE',
] as const;

export function assertDriverEnvironment(env: NodeJS.ProcessEnv) {
  const names = unsupported.filter((name) => env[name] !== undefined);
  if (names.length) throw new Error(`不支持驱动环境变量：${names.join('、')}`);
}
