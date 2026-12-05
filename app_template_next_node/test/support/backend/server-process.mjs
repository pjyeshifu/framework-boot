import { Server } from 'node:http';
import { WriteStream } from 'node:fs';

let releaseResponse;
const listen = Server.prototype.listen;
const end = WriteStream.prototype.end;
const closedFiles = new Set();

WriteStream.prototype.end = function (...args) {
  if (String(this.path).endsWith('.log')) {
    this.once('close', () => {
      closedFiles.add(this.path);
      if (closedFiles.size === 3) process.send({ type: 'log-files-closed' });
    });
  }
  return end.apply(this, args);
};

// 保留真实入口和 HTTP 链路，只暂缓指定响应，供退出测试控制在途请求。
Server.prototype.listen = function (...args) {
  this.prependListener('request', (request, response) => {
    if (request.headers['x-test-queued-request'] === 'true')
      process.send({ type: 'queued-request' });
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
    setImmediate(() => process.send({ type: 'ready' }));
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
