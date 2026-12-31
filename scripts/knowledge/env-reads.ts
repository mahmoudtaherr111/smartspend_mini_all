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

const DYNAMIC_READ = "[dynamic]";
const BARE_ENV_READ = "*";

/**
 * Existing direct reads of variables already declared in `api/lib/env.ts`.
 * Migrate them to `env.<NAME>` and remove the entry; never add new entries.
 */
export const ALLOWED_DIRECT_ENV_READS: Record<string, readonly string[]> = {
  "api/chat-router.ts": ["NODE_ENV"],
  "api/lib/ai-gateway.ts": ["GEMINI_API_KEY"],
  "api/middleware.ts": ["NODE_ENV"],
};

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function staticStringKey(expr: ts.Expression): string | null {
  const unwrapped = unwrapExpression(expr);
  return ts.isStringLiteralLike(unwrapped) ? unwrapped.text : null;
}

function isGlobalRoot(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr);
  return ts.isIdentifier(unwrapped) && (unwrapped.text === "globalThis" || unwrapped.text === "global");
}

function isProcessRef(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === "process";
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return unwrapped.name.text === "process" && isGlobalRoot(unwrapped.expression);
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    return staticStringKey(unwrapped.argumentExpression) === "process" && isGlobalRoot(unwrapped.expression);
  }
  return false;
}

function isProcessEnvNode(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text === "env" && isProcessRef(node.expression);
  }
  if (ts.isElementAccessExpression(node)) {
    return staticStringKey(node.argumentExpression) === "env" && isProcessRef(node.expression);
  }
  return false;
}

function unwrapProcessEnv(expr: ts.Expression): ts.Expression | null {
  const unwrapped = unwrapExpression(expr);
  return isProcessEnvNode(unwrapped) ? unwrapped : null;
}

function propertyNameKey(prop: ts.PropertyName): string | null {
  if (ts.isIdentifier(prop) || ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)) {
    return prop.text;
  }
  if (ts.isComputedPropertyName(prop)) {
    return staticStringKey(prop.expression);
  }
  return null;
}

/** Returns every direct `process.env` property, element, destructured, dynamic, or bare read in `sourceText`. */
export function findDirectProcessEnvReads(file: string, sourceText: string): DirectEnvRead[] {
  if (file === "api/lib/env.ts") return [];
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const reads: DirectEnvRead[] = [];
  const consumed = new Set<ts.Node>();

  const record = (node: ts.Node, name: string) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    reads.push({ file, name, line: line + 1 });
  };

  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node)) {
      const envTarget = unwrapProcessEnv(node.expression);
      if (envTarget) {
        consumed.add(envTarget);
        record(node, node.name.text);
      }
    } else if (ts.isElementAccessExpression(node)) {
      const envTarget = unwrapProcessEnv(node.expression);
      if (envTarget) {
        consumed.add(envTarget);
        const key = staticStringKey(node.argumentExpression);
        record(node, key ?? DYNAMIC_READ);
      }
    } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
      const envTarget = unwrapProcessEnv(node.initializer);
      if (envTarget) {
        consumed.add(envTarget);
        for (const element of node.name.elements) {
          if (element.dotDotDotToken) {
            record(element, BARE_ENV_READ);
          } else if (element.propertyName) {
            const key = propertyNameKey(element.propertyName);
            record(element, key ?? DYNAMIC_READ);
          } else if (ts.isIdentifier(element.name)) {
            record(element, element.name.text);
          }
        }
      }
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const envTarget = unwrapProcessEnv(node.right);
      const lhs = unwrapExpression(node.left);
      if (envTarget && ts.isObjectLiteralExpression(lhs)) {
        consumed.add(envTarget);
        for (const prop of lhs.properties) {
          if (ts.isShorthandPropertyAssignment(prop)) {
            record(prop, prop.name.text);
          } else if (ts.isPropertyAssignment(prop)) {
            const key = propertyNameKey(prop.name);
            record(prop, key ?? DYNAMIC_READ);
          } else if (ts.isSpreadAssignment(prop)) {
            record(prop, BARE_ENV_READ);
          }
        }
      }
    }

    if (isProcessEnvNode(node) && !consumed.has(node)) {
      record(node, BARE_ENV_READ);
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
    .filter((read) => {
      if (read.name === DYNAMIC_READ || read.name === BARE_ENV_READ) return true;
      return !unvalidated.has(read.name) && !allowed.has(read.name);
    })
    .map((read) => {
      if (read.name === DYNAMIC_READ) return `${read.file}:${read.line}: process.env[dynamic]`;
      if (read.name === BARE_ENV_READ) return `${read.file}:${read.line}: process.env`;
      return `${read.file}:${read.line}: process.env.${read.name}`;
    });
}
