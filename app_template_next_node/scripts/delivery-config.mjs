// 交付配置与状态辅助脚本（由 deliver.sh 在应用根目录或相同挂载路径中调用）
// 用法：node scripts/delivery-config.mjs <子命令> [参数]
// 子命令：
//   settings <操作> --env <test|production> [选项]
//     解析 deliver.sh 参数；操作为 test/build/deploy/rollback/status/stop。
//     选项支持 --strategy、--commit、--slot、--env-file、--release、--url，含义见 deliver.sh。
//     stdin 接收 env -0 的进程环境快照，合并 .env 后输出供 Shell 加载的 export。
//   release               校验 RELEASE_FILE，并输出版本、commit 及三类镜像 digest。
//   preflight             检查环境 YAML、创建运行目录并输出 CONFIG_CHECKSUM。
//   state                 读取当前槽位、上一槽位及镜像，状态文件缺失时输出空值。
//   slot                  按 DEPLOY_SLOT 或上一槽位读取回退目标，并输出该槽位的版本及镜像。
//   commit-state          保存活动槽位状态，测试部署同时回写 release 的验证记录。
//   record <阶段> <状态> [退出码]  向 events.jsonl 追加本次操作事件。
//   image-record <gateway|frontend|backend> <镜像digest>  更新构建生成的 release.json。
// settings 示例（Linux）：env -0 | node scripts/delivery-config.mjs settings status --env test
// 其他子命令依赖 deliver.sh 导出的环境，包括 DEPLOY_STATE_DIR、PROJECT_ID、DEPLOY_INSTANCE、
// APP_ENV 及对应的镜像、槽位和路径变量；通过 deliver.sh 调用可一并取得实例锁。
// 输出：settings/release/preflight/state/slot 写 export 到 stdout，可能含凭据，不写入日志。
//       其余子命令写持久文件；错误写 stderr，退出码为 1。写文件采用临时文件后重命名。

import {
  readFile,
  writeFile,
  mkdir,
  rename,
  stat,
  access,
  chmod,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { createHash } from 'node:crypto';

// 公共工具：限定镜像组件，并将动态值转义成可安全加载的 Shell export。
const components = ['gateway', 'frontend', 'backend'];
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
function exports(values) {
  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error('环境变量名称无效');
    process.stdout.write(`export ${name}=${quote(value ?? '')}\n`);
  }
}
// 公共存储：读取 JSON，写入时限制文件权限并以重命名替换，缺失的可选记录返回 undefined。
async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}
async function save(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
  });
  await rename(temporary, path);
}
async function optional(path) {
  try {
    return await json(path);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}
// 公共校验：检查必需变量、版本和 commit 格式，以及三类镜像的 digest 与组件名。
function required(env, name) {
  if (!env[name]) throw new Error(`缺少 ${name}`);
  return env[name];
}
function validateRelease(release) {
  if (
    !release ||
    !/^[a-f0-9]{40,64}$/.test(release.commit ?? '') ||
    !/^\d+\.\d+\.\d+$/.test(release.version ?? '')
  )
    throw new Error('发布记录版本或 commit 无效');
  for (const component of components) {
    if (
      !/^[a-z0-9][a-z0-9.:/_-]*@sha256:[a-f0-9]{64}$/.test(
        release.images?.[component] ?? '',
      )
    )
      throw new Error(`${component} 镜像需要合法 digest`);
    if (!release.images[component].split('@')[0].endsWith(`-${component}`))
      throw new Error(`${component} 镜像组件不匹配`);
  }
  return release;
}
// 1. 取出辅助子命令，其余参数按 settings 的选项或具体子命令的位置参数解析。
const [command, ...args] = process.argv.slice(2);
async function settings() {
  // 1.1 解析外层交付操作及选项，拒绝未支持的操作。
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(
      ['env', 'strategy', 'commit', 'slot', 'env-file', 'release', 'url'].map(
        (name) => [name, { type: 'string' }],
      ),
    ),
  });
  if (
    positionals.length !== 1 ||
    !['test', 'build', 'deploy', 'rollback', 'stop', 'status'].includes(
      positionals[0],
    )
  )
    throw new Error('操作应为 test、build、deploy、rollback、stop 或 status');
  // 1.2 读取指定环境文件，再合并 stdin 的宿主机环境快照，同名值以宿主机为准。
  const envPath = resolve(values['env-file'] ?? '.env');
  let file = {};
  try {
    file = parseEnv(await readFile(envPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('无法读取环境文件');
  }
  let snapshot = '';
  for await (const data of process.stdin) snapshot += data;
  const host = Object.fromEntries(
    snapshot
      .split('\0')
      .filter(Boolean)
      .map((entry) => {
        const index = entry.indexOf('=');
        return [entry.slice(0, index), entry.slice(index + 1)];
      }),
  );
  const env = { ...file, ...host };
  for (const name of [
    'DELIVERY_NODE_IMAGE',
    'DELIVERY_TEST_IMAGE',
    'GATEWAY_RUNTIME_DIR',
  ])
    if (env[name] !== undefined) throw new Error(`不支持交付覆盖变量：${name}`);
  // 1.3 从应用元数据取得项目标识，校验显式环境及策略，再派生部署实例和状态目录。
  const app = await json('package.json');
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(app.name))
    throw new Error('package.json.name 无效');
  const environment = values.env;
  if (!['test', 'production'].includes(environment))
    throw new Error('交付操作必须显式指定 --env test 或 production');
  const strategy =
    values.strategy ??
    env.DEPLOY_STRATEGY ??
    (environment === 'production' ? 'blue-green' : 'single');
  if (
    !['single', 'blue-green'].includes(strategy) ||
    (environment === 'production' && strategy !== 'blue-green')
  )
    throw new Error('部署策略无效，生产要求 blue-green');
  const instance = env.DEPLOY_INSTANCE ?? environment;
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(instance))
    throw new Error('DEPLOY_INSTANCE 无效');
  const directory = resolve(
    env.DEPLOY_STATE_DIR ?? 'runtime-deployment',
    `${app.name}-${instance}`,
  );
  // 1.4 校验部署与排空期限、槽位、commit 和外部探测地址。
  const numbers = {};
  for (const [name, max] of [
    ['DEPLOY_TIMEOUT_SECONDS', 600],
    ['DRAIN_TIMEOUT_SECONDS', 600],
  ]) {
    const value = required(env, name);
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max)
      throw new Error(`${name} 无效`);
    numbers[name] = value;
  }
  const publicUrl = values.url ?? env.PUBLIC_URL;
  if (values.slot && !['blue', 'green'].includes(values.slot))
    throw new Error('目标槽位无效');
  if (values.commit && !/^[a-f0-9]{40,64}$/.test(values.commit))
    throw new Error('commit 无效');
  if (['deploy', 'rollback'].includes(positionals[0])) {
    const url = new URL(publicUrl);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      throw new Error('PUBLIC_URL 必须是无凭据的 HTTPS origin');
  }
  // 1.5 按白名单传递外部变量，输出规范化的路径及交付上下文。
  const allowed = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        /^(POSTGRES_|TEST_|MIGRATION_)/.test(key) ||
        ['REGISTRY_HOST', 'REGISTRY_NAMESPACE', 'DEPLOY_CA_FILE'].includes(key),
    ),
  );
  exports({
    ...allowed,
    ...numbers,
    GATEWAY_STOP_TIMEOUT_SECONDS: String(
      Number(numbers.DRAIN_TIMEOUT_SECONDS) + 30,
    ),
    PROJECT_ID: app.name,
    BUILD_VERSION: app.version,
    APP_ENV: environment,
    DEPLOY_INSTANCE: instance,
    COMPOSE_PROJECT_NAME: `${app.name}-${instance}`,
    DEPLOY_OPERATION: positionals[0],
    DEPLOY_STRATEGY: strategy,
    BUILD_COMMIT: values.commit ?? '',
    DEPLOY_SLOT: values.slot ?? '',
    RELEASE_FILE: values.release ? resolve(values.release) : '',
    DEPLOY_STATE_DIR: directory,
    APP_CONFIG_DIR: resolve(env.APP_CONFIG_DIR ?? 'config'),
    LOG_DIR: resolve(env.LOG_DIR ?? 'runtime-logs'),
    PUBLIC_URL: publicUrl ?? '',
    ENV_FILE: envPath,
  });
}
// 2. 后续子命令使用 deliver.sh 已加载并导出的环境，定位当前实例的持久状态。
const env = process.env;
const statePath = () => join(required(env, 'DEPLOY_STATE_DIR'), 'state.json');
async function main() {
  // 2.1 settings 是交付操作的配置入口，其余命令复用解析后的上下文。
  if (command === 'settings') return settings();
  if (command === 'release') {
    // 2.2 校验待部署记录的项目、commit 和 digest，生产还需匹配测试部署验证结果。
    const release = validateRelease(await json(required(env, 'RELEASE_FILE')));
    if (env.BUILD_COMMIT && release.commit !== env.BUILD_COMMIT)
      throw new Error('commit 与发布记录不匹配');
    for (const component of components) {
      if (
        !release.images[component]
          .split('@')[0]
          .endsWith(`/${env.PROJECT_ID}-${component}`)
      )
        throw new Error('发布记录项目不匹配');
    }
    if (
      env.APP_ENV === 'production' &&
      (!release.verification ||
        release.verification.status !== 'passed' ||
        release.verification.environment !== 'test' ||
        release.verification.commit !== release.commit ||
        !components.every(
          (component) =>
            release.verification.images?.[component] ===
            release.images[component],
        ))
    )
      throw new Error('生产需要匹配的测试部署验证记录');
    exports({
      BUILD_COMMIT: release.commit,
      BUILD_VERSION: release.version,
      GATEWAY_IMAGE: release.images.gateway,
      FRONTEND_IMAGE: release.images.frontend,
      BACKEND_IMAGE: release.images.backend,
    });
  } else if (command === 'preflight') {
    // 2.3 确认环境配置文件存在及目录可写，创建两槽位日志与路由、资源目录并计算配置散列。
    const configPath = join(
      required(env, 'APP_CONFIG_DIR'),
      env.APP_ENV + '.yaml',
    );
    if (!(await stat(configPath)).isFile())
      throw new Error('应用配置必须是文件');
    for (const slot of ['blue', 'green']) {
      const path = join(
        required(env, 'LOG_DIR'),
        env.PROJECT_ID,
        env.DEPLOY_INSTANCE,
        slot,
      );
      await mkdir(path, { recursive: true });
      await access(path, constants.W_OK);
    }
    await mkdir(join(env.DEPLOY_STATE_DIR, 'gateway'), { recursive: true });
    await mkdir(join(env.DEPLOY_STATE_DIR, 'assets'), { recursive: true });
    await chmod(join(env.DEPLOY_STATE_DIR, 'assets'), 0o755);
    await access(env.DEPLOY_STATE_DIR, constants.W_OK);
    exports({
      CONFIG_CHECKSUM: createHash('sha256')
        .update(await readFile(configPath))
        .digest('hex'),
    });
  } else if (command === 'state') {
    // 2.4 校验历史状态所属实例，读取活动槽位及镜像，首次执行允许状态文件缺失。
    const state = await optional(statePath());
    if (
      state &&
      (state.project !== env.PROJECT_ID ||
        state.instance !== env.DEPLOY_INSTANCE)
    )
      throw new Error('状态文件所属实例不匹配');
    const active = state?.active_slot ?? '';
    if (active && !['blue', 'green'].includes(active))
      throw new Error('状态中的活动槽位无效');
    const images = state?.slots?.[active]?.images;
    exports({
      CURRENT_SLOT: active,
      CURRENT_GATEWAY_IMAGE: state?.gateway_image ?? '',
      PREVIOUS_SLOT: state?.previous_slot ?? '',
      GATEWAY_IMAGE: state?.gateway_image ?? '',
      FRONTEND_IMAGE: images?.frontend ?? '',
      BACKEND_IMAGE: images?.backend ?? '',
    });
  } else if (command === 'slot') {
    // 2.5 从历史槽位取得回退目标，校验其版本和镜像后交给 Shell 执行。
    const state = await json(statePath());
    const slot = env.DEPLOY_SLOT || state.previous_slot;
    if (!['blue', 'green'].includes(slot) || !state.slots?.[slot])
      throw new Error('没有可回退的槽位记录');
    const release = validateRelease(state.slots[slot]);
    exports({
      TARGET_SLOT: slot,
      BUILD_COMMIT: release.commit,
      BUILD_VERSION: release.version,
      GATEWAY_IMAGE: state.gateway_image,
      FRONTEND_IMAGE: release.images.frontend,
      BACKEND_IMAGE: release.images.backend,
    });
  } else if (command === 'commit-state') {
    // 2.6 保留历史槽位，组装新的活动/上一槽位、镜像和配置散列。
    const prior = await optional(statePath());
    const release = {
      version: env.BUILD_VERSION,
      commit: env.BUILD_COMMIT,
      images: {
        gateway: env.GATEWAY_IMAGE,
        frontend: env.FRONTEND_IMAGE,
        backend: env.BACKEND_IMAGE,
      },
    };
    const state = {
      project: env.PROJECT_ID,
      instance: env.DEPLOY_INSTANCE,
      active_slot: env.TARGET_SLOT,
      previous_slot: env.CURRENT_SLOT || null,
      gateway_image: env.GATEWAY_IMAGE,
      slots: { ...prior?.slots, [env.TARGET_SLOT]: release },
      config_checksum: env.CONFIG_CHECKSUM,
      updated_at: new Date().toISOString(),
    };
    let record;
    if (env.APP_ENV === 'test' && env.RELEASE_FILE) {
      record = await json(env.RELEASE_FILE);
    }
    // 2.7 先保存状态，再回写测试验证；第二步失败时恢复原状态并将错误向上传播。
    await save(statePath(), state);
    try {
      if (record) {
        await save(env.RELEASE_FILE, {
          ...record,
          verification: {
            status: 'passed',
            environment: 'test',
            commit: record.commit,
            images: record.images,
            at: new Date().toISOString(),
          },
        });
      }
    } catch (error) {
      if (prior) await save(statePath(), prior);
      else {
        const { unlink } = await import('node:fs/promises');
        await unlink(statePath());
      }
      throw error;
    }
  } else if (command === 'record') {
    // 2.8 追加脱敏后的操作摘要到 events.jsonl，关联环境、阶段、槽位及产物标识。
    const record = {
      at: new Date().toISOString(),
      operation: env.DEPLOY_OPERATION,
      project: env.PROJECT_ID,
      instance: env.DEPLOY_INSTANCE,
      environment: env.APP_ENV,
      strategy: env.DEPLOY_STRATEGY,
      phase: args[0],
      status: args[1],
      code: args[2] || undefined,
      active_slot: env.CURRENT_SLOT || null,
      target_slot: env.TARGET_SLOT || null,
      commit: env.BUILD_COMMIT,
      version: env.BUILD_VERSION,
      images: {
        gateway: env.GATEWAY_IMAGE,
        frontend: env.FRONTEND_IMAGE,
        backend: env.BACKEND_IMAGE,
      },
      config_checksum: env.CONFIG_CHECKSUM,
    };
    const { appendFile } = await import('node:fs/promises');
    await appendFile(
      join(env.DEPLOY_STATE_DIR, 'events.jsonl'),
      JSON.stringify(record) + '\n',
      { mode: 0o600 },
    );
  } else if (command === 'image-record') {
    // 2.9 按组件逐项保存镜像 digest，仅在同一 commit 时沿用先前已记录的组件。
    const path = join(env.DEPLOY_STATE_DIR, 'release.json');
    const prior = await optional(path);
    const component = args[0];
    if (!components.includes(component)) throw new Error('未知镜像组件');
    await save(path, {
      commit: env.BUILD_COMMIT,
      version: env.BUILD_VERSION,
      images: {
        ...(prior?.commit === env.BUILD_COMMIT ? prior.images : {}),
        [component]: args[1],
      },
    });
  } else throw new Error('未知交付配置操作');
}
// 3. 在脚本边界报告失败，保留 stdout 作为供 Shell 加载的结构化输出。
main().catch((error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
