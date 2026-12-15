import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

// 测试方法：使用 YAML 解析器读取业务 Compose，核对网络、端口、日志及停止配置。
// 验证点：
// 1. 情况：业务容器网络。预期结果：gateway 仅向宿主机回环地址发布8802，前后端不发布端口且只加入内部网络。
// 2. 情况：后端退出与日志。预期结果：停止预算为30秒，两个槽位挂载各自日志。
// 3. 情况：实例网络。预期结果：所有业务服务只加入同一个按项目和实例派生的网络，无外部共享网络依赖。
it('Compose 通过本机端口接入宿主机入口并隔离业务实例', async () => {
  const compose = parse(await readFile(root + '/deploy/compose.yaml', 'utf8'), {
    merge: true,
  });
  expect(Object.keys(compose.services)).toEqual([
    'gateway',
    'frontend_blue',
    'backend_blue',
    'frontend_green',
    'backend_green',
  ]);
  for (const [name, service] of Object.entries(compose.services)) {
    if (name === 'gateway') {
      expect(service).toHaveProperty('ports', ['127.0.0.1:8802:8080']);
    } else {
      expect(service).not.toHaveProperty('ports');
    }
    expect(service).toHaveProperty('networks', ['internal']);
  }
  for (const slot of ['blue', 'green']) {
    expect(compose.services['backend_' + slot].stop_grace_period).toBe('30s');
    expect(compose.services['backend_' + slot].volumes).toContainEqual(
      expect.stringContaining('/' + slot + ':/app/logs'),
    );
  }
  expect(compose.networks).toEqual({
    internal: {
      name: '${COMPOSE_PROJECT_NAME:?COMPOSE_PROJECT_NAME is required}-internal',
    },
  });
});
