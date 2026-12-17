export function paperPricing(amount) {
  return {
    currency: 'USD',
    amount: Number.isFinite(amount) ? amount : 0,
  };
}
