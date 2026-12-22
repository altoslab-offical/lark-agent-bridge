import assert from "node:assert/strict";
import test from "node:test";
import { buildAssistantSystemPrompt } from "../src/agents/assistant-persona.js";

test("buildAssistantSystemPrompt: includes exact identity, model, platform, commands, and custom persona", () => {
  const claudePrompt = buildAssistantSystemPrompt({
    agent: "claude",
    model: "claude-sonnet-5-5",
    region: "lark",
    approvalMode: "card",
    cwd: "/workspace",
    customPersona: "回覆結尾保持簡潔。",
  });
  assert.match(claudePrompt, /Claude Bot/);
  assert.match(claudePrompt, /claude-sonnet-5-5/);
  assert.match(claudePrompt, /Lark/);
  assert.match(claudePrompt, /@Codex Bot/);
  assert.match(claudePrompt, /\/claude <模型ID>/);
  assert.match(claudePrompt, /回覆結尾保持簡潔。/);

  const codexPrompt = buildAssistantSystemPrompt({
    agent: "codex",
    model: "gpt-5.3-codex",
    region: "feishu",
    approvalMode: "readonly",
    cwd: "/projects",
  });
  assert.match(codexPrompt, /Codex Bot/);
  assert.match(codexPrompt, /gpt-5\.3-codex/);
  assert.match(codexPrompt, /飛書/);
  assert.match(codexPrompt, /@Claude Bot/);
  assert.match(codexPrompt, /\/codex <模型ID>/);
  assert.match(codexPrompt, /唯讀模式/);
});
