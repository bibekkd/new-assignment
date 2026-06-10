// Metro config for an npm-workspaces monorepo so `@alcovia/core` resolves and
// is transpiled from source (it ships .ts).
const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
// Allow importing TS source from the core package.
config.resolver.sourceExts = [...config.resolver.sourceExts, "ts", "tsx", "cjs", "mjs"];
module.exports = config;
