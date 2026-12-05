import { expect, test } from '@playwright/test';

// 测试方法：在真实浏览器打开首页并等待健康请求完成。
// 验证点：1. 健康接口返回 200。2. 请求与当前页面同源。3. 页面最终显示服务可访问。
test('通过同源健康接口显示服务可访问', async ({ page }) => {
  const status = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/health/live',
  );
  await page.goto('/');
  const response = await status;
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).origin).toBe(new URL(page.url()).origin);
  await expect(page.getByRole('status')).toHaveText('服务可访问');
});

// 测试方法：阻塞浏览器健康请求，放行时模拟 503，再解除拦截并点击重新检查。
// 验证点：1. 请求等待期间显示正在检查服务。2. 503 后显示暂时无法访问。3. 重试成功后显示服务可访问。
test('显示加载和不可用状态，重试后恢复服务可访问', async ({ page }) => {
  let failRequest!: () => void;
  const networkGate = new Promise<void>((resolve) => {
    failRequest = resolve;
  });
  await page.route('**/api/health/live', (route) =>
    networkGate.then(() => route.fulfill({ status: 503, json: {} })),
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('正在检查服务');
  failRequest();
  await expect(page.getByRole('status')).toHaveText('暂时无法访问服务');
  await page.unroute('**/api/health/live');
  await page.getByRole('button', { name: '重新检查' }).click();
  await expect(page.getByRole('status')).toHaveText('服务可访问');
});
