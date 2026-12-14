'use strict';

const { getUserId } = require('../../shared/auth');
const { ok, badRequest, notFound, conflict, serverError } = require('../../shared/response');
const { getGroup, saveGroup, removeMemberRows, deleteGroup } = require('../../shared/groups');

/** Leave a group. The owner leaving deletes it. */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { groupId } = body;
    if (typeof groupId !== 'string' || !groupId) return badRequest('groupId is required');

    const group = await getGroup(groupId);
    if (!group || !group.memberIds.includes(userId)) return notFound('Group not found');

    if (group.ownerId === userId) {
      await deleteGroup(group);
      return ok({ ok: true });
    }
    await saveGroup({
      ...group,
      memberIds: group.memberIds.filter((id) => id !== userId),
      version: group.version + 1,
      updatedAt: new Date().toISOString(),
    });
    await removeMemberRows(groupId, [userId]);
    return ok({ ok: true });
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') return conflict('Group changed, try again');
    console.error('groups-leave error:', err);
    return serverError(err.message);
  }
};
