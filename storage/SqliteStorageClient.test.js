'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const SqliteStorageClient = require('./SqliteStorageClient');
const { runContractTests } = require('./contractTests');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'managely-test-'));
  const dbPath = path.join(dir, 'tasks.db');
  const client = new SqliteStorageClient({ dbPath });
  await client.init();
  return {
    client,
    teardown: async () => {
      await client.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

runContractTests('SqliteStorageClient', setup);
