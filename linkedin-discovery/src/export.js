import { csvRows, formatDate } from './lib/text.js';

const RESULTS_HEADERS = [
  'rank',
  'score',
  'tier',
  'name',
  'profile_url',
  'current_role',
  'organisation',
  'location',
  'school_ecosystem_indicators',
  'ai_summary',
  'outreach_angle',
  'explanation',
  'posts_commented',
  'comment_count',
  'post_urls',
  'last_commented_at',
  'data_type'
];

const TRACE_HEADERS = [
  'post_id',
  'post_url',
  'post_author',
  'post_date',
  'commenter_name',
  'commenter_profile_url',
  'commented_at',
  'comment_text',
  'rank',
  'score',
  'tier'
];

const POSTS_HEADERS = [
  'post_id',
  'post_url',
  'post_author',
  'author_profile_url',
  'posted_at',
  'snippet',
  'commenter_count',
  'commenters'
];

export function resultsCsv(run) {
  const rows = [RESULTS_HEADERS];
  for (const person of run.results ?? []) {
    rows.push([
      person.rank,
      person.score,
      person.tier,
      person.name,
      person.profileUrl,
      person.role || person.headline || '',
      person.organisation || '',
      person.location || '',
      (person.indicators ?? []).map((item) => item.label).join('; '),
      person.llm?.summary || '',
      person.outreachAngle || '',
      person.explanation || '',
      person.postsCount,
      person.commentCount,
      [...new Set(person.comments.map((comment) => comment.postUrl))].join(' | '),
      person.lastSeenAt || '',
      person.isSynthetic ? 'synthetic-demo' : 'supplied'
    ]);
  }
  return `${csvRows(rows)}\r\n`;
}

export function traceabilityCsv(run) {
  const rows = [TRACE_HEADERS];
  for (const person of run.results ?? []) {
    for (const comment of person.comments ?? []) {
      const post = (run.posts ?? []).find((entry) => entry.id === comment.postId);
      rows.push([
        comment.postId,
        comment.postUrl,
        comment.postAuthor || post?.author?.name || '',
        formatDate(post?.postedAt),
        person.name,
        person.profileUrl,
        comment.commentedAt || '',
        comment.comment,
        person.rank,
        person.score,
        person.tier
      ]);
    }
  }
  return `${csvRows(rows)}\r\n`;
}

export function postsCsv(run) {
  const rows = [POSTS_HEADERS];
  for (const post of run.posts ?? []) {
    const people = (run.results ?? []).filter((person) =>
      person.comments.some((comment) => comment.postId === post.id)
    );
    rows.push([
      post.id,
      post.url,
      post.author?.name ?? '',
      post.author?.profileUrl ?? '',
      post.postedAt ?? '',
      post.snippet,
      post.commenterCount,
      people.map((person) => `${person.name} <${person.profileUrl}>`).join(' | ')
    ]);
  }
  return `${csvRows(rows)}\r\n`;
}

export function runJson(run) {
  return `${JSON.stringify(run, null, 2)}\n`;
}

export const EXPORT_KINDS = ['results', 'traceability', 'posts'];
