'use strict';
const test = require('node:test');
const assert = require('node:assert');

const { createClient, PROTOCOL_VERSION } = require('../lib/mcp-client');

test('MCP 客户端完成真实 stdio 握手并列出三个工具与本地 RAG 结果', async () => {
  assert.equal(PROTOCOL_VERSION, '2024-11-05');
  const client = createClient();
  try {
    await client.start();
    const tools = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['get_transport_options', 'get_weather_forecast', 'search_travel_knowledge']);
    assert.equal(tools.every((tool) => tool.inputSchema && tool.inputSchema.type === 'object'), true);

    const result = await client.callTool(
      'search_travel_knowledge',
      { query: '杭州 老人 少走路 不吃辣' },
      { destinationId: 'hangzhou' }
    );
    assert.match(result.summary, /检索到 \d+ 条本地依据/);
    assert.ok(Array.isArray(result.citations));
    assert.ok(result.citations.length > 0);
    assert.equal(typeof result.context, 'string');
    assert.ok(result.context.length > 0);
    assert.ok(result.citations.every((item) => item.source && item.title));

    await assert.rejects(client.callTool('not_a_real_tool', {}), /未知工具/);
  } finally {
    client.close();
  }
});

test('MCP 车次工具使用预查上下文中的同一份实时车次', async () => {
  const client = createClient();
  try {
    await client.start();
    const outbound = [{ no: 'G7686', fromTime: '09:07', toTime: '10:16' }];
    const inbound = [{ no: 'G7640', fromTime: '08:28', toTime: '09:34' }];
    const result = await client.callTool(
      'get_transport_options',
      { direction: 'inbound' },
      { transport: '高铁', realTrains: { outbound, inbound, display: { outboundNote: '预查' } } }
    );
    assert.equal(result.trains.length, 1);
    assert.equal(result.trains[0].no, 'G7640');
    assert.equal(result.rail.outbound.length, 1);
    assert.equal(result.rail.inbound.length, 1);
    assert.equal(result.rail.display.outboundNote, '预查');
  } finally {
    client.close();
  }
});
