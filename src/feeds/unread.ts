import { useMemo } from 'react'
import { useMarks } from './marks.ts'
import { useArticles } from './store.ts'

/** How many articles on this device have not been read. */
export function useUnreadCount(): number {
  const articles = useArticles()
  const marks = useMarks()
  return useMemo(() => articles.reduce((count, article) => count + (marks.get(article.id)?.read ? 0 : 1), 0), [articles, marks])
}
