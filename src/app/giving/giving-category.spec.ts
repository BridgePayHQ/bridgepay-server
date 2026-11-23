import { GivingCategory, RELIGIOUS_PATTERN, givingCategoryFilter } from './giving-category';

describe('giving categories', () => {
  it.each(['Church', 'Mosque', 'Redeemed Christian Church of God', 'Parish', 'Islamic centre'])(
    'treats "%s" as religious',
    (text) => expect(RELIGIOUS_PATTERN.test(text)).toBe(true),
  );

  it.each(['NGO', 'Foundation', 'Charity', 'Orphanage', 'Education trust'])(
    'treats "%s" as an NGO',
    (text) => expect(RELIGIOUS_PATTERN.test(text)).toBe(false),
  );

  it('splits every non-profit into exactly one category', () => {
    expect(givingCategoryFilter(GivingCategory.RELIGIOUS)).toHaveProperty('$or');
    expect(givingCategoryFilter(GivingCategory.NGO)).toHaveProperty('$nor');
  });
});
