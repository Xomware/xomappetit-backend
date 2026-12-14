'use strict';

const { GetCommand, PutCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient, batchPut, mapLimit } = require('./dynamo');
const { friendIdsOf } = require('./friendships');
const { blockExistsBetween } = require('./blocks');

// Validation failures throw RangeError; handlers turn that into a 400.
// The group row's memberIds is the source of truth for membership;
// group-members rows only index "my groups" and may briefly lag it.

const MAX_NAME = 60;
const MAX_MEMBERS = 50;

function readName(v) {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || name.length > MAX_NAME) throw new RangeError(`name must be 1-${MAX_NAME} characters`);
  return name;
}

function readIds(v, field) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((id) => typeof id !== 'string' || !id)) {
    throw new RangeError(`${field} must be an array of user ids`);
  }
  return [...new Set(v)];
}

async function checkAddable(ownerId, ids) {
  if (!ids.length) return;
  const friends = await friendIdsOf(ownerId);
  const stranger = ids.find((id) => !friends.has(id));
  if (stranger) throw new RangeError(`not your friend: ${stranger}`);
  const blocked = await mapLimit(ids, 8, (id) => blockExistsBetween(ownerId, id));
  if (blocked.some(Boolean)) throw new RangeError('one or more of those users cannot be added');
}

async function getGroup(groupId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: process.env.GROUPS_TABLE_NAME,
    Key: { groupId },
    ConsistentRead: true,
  }));
  return Item;
}

// Writes `group` only if the stored row is still at `version - 1`, so an
// owner's edit and a member leaving can't overwrite each other's memberIds.
// Throws ConditionalCheckFailedException when the row moved on.
async function saveGroup(group) {
  await docClient.send(new PutCommand({
    TableName: process.env.GROUPS_TABLE_NAME,
    Item: group,
    ConditionExpression: group.version === 1 ? 'attribute_not_exists(groupId)' : 'version = :v',
    ExpressionAttributeValues: group.version === 1 ? undefined : { ':v': group.version - 1 },
  }));
}

const addMemberRows = (groupId, userIds, joinedAt) =>
  batchPut(process.env.GROUP_MEMBERS_TABLE_NAME, userIds.map((userId) => ({ userId, groupId, joinedAt })));

const removeMemberRows = (groupId, userIds) => mapLimit(userIds, 8, (userId) => docClient.send(new DeleteCommand({
  TableName: process.env.GROUP_MEMBERS_TABLE_NAME,
  Key: { userId, groupId },
})));

async function deleteGroup(group) {
  await docClient.send(new DeleteCommand({ TableName: process.env.GROUPS_TABLE_NAME, Key: { groupId: group.groupId } }));
  await removeMemberRows(group.groupId, group.memberIds);
}

module.exports = {
  MAX_MEMBERS,
  readName,
  readIds,
  checkAddable,
  getGroup,
  saveGroup,
  addMemberRows,
  removeMemberRows,
  deleteGroup,
};
