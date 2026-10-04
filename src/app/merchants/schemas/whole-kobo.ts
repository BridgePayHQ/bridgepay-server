/**
 * Money is stored as whole kobo. Attached to every `_kobo` field so a
 * fraction can't be saved by mistake (a create or save fails instead).
 * Atomic `$inc` updates aren't validated by Mongoose; their amounts come
 * from these same whole-kobo fields or from `@IsInt()` request fields.
 */
export const WHOLE_KOBO = {
  validator: (value: unknown) =>
    value === null || value === undefined || Number.isInteger(value),
  message: (props: { path: string; value: unknown }) =>
    `${props.path} must be a whole number of kobo (got ${String(props.value)})`,
};
