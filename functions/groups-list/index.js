'use strict';

const { getUserId } = require('../../shared/auth');
const { queryAll, batchGet } = require('../../shared/dynamo');
const { ok, serverError } = require('../../shared/response');

/** The caller's groups, by name. */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const rows = await queryAll({
      TableName: process.env.GROUP_MEMBERS_TABLE_NAME,
      KeyConditionExpression: 'userId = :u',
      ExpressionAttributeValues: { ':u': userId },
    });
    const groups = await batchGet(process.env.GROUPS_TABLE_NAME, rows.map((r) => ({ groupId: r.groupId })));
    return ok({
      groups: groups
        .filter((g) => g.memberIds.includes(userId))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((g) => ({ groupId: g.groupId, name: g.name, ownerId: g.ownerId, memberCount: g.memberIds.length })),
    });
  } catch (err) {
    console.error('groups-list error:', err);
    return serverError(err.message);
  }
};
