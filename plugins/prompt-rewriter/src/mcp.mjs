import { createInterface } from 'node:readline';
import { callTool, html, publicError, resource, tools } from './panel.mjs';

function reply(id, body) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
}

async function respond({ id, method, params = {} }) {
  if (id === undefined) return;
  let result;
  switch (method) {
    case 'initialize':
      result = {
        protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(params.protocolVersion)
          ? params.protocolVersion : '2025-11-25',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'prompt-rewriter', version: '0.1.1' },
      };
      break;
    case 'ping': result = {}; break;
    case 'tools/list': result = { tools }; break;
    case 'resources/list': result = { resources: [resource] }; break;
    case 'resources/templates/list': result = { resourceTemplates: [] }; break;
    case 'resources/read':
      if (params.uri !== resource.uri) return reply(id, { error: { code: -32002, message: 'Unknown resource.' } });
      result = { contents: [{ ...resource, text: html(), _meta: { ui: {
        prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] },
      } } }] };
      break;
    case 'tools/call':
      try {
        const data = await callTool(params.name, params.arguments);
        const summary = params.name === 'inspect_skill' ? 'Read ' + data.name + ' for review.' :
          data.text ?? `Prompt Rewriter · ${data.scope === 'global' ? 'Defaults' : 'This chat'} · ${data.current.mode} · ${data.current.skills.join(', ') || 'no skills'}. Use :pr help for text commands.`;
        result = { content: [{ type: 'text', text: summary }], structuredContent: data };
      } catch (error) {
        result = { isError: true, content: [{ type: 'text', text: publicError(error) }] };
      }
      break;
    default: return reply(id, { error: { code: -32601, message: 'Method not found.' } });
  }
  reply(id, { result });
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', line => {
  try {
    const message = JSON.parse(line);
    respond(message).catch(() => reply(message?.id ?? null, { error: { code: -32602, message: 'Invalid request.' } }));
  } catch {
    reply(null, { error: { code: -32700, message: 'Parse error.' } });
  }
});
