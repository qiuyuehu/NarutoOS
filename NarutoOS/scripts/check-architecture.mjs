import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// Keep resolution inside the project sources, even for non-literal paths and triple-slash references.
function readSources(directory, files = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) readSources(file, files);
    if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)) {
      files.set(file, ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ESNext, true));
    }
  }
  return files;
}

function createProject() {
  const files = readSources(path.resolve('src'));
  if (!files.size) throw new Error('src 中未找到 TypeScript 或 JavaScript 源文件');
  const options = {
    allowJs: true, outDir: path.resolve('dist'),
    noLib: true, types: [], target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Node10,
  };
  const host = {
    ...ts.createCompilerHost(options),
    fileExists: file => files.has(file),
    getSourceFile: file => files.get(file),
    readFile: file => files.get(file)?.text,
  };
  const program = ts.createProgram([...files.keys()], options, host);
  const errors = program.getSyntacticDiagnostics();
  if (errors.length) throw new Error(ts.formatDiagnostics(errors, host));

  // Observe TS's in-memory AST after type erasure. This also handles ordinary imports
  // used only as types and mixed import/export specifiers. Never write output files.
  const retained = new WeakSet();
  const result = program.emit(undefined, () => {}, undefined, false, { after: [() => file => {
    for (const node of file.statements) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        retained.add(node.moduleSpecifier);
      }
    }
    return file;
  }] });
  if (result.emitSkipped) throw new Error('无法分析运行依赖');
  // A declaration such as core-transport.d.cts describes the type of a CJS module.
  // Following it instead of core-transport.cjs would hide dependencies of the implementation.
  const runtimeHost = { ...host, fileExists: file => files.get(file)?.isDeclarationFile === false };
  return { files, options, host, runtimeHost, retained, checker: program.getTypeChecker() };
}

function staticString(node, checker, seen = new Set()) {
  if (!node || seen.has(node)) return;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return staticString(node.expression, checker, seen);
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const) {
      return staticString(declaration.initializer, checker, new Set(seen).add(node));
    }
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticString(node.left, checker, seen);
    const right = staticString(node.right, checker, seen);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let result = node.head.text;
    for (const span of node.templateSpans) {
      const part = staticString(span.expression, checker, seen);
      if (part === undefined) return;
      result += part + span.literal.text;
    }
    return result;
  }
}

function inspectDependencies(file, { retained, checker }, record) {
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      record(node, node.moduleSpecifier.text, retained.has(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      record(node, node.moduleReference.expression.text, !node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal.text, false);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      // TypeScript supplies an implicit symbol without declarations for CommonJS require.
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require' &&
        !checker.getSymbolAtLocation(callee)?.declarations?.length;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequire) {
        record(node, staticString(node.arguments[0], checker), true);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

function forbidden(from, to) {
  if (from.startsWith('src/shared/')) return !to.startsWith('src/shared/');
  return from.startsWith('src/renderer/') && to.startsWith('src/main/');
}

function findCycles(graph, report) {
  const complete = new Set();
  const active = new Map();
  function visit(file) {
    if (active.has(file)) {
      report([...Array.from(active.keys()).slice(active.get(file)), file].join(' → '));
      return;
    }
    if (complete.has(file)) return;
    active.set(file, active.size);
    for (const target of graph.get(file)) visit(target);
    active.delete(file);
    complete.add(file);
  }
  for (const file of graph.keys()) visit(file);
}

function inspect() {
  const project = createProject();
  const runtime = new Map();
  const types = new Map();
  let failures = 0;
  for (const file of project.files.values()) {
    const from = path.relative(process.cwd(), file.fileName);
    runtime.set(from, new Set());
    types.set(from, new Set());
    inspectDependencies(file, project, (node, specifier, value) => {
      const location = `${from}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
      if (specifier === undefined) {
        console.warn(`动态加载需人工复核 ${location}`);
        return;
      }
      if (!/^\.{1,2}(\/|$)/.test(specifier)) return;
      const host = value && !file.isDeclarationFile ? project.runtimeHost : project.host;
      const { resolvedModule } = ts.resolveModuleName(specifier, file.fileName, project.options, host);
      const target = project.files.get(resolvedModule?.resolvedFileName);
      if (!target) {
        if (!/\.(?:json|node)$/.test(specifier)) console.warn(`未解析相对依赖 ${location} → ${specifier}`);
        return;
      }
      const to = path.relative(process.cwd(), target.fileName);
      const graph = value && !file.isDeclarationFile && !target.isDeclarationFile ? runtime : types;
      graph.get(from).add(to);
      if (forbidden(from, to)) {
        console.error(`禁止反向依赖 ${location} → ${to}`);
        failures++;
      }
    });
  }

  findCycles(runtime, cycle => {
    console.error(`运行依赖循环 ${cycle}`);
    failures++;
  });
  findCycles(types, cycle => console.warn(`类型依赖循环提示 ${cycle}`));
  const count = graph => Array.from(graph.values()).reduce((sum, edges) => sum + edges.size, 0);
  console.log(`架构检查 ${runtime.size} 个 TS/JS 文件，运行依赖 ${count(runtime)} 条，类型依赖 ${count(types)} 条，${failures} 项错误。`);
  if (failures) process.exitCode = 1;
}

try {
  inspect();
} catch (error) {
  console.error(`架构检查失败，${error.message}`);
  process.exitCode = 1;
}
