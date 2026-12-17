'use strict';
/**
 * 最小 MCP stdio 客户端：启动 lib/mcp-server.js 子进程，完成 initialize 握手后
 * 以 JSON-RPC 2.0 tools/call 调工具。每次规划使用独立子进程，避免上下文串线。
 */
const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');

const DEFAULT_SERVER = path.join(__dirname, 'mcp-server.js');
const PROTOCOL_VERSION = '2024-11-05';

class McpClient {
  constructor(options = {}) {
    this.serverPath = options.serverPath || DEFAULT_SERVER;
    this.timeoutMs = Math.max(1000, Number(options.timeoutMs) || 30000);
    this.child = null;
    this.rl = null;
    this.pending = new Map();
    this.nextId = 1;
    this.started = null;
    this.closed = false;
    this.stderr = '';
  }

  _rejectAll(error) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
  }

  _write(message) {
    if (!this.child || !this.child.stdin.writable) throw new Error('MCP 子进程不可用');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  _request(method, params) {
    if (this.closed) return Promise.reject(new Error('MCP 客户端已关闭'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this._write({ jsonrpc: '2.0', id, method, params: params || {} }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  async start() {
    if (this.closed) throw new Error('MCP 客户端已关闭');
    if (this.started) return this.started;
    this.started = (async () => {
      this.child = spawn(process.execPath, [this.serverPath], {
        cwd: path.resolve(__dirname, '..'),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: process.env
      });
      this.child.stderr.on('data', (chunk) => {
        this.stderr = (this.stderr + chunk.toString()).slice(-4000);
      });
      this.child.on('error', (error) => {
        this.closed = true;
        this._rejectAll(new Error('MCP 子进程启动失败：' + error.message));
      });
      this.child.on('exit', (code) => {
        if (!this.closed) {
          this.closed = true;
          this._rejectAll(new Error('MCP 子进程已退出' + (code != null ? `（code ${code}）` : '') + (this.stderr ? '：' + this.stderr.trim().slice(-300) : '')));
        }
      });
      this.rl = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity });
      this.rl.on('line', (line) => {
        const text = String(line || '').trim();
        if (!text) return;
        let message;
        try { message = JSON.parse(text); } catch { return; }
        if (!message || message.id === undefined) return;
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message || 'MCP 调用失败'));
        else pending.resolve(message.result);
      });
      await this._request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'jiayouhui-plan', version: '1.0.0' }
      });
      this._write({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
      return true;
    })();
    try { await this.started; } catch (error) { this.close(); throw error; }
    return true;
  }

  async callTool(name, args, context) {
    await this.start();
    const argumentsObject = { ...(args && typeof args === 'object' ? args : {}) };
    if (context && typeof context === 'object') argumentsObject._context = context;
    const result = await this._request('tools/call', { name, arguments: argumentsObject });
    if (!result) throw new Error('MCP 工具返回为空');
    if (result.isError) {
      const text = Array.isArray(result.content) && result.content[0] && result.content[0].text;
      throw new Error(text || 'MCP 工具执行失败');
    }
    if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
    const text = Array.isArray(result.content) && result.content[0] && result.content[0].text;
    if (!text) return {};
    try { return JSON.parse(text); } catch { return { text }; }
  }

  async listTools() {
    await this.start();
    const result = await this._request('tools/list', {});
    return result && result.tools || [];
  }

  close() {
    this.closed = true;
    this._rejectAll(new Error('MCP 客户端已关闭'));
    try { if (this.rl) this.rl.close(); } catch {}
    if (this.child) {
      try { this.child.stdin.end(); } catch {}
      const child = this.child;
      setTimeout(() => { try { if (child.exitCode === null) child.kill(); } catch {} }, 500).unref?.();
    }
    this.child = null;
  }
}

function createClient(options) {
  return new McpClient(options);
}

module.exports = { McpClient, createClient, PROTOCOL_VERSION };
