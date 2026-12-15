import { Server } from 'node:http';
import { Pool } from 'pg';

if (process.env.TEST_POOL_CLOSE_FAILURE === 'true') {
  const end = Pool.prototype.end;
  Pool.prototype.end = async function () {
    await end.call(this);
    throw new Error('test pool close failed');
  };
}

let releaseResponse;
const listen = Server.prototype.listen;

// 保留真实入口和 HTTP 链路，只暂缓指定响应，供退出测试控制在途请求。
Server.prototype.listen = function (...args) {
  this.prependListener('request', (request, response) => {
    if (request.headers['x-test-hold-response'] !== 'true') return;
    const end = response.end;
    response.end = function (...values) {
      releaseResponse = () => end.apply(this, values);
      this.flushHeaders();
      process.send({ type: 'response-held' });
      return this;
    };
  });
  this.once('listening', () => {
    setImmediate(() =>
      process.send({
        type: 'ready',
        requestTimeout: this.requestTimeout,
        headersTimeout: this.headersTimeout,
        keepAliveTimeout: this.keepAliveTimeout,
        timeout: this.timeout,
      }),
    );
  });
  return listen.apply(this, args);
};

process.on('message', (message) => {
  if (message.type === 'release-response') releaseResponse();
  if (message.type === 'signal') {
    // Windows 的 kill 会强制结束子进程，直接派发事件以验证同一退出处理器。
    if (message.signal !== 'SIGINT' && message.signal !== 'SIGTERM')
      throw new Error('Unsupported test signal');
    const handled = process.emit(message.signal);
    process.send({ type: 'shutdown-started', handled });
  }
});
process.channel.unref();
