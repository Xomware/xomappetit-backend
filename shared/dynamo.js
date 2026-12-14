'use strict';

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  QueryCommand,
  BatchGetCommand,
  BatchWriteCommand,
} = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_RETRIES = 6;

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Runs fn over items with at most `limit` in flight.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function queryAll(params) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({ ...params, ExclusiveStartKey }));
    items.push(...(res.Items || []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

// Unprocessed keys are throttling, not failure, so retry them with backoff.
async function batchGet(tableName, keys) {
  const items = [];
  await mapLimit(chunk(keys, 100), 8, async (part) => {
    let request = { [tableName]: { Keys: part } };
    for (let attempt = 0; request && Object.keys(request).length; attempt++) {
      if (attempt > MAX_RETRIES) throw new Error(`batchGet ${tableName}: unprocessed keys after retries`);
      if (attempt) await sleep(50 * 2 ** attempt);
      const res = await docClient.send(new BatchGetCommand({ RequestItems: request }));
      items.push(...(res.Responses?.[tableName] || []));
      request = res.UnprocessedKeys;
    }
  });
  return items;
}

async function batchPut(tableName, rows) {
  await mapLimit(chunk(rows, 25), 8, async (part) => {
    let request = { [tableName]: part.map((Item) => ({ PutRequest: { Item } })) };
    for (let attempt = 0; request && Object.keys(request).length; attempt++) {
      if (attempt > MAX_RETRIES) throw new Error(`batchPut ${tableName}: unprocessed items after retries`);
      if (attempt) await sleep(50 * 2 ** attempt);
      const res = await docClient.send(new BatchWriteCommand({ RequestItems: request }));
      request = res.UnprocessedItems;
    }
  });
}

module.exports = { docClient, chunk, mapLimit, queryAll, batchGet, batchPut };
