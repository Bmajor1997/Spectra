import { client, methods, PROTOCOL_VERSION, type AgentApp, type Stream } from '@agentclientprotocol/sdk';

/** One authenticated, caller-owned channel per session. No filesystem or terminal grants. */
export async function with_acp<T>(
  target: Stream | AgentApp,
  cwd: string,
  receive: (text: string) => void,
  use: (session: { id: string; prompt: (text: string) => Promise<string>; cancel: () => Promise<void> }) => Promise<T>,
) {
  let id = '';
  let active = false;
  const app = client({ name: 'spectra' })
    .onRequest(methods.client.session.requestPermission, () => ({ outcome: { outcome: 'cancelled' as const } }))
    .onNotification(methods.client.session.update, ({ params }) => {
      if (!active || !id || params.sessionId !== id) return;
      const u = params.update;
      if (
        u.sessionUpdate === 'agent_message_chunk' &&
        u.content.type === 'text' &&
        typeof u.content.text === 'string' &&
        u.content.text.length <= 65536
      )
        receive(u.content.text);
    });
  return app.connectWith(target, async (ctx) => {
    const init = await ctx.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    });
    if (init.protocolVersion !== 1) throw Error('Unsupported ACP version');
    const created = await ctx.request(methods.agent.session.new, { cwd, mcpServers: [] });
    if (typeof created.sessionId !== 'string' || !created.sessionId.trim() || created.sessionId.length > 512)
      throw Error('Missing ACP identity');
    id = created.sessionId;
    return use({
      id,
      async prompt(text) {
        if (active || !text.trim() || text.length > 32000) throw Error('Busy or invalid prompt');
        active = true;
        try {
          const result = await ctx.request(methods.agent.session.prompt, {
            sessionId: id,
            prompt: [{ type: 'text', text }],
          });
          return result.stopReason;
        } finally {
          active = false;
        }
      },
      async cancel() {
        if (active) await ctx.notify(methods.agent.session.cancel, { sessionId: id });
      },
    });
  });
}
