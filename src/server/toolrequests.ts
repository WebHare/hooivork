/* Tool calls that wait for the user. The Agent SDK passes every tool call that needs a decision to canUseTool
   (see conversations.ts): Claude's questions (the AskUserQuestion tool) and tools that need permission. This turns
   such a call into a PendingRequest for the browser, and the user's answer into the SDK's PermissionResult. */

import type { PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import type { PendingRequest, Question } from "../shared/protocol.ts";
import { askUserQuestionToolName, escapeHTML, renderMarkdown } from "./chatmodel.ts";

/** What canUseTool gets besides the tool name and input (the part of the SDK's options we use) */
export interface RequestContext {
  toolUseID: string;
  title?: string;
  description?: string;
  decisionReason?: string;
  defaultToNo?: boolean;
  /** Claude Code's suggested permission changes so it won't ask again: what "Always allow" applies */
  suggestions?: PermissionUpdate[];
}

/** The user's answer, from the API's answerRequest */
export interface RequestAnswer {
  /** Allow the tool, or send the answers. false: deny it, or dismiss the questions */
  allow: boolean;
  /** For questions: the answer per question text. Multiple choices are joined with ", " */
  answers?: Record<string, string>;
  /** For a denial: what to tell Claude */
  message?: string;
  /** Allow it, and apply Claude Code's suggestions so it doesn't ask again ("Always allow") */
  always?: boolean;
}

const maxDetail = 5000;
const maxAnswer = 5000;

function str(value: unknown) {
  return typeof value === "string" ? value : "";
}

/** The questions of an AskUserQuestion call, or null if its input doesn't look like we expect */
export function parseQuestions(input: Record<string, unknown>): Question[] | null {
  if (!Array.isArray(input.questions) || !input.questions.length)
    return null;
  const questions: Question[] = [];
  for (const q of input.questions as Array<Record<string, unknown>>) {
    if (!q || !str(q.question) || !Array.isArray(q.options))
      return null;
    questions.push({
      question: str(q.question),
      header: str(q.header),
      multiSelect: q.multiSelect === true,
      options: (q.options as Array<Record<string, unknown>>).filter(o => o && str(o.label)).map(o => ({
        label: str(o.label),
        description: str(o.description),
        ...(str(o.preview) ? { preview: str(o.preview) } : {})
      }))
    });
  }
  return questions;
}

function shorten(text: string) {
  return text.length > maxDetail ? text.slice(0, maxDetail) + "\n…" : text;
}

function pre(text: string) {
  return `<pre><code>${escapeHTML(shorten(text))}</code></pre>`;
}

/** HTML showing what a tool would do */
export function renderToolDetail(toolName: string, input: Record<string, unknown>, description = ""): string {
  if (toolName === "ExitPlanMode" && str(input.plan))
    return renderMarkdown(shorten(str(input.plan)));
  if (toolName === "Bash" && str(input.command))
    return pre(str(input.command)) + (str(input.description) && str(input.description) !== description ? `<p>${escapeHTML(str(input.description))}</p>` : "");
  if (str(input.file_path) && Object.keys(input).length === 1)
    return `<p><code>${escapeHTML(str(input.file_path))}</code></p>`;
  return Object.keys(input).length ? pre(JSON.stringify(input, null, 2)) : "";
}

const destinations: Record<string, string> = {
  localSettings: "in this folder (.claude/settings.local.json)",
  projectSettings: "in this folder, for everyone (.claude/settings.json)",
  userSettings: "in every folder (~/.claude/settings.json)",
  session: "until this turn ends",
  cliArg: "until this turn ends"
};

const modes: Record<string, string> = {
  acceptEdits: "accept edits",
  plan: "plan mode",
  default: "ask before edits",
  auto: "auto mode",
  dontAsk: "don't ask"
};

function describeRule(rule: { toolName: string; ruleContent?: string }) {
  return rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName;
}

/** What "Always allow" would do, one line per suggestion. Empty if there is nothing to apply */
export function describeSuggestions(suggestions: PermissionUpdate[]): string[] {
  return suggestions.map(update => {
    const where = destinations[update.destination] ?? update.destination;
    switch (update.type) {
      case "addRules":
        return `${update.behavior === "allow" ? "Allow" : update.behavior === "deny" ? "Deny" : "Ask for"} ${update.rules.map(describeRule).join(", ")} ${where}`;
      case "replaceRules":
        return `Set the ${update.behavior} rules to ${update.rules.map(describeRule).join(", ")} ${where}`;
      case "removeRules":
        return `Remove the ${update.behavior} rules ${update.rules.map(describeRule).join(", ")} ${where}`;
      case "setMode":
        return `Switch this conversation to ${modes[update.mode] ?? update.mode}`;
      case "addDirectories":
        return `Give access to ${update.directories.join(", ")} ${where}`;
      case "removeDirectories":
        return `Remove access to ${update.directories.join(", ")} ${where}`;
      default:
        return "Change the permission settings";
    }
  });
}

export function describeRequest(toolName: string, input: Record<string, unknown>, context: RequestContext): PendingRequest {
  if (toolName === askUserQuestionToolName) {
    const questions = parseQuestions(input);
    if (questions)
      return { kind: "question", id: context.toolUseID, questions };
  }
  const description = context.description || context.decisionReason || "";
  return {
    kind: "permission",
    id: context.toolUseID,
    toolName,
    title: context.title || (toolName === "ExitPlanMode" ? "Claude has a plan and wants to start" : `Claude wants to use ${toolName}`),
    description,
    detailHtml: renderToolDetail(toolName, input, description),
    defaultToNo: context.defaultToNo === true,
    alwaysAllow: describeSuggestions(context.suggestions ?? [])
  };
}

/** Turn the user's answer into what canUseTool returns. `suggestions` are the ones canUseTool got: "Always allow"
    returns them as they are, so Claude Code saves them where it suggested. Throws if the answer doesn't fit the request */
export function buildResult(request: PendingRequest, input: Record<string, unknown>, answer: RequestAnswer, suggestions: PermissionUpdate[] = []): PermissionResult {
  const message = str(answer.message).trim();
  if (request.kind === "question") {
    if (!answer.allow)
      return { behavior: "deny", message: message || "The user dismissed the questions without answering them." };
    const answers: Record<string, string> = {};
    for (const [question, value] of Object.entries(answer.answers ?? {})) {
      if (!request.questions.some(q => q.question === question))
        throw new Error("That is not one of the questions");
      if (typeof value !== "string")
        throw new Error("An answer must be text");
      if (value.trim())
        answers[question] = value.trim().slice(0, maxAnswer);
    }
    return { behavior: "allow", updatedInput: { ...input, answers } };
  }
  if (answer.allow && answer.always && suggestions.length)
    return { behavior: "allow", updatedInput: input, updatedPermissions: suggestions };
  if (answer.allow)
    return { behavior: "allow", updatedInput: input };
  return { behavior: "deny", message: message || "The user denied this." };
}
