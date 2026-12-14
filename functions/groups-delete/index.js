'use strict';

const { getUserId } = require('../../shared/auth');
const { ok, badRequest, forbidden, notFound, serverError } = require('../../shared/response');
const { getGroup, deleteGroup } = require('../../shared/groups');

/** Owner deletes the group and every membership row. */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { groupId } = body;
    if (typeof groupId !== 'string' || !groupId) return badRequest('groupId is required');

    const group = await getGroup(groupId);
    if (!group || !group.memberIds.includes(userId)) return notFound('Group not found');
    if (group.ownerId !== userId) return forbidden('Only the owner can delete the group');

    await deleteGroup(group);
    return ok({ ok: true });
  } catch (err) {
    console.error('groups-delete error:', err);
    return serverError(err.message);
  }
};
