/**
 * Where password-reset and staff-invite emails link: a page the API serves
 * (public/reset-password.html). It opens the BridgePay Business app with the
 * token, or sets the password on the page. Override with
 * MERCHANT_RESET_PAGE_URL (e.g. for staging).
 */
export const DEFAULT_RESET_PAGE_URL =
  'https://api.bridgepay.com.ng/public/reset-password.html';
