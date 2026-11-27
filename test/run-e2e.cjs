const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

function run(args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, options);
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

async function main() {
  // Always use a private local replica set, never DATABASE_URL from .env.
  const isolated = await fs.mkdtemp(
    path.join(os.tmpdir(), 'synapse-auth-e2e-'),
  );
  let replica;
  try {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const databaseUrl = replica.getUri('synapse_e2e');
    const options = {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        SYNAPSE_TEST_DATABASE_URL: databaseUrl,
        SYNAPSE_TEST_AUTH_SQLITE_PATH: path.join(isolated, 'auth.sqlite'),
      },
      stdio: 'inherit',
    };
    const schema = await run(
      [
        require.resolve('prisma/build/index.js'),
        'db',
        'push',
        '--skip-generate',
      ],
      options,
    );
    if (schema !== 0) {
      process.exitCode = schema;
      return;
    }
    const tests = await run(
      [
        require.resolve('jest/bin/jest'),
        '--config',
        './test/jest-e2e.json',
        ...process.argv.slice(2),
      ],
      options,
    );
    process.exitCode = tests;
  } finally {
    await replica?.stop();
    for (const entry of await fs.readdir(isolated)) {
      await fs.unlink(path.join(isolated, entry));
    }
    await fs.rmdir(isolated);
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
