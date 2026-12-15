'use strict';

// In-memory DynamoDB behind docClient.send, enough for handler tests:
// Get/Put/Update (SET only, with simple conditions)/Delete, Query on tables and GSIs (equality, begins_with, simple
// equality filters), BatchGet, BatchWrite. Table and index keys mirror
// SCHEMA.md.
const SCHEMA = {
  restaurants: { key: ['restaurantId'], indexes: { 'gh5-index': ['gh5'] } },
  cells: { key: ['gh5'] },
  dishes: { key: ['dishId'], indexes: { 'restaurant-index': ['restaurantId', 'nameKey'] } },
  visits: { key: ['visitId'], indexes: { 'user-index': ['userId', 'visitedAt'], 'restaurant-index': ['restaurantId', 'visitedAt'] } },
  'user-scores': { key: ['userId', 'targetKey'], indexes: { 'target-index': ['targetKey', 'userId'] } },
  scores: { key: ['targetKey'] },
  friendships: { key: ['userId', 'friendUserId'] },
  blocks: { key: ['userId', 'blockedUserId'] },
  groups: { key: ['groupId'] },
  'group-members': { key: ['userId', 'groupId'] },
};

const ENV = {
  RESTAURANTS_TABLE_NAME: 'restaurants',
  CELLS_TABLE_NAME: 'cells',
  DISHES_TABLE_NAME: 'dishes',
  VISITS_TABLE_NAME: 'visits',
  USER_SCORES_TABLE_NAME: 'user-scores',
  SCORES_TABLE_NAME: 'scores',
  FRIENDSHIPS_TABLE_NAME: 'friendships',
  BLOCKS_TABLE_NAME: 'blocks',
  GROUPS_TABLE_NAME: 'groups',
  GROUP_MEMBERS_TABLE_NAME: 'group-members',
};

function install(docClient) {
  Object.assign(process.env, ENV);
  const data = Object.fromEntries(Object.keys(SCHEMA).map((t) => [t, new Map()]));
  const id = (table, o) => SCHEMA[table].key.map((k) => o[k]).join('|');
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function matches(item, expr, names = {}, values = {}) {
    if (!expr) return true;
    return expr.split(/\s+AND\s+/i).every((clause) => {
      const exists = clause.match(/attribute_(not_)?exists\(([#\w]+)\)/);
      if (exists) return (item[names[exists[2]] || exists[2]] === undefined) === Boolean(exists[1]);
      const bw = clause.match(/begins_with\((\S+),\s*(:\w+)\)/);
      if (bw) return String(item[names[bw[1]] || bw[1]] ?? '').startsWith(values[bw[2]]);
      const eq = clause.match(/(\S+)\s*=\s*(:\w+)/);
      if (!eq) throw new Error(`fake-dynamo: unsupported expression ${clause}`);
      return JSON.stringify(item[names[eq[1]] || eq[1]]) === JSON.stringify(values[eq[2]]);
    });
  }

  docClient.send = async (cmd) => {
    const i = cmd.input;
    switch (cmd.constructor.name) {
      case 'GetCommand': {
        const item = data[i.TableName].get(id(i.TableName, i.Key));
        return { Item: item && clone(item) };
      }
      case 'PutCommand': {
        const key = id(i.TableName, i.Item);
        const current = data[i.TableName].get(key) || {};
        if (!matches(current, i.ConditionExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) {
          throw Object.assign(new Error('conditional'), { name: 'ConditionalCheckFailedException' });
        }
        data[i.TableName].set(key, clone(i.Item));
        return {};
      }
      case 'UpdateCommand': {
        // SET only: `SET #a = :a, b = :b`.
        const key = id(i.TableName, i.Key);
        const item = data[i.TableName].get(key) || clone(i.Key);
        if (!matches(item, i.ConditionExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) {
          throw Object.assign(new Error('conditional'), { name: 'ConditionalCheckFailedException' });
        }
        const sets = i.UpdateExpression.replace(/^SET\s+/i, '').split(/\s*,\s*/);
        for (const s of sets) {
          const [name, value] = s.split(/\s*=\s*/);
          item[(i.ExpressionAttributeNames || {})[name] || name] = clone(i.ExpressionAttributeValues[value]);
        }
        data[i.TableName].set(key, item);
        return {};
      }
      case 'DeleteCommand':
        data[i.TableName].delete(id(i.TableName, i.Key));
        return {};
      case 'QueryCommand': {
        const sortKey = i.IndexName ? SCHEMA[i.TableName].indexes[i.IndexName][1] : SCHEMA[i.TableName].key[1];
        let items = [...data[i.TableName].values()]
          .filter((it) => matches(it, i.KeyConditionExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues))
          .filter((it) => matches(it, i.FilterExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues));
        if (sortKey) items.sort((a, b) => String(a[sortKey]).localeCompare(String(b[sortKey])));
        if (i.ScanIndexForward === false) items.reverse();
        if (i.Limit) items = items.slice(0, i.Limit);
        return { Items: items.map(clone) };
      }
      case 'BatchGetCommand': {
        const Responses = {};
        for (const [table, { Keys }] of Object.entries(i.RequestItems)) {
          Responses[table] = Keys.map((k) => data[table].get(id(table, k))).filter(Boolean).map(clone);
        }
        return { Responses };
      }
      case 'BatchWriteCommand':
        for (const [table, reqs] of Object.entries(i.RequestItems)) {
          for (const r of reqs) data[table].set(id(table, r.PutRequest.Item), clone(r.PutRequest.Item));
        }
        return {};
      default:
        throw new Error(`fake-dynamo: unsupported ${cmd.constructor.name}`);
    }
  };
  return data;
}

module.exports = { install };
