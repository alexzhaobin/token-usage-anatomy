// A synthetic Claude Code transcript for the digest the new-chat hint
// learns from: typed prompts (a string and a text block), a peer message
// and a task notification that start turns, repeat reads, a write between
// reads, an interrupt and a compaction; one response with what the API
// reports beside its four counts, one that ran fast, US-only and on another
// model. With the traps: a prompt quoting
// "timestamp", a tool result and a tool input holding a decoy "usage", an
// api-request line, a subagent line, meta lines of the person's own and a
// Windows path. Used by tests/digest.test.ts and by scripts/check-reader.mjs,
// which runs the `digest` command of scripts/io.sh and io.ps1 on it.

export const DIGEST_LINES: readonly string[] = [
  "{\"type\":\"permission-mode\",\"permissionMode\":\"default\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Pick up the handoff: \\\"timestamp\\\":\\\"x\\\" and a\\ttab\"},\"turnOrigin\":\"human\",\"uuid\":\"u\",\"timestamp\":\"2026-12-01T10:00:00.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_1\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"thinking\",\"thinking\":\"\",\"signature\":\"s\"}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":20000,\"cache_read_input_tokens\":0,\"output_tokens\":50}},\"requestId\":\"req_1\",\"type\":\"assistant\",\"uuid\":\"u-req_1\",\"timestamp\":\"2026-12-01T10:00:05.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_1\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"Read\",\"input\":{\"file_path\":\"/w/a.ts\"}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":20000,\"cache_read_input_tokens\":0,\"output_tokens\":50}},\"requestId\":\"req_1\",\"type\":\"assistant\",\"uuid\":\"u-req_1\",\"timestamp\":\"2026-12-01T10:00:06.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"tool_use_id\":\"toolu_1\",\"type\":\"tool_result\",\"content\":\"file text with \\\"usage\\\":{\\\"input_tokens\\\":9}\"}]},\"uuid\":\"u\",\"timestamp\":\"2026-12-01T10:00:07.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_2\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"Read\",\"input\":{\"file_path\":\"/w/a.ts\"}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":3000,\"cache_read_input_tokens\":20000,\"output_tokens\":50,\"output_tokens_details\":{\"thinking_tokens\":30},\"cache_creation\":{\"ephemeral_1h_input_tokens\":2000,\"ephemeral_5m_input_tokens\":1000},\"inference_geo\":\"global\",\"iterations\":[{\"input_tokens\":5,\"output_tokens\":50,\"cache_creation\":{\"ephemeral_5m_input_tokens\":7,\"ephemeral_1h_input_tokens\":7}}],\"speed\":\"standard\"}},\"requestId\":\"req_2\",\"type\":\"assistant\",\"uuid\":\"u-req_2\",\"timestamp\":\"2026-12-01T10:00:10.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_3\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_3\",\"name\":\"Read\",\"input\":{\"file_path\":\"/w/a.ts\",\"offset\":10,\"limit\":5,\"note\":\"\\\"usage\\\":{\\\"input_tokens\\\":1}\"}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":1000,\"cache_read_input_tokens\":23000,\"output_tokens\":50}},\"requestId\":\"req_3\",\"type\":\"assistant\",\"uuid\":\"u-req_3\",\"timestamp\":\"2026-12-01T10:00:12.000Z\",\"sessionId\":\"fixture\"}",
  "{\"type\":\"api-request-blob\",\"sessionId\":\"fixture\",\"message\":{\"role\":\"user\",\"content\":\"\\\"isSidechain\\\":false,\\\"type\\\":\\\"user\\\",\\\"turnOrigin\\\":\\\"human\\\"\"}}",
  "{\"parentUuid\":\"p\",\"isSidechain\":true,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_side\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"Read\",\"input\":{\"file_path\":\"/w/a.ts\"}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":0,\"cache_read_input_tokens\":1000,\"output_tokens\":50}},\"requestId\":\"req_side\",\"type\":\"assistant\",\"uuid\":\"u-req_side\",\"timestamp\":\"2026-12-01T10:00:13.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Another Claude session sent a message: no, stop\"},\"isMeta\":true,\"turnOrigin\":\"peer\",\"uuid\":\"u\",\"timestamp\":\"2026-12-01T10:30:00.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_4\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_4\",\"name\":\"Edit\",\"input\":{\"file_path\":\"C:\\\\w\\\\b.ts\",\"old_string\":\"a\",\"new_string\":\"b\"}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":500,\"cache_read_input_tokens\":24000,\"output_tokens\":50}},\"requestId\":\"req_4\",\"type\":\"assistant\",\"uuid\":\"u-req_4\",\"timestamp\":\"2026-12-01T10:30:04.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"[Image: original 10x10]\"},\"isMeta\":true,\"turnOrigin\":\"human\",\"uuid\":\"u\",\"timestamp\":\"2026-12-01T10:31:00.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"No, you forgot the \\\\ tests\"},{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"data\":\"AAAA\"}}]},\"turnOrigin\":\"human\",\"uuid\":\"u\",\"timestamp\":\"2026-12-01T11:00:00.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-haiku-5-5\",\"id\":\"msg_req_5\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"Read\",\"input\":{\"file_path\":\"/w/a.ts\",\"offset\":10,\"limit\":5}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":200,\"cache_read_input_tokens\":24500,\"output_tokens\":50,\"inference_geo\":\"us\",\"speed\":\"fast\"}},\"requestId\":\"req_5\",\"type\":\"assistant\",\"uuid\":\"u-req_5\",\"timestamp\":\"2026-12-01T11:00:03.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"[Request interrupted by user for tool use]\"}]},\"uuid\":\"u\",\"timestamp\":\"2026-12-01T11:00:04.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":null,\"isSidechain\":false,\"type\":\"system\",\"subtype\":\"compact_boundary\",\"content\":\"Conversation compacted\",\"isMeta\":false,\"timestamp\":\"2026-12-01T11:05:00.000Z\",\"uuid\":\"c\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"This session is being continued\"},\"isCompactSummary\":true,\"turnOrigin\":\"human\",\"uuid\":\"u\",\"timestamp\":\"2026-12-01T11:05:01.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"<task-notification>\\n<task-id>t1</task-id>\"},\"uuid\":\"u\",\"timestamp\":\"2026-12-01T11:20:00.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"message\":{\"model\":\"claude-opus-5-5\",\"id\":\"msg_req_6\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"Read\",\"input\":{\"file_path\":\"/w/a.ts\"}}],\"stop_reason\":\"tool_use\",\"usage\":{\"input_tokens\":5,\"cache_creation_input_tokens\":1000,\"cache_read_input_tokens\":9000,\"output_tokens\":50}},\"requestId\":\"req_6\",\"type\":\"assistant\",\"uuid\":\"u-req_6\",\"timestamp\":\"2026-12-01T11:20:02.000Z\",\"sessionId\":\"fixture\"}",
  "{\"parentUuid\":\"p\",\"isSidechain\":false,\"promptId\":\"x\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"<command-name>/model</command-name>\"},\"turnOrigin\":\"human\",\"uuid\":\"u\",\"timestamp\":\"2026-12-01T11:21:00.000Z\",\"sessionId\":\"fixture\"}",
]

export const DIGEST_TRANSCRIPT = DIGEST_LINES.join('\n') + '\n'

/** What scripts/io.sh and io.ps1 print for the fixture (scripts/check-reader.mjs holds them to it). */
export const DIGEST = [
  'P\t2026-12-01T10:00:00.000Z\thuman\tPick up the handoff: \\"timestamp\\":\\"x\\" and a\\ttab',
  'A\t2026-12-01T10:00:05.000Z\treq_1\t5\t20000\t0\t50\t-\t-\t-\t-\t-\tclaude-opus-5-5\t0',
  'A\t2026-12-01T10:00:06.000Z\treq_1\t5\t20000\t0\t50\t-\t-\t-\t-\t-\tclaude-opus-5-5\t1',
  'T\tRead\t/w/a.ts\t-\t-\t-',
  'A\t2026-12-01T10:00:10.000Z\treq_2\t5\t3000\t20000\t50\t30\t1000\t2000\tstandard\tglobal\tclaude-opus-5-5\t1',
  'T\tRead\t/w/a.ts\t-\t-\t-',
  'A\t2026-12-01T10:00:12.000Z\treq_3\t5\t1000\t23000\t50\t-\t-\t-\t-\t-\tclaude-opus-5-5\t1',
  'T\tRead\t/w/a.ts\t10\t5\t-',
  'P\t2026-12-01T10:30:00.000Z\tpeer\t-',
  'A\t2026-12-01T10:30:04.000Z\treq_4\t5\t500\t24000\t50\t-\t-\t-\t-\t-\tclaude-opus-5-5\t1',
  'T\tEdit\tC:\\\\w\\\\b.ts\t-\t-\t-',
  'P\t2026-12-01T11:00:00.000Z\thuman\tNo, you forgot the \\\\ tests',
  'A\t2026-12-01T11:00:03.000Z\treq_5\t5\t200\t24500\t50\t-\t-\t-\tfast\tus\tclaude-haiku-5-5\t1',
  'T\tRead\t/w/a.ts\t10\t5\t-',
  'I\t2026-12-01T11:00:04.000Z',
  'C\t2026-12-01T11:05:00.000Z',
  'P\t2026-12-01T11:20:00.000Z\ttask_notification\t-',
  'A\t2026-12-01T11:20:02.000Z\treq_6\t5\t1000\t9000\t50\t-\t-\t-\t-\t-\tclaude-opus-5-5\t1',
  'T\tRead\t/w/a.ts\t-\t-\t-',
  'P\t2026-12-01T11:21:00.000Z\thuman\t<command-name>/model</command-name>',
].join('\n') + '\n'
