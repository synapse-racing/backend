const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

function syncGeneratedClient(root) {
  const schema = fs.readFileSync(
    path.join(root, 'prisma/schema.prisma'),
    'utf8',
  );
  const nodeModules = fs.realpathSync(path.join(root, 'node_modules'));
  const hasCurrentSchema = (dir) => {
    try {
      const generated = fs.readFileSync(
        path.join(dir, 'schema.prisma'),
        'utf8',
      );
      return generated.replace(/\r\n/g, '\n') === schema.replace(/\r\n/g, '\n');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return false;
    }
  };

  const consumers = ['.', 'libs/database', 'libs/training', 'libs/users'];
  const targets = new Set();
  for (const workspace of consumers) {
    const local = createRequire(path.join(root, workspace, 'package.json'));
    const client = createRequire(local.resolve('@prisma/client'));
    targets.add(path.dirname(client.resolve('.prisma/client/default')));
  }
  const source = [path.join(nodeModules, '.prisma/client'), ...targets].find(
    hasCurrentSchema,
  );
  if (!source)
    throw new Error(
      'Prisma generate did not produce a client for prisma/schema.prisma',
    );

  let synchronized = 0;
  for (const target of targets) {
    const relative = path.relative(root, fs.realpathSync(target));
    if (
      path.isAbsolute(relative) ||
      relative.startsWith('..') ||
      !relative.split(path.sep).includes('node_modules')
    ) {
      throw new Error(
        'The resolved Prisma client is outside workspace node_modules',
      );
    }
    if (hasCurrentSchema(target)) continue;
    fs.cpSync(source, target, { recursive: true, force: true });
    if (!hasCurrentSchema(target))
      throw new Error('Prisma client synchronization failed');
    synchronized++;
  }
  console.log(
    'Prisma schema verified in all workspace clients (' +
      synchronized +
      ' synchronized).',
  );
}

module.exports = { syncGeneratedClient };
if (require.main === module) syncGeneratedClient(path.resolve(__dirname, '..'));
