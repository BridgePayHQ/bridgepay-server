/** Escapes text for HTML email bodies and attributes (names, links). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A link button plus the address written out under it. Some mail apps
 * strip or break a button's link (an unescaped "&" in it is a common
 * cause); the written-out address still becomes a link, or can be copied.
 */
export function emailLink(href: string, label: string): string {
  const url = escapeHtml(href);
  return (
    `<p><a href="${url}" style="display:inline-block;background:#9244D4;color:#ffffff;` +
    `padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">` +
    `${escapeHtml(label)}</a></p>` +
    `<p style="color:#525866;font-size:13px">If the button doesn't work, open this link:<br>` +
    `<a href="${url}" style="color:#9244D4;word-break:break-all">${url}</a></p>`
  );
}
