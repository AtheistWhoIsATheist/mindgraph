import {
  NIHILTHEISTIC_SYSTEM_INSTRUCTION,
  SFT_TOOL_DECLARATIONS,
  type CompanionMessage,
} from './types';

export interface VertexSftRecord {
  systemInstruction: {
    role: 'system';
    parts: Array<{ text: string }>;
  };
  tools: Array<{
    functionDeclarations: typeof SFT_TOOL_DECLARATIONS;
  }>;
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<Record<string, unknown>>;
  }>;
}

/**
 * Exports user-curated ("Mark Gold") dialogue turns as strict single-line Vertex AI Gemini SFT .jsonl.
 * - Uses {"role":"system","parts":[{"text":"..."}]} wrapper (contrasting with raw runtime config.systemInstruction).
 * - Strips internal reasoning traces (thoughtText) so model outputs contain trace-free scholarly prose.
 * - Preserves verified functionCall (model) -> functionResponse (user) -> final text (model) turns.
 */
export function buildVertexSftRecords(messages: CompanionMessage[]): VertexSftRecord[] {
  const records: VertexSftRecord[] = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== 'model' || !msg.isGold || !msg.text.trim()) continue;

    // Pair with preceding user turn
    let prevUser: CompanionMessage | null = null;
    for (let j = i - 1; j >= 0; j--) {
      if (messages[j].role === 'user') {
        prevUser = messages[j];
        break;
      }
    }
    if (!prevUser) continue;

    const userText = prevUser.xmlUserPayload?.trim() || `<user_input>${prevUser.text}</user_input>`;
    const contents: VertexSftRecord['contents'] = [
      {
        role: 'user',
        parts: [{ text: userText }],
      },
    ];

    if (msg.toolActions && msg.toolActions.length > 0) {
      for (const tool of msg.toolActions) {
        contents.push({
          role: 'model',
          parts: [
            {
              functionCall: {
                name: tool.name,
                args: tool.args,
              },
            },
          ],
        });
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: tool.name,
                response: tool.result,
              },
            },
          ],
        });
      }
    }

    // Final trace-free scholarly prose (never includes msg.thoughtText)
    contents.push({
      role: 'model',
      parts: [{ text: msg.text.trim() }],
    });

    records.push({
      systemInstruction: {
        role: 'system',
        parts: [{ text: NIHILTHEISTIC_SYSTEM_INSTRUCTION }],
      },
      tools: [
        {
          functionDeclarations: SFT_TOOL_DECLARATIONS,
        },
      ],
      contents,
    });
  }

  return records;
}

export function serializeVertexSftJsonl(messages: CompanionMessage[]): string {
  return buildVertexSftRecords(messages)
    .map((rec) => JSON.stringify(rec))
    .join('\n');
}
