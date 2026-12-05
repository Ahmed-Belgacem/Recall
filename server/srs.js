const MIN = 60 * 1000
const DAY = 24 * 60 * MIN

const RATINGS = new Set(['again', 'hard', 'good', 'easy'])

export function applySchedule(card, rating) {
  if (!RATINGS.has(rating)) throw new Error(`Invalid rating: ${rating}`)
  let { ease = 2.5, interval = 0, reps = 0, lapses = 0, state = 'new' } = card
  const now = Date.now()
  let dueMs

  if (rating === 'again') {
    lapses += 1
    reps = 0
    ease = Math.max(1.3, ease - 0.2)
    interval = 0
    state = 'learning'
    dueMs = now + 10 * MIN
  } else if (rating === 'hard') {
    reps += 1
    ease = Math.max(1.3, ease - 0.15)
    if (state === 'new' || state === 'learning') {
      interval = 10
      dueMs = now + 10 * MIN
    } else {
      interval = Math.max(1, Math.round(interval * 1.2))
      dueMs = now + interval * DAY
    }
  } else if (rating === 'good') {
    reps += 1
    if (state === 'new' || state === 'learning') {
      interval = 1
    } else {
      interval = Math.max(1, Math.round(interval * ease))
    }
    dueMs = now + interval * DAY
    state = 'review'
  } else {
    reps += 1
    ease = Math.min(3.2, ease + 0.15)
    if (state === 'new' || state === 'learning') {
      interval = 4
    } else {
      interval = Math.max(1, Math.round(interval * ease * 1.3))
    }
    dueMs = now + interval * DAY
    state = 'review'
  }

  return {
    ease: Number(ease.toFixed(3)),
    interval,
    reps,
    lapses,
    state,
    due: new Date(dueMs).toISOString(),
    last_review: new Date(now).toISOString()
  }
}
