import { expect, test } from '@playwright/test';

// 在真实浏览器打开首页并等待健康请求，验证接口返回 200、请求与页面同源，页面最终显示服务可访问。
test('shows the service status through the same-origin API', async ({
  page,
}) => {
  const status = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/health/live',
  );
  await page.goto('/');
  const response = await status;
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).origin).toBe(new URL(page.url()).origin);
  await expect(page.getByRole('status')).toHaveText('服务可访问');
});

// 暂时阻塞健康请求以观察加载状态，再模拟 503 并解除拦截后点击重试，
// 验证页面依次显示正在检查、暂时无法访问和服务可访问三个状态。
test('recovers from an unavailable health check', async ({ page }) => {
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
