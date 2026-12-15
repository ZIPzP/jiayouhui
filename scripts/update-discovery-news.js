'use strict';

const discovery = require('../lib/discovery-news');

(async () => {
  try {
    const data = await discovery.refresh({ force: true });
    console.log(JSON.stringify({
      ok: true,
      updatedAt: data.updatedAt,
      items: data.items.length,
      sources: discovery.sources.map((s) => s.id)
    }));
    if (data.error) process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error.message }));
    process.exitCode = 1;
  }
})();
