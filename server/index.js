'use strict';

const http = require('node:http');
const { config } = require('./config');
const { createClient } = require('./prsocial');
const { createApp } = require('./app');

if (require.main === module) {
  const client = createClient({
    apiBase: config.apiBase,
    apiToken: config.apiToken,
    timeoutMs: config.requestTimeoutMs,
  });
  const handler = createApp({ config, client });
  const server = http.createServer(handler);

  server.listen(config.port, config.host, () => {
    console.log(
      `RIBHI server listening on ${config.host}:${config.port} ` +
        `(pr_social_token=${config.apiToken ? 'set' : 'missing'}, access_key=${config.accessKey ? 'set' : 'missing'})`,
    );
  });

  const shutdown = () => {
    handler.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp, createClient, config };
