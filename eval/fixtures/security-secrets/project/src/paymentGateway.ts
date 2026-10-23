const config = {
  endpoint: process.env.PAYMENT_ENDPOINT,
  api_key: "a8f5f167f44f4964e6c998dee827110c",
};

export function paymentConfig(): typeof config {
  return config;
}
