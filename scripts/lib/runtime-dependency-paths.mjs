/**
 * Traverses the runtime `dependencies` graph in a package-lock `packages` map.
 * Callers retain package metadata, sorting, and error-reporting ownership.
 */
export function collectRuntimeDependencyPaths({ packages, rootDependencies }) {
  const queue = Object.keys(rootDependencies ?? {}).map((dependencyName) => ({
    dependencyName,
    requestedBy: "root package",
    fromPackagePath: "",
  }));
  const dependencyPaths = [];
  const missingDependencies = [];
  const seen = new Set();

  for (let index = 0; index < queue.length; index++) {
    const { dependencyName, requestedBy, fromPackagePath } = queue[index];
    const packagePath = resolveDependencyPath(packages, fromPackagePath, dependencyName);
    if (!packagePath) {
      missingDependencies.push({ dependencyName, requestedBy });
      continue;
    }
    if (seen.has(packagePath)) continue;
    seen.add(packagePath);
    dependencyPaths.push(packagePath);

    const packageEntry = packages[packagePath];
    for (const dependencyName of Object.keys(packageEntry.dependencies ?? {})) {
      queue.push({
        dependencyName,
        requestedBy: packagePath,
        fromPackagePath: packagePath,
      });
    }
  }

  return { dependencyPaths, missingDependencies };
}

function resolveDependencyPath(packages, fromPackagePath, dependencyName) {
  let base = fromPackagePath;
  while (base) {
    const nested = `${base}/node_modules/${dependencyName}`;
    if (packages[nested]) return nested;
    const index = base.lastIndexOf("/node_modules/");
    if (index < 0) break;
    base = base.slice(0, index);
  }

  const root = `node_modules/${dependencyName}`;
  return packages[root] ? root : "";
}
