'use strict';
/**
 * 家游汇 MCP Server（stdio / JSON-RPC 2.0）。
 * 工具执行仍复用项目里的本地 RAG、12306 与天气模块，但协议层是真实 MCP：
 * initialize → tools/list → tools/call。服务本身不联网监听端口，由 MCP 客户端以子进程方式连接。
 */
const readline = require('readline');
const rag = require('./rag');
const train = require('./train');
const weather = require('./weather');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'jiayouhui-travel', version: '1.0.0' };

const TOOLS = [
  {
    name: 'search_travel_knowledge',
    description: '检索家游汇本地家庭旅行知识（目的地、适老、美食、打包与规则）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词' },
        destinationId: { type: 'string', description: '目的地 id；可由行程上下文提供' }
      },
      required: ['query']
    }
  },
  {
    name: 'get_transport_options',
    description: '查询去程或返程的真实 12306 车次、时刻与参考票价。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['outbound', 'inbound'] },
        origin: { type: 'string', description: '出发城市；可由行程上下文提供' },
        destinationName: { type: 'string', description: '目的地城市；可由行程上下文提供' },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        travelTime: { type: 'string' }
      },
      required: ['direction']
    }
  },
  {
    name: 'get_weather_forecast',
    description: '查询城市未来天气预报。',
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string' },
        destinationId: { type: 'string' }
      },
      required: []
    }
  }
];

function clockHour(value) {
  const m = /^(\d{1,2}):/.exec(String(value || ''));
  return m ? Number(m[1]) : -1;
}

function timeFilter(items, travelTime) {
  if (!Array.isArray(items) || !items.length) return { trains: [], display: '' };
  const preferred = travelTime || '上午';
  if (!preferred || preferred === '未定') return { trains: items, display: '' };
  const inWindow = (h) => preferred === '上午' ? (h >= 5 && h < 12) : preferred === '中午' ? (h >= 12 && h < 14) : (h >= 14);
  const hit = items.filter((item) => inWindow(clockHour(item.fromTime)));
  const picked = hit.length ? hit : items.filter((item) => clockHour(item.fromTime) >= 5 && clockHour(item.fromTime) < 12);
  return { trains: picked.length ? picked : items, display: hit.length ? `（已按「${preferred}」时段筛选）` : '' };
}

function spreadByTime(items, limit = 12) {
  if (!Array.isArray(items) || items.length <= limit) return Array.isArray(items) ? items : [];
  return Array.from({ length: limit }, (_, i) => items[Math.round(i * (items.length - 1) / (limit - 1))]);
}

async function callTool(name, args, context) {
  const ctx = context && typeof context === 'object' ? context : {};
  const input = args && typeof args === 'object' ? args : {};
  if (name === 'search_travel_knowledge') {
    const query = String(input.query || '').trim().slice(0, 300);
    if (!query) throw new Error('检索词为空');
    const destinationId = String(input.destinationId || ctx.destinationId || '').trim();
    const raw = rag.retrieve(query, destinationId ? { destinationId, limit: 6 } : { limit: 6 });
    const citations = rag.publicCitations(raw);
    return {
      summary: `检索到 ${citations.length} 条本地依据`,
      citations,
      context: rag.promptBlock(raw)
    };
  }
  if (name === 'get_transport_options') {
    const direction = input.direction === 'inbound' ? 'inbound' : 'outbound';
    const origin = String(input.origin || ctx.origin || '').trim();
    const destinationName = String(input.destinationName || ctx.destinationName || '').trim();
    const startDate = String(input.startDate || ctx.startDate || '').slice(0, 10);
    const endDate = String(input.endDate || ctx.endDate || '').slice(0, 10);
    const stopover = Array.isArray(ctx.waypoints) && ctx.waypoints.length ? ctx.waypoints[ctx.waypoints.length - 1] : '';
    const returnFrom = String(ctx.returnFrom || stopover || destinationName).trim();
    const returnDest = String(ctx.returnDest || origin).trim();
    const from = direction === 'outbound' ? origin : returnFrom;
    const to = direction === 'outbound' ? destinationName : returnDest;
    const date = direction === 'outbound' ? startDate : endDate;
    const transport = String(ctx.transport || '');
    if (transport && !['高铁', '火车', '未定', ''].includes(transport)) {
      return { summary: '用户已选择非铁路交通，跳过 12306', trains: [], rail: { outbound: [], inbound: [] } };
    }
    const canonical = ctx.realTrains;
    if (canonical && typeof canonical === 'object' && (Array.isArray(canonical.outbound) || Array.isArray(canonical.inbound))) {
      const outbound = Array.isArray(canonical.outbound) ? canonical.outbound : [];
      const inbound = Array.isArray(canonical.inbound) ? canonical.inbound : [];
      return {
        summary: `已获取 ${outbound.length} 趟去程和 ${inbound.length} 趟返程车次（12306 官方查询）`,
        trains: direction === 'inbound' ? inbound : outbound,
        rail: { outbound, inbound, display: canonical.display || '' }
      };
    }
    if (!from || !to || !date) throw new Error('缺少始发/到达城市或日期上下文');
    const result = await train.queryTrainsWithPrices(from, to, date, 400);
    if (!result || !result.ok) {
      return { summary: `12306 查询失败（${(result && result.error) || '未知'}）`, trains: [], rail: { outbound: [], inbound: [] } };
    }
    const picked = timeFilter(result.trains || [], input.travelTime || ctx.travelTime);
    const rows = spreadByTime(picked.trains, 12);
    return {
      summary: `已获取 ${rows.length} 趟${direction === 'inbound' ? '返程' : '去程'}车次（12306 官方查询）`,
      trains: rows,
      rail: {
        outbound: direction === 'outbound' ? rows : [],
        inbound: direction === 'inbound' ? rows : [],
        display: picked.display || ''
      }
    };
  }
  if (name === 'get_weather_forecast') {
    const city = String(input.city || '').trim();
    if (city) {
      if (!weather.isCityName(city)) throw new Error('城市名不合法');
      const data = await weather.getForecastByCity(city);
      return { summary: `已获取 ${data.name || city} 未来 ${(data.days || []).slice(0, 8).length} 天天气`, days: (data.days || []).slice(0, 8), source: data.source || '天气预报数据源' };
    }
    const destinationName = String(input.destinationName || ctx.destinationName || '').trim();
    if (!destinationName) throw new Error('缺少城市名称');
    if (!weather.isCityName(destinationName)) throw new Error('城市名不合法');
    const data = await weather.getForecastByCity(destinationName);
    const days = (data.days || []).slice(0, 8);
    return { summary: `已获取 ${data.name || destinationName} 未来 ${days.length} 天天气`, days, source: data.source || '天气预报数据源' };
  }
  throw new Error('未知工具：' + name);
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

async function handle(message) {
  if (!message || typeof message !== 'object') return;
  const method = message.method;
  const id = message.id;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO } });
    return;
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'ping') {
    if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    if (id !== undefined) send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    try {
      const params = message.params || {};
      const name = params.name;
      const args = params.arguments || {};
      if (!TOOLS.some((tool) => tool.name === name)) throw new Error('未知工具：' + name);
      const ctx = args._context || {};
      const payload = await callTool(name, args, ctx);
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
          isError: false
        }
      });
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ error: String((error && error.message) || error) }) }],
          isError: true
        }
      });
    }
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + String(method || '') } });
  }
}

function start() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const text = String(line || '').trim();
    if (!text) return;
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (Array.isArray(message)) Promise.all(message.map(handle)).catch(() => {});
    else handle(message).catch((error) => {
      if (message && message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: String((error && error.message) || error) } });
    });
  });
}

if (require.main === module) start();

module.exports = { TOOLS, callTool, handle, start, PROTOCOL_VERSION, SERVER_INFO };
