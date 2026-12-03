import { describe, expect, it } from 'vitest';
import { readReferral } from './referralCard';
describe('readReferral', () => {
  it('reads an ad with thumbnail and link', () => {
    const v = readReferral({ source_type: 'ad', headline: 'Banana', thumbnail_url: 'https://x/t.jpg', source_url: 'https://fb.me/ad' });
    expect(v).toMatchObject({ label: 'Via Anúncio', mediaUrl: 'https://x/t.jpg', link: 'https://fb.me/ad' });
  });
  it('ignores unknown kinds and unsafe links', () => {
    expect(readReferral({ source_type: 'xyz' })).toBeNull();
    expect(readReferral({ source_type: 'ad', source_url: 'javascript:alert(1)' })?.link).toBeNull();
  });
});
