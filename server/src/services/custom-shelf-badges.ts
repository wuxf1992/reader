// All shelf projections use the reader's chapter binding, never another user's subscription.
// The caller supplies the account via user_books (ub) or a bound SQL parameter.
export const chapterBadgeColumn = 'COALESCE(json_array_length(cs.pending_chapter_ids), 0) AS new_chapters';
export function chapterBadgeJoins(account: 'ub.user_id' | '?') {
  return `LEFT JOIN chapter_publications cp ON cp.book_id = b.id AND cp.user_id = ${account}
          LEFT JOIN chapter_subscriptions cs ON cs.book_id = cp.book_id`;
}
