import { expect, it } from 'vitest';
import { spectra_dev_bridge } from './devBridge';

it('answers a malformed address with an error instead of leaving the request open', async () => {
  let handler: (req: unknown, res: unknown) => void = () => {};
  const server = { middlewares: { use: (_: string, h: typeof handler) => (handler = h) } };
  (spectra_dev_bridge().configureServer as unknown as (s: typeof server) => void)(server);
  const res = await new Promise<{ statusCode: number; body: string }>((resolve) => {
    const answer = { statusCode: 0, setHeader() {}, end: (body: string) => resolve({ statusCode: answer.statusCode, body }) };
    handler({ url: '//' }, answer);
  });
  expect(res.statusCode).toBe(400);
  expect(JSON.parse(res.body).error).toContain('Invalid URL');
});
