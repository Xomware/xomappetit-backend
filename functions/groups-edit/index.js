'use strict';

const { getUserId } = require('../../shared/auth');
const { ok, badRequest, forbidden, notFound, conflict, serverError } = require('../../shared/response');
const {
  MAX_MEMBERS, readName, readIds, checkAddable, getGroup, saveGroup, addMemberRows, removeMemberRows,
} = require('../../shared/groups');

/**
 * Owner renames the group and/or adds and removes members. Added members
 * must be the owner's friends with no block either way. 409 if the group
 * changed since it was read (e.g. a member left); retry.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { groupId } = body;
    if (typeof groupId !== 'string' || !groupId) return badRequest('groupId is required');
    const name = body.name === undefined ? undefined : readName(body.name);
    const addIds = readIds(body.addIds, 'addIds');
    const removeIds = readIds(body.removeIds, 'removeIds');
    if (removeIds.includes(userId)) return badRequest('the owner cannot be removed; leave or delete the group');

    const group = await getGroup(groupId);
    if (!group || !group.memberIds.includes(userId)) return notFound('Group not found');
    if (group.ownerId !== userId) return forbidden('Only the owner can edit the group');

    const added = addIds.filter((id) => !group.memberIds.includes(id) && !removeIds.includes(id));
    const removed = removeIds.filter((id) => group.memberIds.includes(id));
    const memberIds = [...group.memberIds.filter((id) => !removed.includes(id)), ...added];
    if (memberIds.length > MAX_MEMBERS) return badRequest(`a group has at most ${MAX_MEMBERS} members`);
    await checkAddable(userId, added);

    const now = new Date().toISOString();
    const next = { ...group, name: name ?? group.name, memberIds, version: group.version + 1, updatedAt: now };
    await saveGroup(next);
    await Promise.all([addMemberRows(groupId, added, now), removeMemberRows(groupId, removed)]);
    return ok({ group: next });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(err.message);
    if (err.name === 'ConditionalCheckFailedException') return conflict('Group changed, try again');
    console.error('groups-edit error:', err);
    return serverError(err.message);
  }
};
