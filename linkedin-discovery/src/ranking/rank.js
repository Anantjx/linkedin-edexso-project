/**
 * Deterministic ranking.
 *
 * final = 100 × (0.42·semantic + 0.28·indicators + 0.18·roleDepth + 0.12·engagement)
 *
 * - semantic: cosine similarity between the commenter's professional text and
 *   (a) the search phrase and (b) four target-persona descriptions.
 * - indicators: weighted evidence of school-ecosystem roles (consultant,
 *   former principal, trustee, multi-school operator...).
 * - roleDepth: seniority/decision proximity, optionally blended with an LLM
 *   role-fit judgement.
 * - engagement: breadth (posts commented on), recency, and comment substance.
 *
 * Ties are broken by breadth of engagement, then indicator count, then raw
 * semantic similarity, so ordering is stable and explainable.
 */
export function rankAnalyses(analyses) {
  const sorted = [...analyses].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.postsCount !== a.postsCount) return b.postsCount - a.postsCount;
    if (b.indicators.length !== a.indicators.length) return b.indicators.length - a.indicators.length;
    if (b.similarity.combined !== a.similarity.combined) return b.similarity.combined - a.similarity.combined;
    return a.name.localeCompare(b.name);
  });

  const total = sorted.length;
  const ranked = sorted.map((item, index) => ({
    ...item,
    rank: index + 1,
    percentile: total <= 1 ? 100 : Math.round(((total - index) / total) * 100)
  }));

  const tierCounts = { A: 0, B: 0, C: 0 };
  const indicatorCounts = new Map();
  for (const item of ranked) {
    tierCounts[item.tier] = (tierCounts[item.tier] ?? 0) + 1;
    for (const indicator of item.indicators) {
      indicatorCounts.set(indicator.id, (indicatorCounts.get(indicator.id) ?? 0) + 1);
    }
  }

  const strongestSignals = [...indicatorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([id, count]) => ({ id, count }));

  return {
    results: ranked,
    summary: {
      total,
      tierA: tierCounts.A,
      tierB: tierCounts.B,
      tierC: tierCounts.C,
      avgScore: total ? Number((ranked.reduce((sum, item) => sum + item.score, 0) / total).toFixed(1)) : 0,
      topScore: ranked[0]?.score ?? 0,
      strongestSignals
    }
  };
}
