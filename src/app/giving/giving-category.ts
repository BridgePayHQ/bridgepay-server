/**
 * The kind of non-profit a donor browses: religious organisations or NGOs and
 * charities. Organisations describe themselves in free text ("Church", "NGO"),
 * so a religious one is recognised by words in that description or its name;
 * every other non-profit counts as an NGO.
 */
export enum GivingCategory {
  RELIGIOUS = 'religious',
  NGO = 'ngo',
}

export const RELIGIOUS_PATTERN =
  /church|mosque|masjid|jumu?'?at|chapel|cathedral|parish|diocese|ministr|assembly|tabernacle|fellowship|gospel|mission|temple|synagogue|christ|islam|muslim|religio|faith|redeemed|deeper life|winners|baptist|anglican|catholic|methodist|pentecost/i;

/** A Mongo filter for one category, on the description and the name. */
export function givingCategoryFilter(category: GivingCategory): Record<string, unknown> {
  const religious = [
    { type_detail: RELIGIOUS_PATTERN },
    { name: RELIGIOUS_PATTERN },
  ];
  return category === GivingCategory.RELIGIOUS
    ? { $or: religious }
    : { $nor: religious };
}
