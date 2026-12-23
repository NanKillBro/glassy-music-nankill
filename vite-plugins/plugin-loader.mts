import { readFileSync } from 'node:fs';
import { resolve, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  Project,
  ts,
  VariableDeclarationKind,
  type ObjectLiteralExpression,
  type Node,
  type ObjectLiteralElementLike,
  type SourceFile,
  type Statement,
} from 'ts-morph';

import type { PluginOption } from 'vite';

// Initialize a global project instance to reuse across load calls
const __dirname = dirname(fileURLToPath(import.meta.url));
const globalProject = new Project({
  tsConfigFilePath: resolve(__dirname, '..', 'tsconfig.json'),
  skipAddingFilesFromTsConfig: true,
  skipLoadingLibFiles: true,
  skipFileDependencyResolution: true,
});

const PLUGIN_ENTRY_RE =
  /(?:\/plugins\/[^/]+\/index\.(?:js|ts|jsx|tsx)|\/plugins\/[^/]+\.(?:js|ts|jsx|tsx))$/;
const STUB_SUFFIX = '?plugin-stub';

// Helper to extract a property's name from its node
const getPropertyName = (prop: Node): string | null => {
  const kind = prop.getKind();
  if (
    kind === ts.SyntaxKind.PropertyAssignment ||
    kind === ts.SyntaxKind.ShorthandPropertyAssignment ||
    kind === ts.SyntaxKind.MethodDeclaration
  ) {
    return prop.getFirstChildByKindOrThrow(ts.SyntaxKind.Identifier).getText();
  }
  return null;
};

const extractPluginObjectLiteral = (
  src: SourceFile,
): ObjectLiteralExpression | undefined => {
  const unwrap = (expr: Node): ObjectLiteralExpression | undefined => {
    if (expr.getKind() === ts.SyntaxKind.ObjectLiteralExpression) {
      return expr.asKindOrThrow(ts.SyntaxKind.ObjectLiteralExpression);
    }
    if (expr.getKind() === ts.SyntaxKind.CallExpression) {
      const callExpr = expr.asKindOrThrow(ts.SyntaxKind.CallExpression);
      if (
        callExpr.getArguments().length === 1 &&
        callExpr.getExpression().getText() === 'createPlugin'
      ) {
        const arg = callExpr.getArguments()[0];
        if (arg.getKind() === ts.SyntaxKind.ObjectLiteralExpression) {
          return arg.asKindOrThrow(ts.SyntaxKind.ObjectLiteralExpression);
        }
      }
    }
    return undefined;
  };

  const defaultExportAssignment = src.getExportAssignment(
    (ea) => !ea.isExportEquals(),
  );
  if (defaultExportAssignment) {
    const found = unwrap(defaultExportAssignment.getExpression());
    if (found) return found;
  }

  const defaultExportDeclaration = src.getExportedDeclarations().get('default');
  if (defaultExportDeclaration && defaultExportDeclaration.length > 0) {
    return unwrap(defaultExportDeclaration[0]);
  }

  return undefined;
};

const getDeclaredNames = (stmt: Statement): string[] => {
  const names: string[] = [];
  const kind = stmt.getKind();
  if (kind === ts.SyntaxKind.VariableStatement) {
    for (const decl of stmt
      .asKindOrThrow(ts.SyntaxKind.VariableStatement)
      .getDeclarations()) {
      const nameNode = decl.getNameNode();
      if (nameNode.getKind() === ts.SyntaxKind.Identifier) {
        names.push(nameNode.getText());
      } else {
        for (const id of nameNode.getDescendantsOfKind(
          ts.SyntaxKind.Identifier,
        )) {
          names.push(id.getText());
        }
      }
    }
  } else if (kind === ts.SyntaxKind.FunctionDeclaration) {
    const name = stmt
      .asKindOrThrow(ts.SyntaxKind.FunctionDeclaration)
      .getName();
    if (name) names.push(name);
  } else if (kind === ts.SyntaxKind.ClassDeclaration) {
    const name = stmt.asKindOrThrow(ts.SyntaxKind.ClassDeclaration).getName();
    if (name) names.push(name);
  } else if (kind === ts.SyntaxKind.EnumDeclaration) {
    names.push(stmt.asKindOrThrow(ts.SyntaxKind.EnumDeclaration).getName());
  }
  return names;
};

const collectIdentifiers = (node: Node, out: Set<string>) => {
  for (const id of node.getDescendantsOfKind(ts.SyntaxKind.Identifier)) {
    out.add(id.getText());
  }
};

const pruneUnusedDeclarationsAndImports = (
  src: SourceFile,
  stubOnly: boolean,
) => {
  const statements = src.getStatements();
  const kept = new Set<Statement>();
  const declByName = new Map<string, Statement[]>();

  for (const stmt of statements) {
    const kind = stmt.getKind();
    if (kind === ts.SyntaxKind.ImportDeclaration) continue;

    if (
      kind === ts.SyntaxKind.ExportAssignment ||
      kind === ts.SyntaxKind.ExportDeclaration ||
      kind === ts.SyntaxKind.InterfaceDeclaration ||
      kind === ts.SyntaxKind.TypeAliasDeclaration
    ) {
      kept.add(stmt);
      continue;
    }

    if (!stubOnly) {
      // In normal mode, preserve exported declarations and top-level side effects.
      if (
        kind === ts.SyntaxKind.ExpressionStatement ||
        ('isExported' in stmt &&
          typeof stmt.isExported === 'function' &&
          stmt.isExported())
      ) {
        kept.add(stmt);
        continue;
      }
    }

    const names = getDeclaredNames(stmt);
    if (names.length === 0) {
      if (!stubOnly) kept.add(stmt);
      continue;
    }
    for (const name of names) {
      const list = declByName.get(name) ?? [];
      list.push(stmt);
      declByName.set(name, list);
    }
  }

  // Fixed-point reachability from kept statements.
  const queue = [...kept];
  while (queue.length > 0) {
    const current = queue.pop()!;
    const refs = new Set<string>();
    collectIdentifiers(current, refs);
    for (const ref of refs) {
      const targets = declByName.get(ref);
      if (!targets) continue;
      for (const target of targets) {
        if (!kept.has(target)) {
          kept.add(target);
          queue.push(target);
        }
      }
    }
  }

  for (const stmt of [...statements]) {
    if (stmt.getKind() === ts.SyntaxKind.ImportDeclaration) continue;
    if (!kept.has(stmt)) {
      stmt.remove();
    }
  }

  // Collect identifiers used anywhere outside import declarations.
  const usedIds = new Set<string>();
  for (const stmt of src.getStatements()) {
    if (stmt.getKind() === ts.SyntaxKind.ImportDeclaration) continue;
    collectIdentifiers(stmt, usedIds);
  }

  for (const imp of [...src.getImportDeclarations()]) {
    const defaultImport = imp.getDefaultImport();
    const namespaceImport = imp.getNamespaceImport();
    const namedImports = imp.getNamedImports();
    const hadBindings =
      Boolean(defaultImport) ||
      Boolean(namespaceImport) ||
      namedImports.length > 0;

    if (!hadBindings) {
      // Side-effect import (e.g. `import './foo.css'`): drop only for pure stubs.
      if (stubOnly) {
        imp.remove();
      }
      continue;
    }

    if (defaultImport && !usedIds.has(defaultImport.getText())) {
      imp.removeDefaultImport();
    }
    if (namespaceImport && !usedIds.has(namespaceImport.getText())) {
      imp.removeNamespaceImport();
    }
    for (const named of [...namedImports]) {
      const localName = named.getAliasNode()?.getText() ?? named.getName();
      if (!usedIds.has(localName)) {
        named.remove();
      }
    }

    if (
      !imp.getDefaultImport() &&
      !imp.getNamespaceImport() &&
      imp.getNamedImports().length === 0
    ) {
      imp.remove();
    }
  }
};

export default function (
  mode: 'backend' | 'preload' | 'renderer' | 'none',
): PluginOption {
  return {
    name: 'ytm-plugin-loader',
    async resolveId(source, importer) {
      if (!source.endsWith(STUB_SUFFIX)) return null;
      const clean = source.slice(0, -STUB_SUFFIX.length);
      const resolved = await this.resolve(clean, importer, { skipSelf: true });
      if (!resolved) return null;
      return resolved.id + STUB_SUFFIX;
    },
    load: {
      filter: {
        id: /(?:\/plugins\/[^/]+\/index\.(?:js|ts|jsx|tsx)|\/plugins\/[^/]+\.(?:js|ts|jsx|tsx))(?:\?plugin-stub)?$/,
      },
      handler(id) {
        const isStub = id.endsWith(STUB_SUFFIX);
        const filePath = isStub ? id.slice(0, -STUB_SUFFIX.length) : id;
        if (!PLUGIN_ENTRY_RE.test(filePath)) return null;

      const fileContent = readFileSync(filePath, 'utf8');
      const src = globalProject.createSourceFile(
        '_pf' + (isStub ? '_stub_' : '_') + basename(filePath),
        fileContent,
        { overwrite: true },
      );

      const objExpr = extractPluginObjectLiteral(src);
      if (!objExpr) return null;

      const propMap = new Map<string, ObjectLiteralElementLike>();
      for (const prop of objExpr.getProperties()) {
        const name = getPropertyName(prop);
        if (name) propMap.set(name, prop);
      }

      const contexts = ['backend', 'preload', 'renderer', 'menu'];

      if (isStub) {
        for (const ctx of [...contexts, 'stylesheets']) {
          propMap.get(ctx)?.remove();
        }
        pruneUnusedDeclarationsAndImports(src, true);
        return {
          code: src.getText(),
        };
      }

      for (const ctx of contexts) {
        if (mode === 'none' && propMap.has(ctx)) {
          propMap.get(ctx)?.remove();
          continue;
        }
        if (ctx === mode || (ctx === 'menu' && mode === 'backend')) continue;
        if (propMap.has(ctx)) propMap.get(ctx)?.remove();
      }

      // Add an exported variable 'pluginStub' with the modified object literal's text
      const varStmt = src.addVariableStatement({
        isExported: true,
        declarationKind: VariableDeclarationKind.Const,
        declarations: [
          {
            name: 'pluginStub',
            initializer: (writer) => writer.write(objExpr.getText()),
          },
        ],
      });
      const stubObjExpr = varStmt
        .getDeclarations()[0]
        .getInitializerIfKindOrThrow(ts.SyntaxKind.ObjectLiteralExpression);

      const stubMap = new Map<string, ObjectLiteralElementLike>();
      for (const prop of stubObjExpr.getProperties()) {
        const name = getPropertyName(prop);
        if (name) stubMap.set(name, prop);
      }

      const stubContexts =
        mode === 'backend'
          ? contexts.filter((ctx) => ctx !== 'menu')
          : contexts;
      for (const ctx of stubContexts) {
        if (stubMap.has(ctx)) {
          stubMap.get(ctx)?.remove();
        }
      }

      pruneUnusedDeclarationsAndImports(src, false);

        return {
          code: src.getText(),
        };
      },
    },
  };
}
