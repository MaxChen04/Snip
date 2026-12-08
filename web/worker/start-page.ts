/**
 * Whether pages row `t` is its website's start page: the first page of the website's own capture. A page added to the site, or a
 * crawl from one of its pages, is numbered from 0 by its own run too, so `added` (migration 0034) tells them apart.
 */
export const START_PAGE = (t: string) => `(${t}.ord = 0 AND ${t}.added = 0)`
