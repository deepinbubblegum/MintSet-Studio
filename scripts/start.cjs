// Usage: node start.cjs [--dev]. Listens on PORT, 1717 by default.
const { startServer } = require('../server/launcher.cjs');

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT || 1717);
let server;

function stop() {
  if (dev || !server) process.exit(0);
  // Requests in progress get a moment to finish, well inside Docker's 10 seconds
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}

// Before startup: as process 1 in a container, Node ignores signals that have no listener
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

startServer({ dev, port })
  .then(started => {
    server = started;
    console.log(`MintSet Studio is ready on http://localhost:${server.address().port}`);
    // Next listens to both events without printing, which would hide failures of background tasks
    process.on('uncaughtException', error => console.error(error));
    process.on('unhandledRejection', error => console.error(error));
  })
  .catch(error => {
    console.error('Failed to start server', error);
    process.exit(1);
  });
