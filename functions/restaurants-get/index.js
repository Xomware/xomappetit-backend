'use strict';

const { GetCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient, mapLimit } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { friendIdsOf } = require('../../shared/friendships');
const { blockedIdsOf } = require('../../shared/blocks');
const { ok, badRequest, notFound, serverError } = require('../../shared/response');
const { dishesAt } = require('../../shared/dishes');
const { startMenuFind } = require('../../shared/menu-status');
const { restaurantKey, dishKey, userRowsFor, visitsAt, myRows, globalRows } = require('../../shared/rollups');
const { toScore, axesScore, myScore, friendsScore, canSeeVisit } = require('../../shared/scores');

/**
 * One restaurant with the caller's, friends' and everyone's scores, its
 * dishes with the same three scores, the caller's visits, and other people's
 * visits the caller is allowed to see. With `findMenu: true`, also starts a
 * web search for the menu.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { restaurantId } = body;
    if (typeof restaurantId !== 'string' || !restaurantId) return badRequest('restaurantId is required');

    const { Item: restaurant } = await docClient.send(new GetCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId },
    }));
    if (!restaurant) return notFound('Restaurant not found');

    const rKey = restaurantKey(restaurantId);
    const [menu, friendIds, blockedIds, dishes, visits, restaurantUserRows] = await Promise.all([
      body.findMenu === true ? startMenuFind(restaurant) : restaurant.menu,
      friendIdsOf(userId),
      blockedIdsOf(userId),
      dishesAt(restaurantId),
      visitsAt(restaurantId),
      userRowsFor(rKey),
    ]);

    const keys = [rKey, ...dishes.map((d) => dishKey(d.dishId))];
    const [mine, global] = await Promise.all([myRows(userId, keys), globalRows(keys)]);
    // Friends' dish scores need every rater of each dish; skip the queries
    // when there are no friends to find.
    const dishUserRows = friendIds.size
      ? await mapLimit(dishes, 8, (d) => userRowsFor(dishKey(d.dishId)))
      : dishes.map(() => []);

    const myVisits = visits.filter((v) => v.userId === userId);
    const visibleVisits = visits.filter((v) => v.userId !== userId && canSeeVisit(v, userId, friendIds, blockedIds));

    return ok({
      restaurant: { ...restaurant, menu },
      scores: {
        me: myScore(mine.get(rKey)),
        friends: friendsScore(restaurantUserRows, friendIds),
        everyone: toScore(global.get(rKey)),
        axes: {
          me: mine.get(rKey)?.axes ?? null,
          everyone: axesScore(global.get(rKey)?.axes),
        },
      },
      dishes: dishes.map((dish, i) => {
        const key = dishKey(dish.dishId);
        return {
          ...dish,
          me: myScore(mine.get(key)),
          friends: friendsScore(dishUserRows[i], friendIds),
          everyone: toScore(global.get(key)),
          myNotes: myVisits.flatMap((v) => (v.dishRatings || [])
            .filter((d) => d.dishId === dish.dishId && d.notes)
            .map((d) => ({ visitId: v.visitId, visitedAt: v.visitedAt, score: d.score, notes: d.notes }))),
        };
      }),
      myVisits,
      visibleVisits,
    });
  } catch (err) {
    console.error('restaurants-get error:', err);
    return serverError(err.message);
  }
};
