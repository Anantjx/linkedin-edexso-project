import test from 'node:test';
import assert from 'node:assert/strict';
import { combineIndicatorStrength, detectIndicators, detectSeniority } from '../src/analysis/taxonomy.js';

const ids = (result) => result.indicators.map((item) => item.id);

test('detects a former principal turned consultant', () => {
  const result = detectIndicators(
    'Former Principal | School Leadership Consultant. I spent 19 years leading K-12 schools and now advise school groups across 14 schools.',
    'School Leadership Consultant (ex-Principal)'
  );
  assert.ok(ids(result).includes('former_principal'));
  assert.ok(ids(result).includes('consultant'));
  assert.ok(ids(result).includes('multi_school'));
  assert.ok(result.strength > 0.7);
  assert.ok(result.indicators.some((item) => item.evidence.length > 0));
});

test('detects trustees and multi-school responsibility', () => {
  const result = detectIndicators(
    'Trustee of Sri Vidya Education Trust which runs six K-12 schools. Oversee budgets and vendor empanelment.',
    'Trustee, Sri Vidya Education Trust'
  );
  assert.ok(ids(result).includes('trustee'));
  assert.ok(ids(result).includes('multi_school'));
  assert.ok(ids(result).includes('decision_access'));
});

test('detects a school owner / proprietor', () => {
  const result = detectIndicators(
    'I own Agarwal Public School and chair a district association of 60+ private schools.',
    'Owner, Agarwal Public School'
  );
  assert.ok(ids(result).includes('owner'));
  assert.ok(ids(result).includes('multi_school'));
});

test('does not mistake a passing mention for being a consultant', () => {
  const result = detectIndicators(
    'Head of Partnerships. We build channel and reseller partnerships with school consultants and regional education groups.',
    'Head of Partnerships'
  );
  assert.ok(!ids(result).includes('consultant'));
  assert.ok(ids(result).includes('decision_access'));
});

test('irrelevant professional context yields no school-ecosystem signals', () => {
  const result = detectIndicators(
    'Fitness Coach & Nutritionist. Strength coaching and nutrition plans for busy professionals. Great post, saving this for the sales folks I know.',
    'Fitness Coach'
  );
  assert.equal(result.indicators.length, 0);
  assert.equal(result.strength, 0);
});

test('school terms without a role or relationship signal do not count', () => {
  const result = detectIndicators('A school principal commented on my post about K-12 education.', 'Fitness Coach');
  assert.ok(!ids(result).includes('consultant'));
  assert.ok(!ids(result).includes('former_principal'));
  assert.ok(!ids(result).includes('trustee'));
});

test('indicator strength has diminishing returns and a ceiling', () => {
  const one = combineIndicatorStrength([{ weight: 0.9, confidence: 0.9 }]);
  const two = combineIndicatorStrength([
    { weight: 0.9, confidence: 0.9 },
    { weight: 0.88, confidence: 0.9 }
  ]);
  const many = combineIndicatorStrength(
    Array.from({ length: 8 }, () => ({ weight: 0.9, confidence: 0.9 }))
  );
  assert.ok(one < two && two < many);
  assert.ok(many <= 0.95);
  assert.equal(combineIndicatorStrength([]), 0);
});

test('seniority mapping is ordered and covers key roles', () => {
  assert.equal(detectSeniority('Founder & CEO').band, 'Founder / owner / board');
  assert.equal(detectSeniority('Former Principal').band, 'School leadership');
  assert.equal(detectSeniority('Director of Schools').band, 'Director');
  assert.equal(detectSeniority('Sales Development Representative').band, 'Individual contributor (commercial)');
  assert.equal(detectSeniority('Head of Partnerships').score, 0.74);
  assert.equal(detectSeniority('Unusual Title').band, 'Unclear / other');
});
