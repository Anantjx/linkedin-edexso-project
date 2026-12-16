import { canonicalProfileUrl, truncate } from '../lib/text.js';
import { hash32 } from '../lib/text.js';

/**
 * Turn post bundles into de-duplicated commenters with full post traceability.
 * One person = one canonical profile URL, regardless of how many posts or how
 * their display name is formatted.
 */
export function extractCommenters(posts, { maxCommenters = 750 } = {}) {
  const byKey = new Map();
  const skipped = [];
  let commentCount = 0;
  const postIndex = new Map(posts.map((post) => [post.id, post]));

  for (const post of posts) {
    for (const comment of post.comments ?? []) {
      commentCount += 1;
      const author = comment.author ?? {};
      const key = canonicalProfileUrl(author.profileUrl);
      if (!key) {
        skipped.push({
          postId: post.id,
          postUrl: post.url,
          name: truncate(author.name || 'Unknown', 80),
          reason: 'missing_or_invalid_profile_url'
        });
        continue;
      }

      const existing = byKey.get(key);
      const engagement = {
        postId: post.id,
        postUrl: post.url,
        postAuthor: post.author?.name ?? '',
        postSnippet: truncate(post.snippet, 120),
        commentedAt: comment.commentedAt ?? null,
        comment: truncate(comment.text, 600)
      };

      if (existing) {
        // A profile can legitimately comment twice on one post; keep both, but
        // never duplicate the exact same comment record.
        const duplicate =
          existing.comments.length > 0 &&
          existing.comments.some(
            (entry) => entry.postId === engagement.postId && entry.comment === engagement.comment
          );
        if (!duplicate) existing.comments.push(engagement);
        existing.displayNames.add(author.name ?? '');
        existing.headlines.add(author.headline ?? '');
        existing.roles.add(author.role ?? '');
        existing.organisations.add(author.organisation ?? '');
        existing.locations.add(author.location ?? '');
        existing.abouts.add(author.about ?? '');
        continue;
      }

      byKey.set(key, {
        id: `p_${hash32(key).toString(36)}`,
        profileKey: key,
        profileUrl: author.profileUrl,
        displayNames: new Set([author.name ?? '']),
        headlines: new Set([author.headline ?? '']),
        roles: new Set([author.role ?? '']),
        organisations: new Set([author.organisation ?? '']),
        locations: new Set([author.location ?? '']),
        abouts: new Set([author.about ?? '']),
        isSynthetic: Boolean(post.isSynthetic),
        comments: [engagement]
      });
    }
  }

  const pickLongest = (values) =>
    [...values].map((value) => String(value ?? '').trim()).sort((a, b) => b.length - a.length)[0] ?? '';

  const all = [...byKey.values()].map((person) => {
    const comments = [...person.comments].sort((a, b) =>
      String(b.commentedAt ?? '').localeCompare(String(a.commentedAt ?? ''))
    );
    const distinctPosts = new Set(comments.map((entry) => entry.postId));
    return {
      id: person.id,
      profileUrl: person.profileUrl,
      profileKey: person.profileKey,
      name: pickLongest(person.displayNames) || 'Unknown',
      headline: pickLongest(person.headlines),
      role: pickLongest(person.roles),
      organisation: pickLongest(person.organisations),
      location: pickLongest(person.locations),
      about: pickLongest(person.abouts),
      isSynthetic: person.isSynthetic,
      comments,
      postsCount: distinctPosts.size,
      commentCount: comments.length,
      firstSeenAt: comments.at(-1)?.commentedAt ?? null,
      lastSeenAt: comments[0]?.commentedAt ?? null
    };
  });

  all.sort((a, b) => b.postsCount - a.postsCount || a.name.localeCompare(b.name));

  const commenters = all.slice(0, maxCommenters);
  if (all.length > maxCommenters) {
    skipped.push({
      postId: null,
      postUrl: null,
      name: `${all.length - maxCommenters} profiles`,
      reason: 'exceeded_max_commenters'
    });
  }

  const perPost = posts.map((post) => {
    const count = commenters.filter((person) =>
      person.comments.some((entry) => entry.postId === post.id)
    ).length;
    const leaders = commenters
      .filter((person) => person.comments.some((entry) => entry.postId === post.id))
      .sort((a, b) => b.postsCount - a.postsCount || a.name.localeCompare(b.name))
      .slice(0, 4)
      .map((person) => person.name);
    return { postId: post.id, postUrl: post.url, commenterCount: count, sample: leaders };
  });

  return {
    commenters,
    stats: {
      postsDiscovered: posts.length,
      commentsSeen: commentCount,
      uniqueProfiles: all.length,
      returnedProfiles: commenters.length,
      duplicatesMerged: commentCount - skipped.filter((s) => s.reason !== 'exceeded_max_commenters').length - all.length,
      postsWithCommenters: perPost.filter((entry) => entry.commenterCount > 0).length,
      perPost,
      skipped,
      postIndexSize: postIndex.size
    }
  };
}
