/**
 * Finds the Arabic texts of the server that reach the app, by where they sit in the code: an error's `message`, a
 * notification's `title` and `body`, a card's `label`. The test of the catalog uses it, so a new text cannot ship
 * without its English (docs/decisions/0088-the-interface-language-is-the-whole-language.md). Only tests import it.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ARABIC = /[\u0600-\u06FF]/;

/** Not read by the app's users: staff screens, scripts, the model's own instructions, saved test data. */
const SKIPPED =
  /\.test\.ts$|\/(qa|scripts|site-guide|messages|whatsapp(?!\/outbox)|personas|understanding)\/|admin|ai-setup-router|seo-router|real-user-sim|simulator|post-classifier-verifier|ai-cost-policy|embedding-backfill|test-kit|catalog\/|capture\/catalog|capture\/operations|cashflow-cutover|ai-provider-registry|muscle-memory|lib\/paymob|image-magic-bytes|notification-engine|voice\/gateway\/(projects|line-watch|project-faults)\.ts|contracts\/(ai|voice)-models|contracts\/voice-faults/;

const READ_PROPERTIES = new Set(["message", "title", "body", "label", "coverage", "cardCoverage", "detail", "receipt", "unit"]);
/** The plans screen's amounts («100 في اليوم») are the rows' values. */
const PLAN_ROWS = /plan-catalog\.ts$/;
/** What a draft card says once it is carried out: the sentences these files' functions answer. */
const OUTCOME_FILES = /voice\/brain\/tools\/(record|coach)\.ts$|action-runtime\/artifacts\.ts$/;
/** `error` is a sentence for the user in these files; elsewhere it is a code or a line for the model. */
const ERROR_SENTENCES = /capture\/markers\.ts$/;
/** `factCard` and `barCard` build the cards of the suggested questions; `coverage.push` gathers a card's note. */
const READ_CALLS = /(^|\.)(hit|refuse|reject|bad|translateText|factCard|barCard|coverage\.push)$/;
/** On WhatsApp `worded` puts a text in the language of the person's app; the others gather texts said through it. */
const WHATSAPP_FILE = /channels\/whatsapp\.ts$/;
const WHATSAPP_CALLS = /^(worded|mediaRefusal|refusals\.push|notes\.push)$/;

export interface SourceText {
  text: string;
  file: string;
  line: number;
}

/** A string as the code writes it, `{}` where a value goes; null for anything else. */
function textOf(node: ts.Expression): string | null {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join("");
  if (ts.isParenthesizedExpression(node)) return textOf(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = textOf(node.left);
    const right = textOf(node.right);
    return left === null && right === null ? null : `${left ?? "{}"}${right ?? "{}"}`;
  }
  return null;
}

/** Every text an expression can come to: both sides of a condition, a fallback, or itself with the texts put in it. */
function textsOf(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node)) return textsOf(node.expression);
  if (ts.isConditionalExpression(node)) return [...textsOf(node.whenTrue), ...textsOf(node.whenFalse)];
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
    return [...textsOf(node.left), ...textsOf(node.right)];
  }
  // `on && "..."`: the text when it is on.
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return textsOf(node.right);
  const inner = ts.isTemplateExpression(node)
    ? node.templateSpans.flatMap((span) => textsOf(span.expression))
    : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ? [node.left, node.right].filter((side) => textOf(side) === null).flatMap(textsOf)
      : [];
  // `[a, b].filter(Boolean).join(" ")`: each part is a sentence of its own.
  if (ts.isCallExpression(node)) {
    const called = ts.isPropertyAccessExpression(node.expression) ? textsOf(node.expression.expression) : [];
    return node.expression.getText() === "count" ? node.arguments.flatMap(textsOf) : called;
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(textsOf);
  const text = textOf(node);
  return text !== null && ARABIC.test(text) ? [text, ...inner] : inner;
}

/** The name an expression reads its text from: `NOT_FOUND`, `MESSAGES.busy`, `waitMessage(3)`. */
function nameOf(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return nameOf(node.expression);
  if (ts.isCallExpression(node)) return nameOf(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return nameOf(node.right);
  return null;
}

/** The texts written in a constant or a function's answers. */
function textsIn(node: ts.Node): string[] {
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const value = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
    if (ts.isObjectLiteralExpression(value)) {
      return value.properties.flatMap((item) => (ts.isPropertyAssignment(item) ? textsOf(item.initializer) : []));
    }
    return textsOf(value);
  }
  const found: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isReturnStatement(child) && child.expression) found.push(...textsOf(child.expression));
    else if (ts.isVariableDeclaration(child) && child.initializer) found.push(...textsOf(child.initializer));
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

export function sourceTexts(root = "api"): SourceText[] {
  const found: SourceText[] = [];
  /** Constants and functions a read property names (`message: NOT_FOUND`), looked up once every file is read. */
  const named = new Set<string>();
  const declared: Array<{ name: string; node: ts.Node; file: string; line: number }> = [];
  const visitFile = (file: string) => {
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const add = (node: ts.Expression) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const text of textsOf(node)) found.push({ text, file, line });
      const name = nameOf(node);
      if (name) named.add(name);
      // `خلال ${waitWords(wait)}`: what a function of ours puts in a sentence is read as well.
      const called = (child: ts.Node): void => {
        if (ts.isTemplateSpan(child) && ts.isCallExpression(child.expression) && ts.isIdentifier(child.expression.expression)) named.add(child.expression.expression.text);
        ts.forEachChild(child, called);
      };
      called(node);
    };
    const declare = (name: string, node: ts.Node) =>
      declared.push({ name, node, file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) declare(statement.name.text, statement);
      if (ts.isVariableStatement(statement)) {
        for (const item of statement.declarationList.declarations) if (ts.isIdentifier(item.name)) declare(item.name.text, item);
      }
    }
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node)) {
        const name = node.name.getText().replace(/["']/g, "");
        if (READ_PROPERTIES.has(name) || (name === "error" && ERROR_SENTENCES.test(file)) || (name === "value" && PLAN_ROWS.test(file))) add(node.initializer);
      } else if (ts.isCallExpression(node) && READ_CALLS.test(node.expression.getText())) {
        for (const argument of node.arguments) add(argument);
      } else if (ts.isCallExpression(node) && WHATSAPP_FILE.test(file) && WHATSAPP_CALLS.test(node.expression.getText())) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        for (const argument of node.arguments) for (const text of textsOf(argument)) found.push({ text, file, line });
      } else if (ts.isReturnStatement(node) && node.expression && OUTCOME_FILES.test(file)) {
        add(node.expression);
      } else if (ts.isVariableDeclaration(node) && node.initializer && OUTCOME_FILES.test(file) && node.name.getText() === "message") {
        add(node.initializer);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  };
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.posix.join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (file.endsWith(".ts") && !SKIPPED.test(file)) visitFile(file);
    }
  };
  walk(root);
  if (root === "api") walk("contracts");
  for (const { name, node, file, line } of declared) {
    if (named.has(name)) for (const text of textsIn(node)) found.push({ text, file, line });
  }
  return found;
}
