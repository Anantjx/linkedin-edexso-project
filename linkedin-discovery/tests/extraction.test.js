import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCommenters } from '../src/extraction/commenters.js';

function person(overrides = {}) {
  return {
    name: 'Test Person',
    profileUrl: 'https://www.linkedin.com/in/test-person/',
    headline: 'Education Consultant',
    role: 'Consultant',
    organisation: 'Test Advisory',
    location: 'Pune',
    about: 'Advisor to schools.',
    ...overrides
  };
}

function post(id, comments) {
  return {
    id,
    url: `https://www.linkedin.com/posts/${id}`,
    author: { name: 'Author', profileUrl: null, headline: '' },
    postedAt: new Date().toISOString(),
    snippet: 'A post about K12 B2B sales.',
    isSynthetic: false,
    comments
  };
}

const comment = (author, text, at = new Date().toISOString()) => ({ author, text, commentedAt: at });

test('extracts, merges and traces commenters across posts', () => {
  const posts = [
    post('post-a', [
      comment(person(), 'Insightful take.'),
      comment(person({ profileUrl: 'http://linkedin.com/in/test-person?trk=x' }), 'Second comment.', '2026-01-01T00:00:00Z')
    ]),
    post('post-b', [comment(person({ profileUrl: 'https://www.linkedin.com/in/test-person/' }), 'Same person, another post.')])
  ];

  const result = extractCommenters(posts);
  assert.equal(result.commenters.length, 1);
  assert.equal(result.stats.uniqueProfiles, 1);
  assert.equal(result.commenters[0].postsCount, 2);
  assert.equal(result.commenters[0].commentCount, 3);
  assert.deepEqual(
    result.commenters[0].comments.map((entry) => entry.postId).sort(),
    ['post-a', 'post-a', 'post-b']
  );
  assert.deepEqual(result.stats.perPost.map((entry) => entry.commenterCount), [1, 1]);
  assert.equal(result.stats.postsWithCommenters, 2);
});

test('comments without a usable profile URL are skipped and reported', () => {
  const posts = [
    post('post-a', [
      comment(person({ name: 'No Link', profileUrl: null }), 'Here is my view.'),
      comment(person({ name: 'Bad Link', profileUrl: 'not a url' }), 'Another view.'),
      comment(person({ name: 'Good Link' }), 'Valid view.')
    ])
  ];
  const result = extractCommenters(posts);
  assert.equal(result.commenters.length, 1);
  assert.equal(result.commenters[0].name, 'Good Link');
  assert.equal(result.stats.skipped.length, 2);
  assert.ok(result.stats.skipped.every((entry) => entry.reason === 'missing_or_invalid_profile_url'));
  assert.equal(result.stats.commentsSeen, 3);
});

test('identical duplicate comment records are not double-counted', () => {
  const posts = [post('post-a', [comment(person(), 'Exact same text.'), comment(person(), 'Exact same text.')])];
  const result = extractCommenters(posts);
  assert.equal(result.commenters[0].commentCount, 1);
});

test('missing optional profile fields do not break extraction', () => {
  const posts = [
    post('post-a', [
      comment(
        {
          name: 'Minimal Profile',
          profileUrl: 'https://demo.invalid/in/minimal',
          headline: '',
          role: '',
          organisation: '',
          location: '',
          about: ''
        },
        'Comment text.'
      )
    ])
  ];
  const result = extractCommenters(posts);
  assert.equal(result.commenters.length, 1);
  assert.equal(result.commenters[0].name, 'Minimal Profile');
  assert.equal(result.commenters[0].headline, '');
});
