/**
 * Finds direct `process.env` reads outside `api/lib/env.ts` using the TypeScript AST so comments,
 * JSDoc, and string literals are ignored. Flags both declared and undeclared variables so new
 * callers cannot bypass `env` validation and defaults in `api/lib/env.ts`.
 */
import ts from "typescript";

export interface DirectEnvRead {
  file: string;
  name: string;
  line: number;
}

/**
 * Existing direct reads of variables already declared in `api/lib/env.ts`.
 * Migrate them to `env.<NAME>` and remove the entry; never add new entries.
 */
export const ALLOWED_DIRECT_ENV_READS: Record<string, readonly string[]> = {
  "api/chat-router.ts": ["NODE_ENV"],
  "api/lib/ai-gateway.ts": ["GEMINI_API_KEY"],
  "api/middleware.ts": ["NODE_ENV"],
};

function isProcessEnv(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "process" &&
    node.name.text === "env"
  );
}

/** Returns every direct `process.env` property, element, or destructured read in `sourceText`. */
export function findDirectProcessEnvReads(file: string, sourceText: string): DirectEnvRead[] {
  if (file === "api/lib/env.ts") return [];
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const reads: DirectEnvRead[] = [];
  const record = (node: ts.Node, name: string) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    reads.push({ file, name, line: line + 1 });
  };

  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression)) {
      record(node, node.name.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      isProcessEnv(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression)
    ) {
      record(node, node.argumentExpression.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      isProcessEnv(node.initializer) &&
      ts.isObjectBindingPattern(node.name)
    ) {
      for (const element of node.name.elements) {
        const prop = element.propertyName;
        if (prop && (ts.isIdentifier(prop) || ts.isStringLiteralLike(prop))) {
          record(element, prop.text);
        } else if (ts.isIdentifier(element.name)) {
          record(element, element.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return reads;
}

/** Formats violations for direct `process.env` reads not covered by `unvalidatedEnv` or `allowedByFile`. */
export function directEnvReadViolations(
  file: string,
  sourceText: string,
  options: {
    unvalidatedEnv?: readonly string[];
    allowedByFile?: Record<string, readonly string[]>;
  } = {},
): string[] {
  const unvalidated = new Set(options.unvalidatedEnv ?? []);
  const allowedByFile = options.allowedByFile ?? ALLOWED_DIRECT_ENV_READS;
  const allowed = new Set(allowedByFile[file] ?? []);

  return findDirectProcessEnvReads(file, sourceText)
    .filter((read) => !unvalidated.has(read.name) && !allowed.has(read.name))
    .map((read) => `${read.file}:${read.line}: process.env.${read.name}`);
}
