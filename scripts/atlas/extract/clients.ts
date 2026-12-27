/**
 * Extracts tRPC procedure callers from the two shipped clients:
 * - the Flutter mobile app (`mobile/app/lib` and `mobile/packages`, calling `Procedures.<router>.<procedure>`)
 * - the standalone admin console (`admin/src`, calling `trpc.<router>.<procedure>.*` or `utils.<router>.<procedure>.*`)
 *
 * Used by `docs/atlas/api.md`, `docs/atlas/systems/*.md` and `docs/architecture/generated/api.c4` so the atlas
 * reflects what ships to users and staff rather than the parked website in `src/`.
 */
import fs from "node:fs";
import path from "node:path";
import { Node, Project, SyntaxKind } from "ts-morph";
import { buildFileContext, propertyChain } from "../lib/project";
import { REPO_ROOT, compareStrings, uniqSorted } from "../lib/util";

export interface ClientCall {
  client: "mobile" | "admin";
  router: string;
  procedure: string | null;
  /** The screen or page name (e.g. `app: CommitmentsScreen` or `admin: People`). */
  screen: string;
  /** Repository-relative screen or caller file path. */
  file: string;
  /** Repository-relative file where the API call itself lives. */
  callFile: string;
}

export interface ShippedClientsFacts {
  calls: ClientCall[];
  mobileScreens: string[];
  adminPages: string[];
}

const ADMIN_TRPC_PROVIDER = "admin/src/lib/trpc.ts";
const HOOKS = new Set([
  "useQuery",
  "useMutation",
  "useInfiniteQuery",
  "useSuspenseQuery",
  "useSuspenseInfiniteQuery",
  "usePrefetchQuery",
  "useSubscription",
]);
const CACHE_OPERATIONS = new Set([
  "invalidate",
  "fetch",
  "prefetch",
  "setData",
  "getData",
  "refetch",
  "cancel",
  "ensureData",
  "reset",
  "setInfiniteData",
  "getInfiniteData",
  "fetchInfinite",
  "prefetchInfinite",
]);

function walkFiles(dir: string, predicate: (rel: string) => boolean, out: string[] = []): string[] {
  const full = path.join(REPO_ROOT, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const relPath = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "dist", "build", ".dart_tool", "generated", "l10n"].includes(entry.name)) continue;
      walkFiles(relPath, predicate, out);
    } else if (predicate(relPath)) {
      out.push(relPath);
    }
  }
  return out;
}

const UI_FILE_RE = /(?:_screen|_sheet|_dialog|_page|_shell|_card|_prompt|_banner|_drawer|_tab|_view|_form)\.dart$/;
const STOP_WALK_FILES = new Set([
  "app_router.dart",
  "providers.dart",
  "bootstrap.dart",
  "session_controller.dart",
  "account_scope.dart",
  "main.dart",
  "app.dart",
]);

function toPascal(snake: string): string {
  return snake
    .replace(/\.dart$/, "")
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}

function dartScreenLabel(relPath: string): string {
  return `app: ${toPascal(path.posix.basename(relPath))}`;
}

function adminScreenLabel(relPath: string): string {
  const base = path.posix.basename(relPath).replace(/\.tsx?$/, "");
  return `admin: ${base}`;
}

/** Resolves a Dart `import '...'` inside `fromFile` to a repository-relative path when it points inside `mobile/`. */
function resolveDartImport(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith("dart:")) return null;
  if (specifier.startsWith("package:smartspend_app/")) {
    const candidate = `mobile/app/lib/${specifier.slice("package:smartspend_app/".length)}`;
    return fs.existsSync(path.join(REPO_ROOT, candidate)) ? candidate : null;
  }
  if (specifier.startsWith("package:")) return null;
  const candidate = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  return fs.existsSync(path.join(REPO_ROOT, candidate)) ? candidate : null;
}

/** Best-effort enclosing Dart method name above `offset`, so API classes map procedures to the screens calling that method. */
function enclosingDartMethod(source: string, offset: number): string | null {
  const before = source.slice(Math.max(0, offset - 1200), offset);
  const matches = [...before.matchAll(/(?:Future<[^>]*>|void|Stream<[^>]*>)\s+([a-z][A-Za-z0-9_]*)\s*\(/g)];
  const last = matches[matches.length - 1];
  return last ? last[1] : null;
}

/** Best-effort enclosing Dart class name above `offset`. */
function enclosingDartClass(source: string, offset: number): string | null {
  const before = source.slice(0, offset);
  const matches = [...before.matchAll(/^\s*(?:(?:abstract|base|final|interface|sealed|mixin)\s+)*class\s+([A-Z][A-Za-z0-9_]*)\b/gm)];
  const last = matches[matches.length - 1];
  return last ? last[1] : null;
}

/** Symbols (class name and Riverpod providers referencing that class) that own `ownerClass` in `file` or its direct importers. */
function ownerSymbolsFor(
  file: string,
  ownerClass: string | null,
  sources: Map<string, string>,
  importedBy: Map<string, Set<string>>,
): Set<string> {
  const symbols = new Set<string>();
  if (!ownerClass) return symbols;
  symbols.add(ownerClass);
  const classRe = new RegExp(`\\b${ownerClass}\\b`);
  const candidates = [file, ...(importedBy.get(file) ?? [])];
  for (const candidate of candidates) {
    const src = sources.get(candidate) ?? "";
    if (!classRe.test(src)) continue;
    for (const m of src.matchAll(/\bfinal\s+([a-z][A-Za-z0-9_]*Provider)\s*=\s*([^;]+);/g)) {
      if (classRe.test(m[2])) symbols.add(m[1]);
    }
  }
  return symbols;
}

function extractMobileCalls(): { calls: ClientCall[]; screens: string[] } {
  const dartFiles = [
    ...walkFiles("mobile/app/lib", (f) => f.endsWith(".dart") && !f.endsWith(".g.dart")),
    ...walkFiles("mobile/packages", (f) => f.includes("/lib/") && f.endsWith(".dart") && !f.endsWith(".g.dart")),
  ].sort(compareStrings);

  const sources = new Map<string, string>();
  const importedBy = new Map<string, Set<string>>();
  for (const file of dartFiles) {
    const text = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
    sources.set(file, text);
    for (const match of text.matchAll(/^\s*(?:import|export)\s+['"]([^'"]+)['"]/gm)) {
      const target = resolveDartImport(file, match[1]);
      if (!target) continue;
      if (!importedBy.has(target)) importedBy.set(target, new Set());
      importedBy.get(target)!.add(file);
    }
  }

  /** All UI files reachable by walking Dart imports backwards from `startFile` without crossing app-wide root barrels. */
  const reachableUiFiles = (startFile: string): string[] => {
    if (UI_FILE_RE.test(startFile)) return [startFile];
    const seen = new Set<string>([startFile]);
    const queue = [startFile];
    const ui: string[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const importer of importedBy.get(current) ?? []) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        if (STOP_WALK_FILES.has(path.posix.basename(importer))) continue;
        if (UI_FILE_RE.test(importer)) ui.push(importer);
        else queue.push(importer);
      }
    }
    return uniqSorted(ui);
  };

  const calls: ClientCall[] = [];
  const seenKey = new Set<string>();
  const procRe = /\bProcedures\s*\.\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\b/g;

  for (const file of dartFiles) {
    const text = sources.get(file)!;
    for (const match of text.matchAll(procRe)) {
      const router = match[1];
      const procedure = match[2];
      const offset = match.index ?? 0;
      const method = enclosingDartMethod(text, offset);
      const ownerClass = enclosingDartClass(text, offset);
      const ownerSymbols = ownerSymbolsFor(file, ownerClass, sources, importedBy);
      const uiFiles = reachableUiFiles(file);
      let attributed = uiFiles;

      if (uiFiles.length > 1 && method) {
        const methodRe = new RegExp(`\\.${method}\\s*\\(|\\b${method}\\s*\\(`);
        const ownerRe =
          ownerSymbols.size > 0
            ? new RegExp(`\\b(?:${[...ownerSymbols].join("|")})\\b`)
            : null;
        const callsOwnedMethod = (candidate: string) => {
          const src = sources.get(candidate) ?? "";
          if (!methodRe.test(src)) return false;
          return !ownerRe || ownerRe.test(src);
        };

        const byMethod = uiFiles.filter(callsOwnedMethod);
        if (byMethod.length > 0) {
          attributed = byMethod;
        } else {
          // Check intermediate non-UI callers (e.g. a controller/provider calling the repository method).
          const seen = new Set<string>([file]);
          const queue = [file];
          const intermediateCallers: string[] = [];
          while (queue.length > 0) {
            const current = queue.shift()!;
            for (const importer of importedBy.get(current) ?? []) {
              if (seen.has(importer)) continue;
              seen.add(importer);
              if (STOP_WALK_FILES.has(path.posix.basename(importer)) || UI_FILE_RE.test(importer)) continue;
              if (callsOwnedMethod(importer)) intermediateCallers.push(importer);
              queue.push(importer);
            }
          }
          const viaIntermediate = uniqSorted(intermediateCallers.flatMap(reachableUiFiles));
          if (viaIntermediate.length > 0) {
            attributed = viaIntermediate;
          } else {
            const dir = path.posix.dirname(file);
            const sameFeature = uiFiles.filter((ui) => path.posix.dirname(ui) === dir);
            if (sameFeature.length > 0) attributed = sameFeature;
          }
        }
      }

      const targets = attributed.length > 0 ? attributed : [file];
      for (const target of targets) {
        const key = `${router}.${procedure}|${target}`;
        if (seenKey.has(key)) continue;
        seenKey.add(key);
        calls.push({
          client: "mobile",
          router,
          procedure,
          screen: dartScreenLabel(target),
          file: target,
          callFile: file,
        });
      }
    }
  }

  const screens = uniqSorted(dartFiles.filter((file) => /_screen\.dart$/.test(file)));
  return { calls, screens };
}

function extractAdminCalls(): { calls: ClientCall[]; pages: string[] } {
  const files = walkFiles("admin/src", (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)).sort(compareStrings);
  const project = new Project({ skipAddingFilesFromTsConfig: true, compilerOptions: { jsx: 4 } });

  const calls: ClientCall[] = [];
  const seenKey = new Set<string>();

  for (const file of files) {
    const sf = project.addSourceFileAtPath(path.join(REPO_ROOT, file));
    const ctx = buildFileContext(sf);
    const trpcNames = new Set<string>();
    for (const [local, target] of ctx.imports) {
      if (target.kind === "file" && target.file === ADMIN_TRPC_PROVIDER && target.importedName === "trpc") {
        trpcNames.add(local);
      }
    }
    if (trpcNames.size === 0) continue;

    const utilsNames = new Set<string>();
    for (const declaration of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      const text = declaration.getInitializer()?.getText().replace(/\s/g, "");
      if (!text) continue;
      for (const name of trpcNames) {
        if (text === `${name}.useUtils()` || text === `${name}.useContext()`) utilsNames.add(declaration.getName());
      }
    }

    for (const access of sf.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
      const parent = access.getParent();
      if (parent && Node.isPropertyAccessExpression(parent) && parent.getExpression() === access) continue;
      const parts = propertyChain(access);
      if (!parts) continue;
      let router: string | null = null;
      let procedure: string | null = null;
      if (trpcNames.has(parts[0]) && parts.length === 4 && HOOKS.has(parts[3])) {
        router = parts[1];
        procedure = parts[2];
      } else if (utilsNames.has(parts[0]) && parts.length === 4 && CACHE_OPERATIONS.has(parts[3])) {
        router = parts[1];
        procedure = parts[2];
      } else if (utilsNames.has(parts[0]) && parts.length === 3 && CACHE_OPERATIONS.has(parts[2])) {
        router = parts[1];
        procedure = null;
      }
      if (!router) continue;
      const key = `${router}.${procedure ?? "*"}|${file}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      calls.push({
        client: "admin",
        router,
        procedure,
        screen: adminScreenLabel(file),
        file,
        callFile: file,
      });
    }
  }

  const pages = uniqSorted(files.filter((file) => file.startsWith("admin/src/pages/")));
  return { calls, pages };
}

export function extractShippedClients(): ShippedClientsFacts {
  const mobile = extractMobileCalls();
  const admin = extractAdminCalls();
  const calls = [...mobile.calls, ...admin.calls].sort(
    (a, b) =>
      compareStrings(`${a.router}.${a.procedure ?? ""}`, `${b.router}.${b.procedure ?? ""}`) ||
      compareStrings(a.file, b.file),
  );
  return {
    calls,
    mobileScreens: mobile.screens,
    adminPages: admin.pages,
  };
}
