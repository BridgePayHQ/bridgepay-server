import { PaymentRequestsService } from './payment-requests.service';

/** The admin screens' view of a request: service fee in USD and as a percentage. */
describe('PaymentRequestsService admin view', () => {
  const service = Object.create(PaymentRequestsService.prototype) as PaymentRequestsService;
  const view = (pr: Record<string, unknown>) =>
    (service as unknown as { adminView(p: unknown): Record<string, unknown> }).adminView({
      ...pr,
      toObject: () => ({ ...pr }),
    });

  it('uses the USD fee recorded at creation', () => {
    expect(
      view({ target_currency: 'GBP', fx_rate_used: 1_800, equivalent_ngn_amount: 18_000, service_fee_ngn: 4_155, service_fee_usd: 3, usd_rate_used: 1_385 }),
    ).toMatchObject({ service_fee_usd: 3, usd_rate_used: 1_385, service_fee_percent: 23.08 });
  });

  it('works the USD fee out for older USD requests', () => {
    expect(
      view({ target_currency: 'USD', fx_rate_used: 1_385, equivalent_ngn_amount: 15_484.3, service_fee_ngn: 4_155 }),
    ).toMatchObject({ service_fee_usd: 3, usd_rate_used: 1_385, service_fee_percent: 26.83 });
  });

  it('leaves the USD fee empty for older requests in other currencies', () => {
    expect(
      view({ target_currency: 'NGN', fx_rate_used: 1, equivalent_ngn_amount: 10, service_fee_ngn: 0.1 }),
    ).toMatchObject({ service_fee_usd: null, usd_rate_used: null, service_fee_percent: 1 });
  });
});
