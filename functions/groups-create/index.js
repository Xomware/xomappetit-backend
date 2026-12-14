'use strict';

const { v4: uuidv4 } = require('uuid');
const { getUserId } = require('../../shared/auth');
const { created, badRequest, serverError } = require('../../shared/response');
const { MAX_MEMBERS, readName, readIds, checkAddable, saveGroup, addMemberRows } = require('../../shared/groups');

/**
 * Create a group owned by the caller. Every memberId must be the caller's
 * friend with no block in either direction; the caller is always a member.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const name = readName(body.name);
    const ids = readIds(body.memberIds, 'memberIds').filter((id) => id !== userId);
    if (ids.length + 1 > MAX_MEMBERS) return badRequest(`a group has at most ${MAX_MEMBERS} members`);
    await checkAddable(userId, ids);

    const now = new Date().toISOString();
    const group = {
      groupId: uuidv4(),
      name,
      ownerId: userId,
      memberIds: [userId, ...ids],
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    await saveGroup(group);
    await addMemberRows(group.groupId, group.memberIds, now);
    return created({ group });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(err.message);
    console.error('groups-create error:', err);
    return serverError(err.message);
  }
};
