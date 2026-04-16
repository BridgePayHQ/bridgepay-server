/**
 * Handlebars helper functions for email templates
 */
export const helpers = {
  /**
   * Splits an OTP string into an array of individual digits
   * @param otp - The OTP string to split
   * @returns Array of individual digits
   */
  splitOTP: (otp: string) => {
    return otp.split('');
  },
};
